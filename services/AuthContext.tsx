import AsyncStorage from '@react-native-async-storage/async-storage';
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import { Alert, Platform } from 'react-native';
import {
  onAuthStateChanged,
  signOut as firebaseSignOut,
  User,
} from 'firebase/auth';
import { auth } from './firebaseConfig';
import { fetchUser, syncUserWithBackend } from './api';
import { localStore, networkMonitor } from './offline';
import { CachedSessionRecord } from './offline/types';

const workspaceStorageKey = (uid: string) => `@design:lastWorkspaceId:${uid}`;

const readPersistedWorkspace = async (
  uid: string
): Promise<string | null | undefined> => {
  try {
    const raw = await AsyncStorage.getItem(workspaceStorageKey(uid));
    if (raw === null) return undefined;
    return JSON.parse(raw) as string | null;
  } catch {
    return undefined;
  }
};

const persistWorkspace = (uid: string, id: string | null) => {
  AsyncStorage.setItem(workspaceStorageKey(uid), JSON.stringify(id)).catch(
    () => {}
  );
};

function buildOfflineUser(session: CachedSessionRecord): User {
  return {
    uid: session.firebaseUid,
    email: session.email,
    displayName: session.displayName,
    getIdToken: async () => null,
  } as unknown as User;
}

interface AuthContextValue {
  user: User | null;
  backendUserId: string | null;
  isLoading: boolean;
  isWorkspaceReady: boolean;
  isOffline: boolean;
  isOfflineSession: boolean;
  error: string | null;
  retry: () => void;
  getToken: () => Promise<string | null>;
  ensureFreshAuth: () => Promise<string | null>;
  signOut: () => Promise<void>;
  selectedWorkspaceId: string | null;
  selectWorkspace: (id: string | null) => void;
}

const AuthContext = createContext<AuthContextValue>({
  user: null,
  backendUserId: null,
  isLoading: true,
  isWorkspaceReady: false,
  isOffline: false,
  isOfflineSession: false,
  error: null,
  retry: () => {},
  getToken: async () => null,
  ensureFreshAuth: async () => null,
  signOut: async () => {},
  selectedWorkspaceId: null,
  selectWorkspace: () => {},
});

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [backendUserId, setBackendUserId] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const authRevision = useRef(0);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState<string | null>(null);
  const [isWorkspaceReady, setIsWorkspaceReady] = useState(false);
  const [isOffline, setIsOffline] = useState<boolean>(() => !networkMonitor.isOnline());
  const [isOfflineSession, setIsOfflineSession] = useState(false);
  const isOfflineSessionRef = useRef(false);
  isOfflineSessionRef.current = isOfflineSession;

  const activateCachedSession = useCallback(
    async (cached: CachedSessionRecord, firebaseUser: User | null) => {
      const persisted = await readPersistedWorkspace(cached.firebaseUid);
      const workspaceId = persisted !== undefined ? persisted : cached.selectedWorkspaceId;
      setUser(firebaseUser ?? buildOfflineUser(cached));
      setBackendUserId(cached.backendUserId);
      setSelectedWorkspaceId(workspaceId ?? null);
      setIsWorkspaceReady(true);
      setIsOfflineSession(true);
      setError(null);
    },
    []
  );

  const ensureFreshAuth = useCallback(async (): Promise<string | null> => {
    if (!networkMonitor.isOnline()) return null;
    const current = auth.currentUser;
    if (!current) return null;
    try {
      const token = await current.getIdToken(true);
      if (isOfflineSessionRef.current) {
        const syncedId = await syncUserWithBackend(current);
        if (syncedId) {
          setBackendUserId(syncedId);
          setIsOfflineSession(false);
          const existing = await localStore.getSession();
          const profile = await fetchUser(syncedId).catch(
            () =>
              existing?.userProfile ?? {
                id: syncedId,
                username: (current.displayName ?? current.email?.split('@')[0] ?? 'user').slice(0, 16),
                firebaseUid: current.uid,
                appRoleId: '',
                emailAddress: current.email ?? '',
                name: current.displayName?.split(' ')[0] ?? null,
                lastname: current.displayName?.split(' ').slice(1).join(' ') || null,
                profilePictureURL: current.photoURL ?? null,
              }
          );
          await localStore.saveSession({
            firebaseUid: current.uid,
            email: current.email ?? '',
            displayName: current.displayName ?? null,
            backendUserId: syncedId,
            userProfile: profile,
            selectedWorkspaceId: existing?.selectedWorkspaceId ?? null,
            permissionsByScope: existing?.permissionsByScope ?? {},
            updatedAt: new Date().toISOString(),
          });
        }
      }
      return token;
    } catch {
      return null;
    }
  }, []);

  useEffect(() => {
    setIsOffline(!networkMonitor.isOnline());
    return networkMonitor.subscribe((online) => {
      setIsOffline(!online);
      if (online && auth.currentUser && isOfflineSessionRef.current) {
        void ensureFreshAuth();
      }
    });
  }, [ensureFreshAuth]);

  useEffect(() => {
    let active = true;
    const unsubscribe = onAuthStateChanged(auth, async (firebaseUser) => {
      const requestRevision = ++authRevision.current;
      setError(null);

      if (!firebaseUser) {
        const cached = await localStore.getSession().catch(() => null);
        if (!active || requestRevision !== authRevision.current) return;
        if (cached) {
          const online = networkMonitor.isOnline()
            ? await networkMonitor.checkReachability()
            : false;
          if (!active || requestRevision !== authRevision.current) return;
          if (!online) {
            await activateCachedSession(cached, null);
            if (active && requestRevision === authRevision.current) {
              setIsLoading(false);
            }
            return;
          }
        }
        setUser(null);
        setBackendUserId(null);
        setIsWorkspaceReady(false);
        setIsOfflineSession(false);
        setSelectedWorkspaceId(null);
        setIsLoading(false);
        return;
      }

      setUser(firebaseUser);
      const cached = await localStore.getSession().catch(() => null);
      if (!active || requestRevision !== authRevision.current) return;

      const hasMatchingCache = cached !== null && cached.firebaseUid === firebaseUser.uid;
      if (!networkMonitor.isOnline() && hasMatchingCache && cached) {
        await activateCachedSession(cached, firebaseUser);
        if (active && requestRevision === authRevision.current) {
          setIsLoading(false);
        }
        return;
      }

      setIsLoading(!hasMatchingCache);
      if (hasMatchingCache && cached) {
        await activateCachedSession(cached, firebaseUser);
      } else {
        setBackendUserId(null);
        setIsWorkspaceReady(false);
      }

      try {
        const id = await syncUserWithBackend(firebaseUser);
        const persisted = await readPersistedWorkspace(firebaseUser.uid);
        if (!active || requestRevision !== authRevision.current) return;
        if (!id) throw new Error('No se pudo sincronizar la cuenta.');

        const resolvedWorkspaceId =
          persisted !== undefined ? persisted : cached?.selectedWorkspaceId ?? null;
        const profile = await fetchUser(id).catch(
          () =>
            cached?.userProfile ?? {
              id,
              username: (firebaseUser.displayName ?? firebaseUser.email?.split('@')[0] ?? 'user').slice(0, 16),
              firebaseUid: firebaseUser.uid,
              appRoleId: '',
              emailAddress: firebaseUser.email ?? '',
              name: firebaseUser.displayName?.split(' ')[0] ?? null,
              lastname: firebaseUser.displayName?.split(' ').slice(1).join(' ') || null,
              profilePictureURL: firebaseUser.photoURL ?? null,
            }
        );

        await localStore.saveSession({
          firebaseUid: firebaseUser.uid,
          email: firebaseUser.email ?? '',
          displayName: firebaseUser.displayName ?? null,
          backendUserId: id,
          userProfile: profile,
          selectedWorkspaceId: resolvedWorkspaceId,
          permissionsByScope:
            cached?.firebaseUid === firebaseUser.uid ? cached.permissionsByScope : {},
          updatedAt: new Date().toISOString(),
        });

        if (!active || requestRevision !== authRevision.current) return;
        setBackendUserId(id);
        setSelectedWorkspaceId(resolvedWorkspaceId);
        setIsWorkspaceReady(true);
        setIsOfflineSession(false);
      } catch (err) {
        if (!active || requestRevision !== authRevision.current) return;
        if (hasMatchingCache && cached) {
          await activateCachedSession(cached, firebaseUser);
        } else {
          setError(
            err instanceof Error
              ? err.message
              : 'No se pudo sincronizar la cuenta con el servidor.'
          );
        }
      } finally {
        if (active && requestRevision === authRevision.current) setIsLoading(false);
      }
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, [revision, activateCachedSession]);

  const getToken = async (): Promise<string | null> => {
    if (!auth.currentUser) return null;
    try {
      return await auth.currentUser.getIdToken();
    } catch {
      return null;
    }
  };

  const performSignOut = async () => {
    await localStore.clearSession().catch(() => {});
    setUser(null);
    setBackendUserId(null);
    setIsWorkspaceReady(false);
    setIsOfflineSession(false);
    setSelectedWorkspaceId(null);
    await firebaseSignOut(auth).catch(() => {});
  };

  const signOut = async () => {
    const pendingCount = await localStore.countPendingOutbox().catch(() => 0);
    if (pendingCount > 0) {
      const msg = `Tienes ${pendingCount} cambio(s) pendiente(s) por sincronizar. Si cierras sesión ahora podrías perder la sincronización automática de esos cambios locales.`;
      if (Platform.OS === 'web') {
        if (typeof window !== 'undefined' && !window.confirm(msg)) {
          return;
        }
        await performSignOut();
        return;
      }
      await new Promise<void>((resolve) => {
        Alert.alert('Cambios sin sincronizar', msg, [
          { text: 'Cancelar', style: 'cancel', onPress: () => resolve() },
          {
            text: 'Cerrar sesión',
            style: 'destructive',
            onPress: () => {
              void performSignOut().finally(resolve);
            },
          },
        ]);
      });
      return;
    }
    await performSignOut();
  };

  const selectWorkspace = useCallback((id: string | null) => {
    setSelectedWorkspaceId(id);
    const uid = auth.currentUser?.uid;
    if (uid) {
      persistWorkspace(uid, id);
    }
    localStore
      .getSession()
      .then((cached) => {
        if (!cached) return;
        return localStore.saveSession({
          ...cached,
          selectedWorkspaceId: id,
          updatedAt: new Date().toISOString(),
        });
      })
      .catch(() => {});
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        backendUserId,
        isLoading,
        isWorkspaceReady,
        isOffline,
        isOfflineSession,
        error,
        retry: () => setRevision((value) => value + 1),
        getToken,
        ensureFreshAuth,
        signOut,
        selectedWorkspaceId,
        selectWorkspace,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}

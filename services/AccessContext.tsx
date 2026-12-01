import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { AccessPermissions, fetchAccess } from './api';
import { useAuth } from './AuthContext';
import { localStore, networkMonitor } from './offline';
import { scopeKeyForWorkspace } from './offline/types';

const denied = {
  canDesign: false,
  canManageResources: false,
  canManageWorkspace: false,
  canManageApplication: false,
  manageableWorkspaceIds: [] as string[],
};

const AccessContext = createContext({
  ...denied,
  isLoading: true,
  error: null as string | null,
  refresh: () => {},
});

export function AccessProvider({ children }: { children: React.ReactNode }) {
  const {
    user,
    backendUserId,
    selectedWorkspaceId,
    isWorkspaceReady,
    isOffline,
    selectWorkspace,
  } = useAuth();
  const scope = `${user?.uid}:${backendUserId}:${selectedWorkspaceId}`;
  const [result, setResult] = useState<{
    scope: string;
    permissions: AccessPermissions | null;
    error: string | null;
  } | null>(null);
  const resultRef = useRef(result);
  resultRef.current = result;
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision((value) => value + 1), []);

  useEffect(() => {
    let active = true;
    if (!user || !backendUserId || !isWorkspaceReady) return;

    const workspaceScopeKey = scopeKeyForWorkspace(selectedWorkspaceId);

    (async () => {
      const cachedSession = await localStore.getSession().catch(() => null);
      const cachedPermissions =
        cachedSession?.firebaseUid === user.uid
          ? cachedSession.permissionsByScope[workspaceScopeKey] ?? null
          : null;

      if (active && cachedPermissions && resultRef.current?.scope !== scope) {
        setResult({ scope, permissions: cachedPermissions, error: null });
      }

      if (!networkMonitor.isOnline()) {
        if (active && !cachedPermissions && resultRef.current?.scope !== scope) {
          setResult({
            scope,
            permissions: null,
            error: 'No hay permisos guardados para trabajar sin conexión en este espacio.',
          });
        }
        return;
      }

      try {
        const permissions = await fetchAccess(selectedWorkspaceId);
        if (!active) return;
        if (selectedWorkspaceId && !permissions.canDesign) {
          selectWorkspace(null);
          return;
        }
        setResult({ scope, permissions, error: null });

        const latestSession = await localStore.getSession().catch(() => null);
        if (latestSession && latestSession.firebaseUid === user.uid) {
          await localStore.saveSession({
            ...latestSession,
            userProfile: permissions.user ?? latestSession.userProfile,
            permissionsByScope: {
              ...latestSession.permissionsByScope,
              [workspaceScopeKey]: permissions,
            },
            updatedAt: new Date().toISOString(),
          });
        }
      } catch (err) {
        if (!active) return;
        const fallback = cachedPermissions ?? (resultRef.current?.scope === scope ? resultRef.current.permissions : null);
        if (fallback) {
          setResult({ scope, permissions: fallback, error: null });
        } else {
          setResult({
            scope,
            permissions: null,
            error: err instanceof Error ? err.message : 'No se pudieron cargar los permisos.',
          });
        }
      }
    })();

    return () => {
      active = false;
    };
  }, [
    user,
    backendUserId,
    selectedWorkspaceId,
    isWorkspaceReady,
    isOffline,
    scope,
    revision,
    selectWorkspace,
  ]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active' && networkMonitor.isOnline()) refresh();
    });
    const timer = setInterval(() => {
      if (networkMonitor.isOnline()) refresh();
    }, 60000);
    return () => {
      subscription.remove();
      clearInterval(timer);
    };
  }, [refresh]);

  const current = result?.scope === scope ? result : null;
  return (
    <AccessContext.Provider
      value={{
        ...(current?.permissions ?? denied),
        isLoading: !!user && (!backendUserId || !current),
        error: current?.error ?? null,
        refresh,
      }}
    >
      {children}
    </AccessContext.Provider>
  );
}

export function useAccess() {
  return useContext(AccessContext);
}

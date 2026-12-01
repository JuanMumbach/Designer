import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import { AppState } from 'react-native';
import { useAuth } from './AuthContext';
import { assetStore, localStore, networkMonitor } from './offline';
import {
  prepareWorkspaceForOffline,
  PrepareWorkspaceProgress,
  syncWorkspaceCatalog,
} from './offline/catalogSync';
import { defaultSyncManager, registerSyncAuthHandler } from './offline/syncManager';
import { preloadBundled3dAssets } from './threeFont';
import {
  AssetCacheStats,
  DEFAULT_OFFLINE_MODE_ENABLED,
  LocalProjectRecord,
  ProjectConflictNotice,
  resolveWorkspaceOfflineEnabled,
  scopeKeyForWorkspace,
  WorkspaceSyncMeta,
} from './offline/types';

interface OfflineContextValue {
  isOnline: boolean;
  isDeviceOnline: boolean;
  isApiReachable: boolean;
  isCheckingConnection: boolean;
  checkConnectionNow: () => Promise<boolean>;
  isOfflineModeEnabled: boolean;
  setOfflineModeEnabled: (enabled: boolean) => Promise<void>;
  pendingSyncCount: number;
  failedSyncCount: number;
  isSyncing: boolean;
  lastSyncError: string | null;
  conflictNotices: ProjectConflictNotice[];
  dismissConflictNotice: (projectId: string) => void;
  syncNow: () => Promise<void>;
  workspaceMeta: WorkspaceSyncMeta | null;
  workspaceStats: AssetCacheStats;
  prepareProgress: PrepareWorkspaceProgress | null;
  isPreparingWorkspace: boolean;
  prepareCurrentWorkspace: () => Promise<void>;
  cancelPrepareWorkspace: () => void;
  clearCurrentWorkspaceAssets: () => Promise<void>;
  refreshOfflineStatus: () => Promise<void>;
  lastSyncedRevision: number;
  lastRemappedProject: { localId: string; project: LocalProjectRecord } | null;
}

const OfflineContext = createContext<OfflineContextValue>({
  isOnline: true,
  isDeviceOnline: true,
  isApiReachable: true,
  isCheckingConnection: false,
  checkConnectionNow: async () => true,
  isOfflineModeEnabled: DEFAULT_OFFLINE_MODE_ENABLED,
  setOfflineModeEnabled: async () => {},
  pendingSyncCount: 0,
  failedSyncCount: 0,
  isSyncing: false,
  lastSyncError: null,
  conflictNotices: [],
  dismissConflictNotice: () => {},
  syncNow: async () => {},
  workspaceMeta: null,
  workspaceStats: { assetCount: 0, totalBytes: 0 },
  prepareProgress: null,
  isPreparingWorkspace: false,
  prepareCurrentWorkspace: async () => {},
  cancelPrepareWorkspace: () => {},
  clearCurrentWorkspaceAssets: async () => {},
  refreshOfflineStatus: async () => {},
  lastSyncedRevision: 0,
  lastRemappedProject: null,
});

const BACKGROUND_REFRESH_INTERVAL_MS = 5 * 60 * 1000;

export function OfflineProvider({ children }: { children: React.ReactNode }) {
  const { user, backendUserId, selectedWorkspaceId, isWorkspaceReady, ensureFreshAuth } = useAuth();
  const [isOnline, setIsOnline] = useState<boolean>(() => networkMonitor.isOnline());
  const [isDeviceOnline, setIsDeviceOnline] = useState<boolean>(() =>
    networkMonitor.isDeviceOnline()
  );
  const [isApiReachable, setIsApiReachable] = useState<boolean>(() =>
    networkMonitor.isApiReachable()
  );
  const [isCheckingConnection, setIsCheckingConnection] = useState(false);
  const [isOfflineModeEnabled, setIsOfflineModeEnabled] = useState(DEFAULT_OFFLINE_MODE_ENABLED);
  const [hydratedScopeKey, setHydratedScopeKey] = useState<string | null>(null);
  const [pendingSyncCount, setPendingSyncCount] = useState(0);
  const [failedSyncCount, setFailedSyncCount] = useState(0);
  const [isSyncing, setIsSyncing] = useState(false);
  const [lastSyncError, setLastSyncError] = useState<string | null>(null);
  const [conflictNotices, setConflictNotices] = useState<ProjectConflictNotice[]>([]);
  const [workspaceMeta, setWorkspaceMeta] = useState<WorkspaceSyncMeta | null>(null);
  const [workspaceStats, setWorkspaceStats] = useState<AssetCacheStats>({
    assetCount: 0,
    totalBytes: 0,
  });
  const [prepareProgress, setPrepareProgress] = useState<PrepareWorkspaceProgress | null>(null);
  const [isPreparingWorkspace, setIsPreparingWorkspace] = useState(false);
  const [lastSyncedRevision, setLastSyncedRevision] = useState(0);
  const [lastRemappedProject, setLastRemappedProject] = useState<{
    localId: string;
    project: LocalProjectRecord;
  } | null>(null);

  const activeScopeKey = scopeKeyForWorkspace(selectedWorkspaceId);
  const isScopeHydrated = hydratedScopeKey === activeScopeKey;
  const activeScopeKeyRef = useRef(activeScopeKey);
  activeScopeKeyRef.current = activeScopeKey;
  const prepareAbortRef = useRef<AbortController | null>(null);
  const preparingScopeRef = useRef<string | null>(null);

  useEffect(() => {
    registerSyncAuthHandler(ensureFreshAuth);
  }, [ensureFreshAuth]);

  const refreshOfflineStatus = useCallback(async () => {
    const scopeKey = scopeKeyForWorkspace(selectedWorkspaceId);
    const [outbox, meta, stats, projects] = await Promise.all([
      localStore.listOutbox().catch(() => []),
      localStore.getSyncMeta(scopeKey).catch(() => null),
      assetStore.getCacheStats(scopeKey).catch(() => ({ assetCount: 0, totalBytes: 0 })),
      localStore.getAllProjects().catch(() => []),
    ]);

    setPendingSyncCount(outbox.length);
    const failedOps = outbox.filter((o) => o.status === 'failed');
    setFailedSyncCount(failedOps.length);
    setLastSyncError(failedOps[0]?.lastError ?? null);

    const activeConflicts = projects
      .map((p) => p.conflictNotice)
      .filter((c): c is ProjectConflictNotice => !!c && !c.dismissed);
    setConflictNotices(activeConflicts);

    if (activeScopeKeyRef.current !== scopeKey) {
      return;
    }

    setWorkspaceMeta(meta);
    setIsOfflineModeEnabled(resolveWorkspaceOfflineEnabled(meta));
    setWorkspaceStats(stats);
    setHydratedScopeKey(scopeKey);
  }, [selectedWorkspaceId]);

  const runBackgroundAssetPrepare = useCallback(
    async (workspaceId: string | null) => {
      if (!backendUserId || !networkMonitor.isOnline()) return;
      const scopeKey = scopeKeyForWorkspace(workspaceId);
      if (preparingScopeRef.current) return;

      const controller = new AbortController();
      prepareAbortRef.current = controller;
      preparingScopeRef.current = scopeKey;
      setIsPreparingWorkspace(true);
      setPrepareProgress({
        phase: 'catalog',
        completed: 0,
        total: 1,
        bytesDownloaded: 0,
        failedCount: 0,
      });

      try {
        await ensureFreshAuth();
        await preloadBundled3dAssets();
        await prepareWorkspaceForOffline(
          workspaceId,
          backendUserId,
          (progress) => {
            if (!controller.signal.aborted) {
              setPrepareProgress(progress);
            }
          },
          controller.signal
        );
      } catch {
        setPrepareProgress(null);
      } finally {
        if (prepareAbortRef.current === controller) {
          prepareAbortRef.current = null;
          preparingScopeRef.current = null;
          setIsPreparingWorkspace(false);
        }
        await refreshOfflineStatus();
      }
    },
    [backendUserId, ensureFreshAuth, refreshOfflineStatus]
  );

  const syncNow = useCallback(async () => {
    if (!user || !backendUserId || !networkMonitor.isOnline()) return;
    const workspaceId = selectedWorkspaceId ?? null;
    const scopeKey = scopeKeyForWorkspace(workspaceId);
    setIsSyncing(true);
    try {
      await ensureFreshAuth();
      await defaultSyncManager.triggerSync({ includeFailed: true });
      await syncWorkspaceCatalog(workspaceId, backendUserId).catch(() => {});
    } finally {
      setIsSyncing(false);
      await refreshOfflineStatus();
    }
    const meta = await localStore.getSyncMeta(scopeKey).catch(() => null);
    if (resolveWorkspaceOfflineEnabled(meta)) {
      void runBackgroundAssetPrepare(workspaceId);
    }
  }, [user, backendUserId, selectedWorkspaceId, ensureFreshAuth, refreshOfflineStatus, runBackgroundAssetPrepare]);

  useEffect(() => {
    defaultSyncManager.setEvents({
      onProjectIdRemapped: (localId, project) => {
        setLastRemappedProject({ localId, project });
        setLastSyncedRevision((prev) => prev + 1);
      },
      onConflictResolved: (notice) => {
        setConflictNotices((prev) => {
          const filtered = prev.filter((c) => c.projectId !== notice.projectId);
          return [...filtered, notice];
        });
      },
      onProjectSynced: () => {
        setLastSyncedRevision((prev) => prev + 1);
      },
      onQueueChanged: () => {
        void refreshOfflineStatus();
      },
    });
  }, [refreshOfflineStatus]);

  useEffect(() => {
    prepareAbortRef.current?.abort();
    prepareAbortRef.current = null;
    preparingScopeRef.current = null;
    setIsPreparingWorkspace(false);
    setPrepareProgress(null);
    void refreshOfflineStatus();
  }, [selectedWorkspaceId, refreshOfflineStatus]);

  useEffect(() => {
    if (
      !user ||
      !backendUserId ||
      !isWorkspaceReady ||
      !isOnline ||
      !isScopeHydrated ||
      !isOfflineModeEnabled
    ) {
      return;
    }
    const workspaceId = selectedWorkspaceId ?? null;
    void runBackgroundAssetPrepare(workspaceId);

    const intervalId = setInterval(() => {
      if (networkMonitor.isOnline()) {
        void runBackgroundAssetPrepare(workspaceId);
      }
    }, BACKGROUND_REFRESH_INTERVAL_MS);

    return () => {
      clearInterval(intervalId);
    };
  }, [
    user,
    backendUserId,
    isWorkspaceReady,
    isOnline,
    isScopeHydrated,
    isOfflineModeEnabled,
    selectedWorkspaceId,
    lastSyncedRevision,
    runBackgroundAssetPrepare,
  ]);

  const checkConnectionNow = useCallback(async (): Promise<boolean> => {
    setIsCheckingConnection(true);
    try {
      const wasOnline = networkMonitor.isOnline();
      const reachable = await networkMonitor.checkReachability();
      const state = networkMonitor.getState();
      setIsOnline(state.isOnline);
      setIsDeviceOnline(state.isDeviceOnline);
      setIsApiReachable(state.isApiReachable);
      if (reachable && wasOnline && user && backendUserId && isWorkspaceReady) {
        void syncNow();
      }
      return reachable;
    } finally {
      setIsCheckingConnection(false);
    }
  }, [user, backendUserId, isWorkspaceReady, syncNow]);

  useEffect(() => {
    const syncState = () => {
      const state = networkMonitor.getState();
      setIsOnline(state.isOnline);
      setIsDeviceOnline(state.isDeviceOnline);
      setIsApiReachable(state.isApiReachable);
    };
    syncState();
    const unsubscribeState = networkMonitor.subscribeState?.((state) => {
      setIsOnline(state.isOnline);
      setIsDeviceOnline(state.isDeviceOnline);
      setIsApiReachable(state.isApiReachable);
    });
    const unsubscribe = networkMonitor.subscribe((online) => {
      syncState();
      if (online) {
        void preloadBundled3dAssets();
      }
      if (online && user && backendUserId && isWorkspaceReady) {
        void syncNow();
      }
    });
    return () => {
      unsubscribeState?.();
      unsubscribe();
    };
  }, [user, backendUserId, isWorkspaceReady, syncNow]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active' && networkMonitor.isOnline() && user && backendUserId) {
        void syncNow();
      }
    });
    return () => sub.remove();
  }, [user, backendUserId, syncNow]);

  const dismissConflictNotice = useCallback(
    async (projectId: string) => {
      setConflictNotices((prev) => prev.filter((c) => c.projectId !== projectId));
      const project = await localStore.getProject(projectId);
      if (project?.conflictNotice) {
        await localStore.saveProject({
          ...project,
          conflictNotice: { ...project.conflictNotice, dismissed: true },
        });
      }
    },
    []
  );

  const prepareCurrentWorkspace = useCallback(async () => {
    await runBackgroundAssetPrepare(selectedWorkspaceId ?? null);
  }, [runBackgroundAssetPrepare, selectedWorkspaceId]);

  const cancelPrepareWorkspace = useCallback(() => {
    prepareAbortRef.current?.abort();
  }, []);

  const clearCurrentWorkspaceAssets = useCallback(async () => {
    const scopeKey = scopeKeyForWorkspace(selectedWorkspaceId);
    await assetStore.clearWorkspaceAssets(scopeKey);
    const meta = await localStore.getSyncMeta(scopeKey);
    await localStore.saveSyncMeta({
      scopeKey,
      workspaceId: selectedWorkspaceId ?? null,
      offlineEnabled: false,
      lastCatalogSyncUtc: meta?.lastCatalogSyncUtc ?? null,
      lastPreparedAtUtc: null,
      preparedAssetCount: 0,
      preparedBytes: 0,
    });
    await refreshOfflineStatus();
  }, [selectedWorkspaceId, refreshOfflineStatus]);

  const setOfflineModeEnabled = useCallback(
    async (enabled: boolean) => {
      const workspaceId = selectedWorkspaceId ?? null;
      const scopeKey = scopeKeyForWorkspace(workspaceId);
      setIsOfflineModeEnabled(enabled);

      if (enabled) {
        const existing = await localStore.getSyncMeta(scopeKey);
        await localStore.saveSyncMeta({
          scopeKey,
          workspaceId,
          offlineEnabled: true,
          lastCatalogSyncUtc: existing?.lastCatalogSyncUtc ?? null,
          lastPreparedAtUtc: existing?.lastPreparedAtUtc ?? null,
          preparedAssetCount: existing?.preparedAssetCount ?? 0,
          preparedBytes: existing?.preparedBytes ?? 0,
        });
        await refreshOfflineStatus();
        if (networkMonitor.isOnline()) {
          void runBackgroundAssetPrepare(workspaceId);
        }
      } else {
        prepareAbortRef.current?.abort();
        prepareAbortRef.current = null;
        preparingScopeRef.current = null;
        setIsPreparingWorkspace(false);
        setPrepareProgress(null);

        const outbox = await localStore.listOutbox().catch(() => []);
        const protectedKeys = new Set<string>();
        for (const op of outbox) {
          if (op.opType === 'CREATE_PROJECT_VERSION' && op.payload.localThumbnailCacheKey) {
            protectedKeys.add(op.payload.localThumbnailCacheKey);
          }
        }

        await assetStore.clearWorkspaceAssets(scopeKey, protectedKeys);

        const existing = await localStore.getSyncMeta(scopeKey);
        await localStore.saveSyncMeta({
          scopeKey,
          workspaceId,
          offlineEnabled: false,
          lastCatalogSyncUtc: existing?.lastCatalogSyncUtc ?? null,
          lastPreparedAtUtc: null,
          preparedAssetCount: 0,
          preparedBytes: 0,
        });
        await refreshOfflineStatus();
      }
    },
    [selectedWorkspaceId, refreshOfflineStatus, runBackgroundAssetPrepare]
  );

  return (
    <OfflineContext.Provider
      value={{
        isOnline,
        isDeviceOnline,
        isApiReachable,
        isCheckingConnection,
        checkConnectionNow,
        isOfflineModeEnabled,
        setOfflineModeEnabled,
        pendingSyncCount,
        failedSyncCount,
        isSyncing,
        lastSyncError,
        conflictNotices,
        dismissConflictNotice,
        syncNow,
        workspaceMeta,
        workspaceStats,
        prepareProgress,
        isPreparingWorkspace,
        prepareCurrentWorkspace,
        cancelPrepareWorkspace,
        clearCurrentWorkspaceAssets,
        refreshOfflineStatus,
        lastSyncedRevision,
        lastRemappedProject,
      }}
    >
      {children}
    </OfflineContext.Provider>
  );
}

export function useOffline() {
  return useContext(OfflineContext);
}

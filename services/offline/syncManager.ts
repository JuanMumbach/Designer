import {
  createProject,
  createProjectVersion,
  Project,
  ProjectVersion,
  renameProject,
} from '../api';
import { uploadBytesToFirebase } from '../firebaseSetup';
import { assetStore, localStore, networkMonitor } from './index';
import {
  AssetStore,
  LocalProjectRecord,
  LocalStore,
  NetworkMonitor,
  OutboxOperation,
  ProjectConflictNotice,
} from './types';

export interface SyncApiClient {
  createProject: (body: {
    name: string;
    workspaceId?: string;
    creatorId: string;
    clientId?: string;
  }) => Promise<Project>;
  createProjectVersion: (
    projectId: string,
    body: {
      content: string;
      creatorId: string;
      description?: string;
      thumbnailURL?: string;
      clientId?: string;
      baseVersion?: number;
    }
  ) => Promise<ProjectVersion>;
  renameProject: (body: { id: string; name: string }) => Promise<void>;
}

export interface SyncBlobUploader {
  uploadSceneJson: (sceneJson: string, filename: string) => Promise<string>;
  uploadThumbnail: (bytes: Uint8Array, filename: string) => Promise<string>;
}

export interface SyncManagerDeps {
  localStore: LocalStore;
  assetStore: AssetStore;
  networkMonitor: NetworkMonitor;
  ensureFreshAuth: () => Promise<string | null>;
  apiClient: SyncApiClient;
  blobUploader: SyncBlobUploader;
  now?: () => number;
}

export interface SyncRunResult {
  processed: number;
  succeeded: number;
  failed: number;
  deferred: number;
  conflicts: ProjectConflictNotice[];
}

export interface SyncManagerEvents {
  onProjectIdRemapped?: (localId: string, serverProject: LocalProjectRecord) => void;
  onConflictResolved?: (notice: ProjectConflictNotice) => void;
  onProjectSynced?: (project: LocalProjectRecord) => void;
  onQueueChanged?: () => void;
}

function base64ToUint8ArraySimple(base64: string): Uint8Array {
  const clean = base64.replace(/^data:[^;]+;base64,/, '');
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function classifyError(err: unknown): { kind: 'auth' | 'transient' | 'permanent'; message: string } {
  const message = err instanceof Error ? err.message : String(err);
  const statusMatch = message.match(/\b(4\d\d|5\d\d)\b/);
  const status = statusMatch ? Number(statusMatch[1]) : undefined;
  if (status === 401) return { kind: 'auth', message };
  if (status === 400 || status === 403 || status === 404 || status === 422) {
    return { kind: 'permanent', message };
  }
  return { kind: 'transient', message };
}

export function createSyncManager(deps: SyncManagerDeps, events: SyncManagerEvents = {}) {
  let activePromise: Promise<SyncRunResult> | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let listenerSet: SyncManagerEvents = events;
  const nowFn = deps.now ?? (() => Date.now());

  const scheduleRetry = (delayMs: number) => {
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (deps.networkMonitor.isOnline()) {
        void runSync();
      }
    }, delayMs);
  };

  const executeOperation = async (
    op: OutboxOperation,
    conflicts: ProjectConflictNotice[]
  ): Promise<void> => {
    const effectiveProjectId = await deps.localStore.resolveMappedProjectId(op.entityId);

    if (op.opType === 'CREATE_PROJECT') {
      const serverProject = await deps.apiClient.createProject({
        name: op.payload.name,
        workspaceId: op.payload.workspaceId ?? undefined,
        creatorId: op.payload.creatorId,
        clientId: op.clientId,
      });

      const currentLocal = await deps.localStore.getProject(effectiveProjectId);
      const mergedRecord: LocalProjectRecord = {
        ...serverProject,
        clientId: serverProject.clientId ?? op.clientId,
        syncStatus: currentLocal ? 'pending' : 'synced',
        isLocalOnly: false,
        latestThumbnailUri: currentLocal?.latestThumbnailUri ?? null,
        conflictNotice: currentLocal?.conflictNotice ?? null,
      };

      if (serverProject.id !== effectiveProjectId) {
        await deps.localStore.remapProjectId(effectiveProjectId, serverProject.id, mergedRecord);
        listenerSet.onProjectIdRemapped?.(effectiveProjectId, mergedRecord);
      } else {
        await deps.localStore.saveProject(mergedRecord);
      }
      await deps.localStore.removeOutbox(op.id);
      const remaining = (await deps.localStore.listOutbox()).filter(
        (item) => item.entityId === serverProject.id
      );
      if (remaining.length === 0) {
        const syncedProject = { ...mergedRecord, syncStatus: 'synced' as const };
        await deps.localStore.saveProject(syncedProject);
        listenerSet.onProjectSynced?.(syncedProject);
      }
      return;
    }

    if (op.opType === 'CREATE_PROJECT_VERSION') {
      let currentOp = op;
      if (!currentOp.uploadedThumbnailUrl) {
        let thumbBytes: Uint8Array | null = null;
        if (currentOp.payload.localThumbnailCacheKey) {
          thumbBytes = await deps.assetStore
            .getAssetBytes(
              `local://${currentOp.payload.localThumbnailCacheKey}`,
              currentOp.payload.localThumbnailCacheKey
            )
            .catch(() => null);
        }
        if (!thumbBytes && currentOp.payload.localThumbnailBase64) {
          thumbBytes = base64ToUint8ArraySimple(currentOp.payload.localThumbnailBase64);
        }
        if (thumbBytes && thumbBytes.byteLength > 0) {
          const thumbUrl = await deps.blobUploader.uploadThumbnail(
            thumbBytes,
            `project_${effectiveProjectId}_v${currentOp.payload.localVersion}.png`
          );
          currentOp = { ...currentOp, uploadedThumbnailUrl: thumbUrl };
          await deps.localStore.updateOutbox(currentOp);
        }
      }

      let uploadedFileUrl = currentOp.uploadedFileUrl ?? null;
      if (!uploadedFileUrl) {
        uploadedFileUrl = await deps.blobUploader.uploadSceneJson(
          currentOp.payload.sceneJson,
          currentOp.payload.filename
        );
        currentOp = { ...currentOp, uploadedFileUrl };
        await deps.localStore.updateOutbox(currentOp);
      }

      const serverVersion = await deps.apiClient.createProjectVersion(effectiveProjectId, {
        content: uploadedFileUrl,
        creatorId: currentOp.payload.creatorId,
        description: currentOp.payload.description,
        thumbnailURL: currentOp.uploadedThumbnailUrl ?? undefined,
        clientId: currentOp.clientId,
        baseVersion: currentOp.payload.baseVersion,
      });

      const localVer = await deps.localStore.getProjectVersion(
        effectiveProjectId,
        currentOp.payload.localVersion
      );
      const updatedVersion = {
        key: `${effectiveProjectId}:${serverVersion.version}`,
        projectId: effectiveProjectId,
        version: serverVersion.version,
        fileURL: serverVersion.fileURL,
        thumbnailURL: serverVersion.thumbnailURL ?? currentOp.uploadedThumbnailUrl ?? null,
        localThumbnailUri: localVer?.localThumbnailUri ?? null,
        localThumbnailBase64: localVer?.localThumbnailBase64 ?? null,
        sceneJson: currentOp.payload.sceneJson,
        creatorId: serverVersion.creatorId,
        clientId: currentOp.clientId,
        baseVersion: currentOp.payload.baseVersion,
        syncStatus: 'synced' as const,
        updatedAt: new Date(nowFn()).toISOString(),
      };
      await deps.localStore.saveProjectVersion(updatedVersion);

      const allOutbox = await deps.localStore.listOutbox();
      if (serverVersion.version !== currentOp.payload.localVersion) {
        let runningExpectedBase = serverVersion.version;
        for (const queued of allOutbox) {
          if (
            queued.id !== currentOp.id &&
            queued.entityId === effectiveProjectId &&
            queued.opType === 'CREATE_PROJECT_VERSION'
          ) {
            const shifted = {
              ...queued,
              payload: {
                ...queued.payload,
                baseVersion: runningExpectedBase,
              },
            };
            runningExpectedBase += 1;
            await deps.localStore.updateOutbox(shifted);
          }
        }
      }

      await deps.localStore.removeOutbox(currentOp.id);

      const remainingForProject = (await deps.localStore.listOutbox()).filter(
        (item) => item.entityId === effectiveProjectId
      );
      const existingProject = await deps.localStore.getProject(effectiveProjectId);
      let conflictNotice: ProjectConflictNotice | null = existingProject?.conflictNotice ?? null;

      if (serverVersion.conflictResolvedAsNewVersion) {
        conflictNotice = {
          projectId: effectiveProjectId,
          projectName: existingProject?.name ?? 'Proyecto',
          version: serverVersion.version,
          previousServerVersion: Math.max(1, serverVersion.version - 1),
          detectedAt: new Date(nowFn()).toISOString(),
          dismissed: false,
        };
        conflicts.push(conflictNotice);
        listenerSet.onConflictResolved?.(conflictNotice);
      }

      if (existingProject) {
        const nextProject: LocalProjectRecord = {
          ...existingProject,
          lastVersion: Math.max(existingProject.lastVersion, serverVersion.version),
          lastUpdate: new Date(nowFn()).toISOString(),
          syncStatus: remainingForProject.length === 0 ? 'synced' : 'pending',
          isLocalOnly: false,
          latestThumbnailUri:
            updatedVersion.thumbnailURL ?? existingProject.latestThumbnailUri ?? null,
          lastSyncError: null,
          conflictNotice,
        };
        await deps.localStore.saveProject(nextProject);
        if (remainingForProject.length === 0) {
          listenerSet.onProjectSynced?.(nextProject);
        }
      }
      return;
    }

    if (op.opType === 'RENAME_PROJECT') {
      await deps.apiClient.renameProject({
        id: effectiveProjectId,
        name: op.payload.name,
      });
      await deps.localStore.removeOutbox(op.id);
      const remaining = (await deps.localStore.listOutbox()).filter(
        (item) => item.entityId === effectiveProjectId
      );
      const existingProject = await deps.localStore.getProject(effectiveProjectId);
      if (existingProject) {
        const nextProject: LocalProjectRecord = {
          ...existingProject,
          name: op.payload.name,
          lastUpdate: new Date(nowFn()).toISOString(),
          syncStatus: remaining.length === 0 ? 'synced' : 'pending',
          lastSyncError: null,
        };
        await deps.localStore.saveProject(nextProject);
        if (remaining.length === 0) {
          listenerSet.onProjectSynced?.(nextProject);
        }
      }
    }
  };

  const runSync = async (options?: { includeFailed?: boolean }): Promise<SyncRunResult> => {
    if (activePromise) return activePromise;

    activePromise = (async (): Promise<SyncRunResult> => {
      const result: SyncRunResult = {
        processed: 0,
        succeeded: 0,
        failed: 0,
        deferred: 0,
        conflicts: [],
      };

      if (!deps.networkMonitor.isOnline()) {
        return result;
      }

      const initialOps = await deps.localStore.listOutbox();
      if (initialOps.length === 0) {
        return result;
      }

      const token = await deps.ensureFreshAuth();
      if (!token) {
        scheduleRetry(5000);
        result.deferred = initialOps.length;
        return result;
      }

      const blockedEntityIds = new Set<string>();
      const ops = await deps.localStore.listOutbox();
      let earliestNextRetry: number | null = null;

      for (const initialOp of ops) {
        if (!deps.networkMonitor.isOnline()) {
          result.deferred += 1;
          continue;
        }
        const latestOps = await deps.localStore.listOutbox();
        const op = latestOps.find((item) => item.id === initialOp.id);
        if (!op) continue;
        const mappedEntityId = await deps.localStore.resolveMappedProjectId(op.entityId);
        if (blockedEntityIds.has(mappedEntityId)) {
          result.deferred += 1;
          continue;
        }
        if (op.status === 'failed' && !options?.includeFailed) {
          blockedEntityIds.add(mappedEntityId);
          result.failed += 1;
          continue;
        }
        if (op.nextRetryAt > nowFn() && !options?.includeFailed) {
          blockedEntityIds.add(mappedEntityId);
          result.deferred += 1;
          earliestNextRetry =
            earliestNextRetry === null ? op.nextRetryAt : Math.min(earliestNextRetry, op.nextRetryAt);
          continue;
        }

        result.processed += 1;
        await deps.localStore.updateOutbox({ ...op, status: 'syncing' });

        try {
          await executeOperation(op, result.conflicts);
          result.succeeded += 1;
          listenerSet.onQueueChanged?.();
        } catch (err) {
          const classified = classifyError(err);
          if (classified.kind === 'auth' && deps.networkMonitor.isOnline()) {
            const refreshed = await deps.ensureFreshAuth();
            if (refreshed) {
              try {
                await executeOperation(op, result.conflicts);
                result.succeeded += 1;
                listenerSet.onQueueChanged?.();
                continue;
              } catch {}
            }
          }

          blockedEntityIds.add(mappedEntityId);
          const persistedOp =
            (await deps.localStore.listOutbox()).find((item) => item.id === op.id) ?? op;
          if (classified.kind === 'permanent') {
            await deps.localStore.updateOutbox({
              ...persistedOp,
              status: 'failed',
              attempts: persistedOp.attempts + 1,
              lastError: classified.message,
            });
            const project = await deps.localStore.getProject(mappedEntityId);
            if (project) {
              await deps.localStore.saveProject({
                ...project,
                syncStatus: 'error',
                lastSyncError: classified.message,
              });
            }
            result.failed += 1;
            listenerSet.onQueueChanged?.();
          } else if (!deps.networkMonitor.isOnline()) {
            await deps.localStore.updateOutbox({
              ...persistedOp,
              status: 'pending',
              nextRetryAt: 0,
              lastError: classified.message,
            });
            result.deferred += 1;
            listenerSet.onQueueChanged?.();
          } else {
            const attempts = persistedOp.attempts + 1;
            const delay = Math.min(60000, 1000 * Math.pow(2, attempts));
            const nextRetryAt = nowFn() + delay;
            await deps.localStore.updateOutbox({
              ...persistedOp,
              status: 'pending',
              attempts,
              nextRetryAt,
              lastError: classified.message,
            });
            earliestNextRetry =
              earliestNextRetry === null ? nextRetryAt : Math.min(earliestNextRetry, nextRetryAt);
            result.deferred += 1;
            listenerSet.onQueueChanged?.();
          }
        }
      }

      if (earliestNextRetry !== null && deps.networkMonitor.isOnline()) {
        scheduleRetry(Math.max(250, earliestNextRetry - nowFn()));
      }

      return result;
    })();

    try {
      return await activePromise;
    } finally {
      activePromise = null;
    }
  };

  return {
    setEvents(nextEvents: SyncManagerEvents) {
      listenerSet = nextEvents;
    },
    triggerSync: (options?: { includeFailed?: boolean }) => runSync(options),
    dispose() {
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
    },
  };
}

let sharedEnsureFreshAuth: () => Promise<string | null> = async () => null;

export function registerSyncAuthHandler(handler: () => Promise<string | null>): void {
  sharedEnsureFreshAuth = handler;
}

export const defaultSyncManager = createSyncManager({
  localStore,
  assetStore,
  networkMonitor,
  ensureFreshAuth: () => sharedEnsureFreshAuth(),
  apiClient: {
    createProject,
    createProjectVersion,
    renameProject,
  },
  blobUploader: {
    async uploadSceneJson(sceneJson: string, filename: string): Promise<string> {
      const encoder = new TextEncoder();
      const bytes = encoder.encode(sceneJson);
      return uploadBytesToFirebase(bytes, 'application/json', 'projects', filename);
    },
    async uploadThumbnail(bytes: Uint8Array, filename: string): Promise<string> {
      return uploadBytesToFirebase(bytes, 'image/png', 'thumbnails/projects', filename);
    },
  },
});

import {
  fetchAllProjects,
  fetchProject,
  fetchProjectVersion,
  Project,
} from '../api';
import { ProjectStateDTO } from '../projectStorage';
import { assetStore, localStore, networkMonitor } from './index';
import { defaultSyncManager } from './syncManager';
import {
  AssetStore,
  LocalProjectRecord,
  LocalProjectVersionRecord,
  LocalStore,
  NetworkMonitor,
  scopeKeyForWorkspace,
} from './types';

function createUuid(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export interface ProjectOfflineRepoDeps {
  localStore: LocalStore;
  assetStore: AssetStore;
  networkMonitor: NetworkMonitor;
  triggerSync: () => void;
  nowIso?: () => string;
}

const defaultRepoDeps: ProjectOfflineRepoDeps = {
  localStore,
  assetStore,
  networkMonitor,
  triggerSync: () => {
    void defaultSyncManager.triggerSync();
  },
};

export function createProjectOfflineRepo(deps: ProjectOfflineRepoDeps = defaultRepoDeps) {
  const nowIso = deps.nowIso ?? (() => new Date().toISOString());

  return {
    async listProjectsForWorkspace(
      workspaceId: string | null
    ): Promise<{ projects: LocalProjectRecord[]; thumbnails: Record<string, string> }> {
      const cachedProjects = await deps.localStore.getProjects(workspaceId);
      const pendingOps = await deps.localStore.listOutbox();
      const pendingEntityIds = new Set(pendingOps.map((o) => o.entityId));

      let mergedProjects = cachedProjects;

      if (deps.networkMonitor.isOnline()) {
        try {
          const remoteProjects = await fetchAllProjects();
          const scopedRemote = remoteProjects.filter(
            (p) => (p.workspaceId ?? null) === (workspaceId ?? null)
          );
          const remoteMap = new Map<string, Project>();
          for (const p of scopedRemote) {
            remoteMap.set(p.id, p);
            const existing = await deps.localStore.getProject(p.id);
            const hasPending = pendingEntityIds.has(p.id);
            if (!existing) {
              await deps.localStore.saveProject({
                ...p,
                syncStatus: 'synced',
                isLocalOnly: false,
              });
            } else if (!hasPending) {
              await deps.localStore.saveProject({
                ...p,
                syncStatus: 'synced',
                isLocalOnly: false,
                latestThumbnailUri: existing.latestThumbnailUri ?? null,
                conflictNotice: existing.conflictNotice ?? null,
              });
            }
          }
          mergedProjects = await deps.localStore.getProjects(workspaceId);
        } catch {}
      }

      const scopeKey = scopeKeyForWorkspace(workspaceId);
      const syncMeta = await deps.localStore.getSyncMeta(scopeKey);
      const offlineModeEnabled = syncMeta
        ? syncMeta.offlineEnabled !== undefined
          ? syncMeta.offlineEnabled
          : !!syncMeta.lastPreparedAtUtc
        : false;
      const persistThumbScope = offlineModeEnabled ? scopeKey : undefined;

      const resolveThumbnailUri = async (candidate: string): Promise<string> => {
        if (!offlineModeEnabled && deps.networkMonitor.isDeviceOnline()) {
          const isRemote = candidate.startsWith('http://') || candidate.startsWith('https://');
          if (isRemote) {
            const alreadyCached = await deps.assetStore.hasAsset(candidate);
            if (!alreadyCached) {
              return candidate;
            }
          }
        }
        try {
          return await deps.assetStore.resolveAssetUri(candidate, undefined, persistThumbScope);
        } catch {
          return candidate;
        }
      };

      const thumbnails: Record<string, string> = {};
      await Promise.all(
        mergedProjects.map(async (project) => {
          if (project.latestThumbnailUri) {
            thumbnails[project.id] = await resolveThumbnailUri(project.latestThumbnailUri);
            return;
          }
          if (project.lastVersion <= 0) return;
          const cachedVer = await deps.localStore.getProjectVersion(project.id, project.lastVersion);
          const candidate = cachedVer?.localThumbnailUri ?? cachedVer?.thumbnailURL;
          if (candidate) {
            thumbnails[project.id] = await resolveThumbnailUri(candidate);
            return;
          }
          if (deps.networkMonitor.isOnline()) {
            try {
              const remoteVer = await fetchProjectVersion(project.id, project.lastVersion);
              await deps.localStore.saveProjectVersion({
                key: `${project.id}:${remoteVer.version}`,
                projectId: project.id,
                version: remoteVer.version,
                fileURL: remoteVer.fileURL,
                thumbnailURL: remoteVer.thumbnailURL ?? null,
                creatorId: remoteVer.creatorId,
                clientId: remoteVer.clientId ?? null,
                baseVersion: remoteVer.baseVersion ?? null,
                syncStatus: 'synced',
                updatedAt: project.lastUpdate,
              });
              if (remoteVer.thumbnailURL) {
                await deps.localStore.saveProject({
                  ...project,
                  latestThumbnailUri: remoteVer.thumbnailURL,
                });
                thumbnails[project.id] = await resolveThumbnailUri(remoteVer.thumbnailURL);
              }
            } catch {}
          }
        })
      );

      return { projects: mergedProjects, thumbnails };
    },

    async loadProjectOfflineFirst(projectId: string): Promise<{
      project: LocalProjectRecord;
      projectState: ProjectStateDTO | null;
    }> {
      const effectiveId = await deps.localStore.resolveMappedProjectId(projectId);
      let project = await deps.localStore.getProject(effectiveId);

      if (deps.networkMonitor.isOnline() && !project?.isLocalOnly) {
        try {
          const remoteProject = await fetchProject(effectiveId);
          const pendingOps = (await deps.localStore.listOutbox()).filter(
            (op) => op.entityId === effectiveId
          );
          if (!project || pendingOps.length === 0) {
            project = {
              ...remoteProject,
              syncStatus: 'synced',
              isLocalOnly: false,
              latestThumbnailUri: project?.latestThumbnailUri ?? null,
              conflictNotice: project?.conflictNotice ?? null,
            };
            await deps.localStore.saveProject(project);
          }
        } catch {}
      }

      if (!project) {
        throw new Error('No se encontró el proyecto localmente ni en la nube.');
      }

      if (!project.lastVersion) {
        return { project, projectState: null };
      }

      const cachedVersion = await deps.localStore.getProjectVersion(
        project.id,
        project.lastVersion
      );
      if (cachedVersion?.sceneJson) {
        return {
          project,
          projectState: JSON.parse(cachedVersion.sceneJson) as ProjectStateDTO,
        };
      }

      if (cachedVersion?.fileURL && deps.networkMonitor.isDeviceOnline()) {
        try {
          const response = await fetch(cachedVersion.fileURL);
          if (response.ok) {
            const sceneJson = await response.text();
            const projectState = JSON.parse(sceneJson) as ProjectStateDTO;
            await deps.localStore.saveProjectVersion({
              ...cachedVersion,
              sceneJson,
            });
            return { project, projectState };
          }
        } catch {}
      }

      if (!deps.networkMonitor.isOnline()) {
        throw new Error(
          deps.networkMonitor.isDeviceOnline()
            ? 'El servidor no está disponible y esta versión del proyecto no está descargada localmente.'
            : 'Esta versión del proyecto no está descargada para uso sin conexión.'
        );
      }

      let remoteVer;
      try {
        remoteVer = await fetchProjectVersion(project.id, project.lastVersion);
      } catch (err) {
        if (!deps.networkMonitor.isOnline()) {
          throw new Error(
            'El servidor no está disponible y esta versión del proyecto no está descargada localmente.'
          );
        }
        throw err;
      }
      const response = await fetch(remoteVer.fileURL);
      if (!response.ok) {
        throw new Error(`Failed to download project: ${response.status}`);
      }
      const sceneJson = await response.text();
      const projectState = JSON.parse(sceneJson) as ProjectStateDTO;

      await deps.localStore.saveProjectVersion({
        key: `${project.id}:${remoteVer.version}`,
        projectId: project.id,
        version: remoteVer.version,
        fileURL: remoteVer.fileURL,
        thumbnailURL: remoteVer.thumbnailURL ?? null,
        sceneJson,
        creatorId: remoteVer.creatorId,
        clientId: remoteVer.clientId ?? null,
        baseVersion: remoteVer.baseVersion ?? null,
        syncStatus: 'synced',
        updatedAt: project.lastUpdate,
      });

      if (remoteVer.thumbnailURL && !project.latestThumbnailUri) {
        project = { ...project, latestThumbnailUri: remoteVer.thumbnailURL };
        await deps.localStore.saveProject(project);
      }

      return { project, projectState };
    },

    async saveNewProjectOfflineFirst(input: {
      projectState: ProjectStateDTO;
      name: string;
      workspaceId: string | null;
      creatorId: string;
      description?: string;
      capturedThumbnail?: { base64: string; bytes: Uint8Array } | null;
    }): Promise<LocalProjectRecord> {
      const localProjectId = createUuid();
      const versionClientId = createUuid();
      const now = nowIso();
      const scopeKey = scopeKeyForWorkspace(input.workspaceId);
      const sceneJson = JSON.stringify(input.projectState, null, 2);
      const safeName = input.name.trim().replace(/[^a-zA-Z0-9-_]/g, '_');
      const filename = `${safeName || 'project'}.json`;

      let localThumbnailUri: string | null = null;
      let localThumbnailCacheKey: string | null = null;
      if (input.capturedThumbnail?.bytes?.byteLength) {
        localThumbnailCacheKey = `local_proj_thumb_${localProjectId}_v1`;
        localThumbnailUri = await deps.assetStore.putLocalAsset(
          localThumbnailCacheKey,
          input.capturedThumbnail.bytes,
          'image/png',
          scopeKey
        );
      }

      const localProject: LocalProjectRecord = {
        id: localProjectId,
        name: input.name,
        createdAt: now,
        lastUpdate: now,
        lastVersion: 1,
        workspaceId: input.workspaceId,
        creatorId: input.creatorId,
        clientId: localProjectId,
        syncStatus: 'pending',
        isLocalOnly: true,
        latestThumbnailUri: localThumbnailUri,
      };

      const localVersion: LocalProjectVersionRecord = {
        key: `${localProjectId}:1`,
        projectId: localProjectId,
        version: 1,
        fileURL: '',
        thumbnailURL: null,
        localThumbnailUri,
        localThumbnailBase64: input.capturedThumbnail?.base64 ?? null,
        sceneJson,
        creatorId: input.creatorId,
        clientId: versionClientId,
        baseVersion: 0,
        syncStatus: 'pending',
        updatedAt: now,
      };

      await deps.localStore.saveProject(localProject);
      await deps.localStore.saveProjectVersion(localVersion);

      await deps.localStore.enqueueOutbox({
        id: createUuid(),
        opType: 'CREATE_PROJECT',
        workspaceScopeKey: scopeKey,
        entityId: localProjectId,
        clientId: localProjectId,
        payload: {
          name: input.name,
          workspaceId: input.workspaceId,
          creatorId: input.creatorId,
        },
        status: 'pending',
        attempts: 0,
        nextRetryAt: 0,
        createdAt: now,
      });

      await deps.localStore.enqueueOutbox({
        id: createUuid(),
        opType: 'CREATE_PROJECT_VERSION',
        workspaceScopeKey: scopeKey,
        entityId: localProjectId,
        clientId: versionClientId,
        payload: {
          creatorId: input.creatorId,
          localVersion: 1,
          baseVersion: 0,
          description: input.description,
          sceneJson,
          localThumbnailCacheKey,
          localThumbnailBase64: input.capturedThumbnail?.base64 ?? null,
          filename,
        },
        status: 'pending',
        attempts: 0,
        nextRetryAt: 0,
        createdAt: now,
      });

      if (deps.networkMonitor.isOnline()) {
        deps.triggerSync();
      }

      return localProject;
    },

    async saveProjectVersionOfflineFirst(input: {
      projectId: string;
      projectState: ProjectStateDTO;
      creatorId: string;
      description?: string;
      capturedThumbnail?: { base64: string; bytes: Uint8Array } | null;
    }): Promise<LocalProjectRecord> {
      const effectiveId = await deps.localStore.resolveMappedProjectId(input.projectId);
      const existing = await deps.localStore.getProject(effectiveId);
      if (!existing) {
        throw new Error(`Project ${effectiveId} not found locally.`);
      }

      const previousVersion = existing.lastVersion ?? 0;
      const nextVersion = previousVersion + 1;
      const versionClientId = createUuid();
      const now = nowIso();
      const scopeKey = scopeKeyForWorkspace(existing.workspaceId);
      const sceneJson = JSON.stringify(input.projectState, null, 2);
      const safeName = existing.name.trim().replace(/[^a-zA-Z0-9-_]/g, '_');
      const filename = `${safeName || 'project'}.json`;

      let localThumbnailUri: string | null = existing.latestThumbnailUri ?? null;
      let localThumbnailCacheKey: string | null = null;
      if (input.capturedThumbnail?.bytes?.byteLength) {
        localThumbnailCacheKey = `local_proj_thumb_${effectiveId}_v${nextVersion}`;
        localThumbnailUri = await deps.assetStore.putLocalAsset(
          localThumbnailCacheKey,
          input.capturedThumbnail.bytes,
          'image/png',
          scopeKey
        );
      }

      const nextVersionRecord: LocalProjectVersionRecord = {
        key: `${effectiveId}:${nextVersion}`,
        projectId: effectiveId,
        version: nextVersion,
        fileURL: '',
        thumbnailURL: null,
        localThumbnailUri,
        localThumbnailBase64: input.capturedThumbnail?.base64 ?? null,
        sceneJson,
        creatorId: input.creatorId,
        clientId: versionClientId,
        baseVersion: previousVersion,
        syncStatus: 'pending',
        updatedAt: now,
      };

      const nextProject: LocalProjectRecord = {
        ...existing,
        lastVersion: nextVersion,
        lastUpdate: now,
        syncStatus: 'pending',
        latestThumbnailUri: localThumbnailUri,
        lastSyncError: null,
      };

      await deps.localStore.saveProjectVersion(nextVersionRecord);
      await deps.localStore.saveProject(nextProject);

      await deps.localStore.enqueueOutbox({
        id: createUuid(),
        opType: 'CREATE_PROJECT_VERSION',
        workspaceScopeKey: scopeKey,
        entityId: effectiveId,
        clientId: versionClientId,
        payload: {
          creatorId: input.creatorId,
          localVersion: nextVersion,
          baseVersion: previousVersion,
          description: input.description,
          sceneJson,
          localThumbnailCacheKey,
          localThumbnailBase64: input.capturedThumbnail?.base64 ?? null,
          filename,
        },
        status: 'pending',
        attempts: 0,
        nextRetryAt: 0,
        createdAt: now,
      });

      if (deps.networkMonitor.isOnline()) {
        deps.triggerSync();
      }

      return nextProject;
    },

    async renameProjectOfflineFirst(projectId: string, newName: string): Promise<LocalProjectRecord> {
      const effectiveId = await deps.localStore.resolveMappedProjectId(projectId);
      const existing = await deps.localStore.getProject(effectiveId);
      const now = nowIso();
      const updated: LocalProjectRecord = existing
        ? {
            ...existing,
            name: newName,
            lastUpdate: now,
            syncStatus: 'pending',
          }
        : {
            id: effectiveId,
            name: newName,
            createdAt: now,
            lastUpdate: now,
            lastVersion: 0,
            workspaceId: null,
            creatorId: '',
            syncStatus: 'pending',
          };
      await deps.localStore.saveProject(updated);

      const outbox = await deps.localStore.listOutbox();
      const pendingCreate = outbox.find(
        (op) => op.entityId === effectiveId && op.opType === 'CREATE_PROJECT' && op.status === 'pending'
      );
      if (pendingCreate && pendingCreate.opType === 'CREATE_PROJECT') {
        await deps.localStore.updateOutbox({
          ...pendingCreate,
          payload: { ...pendingCreate.payload, name: newName },
        });
      } else {
        await deps.localStore.enqueueOutbox({
          id: createUuid(),
          opType: 'RENAME_PROJECT',
          workspaceScopeKey: scopeKeyForWorkspace(updated.workspaceId),
          entityId: effectiveId,
          clientId: createUuid(),
          payload: { name: newName },
          status: 'pending',
          attempts: 0,
          nextRetryAt: 0,
          createdAt: now,
        });
      }

      if (deps.networkMonitor.isOnline()) {
        deps.triggerSync();
      }

      return updated;
    },
  };
}

export const projectOfflineRepo = createProjectOfflineRepo();

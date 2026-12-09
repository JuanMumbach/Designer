import { ObjectTemplate } from '../../components/DesignScreen/3dView/DesignObjects';
import {
  fetchAllMaterialTypes,
  fetchAllProjects,
  fetchAllWorkspaces,
  fetchCatalogSync,
  fetchMaterialVersion,
  fetchModelMaterialTypes,
  fetchObjectVersion,
  fetchProjectVersion,
  MaterialCategory,
  MaterialData,
  MaterialMeta,
  MaterialType,
  ObjectCategory,
  ObjectMaterialType,
  ObjectModel,
  ObjectVersion,
  Workspace,
} from '../api';
import { parseObjectProperties } from '../useFurnitureModels';
import { getModelUnitScale, resolveModelUnit } from '../modelUnits';
import { resolveGeometryType } from '../parametricModel';
import { applyCatalogDeltaToSnapshot } from './inMemoryStore';
import { assetStore, localStore, networkMonitor } from './index';
import {
  AssetPrefetchItem,
  AssetPrefetchProgress,
  AssetPrefetchSummary,
  AssetStore,
  CatalogSnapshot,
  CatalogSyncResponseDto,
  LocalStore,
  NetworkMonitor,
  resolveWorkspaceOfflineEnabled,
  scopeKeyForWorkspace,
  WorkspaceSyncMeta,
} from './types';

export interface CatalogSyncDeps {
  localStore: LocalStore;
  assetStore: AssetStore;
  networkMonitor: NetworkMonitor;
  fetchCatalogSync: (
    workspaceId?: string | null,
    since?: string | null
  ) => Promise<CatalogSyncResponseDto>;
}

const defaultDeps: CatalogSyncDeps = {
  localStore,
  assetStore,
  networkMonitor,
  fetchCatalogSync,
};

export function mergeCatalogDelta(
  current: CatalogSnapshot,
  workspaceId: string | null,
  creatorId: string,
  delta: CatalogSyncResponseDto
): CatalogSnapshot {
  return applyCatalogDeltaToSnapshot(current, workspaceId, creatorId, delta);
}

const inFlightCatalogSyncs = new Map<string, Promise<CatalogSnapshot>>();

export async function syncWorkspaceCatalog(
  workspaceId: string | null,
  creatorId: string,
  deps: CatalogSyncDeps = defaultDeps
): Promise<CatalogSnapshot> {
  const scopeKey = scopeKeyForWorkspace(workspaceId);
  const existing = inFlightCatalogSyncs.get(scopeKey);
  if (existing) return existing;

  const task = (async () => {
    if (!deps.networkMonitor.isOnline()) {
      return deps.localStore.getCatalogSnapshot(workspaceId, creatorId);
    }

    const meta = await deps.localStore.getSyncMeta(scopeKey);
    const delta = await deps.fetchCatalogSync(workspaceId, meta?.lastCatalogSyncUtc ?? null);
    await deps.localStore.applyCatalogDelta(workspaceId, creatorId, delta);

    const nextMeta: WorkspaceSyncMeta = {
      scopeKey,
      workspaceId,
      offlineEnabled: resolveWorkspaceOfflineEnabled(meta),
      lastCatalogSyncUtc: delta.serverTimestampUtc,
      lastPreparedAtUtc: meta?.lastPreparedAtUtc ?? null,
      preparedAssetCount: meta?.preparedAssetCount ?? 0,
      preparedBytes: meta?.preparedBytes ?? 0,
    };
    await deps.localStore.saveSyncMeta(nextMeta);
    return deps.localStore.getCatalogSnapshot(workspaceId, creatorId);
  })();

  inFlightCatalogSyncs.set(scopeKey, task);
  try {
    return await task;
  } finally {
    inFlightCatalogSyncs.delete(scopeKey);
  }
}

export async function getCatalogSnapshotOfflineFirst(
  workspaceId: string | null,
  creatorId: string,
  options?: { forceRefresh?: boolean },
  deps: CatalogSyncDeps = defaultDeps
): Promise<CatalogSnapshot> {
  const cached = await deps.localStore.getCatalogSnapshot(workspaceId, creatorId);
  const meta = await deps.localStore.getSyncMeta(scopeKeyForWorkspace(workspaceId));

  if (!deps.networkMonitor.isOnline()) {
    return cached;
  }

  if (options?.forceRefresh || !meta?.lastCatalogSyncUtc) {
    try {
      return await syncWorkspaceCatalog(workspaceId, creatorId, deps);
    } catch {
      return cached;
    }
  }

  void syncWorkspaceCatalog(workspaceId, creatorId, deps).catch(() => {});
  return cached;
}

export function buildObjectTemplatesFromSnapshot(snapshot: CatalogSnapshot): ObjectTemplate[] {
  const versionMap = new Map<string, ObjectVersion>();
  for (const v of snapshot.objectVersions) {
    versionMap.set(`${v.objectId}:${v.version}`, v);
  }

  const templates: ObjectTemplate[] = [];
  for (const model of snapshot.objectModels) {
    const version =
      versionMap.get(`${model.id}:${model.lastVersion}`) ??
      snapshot.objectVersions
        .filter((v) => v.objectId === model.id)
        .sort((a, b) => b.version - a.version)[0];
    if (!version) continue;

    const parsedProps = parseObjectProperties(version.objectProperties);
    const resolvedGeometryType = resolveGeometryType(parsedProps, version.fileURL);
    const mergedProps = parsedProps?.geometryType
      ? parsedProps
      : resolvedGeometryType === 'parametric'
        ? { ...(parsedProps ?? {}), geometryType: 'parametric' as const }
        : parsedProps;
    const modelUnit =
      resolvedGeometryType === 'glb'
        ? (typeof resolveModelUnit === 'function' ? resolveModelUnit(mergedProps) : 'cm')
        : undefined;
    const modelUnitScale =
      resolvedGeometryType === 'glb'
        ? (typeof getModelUnitScale === 'function' ? getModelUnitScale(modelUnit) : 0.01)
        : undefined;

    templates.push({
      id: model.id,
      version: version.version,
      name: model.name,
      modelUrl: version.fileURL,
      thumbnailUrl: version.thumbnailURL || undefined,
      width: version.sizeX,
      height: version.sizeY,
      depth: version.sizeZ,
      categoryId: model.categoryId || undefined,
      variants: version.variants,
      objectProperties: mergedProps,
      ...(modelUnit ? { modelUnit } : {}),
      ...(modelUnitScale !== undefined ? { modelUnitScale } : {}),
    });
  }
  return templates;
}

export async function getWorkspaceCatalogObjectsOfflineFirst(
  workspaceId: string | null,
  creatorId: string,
  options?: { forceRefresh?: boolean }
): Promise<{ objects: ObjectModel[]; categories: ObjectCategory[]; templates: ObjectTemplate[] }> {
  const snapshot = await getCatalogSnapshotOfflineFirst(workspaceId, creatorId, options);
  return {
    objects: snapshot.objectModels,
    categories: snapshot.objectCategories,
    templates: buildObjectTemplatesFromSnapshot(snapshot),
  };
}

export async function getWorkspaceMaterialsOfflineFirst(
  workspaceId: string | null,
  creatorId: string,
  options?: { forceRefresh?: boolean }
): Promise<{ materials: MaterialMeta[]; categories: MaterialCategory[] }> {
  const snapshot = await getCatalogSnapshotOfflineFirst(workspaceId, creatorId, options);
  return {
    materials: snapshot.materials,
    categories: snapshot.materialCategories,
  };
}

export async function getObjectVersionOfflineFirst(
  objectId: string,
  version?: number
): Promise<ObjectVersion> {
  const cached = await localStore.getObjectVersion(objectId, version);
  if (cached) return cached;
  if (!networkMonitor.isOnline()) {
    throw new Error(`La versión del módulo ${objectId} no está disponible sin conexión.`);
  }
  const remote = await fetchObjectVersion(objectId, version);
  await localStore.saveObjectVersion({
    ...remote,
    key: `${remote.objectId}:${remote.version}`,
  });
  return remote;
}

export async function getMaterialVersionOfflineFirst(
  materialId: string,
  version: number
): Promise<MaterialData> {
  const cached = await localStore.getMaterialData(materialId, version);
  if (cached) return cached;
  if (!networkMonitor.isOnline()) {
    throw new Error(`La textura del material ${materialId} no está disponible sin conexión.`);
  }
  const remote = await fetchMaterialVersion(materialId, version);
  await localStore.saveMaterialData({
    ...remote,
    key: `${remote.materialId}:${remote.version}`,
  });
  return remote;
}

export async function getMaterialTypesOfflineFirst(): Promise<MaterialType[]> {
  const cached = await localStore.getMaterialTypes();
  if (!networkMonitor.isOnline()) return cached;
  try {
    const remote = await fetchAllMaterialTypes();
    await localStore.saveMaterialTypes(remote);
    return remote;
  } catch {
    return cached;
  }
}

export async function getModelMaterialTypesOfflineFirst(
  objectModelId: string,
  version: number
): Promise<ObjectMaterialType[]> {
  const cached = await localStore.getObjectMaterialTypes(objectModelId, version);
  if (cached.length > 0 || !networkMonitor.isOnline()) {
    return cached;
  }
  try {
    const remote = await fetchModelMaterialTypes(objectModelId, version);
    await localStore.saveObjectMaterialTypes(remote);
    return remote;
  } catch {
    return cached;
  }
}

export async function getWorkspacesOfflineFirst(): Promise<Workspace[]> {
  const cached = await localStore.getWorkspaces();
  if (!networkMonitor.isOnline()) {
    return cached;
  }
  try {
    const remote = await fetchAllWorkspaces();
    await localStore.saveWorkspaces(remote);
    return remote;
  } catch (err) {
    if (cached.length > 0) return cached;
    throw err;
  }
}

export interface PrepareWorkspaceProgress {
  phase: 'catalog' | 'projects' | 'assets';
  completed: number;
  total: number;
  bytesDownloaded: number;
  failedCount: number;
}

export interface PrepareWorkspaceResult {
  scopeKey: string;
  meta: WorkspaceSyncMeta;
  summary: AssetPrefetchSummary;
}

export async function prepareWorkspaceForOffline(
  workspaceId: string | null,
  creatorId: string,
  onProgress?: (progress: PrepareWorkspaceProgress) => void,
  signal?: AbortSignal
): Promise<PrepareWorkspaceResult> {
  if (!networkMonitor.isOnline()) {
    throw new Error('Se requiere conexión a internet para descargar el espacio sin conexión.');
  }

  const scopeKey = scopeKeyForWorkspace(workspaceId);
  onProgress?.({ phase: 'catalog', completed: 0, total: 1, bytesDownloaded: 0, failedCount: 0 });
  const snapshot = await syncWorkspaceCatalog(workspaceId, creatorId);
  if (signal?.aborted) {
    throw new Error('Preparación cancelada.');
  }

  onProgress?.({ phase: 'projects', completed: 0, total: 1, bytesDownloaded: 0, failedCount: 0 });
  const workspaces = await getWorkspacesOfflineFirst().catch(() => [] as Workspace[]);
  const activeWorkspace = workspaces.find((w) => w.id === workspaceId) ?? null;

  const assetItems: AssetPrefetchItem[] = [];
  const pushAsset = (remoteUrl?: string | null) => {
    if (!remoteUrl || remoteUrl.startsWith('data:') || remoteUrl.startsWith('blob:')) return;
    assetItems.push({ remoteUrl, workspaceScopeKey: scopeKey });
  };

  if (activeWorkspace?.logoURL) {
    pushAsset(activeWorkspace.logoURL);
  }

  for (const ov of snapshot.objectVersions) {
    pushAsset(ov.fileURL);
    pushAsset(ov.thumbnailURL);
  }
  for (const variant of snapshot.objectVariants) {
    pushAsset(variant.fileURL);
    pushAsset(variant.thumbnailURL);
  }
  for (const md of snapshot.materialDatas) {
    pushAsset(md.fileURL);
    pushAsset(md.thumbnailURL);
  }

  try {
    const allProjects = await fetchAllProjects();
    const scopedProjects = allProjects.filter(
      (p) => (p.workspaceId ?? null) === (workspaceId ?? null)
    );
    for (const p of scopedProjects) {
      const existing = await localStore.getProject(p.id);
      if (!existing || existing.syncStatus === 'synced') {
        await localStore.saveProject({
          ...p,
          syncStatus: 'synced',
          isLocalOnly: false,
          latestThumbnailUri: existing?.latestThumbnailUri ?? null,
        });
      }
      if (p.lastVersion > 0) {
        try {
          const pv = await fetchProjectVersion(p.id, p.lastVersion);
          pushAsset(pv.thumbnailURL);
          const existingVer = await localStore.getProjectVersion(p.id, pv.version);
          let sceneJson = existingVer?.sceneJson ?? null;
          if (!sceneJson && pv.fileURL) {
            const resp = await fetch(pv.fileURL, { signal });
            if (resp.ok) {
              sceneJson = await resp.text();
            }
          }
          await localStore.saveProjectVersion({
            key: `${p.id}:${pv.version}`,
            projectId: p.id,
            version: pv.version,
            fileURL: pv.fileURL,
            thumbnailURL: pv.thumbnailURL ?? null,
            localThumbnailUri: existingVer?.localThumbnailUri ?? null,
            sceneJson,
            creatorId: pv.creatorId,
            clientId: pv.clientId ?? null,
            baseVersion: pv.baseVersion ?? null,
            syncStatus: 'synced',
            updatedAt: p.lastUpdate,
          });
          if (existing && pv.thumbnailURL) {
            await localStore.saveProject({
              ...existing,
              ...p,
              syncStatus: existing.syncStatus === 'pending' ? 'pending' : 'synced',
              latestThumbnailUri: pv.thumbnailURL,
            });
          } else if (!existing && pv.thumbnailURL) {
            await localStore.saveProject({
              ...p,
              syncStatus: 'synced',
              isLocalOnly: false,
              latestThumbnailUri: pv.thumbnailURL,
            });
          }
          if (sceneJson) {
            const parsed = JSON.parse(sceneJson) as {
              instances?: { modelId?: string; version?: number }[];
            };
            for (const inst of parsed.instances ?? []) {
              if (inst.modelId && typeof inst.version === 'number') {
                const pinned = await getObjectVersionOfflineFirst(inst.modelId, inst.version).catch(
                  () => null
                );
                if (pinned) {
                  pushAsset(pinned.fileURL);
                  pushAsset(pinned.thumbnailURL);
                  for (const v of pinned.variants ?? []) {
                    pushAsset(v.fileURL);
                    pushAsset(v.thumbnailURL);
                  }
                }
              }
            }
          }
        } catch {}
      }
    }
  } catch {}

  if (signal?.aborted) {
    throw new Error('Preparación cancelada.');
  }

  const summary = await assetStore.prefetchAssets(
    assetItems,
    (p: AssetPrefetchProgress) => {
      onProgress?.({
        phase: 'assets',
        completed: p.completed,
        total: p.total,
        bytesDownloaded: p.bytesDownloaded,
        failedCount: p.failedCount,
      });
    },
    signal
  );

  const stats = await assetStore.getCacheStats(scopeKey);
  const prevMeta = await localStore.getSyncMeta(scopeKey);
  const nextMeta: WorkspaceSyncMeta = {
    scopeKey,
    workspaceId,
    offlineEnabled: resolveWorkspaceOfflineEnabled(prevMeta),
    lastCatalogSyncUtc: prevMeta?.lastCatalogSyncUtc ?? new Date().toISOString(),
    lastPreparedAtUtc: new Date().toISOString(),
    preparedAssetCount: stats.assetCount,
    preparedBytes: stats.totalBytes,
  };
  await localStore.saveSyncMeta(nextMeta);

  return { scopeKey, meta: nextMeta, summary };
}

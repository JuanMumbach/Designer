import type {
  MaterialCategory,
  MaterialType,
  ObjectCategory,
  ObjectMaterialType,
  ObjectModel,
  MaterialMeta,
  Workspace,
} from '../api';
import type { ObjectVariant } from '../variants';
import {
  AssetCacheStats,
  AssetIndexEntry,
  AssetPrefetchItem,
  AssetPrefetchProgress,
  AssetPrefetchSummary,
  AssetStore,
  CachedSessionRecord,
  CatalogSnapshot,
  CatalogSyncResponseDto,
  LocalProjectRecord,
  LocalProjectVersionRecord,
  LocalStore,
  normalizeUrlCacheKey,
  OutboxOperation,
  scopeKeyForWorkspace,
  StoredMaterialData,
  StoredObjectMaterialType,
  StoredObjectVersion,
  WorkspaceSyncMeta,
} from './types';

export function applyCatalogDeltaToSnapshot(
  current: CatalogSnapshot,
  workspaceId: string | null,
  creatorId: string,
  delta: CatalogSyncResponseDto
): CatalogSnapshot {
  const objectModelsMap = new Map<string, ObjectModel>(
    delta.isFullSnapshot ? [] : current.objectModels.map((item) => [item.id, item])
  );
  const objectVersionsMap = new Map<string, StoredObjectVersion>(
    delta.isFullSnapshot ? [] : current.objectVersions.map((item) => [item.key, item])
  );
  const objectVariantsMap = new Map<string, ObjectVariant>(
    delta.isFullSnapshot ? [] : current.objectVariants.map((item) => [item.id, item])
  );
  const objectMaterialTypesMap = new Map<string, StoredObjectMaterialType>(
    delta.isFullSnapshot ? [] : current.objectMaterialTypes.map((item) => [item.key, item])
  );
  const objectCategoriesMap = new Map<string, ObjectCategory>(
    delta.isFullSnapshot ? [] : current.objectCategories.map((item) => [item.id, item])
  );
  const materialsMap = new Map<string, MaterialMeta>(
    delta.isFullSnapshot ? [] : current.materials.map((item) => [item.id, item])
  );
  const materialDatasMap = new Map<string, StoredMaterialData>(
    delta.isFullSnapshot ? [] : current.materialDatas.map((item) => [item.key, item])
  );
  const materialTypesMap = new Map<string, MaterialType>(
    delta.isFullSnapshot ? [] : current.materialTypes.map((item) => [item.id, item])
  );
  const materialCategoriesMap = new Map<string, MaterialCategory>(
    delta.isFullSnapshot ? [] : current.materialCategories.map((item) => [item.id, item])
  );

  for (const id of delta.deletedObjectIds) {
    objectModelsMap.delete(id);
    for (const [k, v] of objectVersionsMap) {
      if (v.objectId === id) objectVersionsMap.delete(k);
    }
    for (const [k, v] of objectVariantsMap) {
      if (v.objectId === id) objectVariantsMap.delete(k);
    }
    for (const [k, v] of objectMaterialTypesMap) {
      if (v.objectModelId === id) objectMaterialTypesMap.delete(k);
    }
  }
  for (const key of delta.deletedObjectVersions) {
    objectVersionsMap.delete(`${key.objectId}:${key.version}`);
  }
  for (const id of delta.deletedObjectVariantIds) {
    objectVariantsMap.delete(id);
  }
  for (const key of delta.deletedObjectMaterialTypes) {
    objectMaterialTypesMap.delete(`${key.objectModelId}:${key.version}:${key.slot}`);
  }
  for (const id of delta.deletedObjectCategoryIds) {
    objectCategoriesMap.delete(id);
  }
  for (const id of delta.deletedMaterialIds) {
    materialsMap.delete(id);
    for (const [k, v] of materialDatasMap) {
      if (v.materialId === id) materialDatasMap.delete(k);
    }
  }
  for (const key of delta.deletedMaterialDatas) {
    materialDatasMap.delete(`${key.materialId}:${key.version}`);
  }
  for (const id of delta.deletedMaterialTypeIds) {
    materialTypesMap.delete(id);
  }
  for (const id of delta.deletedMaterialCategoryIds) {
    materialCategoriesMap.delete(id);
  }

  for (const model of delta.objectModels) {
    objectModelsMap.set(model.id, model);
  }
  for (const version of delta.objectVersions) {
    const key = `${version.objectId}:${version.version}`;
    objectVersionsMap.set(key, { ...version, key });
  }
  for (const variant of delta.objectVariants) {
    objectVariantsMap.set(variant.id, variant);
  }
  for (const slot of delta.objectMaterialTypes) {
    const key = `${slot.objectModelId}:${slot.version}:${slot.slot}`;
    objectMaterialTypesMap.set(key, { ...slot, key });
  }
  for (const cat of delta.objectCategories) {
    objectCategoriesMap.set(cat.id, cat);
  }
  for (const mat of delta.materials) {
    materialsMap.set(mat.id, mat);
  }
  for (const data of delta.materialDatas) {
    const key = `${data.materialId}:${data.version}`;
    materialDatasMap.set(key, { ...data, key });
  }
  for (const type of delta.materialTypes) {
    materialTypesMap.set(type.id, type);
  }
  for (const cat of delta.materialCategories) {
    materialCategoriesMap.set(cat.id, cat);
  }

  const shortcutObjects = new Set<string>(delta.shortcutObjectIds);
  const shortcutMaterials = new Set<string>(delta.shortcutMaterialIds);

  for (const removedObjId of delta.removedShortcutObjectIds) {
    shortcutObjects.delete(removedObjId);
    const model = objectModelsMap.get(removedObjId);
    if (model && model.workspaceId !== workspaceId) {
      objectModelsMap.delete(removedObjId);
    }
  }
  for (const removedMatId of delta.removedShortcutMaterialIds) {
    shortcutMaterials.delete(removedMatId);
    const mat = materialsMap.get(removedMatId);
    if (mat && mat.workspaceId !== workspaceId) {
      materialsMap.delete(removedMatId);
    }
  }

  const filteredObjectModels = [...objectModelsMap.values()].filter((m) =>
    workspaceId
      ? m.workspaceId === workspaceId || shortcutObjects.has(m.id)
      : m.workspaceId == null && m.creatorId === creatorId
  );
  const validObjectIds = new Set(filteredObjectModels.map((m) => m.id));

  const filteredMaterials = [...materialsMap.values()].filter((m) =>
    workspaceId
      ? m.workspaceId === workspaceId || shortcutMaterials.has(m.id)
      : m.workspaceId == null && m.creatorId === creatorId
  );
  const validMaterialIds = new Set(filteredMaterials.map((m) => m.id));

  const variantsByVersion = new Map<string, ObjectVariant[]>();
  const filteredVariants = [...objectVariantsMap.values()].filter((v) =>
    validObjectIds.has(v.objectId)
  );
  for (const variant of filteredVariants) {
    const vk = `${variant.objectId}:${variant.version}`;
    const list = variantsByVersion.get(vk) ?? [];
    list.push(variant);
    variantsByVersion.set(vk, list);
  }

  const filteredVersions = [...objectVersionsMap.values()]
    .filter((v) => validObjectIds.has(v.objectId))
    .map((v) => ({
      ...v,
      variants: variantsByVersion.get(v.key) ?? v.variants ?? [],
    }));

  return {
    objectModels: filteredObjectModels,
    objectVersions: filteredVersions,
    objectVariants: filteredVariants,
    objectMaterialTypes: [...objectMaterialTypesMap.values()].filter((s) =>
      validObjectIds.has(s.objectModelId)
    ),
    objectCategories: [...objectCategoriesMap.values()],
    materials: filteredMaterials,
    materialDatas: [...materialDatasMap.values()].filter((d) =>
      validMaterialIds.has(d.materialId)
    ),
    materialTypes: [...materialTypesMap.values()],
    materialCategories: [...materialCategoriesMap.values()],
    shortcutObjectIds: [...shortcutObjects],
    shortcutMaterialIds: [...shortcutMaterials],
  };
}

export class InMemoryLocalStore implements LocalStore {
  private session: CachedSessionRecord | null = null;
  private workspaces: Workspace[] = [];
  private syncMeta = new Map<string, WorkspaceSyncMeta>();
  private catalogByScope = new Map<string, CatalogSnapshot>();
  private globalObjectVersions = new Map<string, StoredObjectVersion>();
  private globalMaterialDatas = new Map<string, StoredMaterialData>();
  private globalMaterialTypes = new Map<string, MaterialType>();
  private globalObjectMaterialTypes = new Map<string, StoredObjectMaterialType>();
  private projects = new Map<string, LocalProjectRecord>();
  private projectVersions = new Map<string, LocalProjectVersionRecord>();
  private idMappings = new Map<string, string>();
  private outbox: OutboxOperation[] = [];
  private nextSeq = 1;
  private assetIndex = new Map<string, AssetIndexEntry>();

  async getSession(): Promise<CachedSessionRecord | null> {
    return this.session;
  }

  async saveSession(session: CachedSessionRecord): Promise<void> {
    this.session = { ...session };
  }

  async clearSession(): Promise<void> {
    this.session = null;
  }

  async getWorkspaces(): Promise<Workspace[]> {
    return [...this.workspaces];
  }

  async saveWorkspaces(workspaces: Workspace[]): Promise<void> {
    this.workspaces = [...workspaces];
  }

  async getSyncMeta(scopeKey: string): Promise<WorkspaceSyncMeta | null> {
    return this.syncMeta.get(scopeKey) ?? null;
  }

  async saveSyncMeta(meta: WorkspaceSyncMeta): Promise<void> {
    this.syncMeta.set(meta.scopeKey, { ...meta });
  }

  private emptyCatalog(): CatalogSnapshot {
    return {
      objectModels: [],
      objectVersions: [],
      objectVariants: [],
      objectMaterialTypes: [],
      objectCategories: [],
      materials: [],
      materialDatas: [],
      materialTypes: [],
      materialCategories: [],
      shortcutObjectIds: [],
      shortcutMaterialIds: [],
    };
  }

  async getCatalogSnapshot(workspaceId: string | null): Promise<CatalogSnapshot> {
    return this.catalogByScope.get(scopeKeyForWorkspace(workspaceId)) ?? this.emptyCatalog();
  }

  async applyCatalogDelta(
    workspaceId: string | null,
    creatorId: string,
    delta: CatalogSyncResponseDto
  ): Promise<void> {
    const scopeKey = scopeKeyForWorkspace(workspaceId);
    const current = this.catalogByScope.get(scopeKey) ?? this.emptyCatalog();
    const next = applyCatalogDeltaToSnapshot(current, workspaceId, creatorId, delta);
    this.catalogByScope.set(scopeKey, next);

    for (const v of next.objectVersions) {
      this.globalObjectVersions.set(v.key, v);
    }
    for (const md of next.materialDatas) {
      this.globalMaterialDatas.set(md.key, md);
    }
    for (const mt of next.materialTypes) {
      this.globalMaterialTypes.set(mt.id, mt);
    }
    for (const omt of next.objectMaterialTypes) {
      this.globalObjectMaterialTypes.set(omt.key, omt);
    }
  }

  async getObjectVersion(objectId: string, version?: number): Promise<StoredObjectVersion | null> {
    if (version !== undefined) {
      return this.globalObjectVersions.get(`${objectId}:${version}`) ?? null;
    }
    const matches = [...this.globalObjectVersions.values()]
      .filter((v) => v.objectId === objectId)
      .sort((a, b) => b.version - a.version);
    return matches[0] ?? null;
  }

  async saveObjectVersion(version: StoredObjectVersion): Promise<void> {
    this.globalObjectVersions.set(version.key, version);
  }

  async getMaterialData(materialId: string, version: number): Promise<StoredMaterialData | null> {
    return this.globalMaterialDatas.get(`${materialId}:${version}`) ?? null;
  }

  async saveMaterialData(data: StoredMaterialData): Promise<void> {
    this.globalMaterialDatas.set(data.key, data);
  }

  async getMaterialTypes(): Promise<MaterialType[]> {
    return [...this.globalMaterialTypes.values()];
  }

  async saveMaterialTypes(types: MaterialType[]): Promise<void> {
    for (const t of types) {
      this.globalMaterialTypes.set(t.id, t);
    }
  }

  async getObjectMaterialTypes(
    objectModelId: string,
    version: number
  ): Promise<ObjectMaterialType[]> {
    return [...this.globalObjectMaterialTypes.values()]
      .filter((r) => r.objectModelId === objectModelId && r.version === version)
      .sort((a, b) => a.slot - b.slot);
  }

  async saveObjectMaterialTypes(rows: ObjectMaterialType[]): Promise<void> {
    for (const r of rows) {
      const key = `${r.objectModelId}:${r.version}:${r.slot}`;
      this.globalObjectMaterialTypes.set(key, { ...r, key });
    }
  }

  async getProjects(workspaceId?: string | null): Promise<LocalProjectRecord[]> {
    const all = [...this.projects.values()];
    if (workspaceId === undefined) return all;
    return all.filter((p) => (p.workspaceId ?? null) === (workspaceId ?? null));
  }

  async getAllProjects(): Promise<LocalProjectRecord[]> {
    return [...this.projects.values()];
  }

  async getProject(projectId: string): Promise<LocalProjectRecord | null> {
    const resolved = await this.resolveMappedProjectId(projectId);
    return this.projects.get(resolved) ?? this.projects.get(projectId) ?? null;
  }

  async saveProject(project: LocalProjectRecord): Promise<void> {
    this.projects.set(project.id, { ...project });
  }

  async saveProjects(projects: LocalProjectRecord[]): Promise<void> {
    for (const project of projects) {
      this.projects.set(project.id, { ...project });
    }
  }

  async getProjectVersions(projectId: string): Promise<LocalProjectVersionRecord[]> {
    const resolved = await this.resolveMappedProjectId(projectId);
    return [...this.projectVersions.values()]
      .filter((v) => v.projectId === resolved || v.projectId === projectId)
      .sort((a, b) => a.version - b.version);
  }

  async getProjectVersion(
    projectId: string,
    version: number
  ): Promise<LocalProjectVersionRecord | null> {
    const resolved = await this.resolveMappedProjectId(projectId);
    return (
      this.projectVersions.get(`${resolved}:${version}`) ??
      this.projectVersions.get(`${projectId}:${version}`) ??
      null
    );
  }

  async saveProjectVersion(version: LocalProjectVersionRecord): Promise<void> {
    this.projectVersions.set(version.key, { ...version });
  }

  async resolveMappedProjectId(id: string): Promise<string> {
    let current = id;
    const seen = new Set<string>();
    while (this.idMappings.has(current) && !seen.has(current)) {
      seen.add(current);
      current = this.idMappings.get(current)!;
    }
    return current;
  }

  async remapProjectId(
    localId: string,
    serverId: string,
    serverProject: LocalProjectRecord
  ): Promise<void> {
    this.idMappings.set(localId, serverId);
    this.projects.delete(localId);
    this.projects.set(serverId, { ...serverProject, id: serverId, isLocalOnly: false });

    const versionsToMove = [...this.projectVersions.values()].filter(
      (v) => v.projectId === localId
    );
    for (const v of versionsToMove) {
      this.projectVersions.delete(v.key);
      const nextKey = `${serverId}:${v.version}`;
      this.projectVersions.set(nextKey, { ...v, key: nextKey, projectId: serverId });
    }

    this.outbox = this.outbox.map((op) =>
      op.entityId === localId ? { ...op, entityId: serverId } : op
    );
  }

  async enqueueOutbox(op: OutboxOperation): Promise<OutboxOperation> {
    const stored: OutboxOperation = { ...op, seq: op.seq ?? this.nextSeq++ };
    this.outbox.push(stored);
    return stored;
  }

  async listOutbox(): Promise<OutboxOperation[]> {
    return [...this.outbox].sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
  }

  async updateOutbox(op: OutboxOperation): Promise<void> {
    this.outbox = this.outbox.map((item) => (item.id === op.id ? { ...op } : item));
  }

  async removeOutbox(id: string): Promise<void> {
    this.outbox = this.outbox.filter((item) => item.id !== id);
  }

  async countPendingOutbox(): Promise<number> {
    return this.outbox.length;
  }

  async getAssetIndexEntry(cacheKey: string): Promise<AssetIndexEntry | null> {
    return this.assetIndex.get(cacheKey) ?? null;
  }

  async listAssetIndex(workspaceScopeKey?: string): Promise<AssetIndexEntry[]> {
    const all = [...this.assetIndex.values()];
    if (!workspaceScopeKey) return all;
    return all.filter((entry) => entry.workspaceScopes.includes(workspaceScopeKey));
  }

  async saveAssetIndexEntry(entry: AssetIndexEntry): Promise<void> {
    this.assetIndex.set(entry.cacheKey, { ...entry });
  }

  async removeAssetIndexEntry(cacheKey: string): Promise<void> {
    this.assetIndex.delete(cacheKey);
  }
}

export class InMemoryAssetStore implements AssetStore {
  private blobs = new Map<string, { bytes: Uint8Array; mimeType: string; remoteUrl: string }>();
  private index = new Map<string, AssetIndexEntry>();

  async resolveAssetUri(remoteUrl: string, cacheKey?: string): Promise<string> {
    if (!remoteUrl) return '';
    const key = normalizeUrlCacheKey(remoteUrl, cacheKey);
    if (this.blobs.has(key)) {
      return `memory://${key}`;
    }
    return remoteUrl;
  }

  async getAssetBytes(urlOrUri: string, cacheKey?: string): Promise<Uint8Array> {
    const key = urlOrUri.startsWith('memory://')
      ? urlOrUri.slice('memory://'.length)
      : normalizeUrlCacheKey(urlOrUri, cacheKey);
    const found = this.blobs.get(key);
    if (found) return found.bytes;
    throw new Error(`Asset not found in memory cache: ${urlOrUri}`);
  }

  async putLocalAsset(
    cacheKey: string,
    bytes: Uint8Array,
    mimeType: string,
    workspaceScopeKey?: string
  ): Promise<string> {
    this.blobs.set(cacheKey, { bytes, mimeType, remoteUrl: `memory://${cacheKey}` });
    const existing = this.index.get(cacheKey);
    const scopes = new Set(existing?.workspaceScopes ?? []);
    if (workspaceScopeKey) scopes.add(workspaceScopeKey);
    this.index.set(cacheKey, {
      cacheKey,
      remoteUrl: `memory://${cacheKey}`,
      localPath: `memory://${cacheKey}`,
      mimeType,
      sizeBytes: bytes.byteLength,
      workspaceScopes: [...scopes],
      updatedAt: new Date().toISOString(),
    });
    return `memory://${cacheKey}`;
  }

  async hasAsset(remoteUrl: string, cacheKey?: string): Promise<boolean> {
    const key = normalizeUrlCacheKey(remoteUrl, cacheKey);
    return this.blobs.has(key);
  }

  async prefetchAssets(
    items: AssetPrefetchItem[],
    onProgress?: (progress: AssetPrefetchProgress) => void
  ): Promise<AssetPrefetchSummary> {
    const summary: AssetPrefetchSummary = {
      total: items.length,
      downloaded: 0,
      alreadyCached: 0,
      failed: 0,
      totalBytes: 0,
    };
    onProgress?.({ completed: items.length, total: items.length, bytesDownloaded: 0, failedCount: 0 });
    return summary;
  }

  async getCacheStats(workspaceScopeKey?: string): Promise<AssetCacheStats> {
    const entries = [...this.index.values()].filter(
      (e) => !workspaceScopeKey || e.workspaceScopes.includes(workspaceScopeKey)
    );
    return {
      assetCount: entries.length,
      totalBytes: entries.reduce((sum, item) => sum + item.sizeBytes, 0),
    };
  }

  async clearWorkspaceAssets(
    workspaceScopeKey: string,
    preserveCacheKeys?: ReadonlySet<string>
  ): Promise<void> {
    for (const [key, entry] of this.index) {
      if (preserveCacheKeys?.has(key)) {
        continue;
      }
      const nextScopes = entry.workspaceScopes.filter((s) => s !== workspaceScopeKey);
      if (nextScopes.length === 0) {
        this.index.delete(key);
        this.blobs.delete(key);
      } else {
        this.index.set(key, { ...entry, workspaceScopes: nextScopes });
      }
    }
  }
}

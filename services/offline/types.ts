import type {
  AccessPermissions,
  BackendUser,
  MaterialCategory,
  MaterialData,
  MaterialMeta,
  MaterialType,
  ObjectCategory,
  ObjectMaterialType,
  ObjectModel,
  ObjectVersion,
  Project,
  Workspace,
} from '../api';
import type { ModelBudgetEntry } from '../budget';
import type { MaterialPart } from '../materialParts';
import type { BudgetEntriesDelta, MaterialPartsDelta, ObjectVariant } from '../variants';

export type SyncStatus = 'synced' | 'pending' | 'error';

export interface CachedSessionRecord {
  firebaseUid: string;
  email: string;
  displayName: string | null;
  backendUserId: string;
  userProfile: BackendUser;
  selectedWorkspaceId: string | null;
  permissionsByScope: Record<string, AccessPermissions>;
  updatedAt: string;
}

export interface WorkspaceSyncMeta {
  scopeKey: string;
  workspaceId: string | null;
  offlineEnabled?: boolean;
  lastCatalogSyncUtc: string | null;
  lastPreparedAtUtc: string | null;
  preparedAssetCount: number;
  preparedBytes: number;
}

export interface SyncCategoryDto {
  id: string;
  categoryName: string;
  parentCategoryId: string | null;
  updatedAtUtc?: string;
}

export interface SyncObjectModelDto extends ObjectModel {
  updatedAtUtc?: string;
}

export interface SyncObjectVersionDto {
  objectId: string;
  version: number;
  fileURL: string;
  thumbnailURL?: string | null;
  sizeX: number;
  sizeY: number;
  sizeZ: number;
  objectProperties: string;
  creatorId: string;
  budgetEntries: ModelBudgetEntry[];
  materialParts: MaterialPart[];
  updatedAtUtc?: string;
}

export interface SyncObjectVariantDto extends ObjectVariant {
  updatedAtUtc?: string;
}

export interface SyncMaterialMetaDto extends MaterialMeta {
  updatedAtUtc?: string;
}

export interface SyncMaterialDataDto extends MaterialData {
  updatedAtUtc?: string;
}

export interface CatalogSyncResponseDto {
  serverTimestampUtc: string;
  workspaceId: string | null;
  isFullSnapshot: boolean;
  objectModels: SyncObjectModelDto[];
  objectVersions: SyncObjectVersionDto[];
  objectVariants: SyncObjectVariantDto[];
  objectMaterialTypes: ObjectMaterialType[];
  objectCategories: SyncCategoryDto[];
  materials: SyncMaterialMetaDto[];
  materialDatas: SyncMaterialDataDto[];
  materialTypes: MaterialType[];
  materialCategories: SyncCategoryDto[];
  shortcutObjectIds: string[];
  shortcutMaterialIds: string[];
  deletedObjectIds: string[];
  deletedObjectVersions: { objectId: string; version: number }[];
  deletedObjectVariantIds: string[];
  deletedObjectMaterialTypes: { objectModelId: string; version: number; slot: number }[];
  deletedObjectCategoryIds: string[];
  deletedMaterialIds: string[];
  deletedMaterialDatas: { materialId: string; version: number }[];
  deletedMaterialTypeIds: string[];
  deletedMaterialCategoryIds: string[];
  removedShortcutObjectIds: string[];
  removedShortcutMaterialIds: string[];
}

export interface StoredObjectVersion extends ObjectVersion {
  key: string;
  variants?: ObjectVariant[];
}

export interface StoredMaterialData extends MaterialData {
  key: string;
}

export interface StoredObjectMaterialType extends ObjectMaterialType {
  key: string;
}

export interface CatalogSnapshot {
  objectModels: ObjectModel[];
  objectVersions: StoredObjectVersion[];
  objectVariants: ObjectVariant[];
  objectMaterialTypes: StoredObjectMaterialType[];
  objectCategories: ObjectCategory[];
  materials: MaterialMeta[];
  materialDatas: StoredMaterialData[];
  materialTypes: MaterialType[];
  materialCategories: MaterialCategory[];
  shortcutObjectIds: string[];
  shortcutMaterialIds: string[];
}

export interface ProjectConflictNotice {
  projectId: string;
  projectName: string;
  version: number;
  previousServerVersion: number;
  detectedAt: string;
  dismissed?: boolean;
}

export interface LocalProjectRecord extends Project {
  clientId?: string | null;
  syncStatus: SyncStatus;
  isLocalOnly?: boolean;
  latestThumbnailUri?: string | null;
  lastSyncError?: string | null;
  conflictNotice?: ProjectConflictNotice | null;
}

export interface LocalProjectVersionRecord {
  key: string;
  projectId: string;
  version: number;
  fileURL: string;
  thumbnailURL?: string | null;
  localThumbnailUri?: string | null;
  localThumbnailBase64?: string | null;
  sceneJson?: string | null;
  creatorId: string;
  clientId?: string | null;
  baseVersion?: number | null;
  syncStatus: SyncStatus;
  updatedAt: string;
}

export type OutboxOpType =
  | 'CREATE_PROJECT'
  | 'CREATE_PROJECT_VERSION'
  | 'RENAME_PROJECT';

export interface CreateProjectOutboxPayload {
  name: string;
  workspaceId: string | null;
  creatorId: string;
}

export interface CreateProjectVersionOutboxPayload {
  creatorId: string;
  localVersion: number;
  baseVersion: number;
  description?: string;
  sceneJson: string;
  localThumbnailCacheKey?: string | null;
  localThumbnailBase64?: string | null;
  filename: string;
}

export interface RenameProjectOutboxPayload {
  name: string;
}

export type OutboxOperation =
  | {
      seq?: number;
      id: string;
      opType: 'CREATE_PROJECT';
      workspaceScopeKey: string;
      entityId: string;
      clientId: string;
      payload: CreateProjectOutboxPayload;
      uploadedFileUrl?: string | null;
      uploadedThumbnailUrl?: string | null;
      status: 'pending' | 'syncing' | 'failed';
      attempts: number;
      nextRetryAt: number;
      lastError?: string | null;
      createdAt: string;
    }
  | {
      seq?: number;
      id: string;
      opType: 'CREATE_PROJECT_VERSION';
      workspaceScopeKey: string;
      entityId: string;
      clientId: string;
      payload: CreateProjectVersionOutboxPayload;
      uploadedFileUrl?: string | null;
      uploadedThumbnailUrl?: string | null;
      status: 'pending' | 'syncing' | 'failed';
      attempts: number;
      nextRetryAt: number;
      lastError?: string | null;
      createdAt: string;
    }
  | {
      seq?: number;
      id: string;
      opType: 'RENAME_PROJECT';
      workspaceScopeKey: string;
      entityId: string;
      clientId: string;
      payload: RenameProjectOutboxPayload;
      uploadedFileUrl?: string | null;
      uploadedThumbnailUrl?: string | null;
      status: 'pending' | 'syncing' | 'failed';
      attempts: number;
      nextRetryAt: number;
      lastError?: string | null;
      createdAt: string;
    };

export interface AssetIndexEntry {
  cacheKey: string;
  remoteUrl: string;
  localPath?: string | null;
  mimeType: string;
  sizeBytes: number;
  workspaceScopes: string[];
  updatedAt: string;
}

export interface AssetPrefetchItem {
  remoteUrl: string;
  cacheKey?: string;
  workspaceScopeKey?: string;
}

export interface AssetPrefetchProgress {
  completed: number;
  total: number;
  bytesDownloaded: number;
  failedCount: number;
}

export interface AssetPrefetchSummary {
  total: number;
  downloaded: number;
  alreadyCached: number;
  failed: number;
  totalBytes: number;
}

export interface AssetCacheStats {
  assetCount: number;
  totalBytes: number;
}

export interface LocalStore {
  getSession(): Promise<CachedSessionRecord | null>;
  saveSession(session: CachedSessionRecord): Promise<void>;
  clearSession(): Promise<void>;

  getWorkspaces(): Promise<Workspace[]>;
  saveWorkspaces(workspaces: Workspace[]): Promise<void>;

  getSyncMeta(scopeKey: string): Promise<WorkspaceSyncMeta | null>;
  saveSyncMeta(meta: WorkspaceSyncMeta): Promise<void>;

  getCatalogSnapshot(workspaceId: string | null, creatorId?: string): Promise<CatalogSnapshot>;
  applyCatalogDelta(
    workspaceId: string | null,
    creatorId: string,
    delta: CatalogSyncResponseDto
  ): Promise<void>;
  getObjectVersion(objectId: string, version?: number): Promise<StoredObjectVersion | null>;
  saveObjectVersion(version: StoredObjectVersion): Promise<void>;
  getMaterialData(materialId: string, version: number): Promise<StoredMaterialData | null>;
  saveMaterialData(data: StoredMaterialData): Promise<void>;
  getMaterialTypes(): Promise<MaterialType[]>;
  saveMaterialTypes(types: MaterialType[]): Promise<void>;
  getObjectMaterialTypes(objectModelId: string, version: number): Promise<ObjectMaterialType[]>;
  saveObjectMaterialTypes(rows: ObjectMaterialType[]): Promise<void>;

  getProjects(workspaceId?: string | null): Promise<LocalProjectRecord[]>;
  getAllProjects(): Promise<LocalProjectRecord[]>;
  getProject(projectId: string): Promise<LocalProjectRecord | null>;
  saveProject(project: LocalProjectRecord): Promise<void>;
  saveProjects(projects: LocalProjectRecord[]): Promise<void>;
  getProjectVersions(projectId: string): Promise<LocalProjectVersionRecord[]>;
  getProjectVersion(projectId: string, version: number): Promise<LocalProjectVersionRecord | null>;
  saveProjectVersion(version: LocalProjectVersionRecord): Promise<void>;

  resolveMappedProjectId(id: string): Promise<string>;
  remapProjectId(
    localId: string,
    serverId: string,
    serverProject: LocalProjectRecord
  ): Promise<void>;

  enqueueOutbox(op: OutboxOperation): Promise<OutboxOperation>;
  listOutbox(): Promise<OutboxOperation[]>;
  updateOutbox(op: OutboxOperation): Promise<void>;
  removeOutbox(id: string): Promise<void>;
  countPendingOutbox(): Promise<number>;

  getAssetIndexEntry(cacheKey: string): Promise<AssetIndexEntry | null>;
  listAssetIndex(workspaceScopeKey?: string): Promise<AssetIndexEntry[]>;
  saveAssetIndexEntry(entry: AssetIndexEntry): Promise<void>;
  removeAssetIndexEntry(cacheKey: string): Promise<void>;
}

export interface AssetStore {
  resolveAssetUri(remoteUrl: string, cacheKey?: string, workspaceScopeKey?: string): Promise<string>;
  getAssetBytes(urlOrUri: string, cacheKey?: string): Promise<Uint8Array>;
  putLocalAsset(
    cacheKey: string,
    bytes: Uint8Array,
    mimeType: string,
    workspaceScopeKey?: string
  ): Promise<string>;
  hasAsset(remoteUrl: string, cacheKey?: string): Promise<boolean>;
  prefetchAssets(
    items: AssetPrefetchItem[],
    onProgress?: (progress: AssetPrefetchProgress) => void,
    signal?: AbortSignal
  ): Promise<AssetPrefetchSummary>;
  getCacheStats(workspaceScopeKey?: string): Promise<AssetCacheStats>;
  clearWorkspaceAssets(
    workspaceScopeKey: string,
    preserveCacheKeys?: ReadonlySet<string>
  ): Promise<void>;
}

export interface NetworkStateSnapshot {
  isOnline: boolean;
  isDeviceOnline: boolean;
  isApiReachable: boolean;
}

export interface NetworkMonitor {
  isOnline(): boolean;
  isDeviceOnline(): boolean;
  isApiReachable(): boolean;
  getState(): NetworkStateSnapshot;
  subscribe(listener: (online: boolean) => void): () => void;
  subscribeState?(listener: (state: NetworkStateSnapshot) => void): () => void;
  checkReachability(): Promise<boolean>;
  reportApiFailure(): void;
  reportApiSuccess(): void;
}

export const DEFAULT_OFFLINE_MODE_ENABLED = true;

export function resolveWorkspaceOfflineEnabled(
  meta: WorkspaceSyncMeta | null | undefined
): boolean {
  if (meta?.offlineEnabled !== undefined) {
    return meta.offlineEnabled;
  }
  return DEFAULT_OFFLINE_MODE_ENABLED;
}

export function scopeKeyForWorkspace(workspaceId?: string | null): string {
  return workspaceId && workspaceId.trim() ? workspaceId : '__personal__';
}

export function hashAssetKey(url: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < url.length; i++) {
    const code = url.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= code + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

export function inferAssetExtension(url: string, mimeType?: string): string {
  const cleanUrl = url.split('#')[0].split('?')[0];
  const lastSlash = cleanUrl.lastIndexOf('/');
  const filename = lastSlash >= 0 ? cleanUrl.slice(lastSlash + 1) : cleanUrl;
  const dotIndex = filename.lastIndexOf('.');
  if (dotIndex > 0) {
    const ext = filename.slice(dotIndex).toLowerCase();
    if (/^\.[a-z0-9]{1,8}$/.test(ext)) {
      return ext;
    }
  }
  if (mimeType) {
    const lower = mimeType.toLowerCase();
    if (lower.includes('gltf-binary') || lower.includes('octet-stream')) return '.glb';
    if (lower.includes('png')) return '.png';
    if (lower.includes('jpeg') || lower.includes('jpg')) return '.jpg';
    if (lower.includes('webp')) return '.webp';
    if (lower.includes('json')) return '.json';
  }
  return '.bin';
}

export function normalizeUrlCacheKey(remoteUrl: string, explicitKey?: string): string {
  return explicitKey && explicitKey.trim() ? explicitKey.trim() : `url_${hashAssetKey(remoteUrl)}`;
}

export type DeltaMergeablePayload = {
  materialPartsDelta?: MaterialPartsDelta;
  budgetEntriesDelta?: BudgetEntriesDelta;
};

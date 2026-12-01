import { Dexie, type Table } from 'dexie';
import type {
  MaterialCategory,
  MaterialMeta,
  MaterialType,
  ObjectCategory,
  ObjectMaterialType,
  ObjectModel,
  Workspace,
} from '../api';
import type { ObjectVariant } from '../variants';
import { applyCatalogDeltaToSnapshot } from './inMemoryStore';
import {
  AssetIndexEntry,
  CachedSessionRecord,
  CatalogSnapshot,
  CatalogSyncResponseDto,
  LocalProjectRecord,
  LocalProjectVersionRecord,
  LocalStore,
  OutboxOperation,
  scopeKeyForWorkspace,
  StoredMaterialData,
  StoredObjectMaterialType,
  StoredObjectVersion,
  WorkspaceSyncMeta,
} from './types';

interface SessionRow {
  id: string;
  value: CachedSessionRecord;
}

interface ShortcutRow {
  key: string;
  scopeKey: string;
  kind: 'object' | 'material';
  itemId: string;
}

interface IdMappingRow {
  localId: string;
  serverId: string;
}

interface FallbackBlobRow {
  cacheKey: string;
  remoteUrl: string;
  mimeType: string;
  bytes: Uint8Array;
}

class DesignerOfflineDB extends Dexie {
  session!: Table<SessionRow, string>;
  workspaces!: Table<Workspace, string>;
  syncMeta!: Table<WorkspaceSyncMeta, string>;
  objectModels!: Table<ObjectModel, string>;
  objectVersions!: Table<StoredObjectVersion, string>;
  objectVariants!: Table<ObjectVariant, string>;
  objectMaterialTypes!: Table<StoredObjectMaterialType, string>;
  objectCategories!: Table<ObjectCategory, string>;
  materials!: Table<MaterialMeta, string>;
  materialDatas!: Table<StoredMaterialData, string>;
  materialTypes!: Table<MaterialType, string>;
  materialCategories!: Table<MaterialCategory, string>;
  workspaceShortcuts!: Table<ShortcutRow, string>;
  projects!: Table<LocalProjectRecord, string>;
  projectVersions!: Table<LocalProjectVersionRecord, string>;
  outbox!: Table<OutboxOperation, number>;
  idMappings!: Table<IdMappingRow, string>;
  assetIndex!: Table<AssetIndexEntry, string>;
  fallbackBlobs!: Table<FallbackBlobRow, string>;

  constructor() {
    super('DesignerOfflineDB');
    this.version(1).stores({
      session: 'id',
      workspaces: 'id',
      syncMeta: 'scopeKey',
      objectModels: 'id, workspaceId, creatorId, categoryId',
      objectVersions: 'key, objectId, version',
      objectVariants: 'id, objectId, version',
      objectMaterialTypes: 'key, objectModelId, version',
      objectCategories: 'id',
      materials: 'id, workspaceId, creatorId, categoryId, typeId',
      materialDatas: 'key, materialId, version',
      materialTypes: 'id',
      materialCategories: 'id',
      workspaceShortcuts: 'key, scopeKey, [scopeKey+kind], itemId',
      projects: 'id, workspaceId, creatorId, syncStatus, clientId',
      projectVersions: 'key, projectId, version, clientId',
      outbox: '++seq, id, entityId, status, nextRetryAt',
      idMappings: 'localId, serverId',
      assetIndex: 'cacheKey, remoteUrl, *workspaceScopes',
      fallbackBlobs: 'cacheKey',
    });
  }
}

export class WebDexieLocalStore implements LocalStore {
  private db: DesignerOfflineDB;

  constructor() {
    this.db = new DesignerOfflineDB();
  }

  getDb(): DesignerOfflineDB {
    return this.db;
  }

  async getSession(): Promise<CachedSessionRecord | null> {
    const row = await this.db.session.get('current');
    return row?.value ?? null;
  }

  async saveSession(session: CachedSessionRecord): Promise<void> {
    await this.db.session.put({ id: 'current', value: session });
  }

  async clearSession(): Promise<void> {
    await this.db.session.delete('current');
  }

  async getWorkspaces(): Promise<Workspace[]> {
    return this.db.workspaces.toArray();
  }

  async saveWorkspaces(workspaces: Workspace[]): Promise<void> {
    await this.db.transaction('rw', this.db.workspaces, async () => {
      await this.db.workspaces.clear();
      if (workspaces.length > 0) {
        await this.db.workspaces.bulkPut(workspaces);
      }
    });
  }

  async getSyncMeta(scopeKey: string): Promise<WorkspaceSyncMeta | null> {
    return (await this.db.syncMeta.get(scopeKey)) ?? null;
  }

  async saveSyncMeta(meta: WorkspaceSyncMeta): Promise<void> {
    await this.db.syncMeta.put(meta);
  }

  async getCatalogSnapshot(
    workspaceId: string | null,
    creatorId?: string
  ): Promise<CatalogSnapshot> {
    const scopeKey = scopeKeyForWorkspace(workspaceId);
    const shortcuts = await this.db.workspaceShortcuts
      .where('scopeKey')
      .equals(scopeKey)
      .toArray();
    const shortcutObjectIds = shortcuts
      .filter((s) => s.kind === 'object')
      .map((s) => s.itemId);
    const shortcutMaterialIds = shortcuts
      .filter((s) => s.kind === 'material')
      .map((s) => s.itemId);
    const shortcutObjSet = new Set(shortcutObjectIds);
    const shortcutMatSet = new Set(shortcutMaterialIds);

    const [allObjects, allMaterials, objectCategories, materialTypes, materialCategories] =
      await Promise.all([
        this.db.objectModels.toArray(),
        this.db.materials.toArray(),
        this.db.objectCategories.toArray(),
        this.db.materialTypes.toArray(),
        this.db.materialCategories.toArray(),
      ]);

    const objectModels = allObjects.filter((m) =>
      workspaceId
        ? m.workspaceId === workspaceId || shortcutObjSet.has(m.id)
        : m.workspaceId == null && (!creatorId || m.creatorId === creatorId)
    );
    const objectIds = objectModels.map((m) => m.id);

    const materials = allMaterials.filter((m) =>
      workspaceId
        ? m.workspaceId === workspaceId || shortcutMatSet.has(m.id)
        : m.workspaceId == null && (!creatorId || m.creatorId === creatorId)
    );
    const materialIds = materials.map((m) => m.id);

    const [versions, variants, slots, datas] = await Promise.all([
      objectIds.length > 0
        ? this.db.objectVersions.where('objectId').anyOf(objectIds).toArray()
        : Promise.resolve([]),
      objectIds.length > 0
        ? this.db.objectVariants.where('objectId').anyOf(objectIds).toArray()
        : Promise.resolve([]),
      objectIds.length > 0
        ? this.db.objectMaterialTypes.where('objectModelId').anyOf(objectIds).toArray()
        : Promise.resolve([]),
      materialIds.length > 0
        ? this.db.materialDatas.where('materialId').anyOf(materialIds).toArray()
        : Promise.resolve([]),
    ]);

    const variantsByVersion = new Map<string, ObjectVariant[]>();
    for (const v of variants) {
      const k = `${v.objectId}:${v.version}`;
      const list = variantsByVersion.get(k) ?? [];
      list.push(v);
      variantsByVersion.set(k, list);
    }

    const objectVersions = versions.map((v) => ({
      ...v,
      variants: variantsByVersion.get(v.key) ?? v.variants ?? [],
    }));

    return {
      objectModels,
      objectVersions,
      objectVariants: variants,
      objectMaterialTypes: slots,
      objectCategories,
      materials,
      materialDatas: datas,
      materialTypes,
      materialCategories,
      shortcutObjectIds,
      shortcutMaterialIds,
    };
  }

  async applyCatalogDelta(
    workspaceId: string | null,
    creatorId: string,
    delta: CatalogSyncResponseDto
  ): Promise<void> {
    const scopeKey = scopeKeyForWorkspace(workspaceId);
    await this.db.transaction(
      'rw',
      [
        this.db.objectModels,
        this.db.objectVersions,
        this.db.objectVariants,
        this.db.objectMaterialTypes,
        this.db.objectCategories,
        this.db.materials,
        this.db.materialDatas,
        this.db.materialTypes,
        this.db.materialCategories,
        this.db.workspaceShortcuts,
      ],
      async () => {
        const current = await this.getCatalogSnapshot(workspaceId, creatorId);
        const next = applyCatalogDeltaToSnapshot(current, workspaceId, creatorId, delta);

        const prevObjIds = current.objectModels.map((o) => o.id);
        const prevMatIds = current.materials.map((m) => m.id);
        const nextObjIds = new Set(next.objectModels.map((o) => o.id));
        const nextMatIds = new Set(next.materials.map((m) => m.id));

        const removedObjIds = prevObjIds.filter((id) => !nextObjIds.has(id));
        const removedMatIds = prevMatIds.filter((id) => !nextMatIds.has(id));

        for (const objId of removedObjIds) {
          const stillUsedElsewhere = await this.db.workspaceShortcuts
            .where('itemId')
            .equals(objId)
            .filter((s) => s.scopeKey !== scopeKey && s.kind === 'object')
            .count();
          if (stillUsedElsewhere === 0) {
            const obj = await this.db.objectModels.get(objId);
            if (obj && obj.workspaceId === workspaceId) {
              await this.db.objectModels.delete(objId);
              await this.db.objectVersions.where('objectId').equals(objId).delete();
              await this.db.objectVariants.where('objectId').equals(objId).delete();
              await this.db.objectMaterialTypes.where('objectModelId').equals(objId).delete();
            }
          }
        }

        for (const matId of removedMatIds) {
          const stillUsedElsewhere = await this.db.workspaceShortcuts
            .where('itemId')
            .equals(matId)
            .filter((s) => s.scopeKey !== scopeKey && s.kind === 'material')
            .count();
          if (stillUsedElsewhere === 0) {
            const mat = await this.db.materials.get(matId);
            if (mat && mat.workspaceId === workspaceId) {
              await this.db.materials.delete(matId);
              await this.db.materialDatas.where('materialId').equals(matId).delete();
            }
          }
        }

        if (delta.deletedObjectIds.length > 0) {
          await this.db.objectModels.bulkDelete(delta.deletedObjectIds);
          await this.db.objectVersions.where('objectId').anyOf(delta.deletedObjectIds).delete();
          await this.db.objectVariants.where('objectId').anyOf(delta.deletedObjectIds).delete();
          await this.db.objectMaterialTypes
            .where('objectModelId')
            .anyOf(delta.deletedObjectIds)
            .delete();
        }
        if (delta.deletedObjectVersions.length > 0) {
          await this.db.objectVersions.bulkDelete(
            delta.deletedObjectVersions.map((k) => `${k.objectId}:${k.version}`)
          );
        }
        if (delta.deletedObjectVariantIds.length > 0) {
          await this.db.objectVariants.bulkDelete(delta.deletedObjectVariantIds);
        }
        if (delta.deletedObjectMaterialTypes.length > 0) {
          await this.db.objectMaterialTypes.bulkDelete(
            delta.deletedObjectMaterialTypes.map((k) => `${k.objectModelId}:${k.version}:${k.slot}`)
          );
        }
        if (delta.deletedObjectCategoryIds.length > 0) {
          await this.db.objectCategories.bulkDelete(delta.deletedObjectCategoryIds);
        }
        if (delta.deletedMaterialIds.length > 0) {
          await this.db.materials.bulkDelete(delta.deletedMaterialIds);
          await this.db.materialDatas.where('materialId').anyOf(delta.deletedMaterialIds).delete();
        }
        if (delta.deletedMaterialDatas.length > 0) {
          await this.db.materialDatas.bulkDelete(
            delta.deletedMaterialDatas.map((k) => `${k.materialId}:${k.version}`)
          );
        }
        if (delta.deletedMaterialTypeIds.length > 0) {
          await this.db.materialTypes.bulkDelete(delta.deletedMaterialTypeIds);
        }
        if (delta.deletedMaterialCategoryIds.length > 0) {
          await this.db.materialCategories.bulkDelete(delta.deletedMaterialCategoryIds);
        }

        if (delta.isFullSnapshot) {
          await this.db.objectCategories.clear();
          await this.db.materialTypes.clear();
          await this.db.materialCategories.clear();
        }

        if (next.objectModels.length > 0) await this.db.objectModels.bulkPut(next.objectModels);
        if (next.objectVersions.length > 0) {
          await this.db.objectVersions.bulkPut(next.objectVersions);
        }
        if (next.objectVariants.length > 0) {
          await this.db.objectVariants.bulkPut(next.objectVariants);
        }
        if (next.objectMaterialTypes.length > 0) {
          await this.db.objectMaterialTypes.bulkPut(next.objectMaterialTypes);
        }
        if (next.objectCategories.length > 0) {
          await this.db.objectCategories.bulkPut(next.objectCategories);
        }
        if (next.materials.length > 0) await this.db.materials.bulkPut(next.materials);
        if (next.materialDatas.length > 0) await this.db.materialDatas.bulkPut(next.materialDatas);
        if (next.materialTypes.length > 0) await this.db.materialTypes.bulkPut(next.materialTypes);
        if (next.materialCategories.length > 0) {
          await this.db.materialCategories.bulkPut(next.materialCategories);
        }

        await this.db.workspaceShortcuts.where('scopeKey').equals(scopeKey).delete();
        const shortcutRows: ShortcutRow[] = [
          ...next.shortcutObjectIds.map((itemId) => ({
            key: `${scopeKey}:object:${itemId}`,
            scopeKey,
            kind: 'object' as const,
            itemId,
          })),
          ...next.shortcutMaterialIds.map((itemId) => ({
            key: `${scopeKey}:material:${itemId}`,
            scopeKey,
            kind: 'material' as const,
            itemId,
          })),
        ];
        if (shortcutRows.length > 0) {
          await this.db.workspaceShortcuts.bulkPut(shortcutRows);
        }
      }
    );
  }

  async getObjectVersion(objectId: string, version?: number): Promise<StoredObjectVersion | null> {
    if (version !== undefined) {
      const found = await this.db.objectVersions.get(`${objectId}:${version}`);
      if (!found) return null;
      const variants = await this.db.objectVariants
        .where('objectId')
        .equals(objectId)
        .filter((v) => v.version === version)
        .toArray();
      return { ...found, variants };
    }
    const versions = await this.db.objectVersions.where('objectId').equals(objectId).toArray();
    if (versions.length === 0) return null;
    versions.sort((a, b) => b.version - a.version);
    const latest = versions[0];
    const variants = await this.db.objectVariants
      .where('objectId')
      .equals(objectId)
      .filter((v) => v.version === latest.version)
      .toArray();
    return { ...latest, variants };
  }

  async saveObjectVersion(version: StoredObjectVersion): Promise<void> {
    await this.db.transaction(
      'rw',
      [this.db.objectVersions, this.db.objectVariants],
      async () => {
        await this.db.objectVersions.put(version);
        if (version.variants && version.variants.length > 0) {
          await this.db.objectVariants.bulkPut(version.variants);
        }
      }
    );
  }

  async getMaterialData(materialId: string, version: number): Promise<StoredMaterialData | null> {
    return (await this.db.materialDatas.get(`${materialId}:${version}`)) ?? null;
  }

  async saveMaterialData(data: StoredMaterialData): Promise<void> {
    await this.db.materialDatas.put(data);
  }

  async getMaterialTypes(): Promise<MaterialType[]> {
    return this.db.materialTypes.toArray();
  }

  async saveMaterialTypes(types: MaterialType[]): Promise<void> {
    if (types.length > 0) {
      await this.db.materialTypes.bulkPut(types);
    }
  }

  async getObjectMaterialTypes(
    objectModelId: string,
    version: number
  ): Promise<ObjectMaterialType[]> {
    const rows = await this.db.objectMaterialTypes
      .where('objectModelId')
      .equals(objectModelId)
      .filter((r) => r.version === version)
      .toArray();
    return rows.sort((a, b) => a.slot - b.slot);
  }

  async saveObjectMaterialTypes(rows: ObjectMaterialType[]): Promise<void> {
    if (rows.length > 0) {
      await this.db.objectMaterialTypes.bulkPut(
        rows.map((r) => ({ ...r, key: `${r.objectModelId}:${r.version}:${r.slot}` }))
      );
    }
  }

  async getProjects(workspaceId?: string | null): Promise<LocalProjectRecord[]> {
    const all = await this.db.projects.toArray();
    if (workspaceId === undefined) return all;
    return all.filter((p) => (p.workspaceId ?? null) === (workspaceId ?? null));
  }

  async getAllProjects(): Promise<LocalProjectRecord[]> {
    return this.db.projects.toArray();
  }

  async getProject(projectId: string): Promise<LocalProjectRecord | null> {
    const resolved = await this.resolveMappedProjectId(projectId);
    return (
      (await this.db.projects.get(resolved)) ??
      (await this.db.projects.get(projectId)) ??
      null
    );
  }

  async saveProject(project: LocalProjectRecord): Promise<void> {
    await this.db.projects.put(project);
  }

  async saveProjects(projects: LocalProjectRecord[]): Promise<void> {
    if (projects.length > 0) {
      await this.db.projects.bulkPut(projects);
    }
  }

  async getProjectVersions(projectId: string): Promise<LocalProjectVersionRecord[]> {
    const resolved = await this.resolveMappedProjectId(projectId);
    const rows = await this.db.projectVersions.where('projectId').equals(resolved).toArray();
    return rows.sort((a, b) => a.version - b.version);
  }

  async getProjectVersion(
    projectId: string,
    version: number
  ): Promise<LocalProjectVersionRecord | null> {
    const resolved = await this.resolveMappedProjectId(projectId);
    return (
      (await this.db.projectVersions.get(`${resolved}:${version}`)) ??
      (await this.db.projectVersions.get(`${projectId}:${version}`)) ??
      null
    );
  }

  async saveProjectVersion(version: LocalProjectVersionRecord): Promise<void> {
    await this.db.projectVersions.put(version);
  }

  async resolveMappedProjectId(id: string): Promise<string> {
    let current = id;
    const seen = new Set<string>();
    while (!seen.has(current)) {
      seen.add(current);
      const mapping = await this.db.idMappings.get(current);
      if (!mapping) break;
      current = mapping.serverId;
    }
    return current;
  }

  async remapProjectId(
    localId: string,
    serverId: string,
    serverProject: LocalProjectRecord
  ): Promise<void> {
    await this.db.transaction(
      'rw',
      [this.db.idMappings, this.db.projects, this.db.projectVersions, this.db.outbox],
      async () => {
        await this.db.idMappings.put({ localId, serverId });
        await this.db.projects.delete(localId);
        await this.db.projects.put({ ...serverProject, id: serverId, isLocalOnly: false });

        const oldVersions = await this.db.projectVersions
          .where('projectId')
          .equals(localId)
          .toArray();
        for (const v of oldVersions) {
          await this.db.projectVersions.delete(v.key);
          const nextKey = `${serverId}:${v.version}`;
          await this.db.projectVersions.put({ ...v, key: nextKey, projectId: serverId });
        }

        await this.db.outbox
          .where('entityId')
          .equals(localId)
          .modify({ entityId: serverId });
      }
    );
  }

  async enqueueOutbox(op: OutboxOperation): Promise<OutboxOperation> {
    const seq = await this.db.outbox.add(op);
    return { ...op, seq };
  }

  async listOutbox(): Promise<OutboxOperation[]> {
    return this.db.outbox.orderBy('seq').toArray();
  }

  async updateOutbox(op: OutboxOperation): Promise<void> {
    if (op.seq !== undefined) {
      await this.db.outbox.put(op);
      return;
    }
    const existing = await this.db.outbox.where('id').equals(op.id).first();
    if (existing?.seq !== undefined) {
      await this.db.outbox.put({ ...op, seq: existing.seq });
    }
  }

  async removeOutbox(id: string): Promise<void> {
    await this.db.outbox.where('id').equals(id).delete();
  }

  async countPendingOutbox(): Promise<number> {
    return this.db.outbox.count();
  }

  async getAssetIndexEntry(cacheKey: string): Promise<AssetIndexEntry | null> {
    return (await this.db.assetIndex.get(cacheKey)) ?? null;
  }

  async listAssetIndex(workspaceScopeKey?: string): Promise<AssetIndexEntry[]> {
    if (!workspaceScopeKey) return this.db.assetIndex.toArray();
    return this.db.assetIndex.where('workspaceScopes').equals(workspaceScopeKey).toArray();
  }

  async saveAssetIndexEntry(entry: AssetIndexEntry): Promise<void> {
    await this.db.assetIndex.put(entry);
  }

  async removeAssetIndexEntry(cacheKey: string): Promise<void> {
    await this.db.assetIndex.delete(cacheKey);
  }
}

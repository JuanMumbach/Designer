import * as SQLite from 'expo-sqlite';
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

export interface SQLiteDbLike {
  execAsync(source: string): Promise<void>;
  runAsync(source: string, ...params: unknown[]): Promise<unknown>;
  getFirstAsync<T>(source: string, ...params: unknown[]): Promise<T | null>;
  getAllAsync<T>(source: string, ...params: unknown[]): Promise<T[]>;
  withTransactionAsync(task: () => Promise<void>): Promise<void>;
}

const SCHEMA_SQL = `
PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS session_cache (id TEXT PRIMARY KEY NOT NULL, json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS workspaces (id TEXT PRIMARY KEY NOT NULL, json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sync_meta (scopeKey TEXT PRIMARY KEY NOT NULL, json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS object_models (id TEXT PRIMARY KEY NOT NULL, workspaceId TEXT, creatorId TEXT NOT NULL, json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS object_versions (key TEXT PRIMARY KEY NOT NULL, objectId TEXT NOT NULL, version INTEGER NOT NULL, json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS object_variants (id TEXT PRIMARY KEY NOT NULL, objectId TEXT NOT NULL, version INTEGER NOT NULL, json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS object_material_types (key TEXT PRIMARY KEY NOT NULL, objectModelId TEXT NOT NULL, version INTEGER NOT NULL, slot INTEGER NOT NULL, json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS object_categories (id TEXT PRIMARY KEY NOT NULL, json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS materials (id TEXT PRIMARY KEY NOT NULL, workspaceId TEXT, creatorId TEXT NOT NULL, json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS material_datas (key TEXT PRIMARY KEY NOT NULL, materialId TEXT NOT NULL, version INTEGER NOT NULL, json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS material_types (id TEXT PRIMARY KEY NOT NULL, json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS material_categories (id TEXT PRIMARY KEY NOT NULL, json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS workspace_shortcuts (key TEXT PRIMARY KEY NOT NULL, scopeKey TEXT NOT NULL, kind TEXT NOT NULL, itemId TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY NOT NULL, workspaceId TEXT, creatorId TEXT NOT NULL, clientId TEXT, syncStatus TEXT NOT NULL, json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS project_versions (key TEXT PRIMARY KEY NOT NULL, projectId TEXT NOT NULL, version INTEGER NOT NULL, clientId TEXT, json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS outbox (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, entityId TEXT NOT NULL, status TEXT NOT NULL, nextRetryAt INTEGER NOT NULL, json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS id_mappings (localId TEXT PRIMARY KEY NOT NULL, serverId TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS asset_index (cacheKey TEXT PRIMARY KEY NOT NULL, remoteUrl TEXT NOT NULL, localPath TEXT, sizeBytes INTEGER NOT NULL, json TEXT NOT NULL);
`;

export function createNativeLocalStore(
  openDb: () => Promise<SQLiteDbLike> = () => SQLite.openDatabaseAsync('designer_offline_v1.db')
): LocalStore {
  let dbPromise: Promise<SQLiteDbLike> | null = null;

  const getDb = async (): Promise<SQLiteDbLike> => {
    if (!dbPromise) {
      dbPromise = (async () => {
        const db = await openDb();
        await db.execAsync(SCHEMA_SQL);
        return db;
      })();
    }
    return dbPromise;
  };

  const getCatalogSnapshotWithDb = async (
    db: SQLiteDbLike,
    workspaceId: string | null,
    creatorId?: string
  ): Promise<CatalogSnapshot> => {
    const scopeKey = scopeKeyForWorkspace(workspaceId);
    const shortcutRows = await db.getAllAsync<{ kind: 'object' | 'material'; itemId: string }>(
      'SELECT kind, itemId FROM workspace_shortcuts WHERE scopeKey = ?',
      scopeKey
    );
    const shortcutObjectIds = shortcutRows.filter((r) => r.kind === 'object').map((r) => r.itemId);
    const shortcutMaterialIds = shortcutRows
      .filter((r) => r.kind === 'material')
      .map((r) => r.itemId);
    const shortcutObjSet = new Set(shortcutObjectIds);
    const shortcutMatSet = new Set(shortcutMaterialIds);

    const [
      objRows,
      matRows,
      objCatRows,
      matTypeRows,
      matCatRows,
      versionRows,
      variantRows,
      slotRows,
      dataRows,
    ] = await Promise.all([
      db.getAllAsync<{ json: string }>('SELECT json FROM object_models'),
      db.getAllAsync<{ json: string }>('SELECT json FROM materials'),
      db.getAllAsync<{ json: string }>('SELECT json FROM object_categories'),
      db.getAllAsync<{ json: string }>('SELECT json FROM material_types'),
      db.getAllAsync<{ json: string }>('SELECT json FROM material_categories'),
      db.getAllAsync<{ json: string }>('SELECT json FROM object_versions'),
      db.getAllAsync<{ json: string }>('SELECT json FROM object_variants'),
      db.getAllAsync<{ json: string }>('SELECT json FROM object_material_types'),
      db.getAllAsync<{ json: string }>('SELECT json FROM material_datas'),
    ]);

    const objectModels = objRows
      .map((r) => JSON.parse(r.json) as ObjectModel)
      .filter((m) =>
        workspaceId
          ? m.workspaceId === workspaceId || shortcutObjSet.has(m.id)
          : m.workspaceId == null && (!creatorId || m.creatorId === creatorId)
      );
    const validObjIds = new Set(objectModels.map((m) => m.id));

    const materials = matRows
      .map((r) => JSON.parse(r.json) as MaterialMeta)
      .filter((m) =>
        workspaceId
          ? m.workspaceId === workspaceId || shortcutMatSet.has(m.id)
          : m.workspaceId == null && (!creatorId || m.creatorId === creatorId)
      );
    const validMatIds = new Set(materials.map((m) => m.id));

    const objectVariants = variantRows
      .map((r) => JSON.parse(r.json) as ObjectVariant)
      .filter((v) => validObjIds.has(v.objectId));
    const variantsByVersion = new Map<string, ObjectVariant[]>();
    for (const v of objectVariants) {
      const k = `${v.objectId}:${v.version}`;
      const list = variantsByVersion.get(k) ?? [];
      list.push(v);
      variantsByVersion.set(k, list);
    }

    const objectVersions = versionRows
      .map((r) => JSON.parse(r.json) as StoredObjectVersion)
      .filter((v) => validObjIds.has(v.objectId))
      .map((v) => ({ ...v, variants: variantsByVersion.get(v.key) ?? v.variants ?? [] }));

    return {
      objectModels,
      objectVersions,
      objectVariants,
      objectMaterialTypes: slotRows
        .map((r) => JSON.parse(r.json) as StoredObjectMaterialType)
        .filter((s) => validObjIds.has(s.objectModelId)),
      objectCategories: objCatRows.map((r) => JSON.parse(r.json) as ObjectCategory),
      materials,
      materialDatas: dataRows
        .map((r) => JSON.parse(r.json) as StoredMaterialData)
        .filter((d) => validMatIds.has(d.materialId)),
      materialTypes: matTypeRows.map((r) => JSON.parse(r.json) as MaterialType),
      materialCategories: matCatRows.map((r) => JSON.parse(r.json) as MaterialCategory),
      shortcutObjectIds,
      shortcutMaterialIds,
    };
  };

  const resolveMappedIdWithDb = async (db: SQLiteDbLike, id: string): Promise<string> => {
    let current = id;
    const seen = new Set<string>();
    while (!seen.has(current)) {
      seen.add(current);
      const row = await db.getFirstAsync<{ serverId: string }>(
        'SELECT serverId FROM id_mappings WHERE localId = ?',
        current
      );
      if (!row) break;
      current = row.serverId;
    }
    return current;
  };

  return {
    async getSession(): Promise<CachedSessionRecord | null> {
      const db = await getDb();
      const row = await db.getFirstAsync<{ json: string }>(
        'SELECT json FROM session_cache WHERE id = ?',
        'current'
      );
      return row ? (JSON.parse(row.json) as CachedSessionRecord) : null;
    },

    async saveSession(session: CachedSessionRecord): Promise<void> {
      const db = await getDb();
      await db.runAsync(
        'INSERT OR REPLACE INTO session_cache (id, json) VALUES (?, ?)',
        'current',
        JSON.stringify(session)
      );
    },

    async clearSession(): Promise<void> {
      const db = await getDb();
      await db.runAsync('DELETE FROM session_cache WHERE id = ?', 'current');
    },

    async getWorkspaces(): Promise<Workspace[]> {
      const db = await getDb();
      const rows = await db.getAllAsync<{ json: string }>('SELECT json FROM workspaces');
      return rows.map((r) => JSON.parse(r.json) as Workspace);
    },

    async saveWorkspaces(workspaces: Workspace[]): Promise<void> {
      const db = await getDb();
      await db.withTransactionAsync(async () => {
        await db.runAsync('DELETE FROM workspaces');
        for (const ws of workspaces) {
          await db.runAsync(
            'INSERT OR REPLACE INTO workspaces (id, json) VALUES (?, ?)',
            ws.id,
            JSON.stringify(ws)
          );
        }
      });
    },

    async getSyncMeta(scopeKey: string): Promise<WorkspaceSyncMeta | null> {
      const db = await getDb();
      const row = await db.getFirstAsync<{ json: string }>(
        'SELECT json FROM sync_meta WHERE scopeKey = ?',
        scopeKey
      );
      return row ? (JSON.parse(row.json) as WorkspaceSyncMeta) : null;
    },

    async saveSyncMeta(meta: WorkspaceSyncMeta): Promise<void> {
      const db = await getDb();
      await db.runAsync(
        'INSERT OR REPLACE INTO sync_meta (scopeKey, json) VALUES (?, ?)',
        meta.scopeKey,
        JSON.stringify(meta)
      );
    },

    async getCatalogSnapshot(
      workspaceId: string | null,
      creatorId?: string
    ): Promise<CatalogSnapshot> {
      const db = await getDb();
      return getCatalogSnapshotWithDb(db, workspaceId, creatorId);
    },

    async applyCatalogDelta(
      workspaceId: string | null,
      creatorId: string,
      delta: CatalogSyncResponseDto
    ): Promise<void> {
      const db = await getDb();
      const scopeKey = scopeKeyForWorkspace(workspaceId);
      await db.withTransactionAsync(async () => {
        const current = await getCatalogSnapshotWithDb(db, workspaceId, creatorId);
        const next = applyCatalogDeltaToSnapshot(current, workspaceId, creatorId, delta);

        const nextObjIds = new Set(next.objectModels.map((o) => o.id));
        const nextMatIds = new Set(next.materials.map((m) => m.id));

        for (const prevObj of current.objectModels) {
          if (!nextObjIds.has(prevObj.id) && prevObj.workspaceId === workspaceId) {
            const countRow = await db.getFirstAsync<{ count: number }>(
              'SELECT COUNT(*) as count FROM workspace_shortcuts WHERE itemId = ? AND kind = ? AND scopeKey != ?',
              prevObj.id,
              'object',
              scopeKey
            );
            if ((countRow?.count ?? 0) === 0) {
              await db.runAsync('DELETE FROM object_models WHERE id = ?', prevObj.id);
              await db.runAsync('DELETE FROM object_versions WHERE objectId = ?', prevObj.id);
              await db.runAsync('DELETE FROM object_variants WHERE objectId = ?', prevObj.id);
              await db.runAsync(
                'DELETE FROM object_material_types WHERE objectModelId = ?',
                prevObj.id
              );
            }
          }
        }

        for (const prevMat of current.materials) {
          if (!nextMatIds.has(prevMat.id) && prevMat.workspaceId === workspaceId) {
            const countRow = await db.getFirstAsync<{ count: number }>(
              'SELECT COUNT(*) as count FROM workspace_shortcuts WHERE itemId = ? AND kind = ? AND scopeKey != ?',
              prevMat.id,
              'material',
              scopeKey
            );
            if ((countRow?.count ?? 0) === 0) {
              await db.runAsync('DELETE FROM materials WHERE id = ?', prevMat.id);
              await db.runAsync('DELETE FROM material_datas WHERE materialId = ?', prevMat.id);
            }
          }
        }

        for (const id of delta.deletedObjectIds) {
          await db.runAsync('DELETE FROM object_models WHERE id = ?', id);
          await db.runAsync('DELETE FROM object_versions WHERE objectId = ?', id);
          await db.runAsync('DELETE FROM object_variants WHERE objectId = ?', id);
          await db.runAsync('DELETE FROM object_material_types WHERE objectModelId = ?', id);
        }
        for (const key of delta.deletedObjectVersions) {
          await db.runAsync(
            'DELETE FROM object_versions WHERE key = ?',
            `${key.objectId}:${key.version}`
          );
        }
        for (const id of delta.deletedObjectVariantIds) {
          await db.runAsync('DELETE FROM object_variants WHERE id = ?', id);
        }
        for (const key of delta.deletedObjectMaterialTypes) {
          await db.runAsync(
            'DELETE FROM object_material_types WHERE key = ?',
            `${key.objectModelId}:${key.version}:${key.slot}`
          );
        }
        for (const id of delta.deletedObjectCategoryIds) {
          await db.runAsync('DELETE FROM object_categories WHERE id = ?', id);
        }
        for (const id of delta.deletedMaterialIds) {
          await db.runAsync('DELETE FROM materials WHERE id = ?', id);
          await db.runAsync('DELETE FROM material_datas WHERE materialId = ?', id);
        }
        for (const key of delta.deletedMaterialDatas) {
          await db.runAsync(
            'DELETE FROM material_datas WHERE key = ?',
            `${key.materialId}:${key.version}`
          );
        }
        for (const id of delta.deletedMaterialTypeIds) {
          await db.runAsync('DELETE FROM material_types WHERE id = ?', id);
        }
        for (const id of delta.deletedMaterialCategoryIds) {
          await db.runAsync('DELETE FROM material_categories WHERE id = ?', id);
        }

        if (delta.isFullSnapshot) {
          await db.runAsync('DELETE FROM object_categories');
          await db.runAsync('DELETE FROM material_types');
          await db.runAsync('DELETE FROM material_categories');
        }

        for (const obj of next.objectModels) {
          await db.runAsync(
            'INSERT OR REPLACE INTO object_models (id, workspaceId, creatorId, json) VALUES (?, ?, ?, ?)',
            obj.id,
            obj.workspaceId ?? null,
            obj.creatorId,
            JSON.stringify(obj)
          );
        }
        for (const v of next.objectVersions) {
          await db.runAsync(
            'INSERT OR REPLACE INTO object_versions (key, objectId, version, json) VALUES (?, ?, ?, ?)',
            v.key,
            v.objectId,
            v.version,
            JSON.stringify(v)
          );
        }
        for (const vr of next.objectVariants) {
          await db.runAsync(
            'INSERT OR REPLACE INTO object_variants (id, objectId, version, json) VALUES (?, ?, ?, ?)',
            vr.id,
            vr.objectId,
            vr.version,
            JSON.stringify(vr)
          );
        }
        for (const omt of next.objectMaterialTypes) {
          await db.runAsync(
            'INSERT OR REPLACE INTO object_material_types (key, objectModelId, version, slot, json) VALUES (?, ?, ?, ?, ?)',
            omt.key,
            omt.objectModelId,
            omt.version,
            omt.slot,
            JSON.stringify(omt)
          );
        }
        for (const cat of next.objectCategories) {
          await db.runAsync(
            'INSERT OR REPLACE INTO object_categories (id, json) VALUES (?, ?)',
            cat.id,
            JSON.stringify(cat)
          );
        }
        for (const mat of next.materials) {
          await db.runAsync(
            'INSERT OR REPLACE INTO materials (id, workspaceId, creatorId, json) VALUES (?, ?, ?, ?)',
            mat.id,
            mat.workspaceId ?? null,
            mat.creatorId,
            JSON.stringify(mat)
          );
        }
        for (const md of next.materialDatas) {
          await db.runAsync(
            'INSERT OR REPLACE INTO material_datas (key, materialId, version, json) VALUES (?, ?, ?, ?)',
            md.key,
            md.materialId,
            md.version,
            JSON.stringify(md)
          );
        }
        for (const mt of next.materialTypes) {
          await db.runAsync(
            'INSERT OR REPLACE INTO material_types (id, json) VALUES (?, ?)',
            mt.id,
            JSON.stringify(mt)
          );
        }
        for (const mc of next.materialCategories) {
          await db.runAsync(
            'INSERT OR REPLACE INTO material_categories (id, json) VALUES (?, ?)',
            mc.id,
            JSON.stringify(mc)
          );
        }

        await db.runAsync('DELETE FROM workspace_shortcuts WHERE scopeKey = ?', scopeKey);
        for (const itemId of next.shortcutObjectIds) {
          await db.runAsync(
            'INSERT OR REPLACE INTO workspace_shortcuts (key, scopeKey, kind, itemId) VALUES (?, ?, ?, ?)',
            `${scopeKey}:object:${itemId}`,
            scopeKey,
            'object',
            itemId
          );
        }
        for (const itemId of next.shortcutMaterialIds) {
          await db.runAsync(
            'INSERT OR REPLACE INTO workspace_shortcuts (key, scopeKey, kind, itemId) VALUES (?, ?, ?, ?)',
            `${scopeKey}:material:${itemId}`,
            scopeKey,
            'material',
            itemId
          );
        }
      });
    },

    async getObjectVersion(objectId: string, version?: number): Promise<StoredObjectVersion | null> {
      const db = await getDb();
      const row =
        version !== undefined
          ? await db.getFirstAsync<{ json: string }>(
              'SELECT json FROM object_versions WHERE key = ?',
              `${objectId}:${version}`
            )
          : await db.getFirstAsync<{ json: string }>(
              'SELECT json FROM object_versions WHERE objectId = ? ORDER BY version DESC LIMIT 1',
              objectId
            );
      if (!row) return null;
      const parsed = JSON.parse(row.json) as StoredObjectVersion;
      const variantRows = await db.getAllAsync<{ json: string }>(
        'SELECT json FROM object_variants WHERE objectId = ? AND version = ?',
        parsed.objectId,
        parsed.version
      );
      return {
        ...parsed,
        variants: variantRows.map((r) => JSON.parse(r.json) as ObjectVariant),
      };
    },

    async saveObjectVersion(version: StoredObjectVersion): Promise<void> {
      const db = await getDb();
      await db.withTransactionAsync(async () => {
        await db.runAsync(
          'INSERT OR REPLACE INTO object_versions (key, objectId, version, json) VALUES (?, ?, ?, ?)',
          version.key,
          version.objectId,
          version.version,
          JSON.stringify(version)
        );
        for (const variant of version.variants ?? []) {
          await db.runAsync(
            'INSERT OR REPLACE INTO object_variants (id, objectId, version, json) VALUES (?, ?, ?, ?)',
            variant.id,
            variant.objectId,
            variant.version,
            JSON.stringify(variant)
          );
        }
      });
    },

    async getMaterialData(materialId: string, version: number): Promise<StoredMaterialData | null> {
      const db = await getDb();
      const row = await db.getFirstAsync<{ json: string }>(
        'SELECT json FROM material_datas WHERE key = ?',
        `${materialId}:${version}`
      );
      return row ? (JSON.parse(row.json) as StoredMaterialData) : null;
    },

    async saveMaterialData(data: StoredMaterialData): Promise<void> {
      const db = await getDb();
      await db.runAsync(
        'INSERT OR REPLACE INTO material_datas (key, materialId, version, json) VALUES (?, ?, ?, ?)',
        data.key,
        data.materialId,
        data.version,
        JSON.stringify(data)
      );
    },

    async getMaterialTypes(): Promise<MaterialType[]> {
      const db = await getDb();
      const rows = await db.getAllAsync<{ json: string }>('SELECT json FROM material_types');
      return rows.map((r) => JSON.parse(r.json) as MaterialType);
    },

    async saveMaterialTypes(types: MaterialType[]): Promise<void> {
      const db = await getDb();
      await db.withTransactionAsync(async () => {
        for (const t of types) {
          await db.runAsync(
            'INSERT OR REPLACE INTO material_types (id, json) VALUES (?, ?)',
            t.id,
            JSON.stringify(t)
          );
        }
      });
    },

    async getObjectMaterialTypes(
      objectModelId: string,
      version: number
    ): Promise<ObjectMaterialType[]> {
      const db = await getDb();
      const rows = await db.getAllAsync<{ json: string }>(
        'SELECT json FROM object_material_types WHERE objectModelId = ? AND version = ? ORDER BY slot ASC',
        objectModelId,
        version
      );
      return rows.map((r) => JSON.parse(r.json) as ObjectMaterialType);
    },

    async saveObjectMaterialTypes(rows: ObjectMaterialType[]): Promise<void> {
      const db = await getDb();
      await db.withTransactionAsync(async () => {
        for (const r of rows) {
          const key = `${r.objectModelId}:${r.version}:${r.slot}`;
          await db.runAsync(
            'INSERT OR REPLACE INTO object_material_types (key, objectModelId, version, slot, json) VALUES (?, ?, ?, ?, ?)',
            key,
            r.objectModelId,
            r.version,
            r.slot,
            JSON.stringify({ ...r, key })
          );
        }
      });
    },

    async getProjects(workspaceId?: string | null): Promise<LocalProjectRecord[]> {
      const db = await getDb();
      const rows = await db.getAllAsync<{ json: string }>('SELECT json FROM projects');
      const all = rows.map((r) => JSON.parse(r.json) as LocalProjectRecord);
      if (workspaceId === undefined) return all;
      return all.filter((p) => (p.workspaceId ?? null) === (workspaceId ?? null));
    },

    async getAllProjects(): Promise<LocalProjectRecord[]> {
      const db = await getDb();
      const rows = await db.getAllAsync<{ json: string }>('SELECT json FROM projects');
      return rows.map((r) => JSON.parse(r.json) as LocalProjectRecord);
    },

    async getProject(projectId: string): Promise<LocalProjectRecord | null> {
      const db = await getDb();
      const resolved = await resolveMappedIdWithDb(db, projectId);
      const row =
        (await db.getFirstAsync<{ json: string }>(
          'SELECT json FROM projects WHERE id = ?',
          resolved
        )) ??
        (await db.getFirstAsync<{ json: string }>(
          'SELECT json FROM projects WHERE id = ?',
          projectId
        ));
      return row ? (JSON.parse(row.json) as LocalProjectRecord) : null;
    },

    async saveProject(project: LocalProjectRecord): Promise<void> {
      const db = await getDb();
      await db.runAsync(
        'INSERT OR REPLACE INTO projects (id, workspaceId, creatorId, clientId, syncStatus, json) VALUES (?, ?, ?, ?, ?, ?)',
        project.id,
        project.workspaceId ?? null,
        project.creatorId,
        project.clientId ?? null,
        project.syncStatus,
        JSON.stringify(project)
      );
    },

    async saveProjects(projects: LocalProjectRecord[]): Promise<void> {
      const db = await getDb();
      await db.withTransactionAsync(async () => {
        for (const project of projects) {
          await db.runAsync(
            'INSERT OR REPLACE INTO projects (id, workspaceId, creatorId, clientId, syncStatus, json) VALUES (?, ?, ?, ?, ?, ?)',
            project.id,
            project.workspaceId ?? null,
            project.creatorId,
            project.clientId ?? null,
            project.syncStatus,
            JSON.stringify(project)
          );
        }
      });
    },

    async getProjectVersions(projectId: string): Promise<LocalProjectVersionRecord[]> {
      const db = await getDb();
      const resolved = await resolveMappedIdWithDb(db, projectId);
      const rows = await db.getAllAsync<{ json: string }>(
        'SELECT json FROM project_versions WHERE projectId = ? ORDER BY version ASC',
        resolved
      );
      return rows.map((r) => JSON.parse(r.json) as LocalProjectVersionRecord);
    },

    async getProjectVersion(
      projectId: string,
      version: number
    ): Promise<LocalProjectVersionRecord | null> {
      const db = await getDb();
      const resolved = await resolveMappedIdWithDb(db, projectId);
      const row =
        (await db.getFirstAsync<{ json: string }>(
          'SELECT json FROM project_versions WHERE key = ?',
          `${resolved}:${version}`
        )) ??
        (await db.getFirstAsync<{ json: string }>(
          'SELECT json FROM project_versions WHERE key = ?',
          `${projectId}:${version}`
        ));
      return row ? (JSON.parse(row.json) as LocalProjectVersionRecord) : null;
    },

    async saveProjectVersion(version: LocalProjectVersionRecord): Promise<void> {
      const db = await getDb();
      await db.runAsync(
        'INSERT OR REPLACE INTO project_versions (key, projectId, version, clientId, json) VALUES (?, ?, ?, ?, ?)',
        version.key,
        version.projectId,
        version.version,
        version.clientId ?? null,
        JSON.stringify(version)
      );
    },

    async resolveMappedProjectId(id: string): Promise<string> {
      const db = await getDb();
      return resolveMappedIdWithDb(db, id);
    },

    async remapProjectId(
      localId: string,
      serverId: string,
      serverProject: LocalProjectRecord
    ): Promise<void> {
      const db = await getDb();
      await db.withTransactionAsync(async () => {
        await db.runAsync(
          'INSERT OR REPLACE INTO id_mappings (localId, serverId) VALUES (?, ?)',
          localId,
          serverId
        );
        await db.runAsync('DELETE FROM projects WHERE id = ?', localId);
        const mappedProject: LocalProjectRecord = {
          ...serverProject,
          id: serverId,
          isLocalOnly: false,
        };
        await db.runAsync(
          'INSERT OR REPLACE INTO projects (id, workspaceId, creatorId, clientId, syncStatus, json) VALUES (?, ?, ?, ?, ?, ?)',
          mappedProject.id,
          mappedProject.workspaceId ?? null,
          mappedProject.creatorId,
          mappedProject.clientId ?? null,
          mappedProject.syncStatus,
          JSON.stringify(mappedProject)
        );

        const oldVersionRows = await db.getAllAsync<{ json: string }>(
          'SELECT json FROM project_versions WHERE projectId = ?',
          localId
        );
        await db.runAsync('DELETE FROM project_versions WHERE projectId = ?', localId);
        for (const r of oldVersionRows) {
          const v = JSON.parse(r.json) as LocalProjectVersionRecord;
          const nextKey = `${serverId}:${v.version}`;
          const nextVersion: LocalProjectVersionRecord = {
            ...v,
            key: nextKey,
            projectId: serverId,
          };
          await db.runAsync(
            'INSERT OR REPLACE INTO project_versions (key, projectId, version, clientId, json) VALUES (?, ?, ?, ?, ?)',
            nextKey,
            serverId,
            nextVersion.version,
            nextVersion.clientId ?? null,
            JSON.stringify(nextVersion)
          );
        }

        const outboxRows = await db.getAllAsync<{ seq: number; json: string }>(
          'SELECT seq, json FROM outbox WHERE entityId = ?',
          localId
        );
        for (const row of outboxRows) {
          const op = JSON.parse(row.json) as OutboxOperation;
          const nextOp: OutboxOperation = { ...op, entityId: serverId, seq: row.seq };
          await db.runAsync(
            'UPDATE outbox SET entityId = ?, json = ? WHERE seq = ?',
            serverId,
            JSON.stringify(nextOp),
            row.seq
          );
        }
      });
    },

    async enqueueOutbox(op: OutboxOperation): Promise<OutboxOperation> {
      const db = await getDb();
      await db.runAsync(
        'INSERT INTO outbox (id, entityId, status, nextRetryAt, json) VALUES (?, ?, ?, ?, ?)',
        op.id,
        op.entityId,
        op.status,
        op.nextRetryAt,
        JSON.stringify(op)
      );
      const inserted = await db.getFirstAsync<{ seq: number }>(
        'SELECT seq FROM outbox WHERE id = ?',
        op.id
      );
      return { ...op, seq: inserted?.seq };
    },

    async listOutbox(): Promise<OutboxOperation[]> {
      const db = await getDb();
      const rows = await db.getAllAsync<{ seq: number; json: string }>(
        'SELECT seq, json FROM outbox ORDER BY seq ASC'
      );
      return rows.map((r) => ({ ...(JSON.parse(r.json) as OutboxOperation), seq: r.seq }));
    },

    async updateOutbox(op: OutboxOperation): Promise<void> {
      const db = await getDb();
      await db.runAsync(
        'UPDATE outbox SET entityId = ?, status = ?, nextRetryAt = ?, json = ? WHERE id = ?',
        op.entityId,
        op.status,
        op.nextRetryAt,
        JSON.stringify(op),
        op.id
      );
    },

    async removeOutbox(id: string): Promise<void> {
      const db = await getDb();
      await db.runAsync('DELETE FROM outbox WHERE id = ?', id);
    },

    async countPendingOutbox(): Promise<number> {
      const db = await getDb();
      const row = await db.getFirstAsync<{ count: number }>('SELECT COUNT(*) as count FROM outbox');
      return row?.count ?? 0;
    },

    async getAssetIndexEntry(cacheKey: string): Promise<AssetIndexEntry | null> {
      const db = await getDb();
      const row = await db.getFirstAsync<{ json: string }>(
        'SELECT json FROM asset_index WHERE cacheKey = ?',
        cacheKey
      );
      return row ? (JSON.parse(row.json) as AssetIndexEntry) : null;
    },

    async listAssetIndex(workspaceScopeKey?: string): Promise<AssetIndexEntry[]> {
      const db = await getDb();
      const rows = await db.getAllAsync<{ json: string }>('SELECT json FROM asset_index');
      const all = rows.map((r) => JSON.parse(r.json) as AssetIndexEntry);
      if (!workspaceScopeKey) return all;
      return all.filter((entry) => entry.workspaceScopes.includes(workspaceScopeKey));
    },

    async saveAssetIndexEntry(entry: AssetIndexEntry): Promise<void> {
      const db = await getDb();
      await db.runAsync(
        'INSERT OR REPLACE INTO asset_index (cacheKey, remoteUrl, localPath, sizeBytes, json) VALUES (?, ?, ?, ?, ?)',
        entry.cacheKey,
        entry.remoteUrl,
        entry.localPath ?? null,
        entry.sizeBytes,
        JSON.stringify(entry)
      );
    },

    async removeAssetIndexEntry(cacheKey: string): Promise<void> {
      const db = await getDb();
      await db.runAsync('DELETE FROM asset_index WHERE cacheKey = ?', cacheKey);
    },
  };
}

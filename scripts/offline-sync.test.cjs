const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const base64Js = require('base64-js');

function loadTypeScript(relativePath, imports = {}) {
  const filename = path.resolve(path.dirname(require.resolve('../package.json')), relativePath);
  const output = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true,
    },
  }).outputText;
  const loaded = { exports: {} };
  vm.runInThisContext(`(function(require,module,exports){${output}\n})`, { filename })(
    (id) => imports[id] ?? {},
    loaded,
    loaded.exports
  );
  return loaded.exports;
}

const offlineTypes = loadTypeScript('services/offline/types.ts');
const inMemoryStoreMod = loadTypeScript('services/offline/inMemoryStore.ts', {
  './types': offlineTypes,
});
const budgetMod = loadTypeScript('services/budget.ts');
const materialPartsMod = loadTypeScript('services/materialParts.ts', { './budget': budgetMod });
const variantsMod = loadTypeScript('services/variants.ts', {
  './budget': budgetMod,
  './materialParts': materialPartsMod,
});
const useFurnitureMod = loadTypeScript('services/useFurnitureModels.ts', {
  './variants': variantsMod,
  './api': {},
  './offline/catalogSync': {},
});

function createSyncHarness(options = {}) {
  const store = options.store ?? new inMemoryStoreMod.InMemoryLocalStore();
  const assets = options.assets ?? new inMemoryStoreMod.InMemoryAssetStore();
  let deviceOnline = options.initialDeviceOnline ?? options.initialOnline ?? true;
  let apiReachable = options.initialApiReachable ?? options.initialOnline ?? true;
  const listeners = new Set();
  const stateListeners = new Set();
  const getState = () => ({
    isOnline: deviceOnline && apiReachable,
    isDeviceOnline: deviceOnline,
    isApiReachable: apiReachable,
  });
  const notify = (prev) => {
    const next = getState();
    if (prev.isOnline !== next.isOnline) {
      for (const fn of listeners) fn(next.isOnline);
    }
    if (
      prev.isOnline !== next.isOnline ||
      prev.isDeviceOnline !== next.isDeviceOnline ||
      prev.isApiReachable !== next.isApiReachable
    ) {
      for (const fn of stateListeners) fn(next);
    }
  };
  const network = {
    isOnline: () => deviceOnline && apiReachable,
    isDeviceOnline: () => deviceOnline,
    isApiReachable: () => apiReachable,
    getState,
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    subscribeState: (fn) => {
      stateListeners.add(fn);
      return () => stateListeners.delete(fn);
    },
    checkReachability: async () => deviceOnline && apiReachable,
    reportApiFailure: () => {
      const prev = getState();
      apiReachable = false;
      notify(prev);
    },
    reportApiSuccess: () => {
      const prev = getState();
      apiReachable = true;
      notify(prev);
    },
    setOnline: (next) => {
      const prev = getState();
      deviceOnline = next;
      apiReachable = next;
      notify(prev);
    },
    setApiReachable: (next) => {
      const prev = getState();
      apiReachable = next;
      notify(prev);
    },
  };

  const syncManagerMod = loadTypeScript('services/offline/syncManager.ts', {
    './index': { localStore: store, assetStore: assets, networkMonitor: network },
    './types': offlineTypes,
    '../api': {},
    '../firebaseSetup': {},
  });

  const projectOfflineRepoMod = loadTypeScript('services/offline/projectOfflineRepo.ts', {
    './index': { localStore: store, assetStore: assets, networkMonitor: network },
    './syncManager': syncManagerMod,
    './types': offlineTypes,
    '../api': {},
  });

  const catalogSyncMod = loadTypeScript('services/offline/catalogSync.ts', {
    './inMemoryStore': inMemoryStoreMod,
    './index': { localStore: store, assetStore: assets, networkMonitor: network },
    './types': offlineTypes,
    '../useFurnitureModels': useFurnitureMod,
    '../api': {},
  });

  return {
    store,
    assets,
    network,
    syncManagerMod,
    projectOfflineRepoMod,
    catalogSyncMod,
  };
}

function sampleState(tag) {
  return {
    metadata: { version: '2.1.0', savedAt: '2026-11-25T12:00:00.000Z' },
    room: { width: 4, height: 2.7, depth: 3, leftWall: true, rightWall: true },
    instances: [
      {
        id: `inst-${tag}`,
        name: `Module ${tag}`,
        modelId: 'obj-1',
        version: 1,
        position: [0, 0, 0],
        rotation: [0, 0, 0],
        scale: [0.6, 0.85, 0.6],
        color: '#ffffff',
      },
    ],
  };
}

test('incremental catalog merging handles initial snapshot, updates, shortcuts, and soft-deletes', async () => {
  const { store, catalogSyncMod } = createSyncHarness();
  const wsId = 'ws-1';
  const userId = 'user-1';

  let calls = 0;
  const deps = {
    localStore: store,
    assetStore: new inMemoryStoreMod.InMemoryAssetStore(),
    networkMonitor: { isOnline: () => true, subscribe: () => () => {}, checkReachability: async () => true },
    fetchCatalogSync: async (_wid, since) => {
      calls += 1;
      if (!since) {
        return {
          serverTimestampUtc: '2026-11-25T10:00:00.000Z',
          workspaceId: wsId,
          isFullSnapshot: true,
          objectModels: [
            {
              id: 'obj-1',
              name: 'Counter 60',
              createdAt: '2026-11-25T09:00:00Z',
              lastUpdate: '2026-11-25T09:00:00Z',
              lastVersion: 1,
              creatorId: userId,
              workspaceId: wsId,
              categoryId: 'cat-1',
              isPublic: false,
            },
          ],
          objectVersions: [
            {
              objectId: 'obj-1',
              version: 1,
              fileURL: 'https://cdn.example.com/obj1.glb',
              thumbnailURL: 'https://cdn.example.com/obj1.png',
              sizeX: 0.6,
              sizeY: 0.85,
              sizeZ: 0.6,
              objectProperties: '',
              creatorId: userId,
              budgetEntries: [],
              materialParts: [],
            },
          ],
          objectVariants: [],
          objectMaterialTypes: [
            {
              objectModelId: 'obj-1',
              objectModelName: 'Counter 60',
              version: 1,
              slot: 0,
              materialTypeId: 'mt-1',
              materialTypeName: 'MDF',
              displayName: 'Body',
            },
          ],
          objectCategories: [{ id: 'cat-1', categoryName: 'Base', parentCategoryId: null }],
          materials: [
            {
              id: 'mat-1',
              name: 'Oak',
              createdAt: '2026-11-25T09:00:00Z',
              lastUpdate: '2026-11-25T09:00:00Z',
              lastVersion: 1,
              creatorId: userId,
              workspaceId: wsId,
              categoryId: null,
              typeId: 'mt-1',
              isPublic: false,
            },
          ],
          materialDatas: [
            {
              materialId: 'mat-1',
              version: 1,
              fileURL: 'https://cdn.example.com/oak.jpg',
              scaleU: 1,
              scaleV: 1,
              materialProperties: '',
              creatorId: userId,
            },
          ],
          materialTypes: [{ id: 'mt-1', name: 'MDF', description: null }],
          materialCategories: [],
          shortcutObjectIds: [],
          shortcutMaterialIds: [],
          deletedObjectIds: [],
          deletedObjectVersions: [],
          deletedObjectVariantIds: [],
          deletedObjectMaterialTypes: [],
          deletedObjectCategoryIds: [],
          deletedMaterialIds: [],
          deletedMaterialDatas: [],
          deletedMaterialTypeIds: [],
          deletedMaterialCategoryIds: [],
          removedShortcutObjectIds: [],
          removedShortcutMaterialIds: [],
        };
      }

      if (calls === 2) {
        return {
          serverTimestampUtc: '2026-11-25T10:05:00.000Z',
          workspaceId: wsId,
          isFullSnapshot: false,
          objectModels: [
            {
              id: 'obj-1',
              name: 'Counter 60 Pro',
              createdAt: '2026-11-25T09:00:00Z',
              lastUpdate: '2026-11-25T10:04:00Z',
              lastVersion: 1,
              creatorId: userId,
              workspaceId: wsId,
              categoryId: 'cat-1',
              isPublic: false,
            },
            {
              id: 'ext-1',
              name: 'External Handle',
              createdAt: '2026-11-25T08:00:00Z',
              lastUpdate: '2026-11-25T08:00:00Z',
              lastVersion: 1,
              creatorId: 'other-user',
              workspaceId: 'ws-other',
              categoryId: null,
              isPublic: true,
            },
          ],
          objectVersions: [
            {
              objectId: 'ext-1',
              version: 1,
              fileURL: 'https://cdn.example.com/ext1.glb',
              sizeX: 0.2,
              sizeY: 0.1,
              sizeZ: 0.1,
              objectProperties: '',
              creatorId: 'other-user',
              budgetEntries: [],
              materialParts: [],
            },
          ],
          objectVariants: [
            {
              id: 'var-1',
              objectId: 'ext-1',
              version: 1,
              name: 'Black',
              mode: 'additive',
              fileURL: 'https://cdn.example.com/ext1_var.glb',
              variantProperties: 'group:finish',
              creatorId: 'other-user',
            },
          ],
          objectMaterialTypes: [],
          objectCategories: [],
          materials: [],
          materialDatas: [],
          materialTypes: [],
          materialCategories: [],
          shortcutObjectIds: ['ext-1'],
          shortcutMaterialIds: [],
          deletedObjectIds: [],
          deletedObjectVersions: [],
          deletedObjectVariantIds: [],
          deletedObjectMaterialTypes: [],
          deletedObjectCategoryIds: [],
          deletedMaterialIds: ['mat-1'],
          deletedMaterialDatas: [],
          deletedMaterialTypeIds: [],
          deletedMaterialCategoryIds: [],
          removedShortcutObjectIds: [],
          removedShortcutMaterialIds: [],
        };
      }

      return {
        serverTimestampUtc: '2026-11-25T10:10:00.000Z',
        workspaceId: wsId,
        isFullSnapshot: false,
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
        deletedObjectIds: [],
        deletedObjectVersions: [],
        deletedObjectVariantIds: [],
        deletedObjectMaterialTypes: [],
        deletedObjectCategoryIds: [],
        deletedMaterialIds: [],
        deletedMaterialDatas: [],
        deletedMaterialTypeIds: [],
        deletedMaterialCategoryIds: [],
        removedShortcutObjectIds: ['ext-1'],
        removedShortcutMaterialIds: [],
      };
    },
  };

  const snap1 = await catalogSyncMod.syncWorkspaceCatalog(wsId, userId, deps);
  assert.equal(snap1.objectModels.length, 1);
  assert.equal(snap1.materials.length, 1);

  const snap2 = await catalogSyncMod.syncWorkspaceCatalog(wsId, userId, deps);
  assert.equal(snap2.objectModels.length, 2);
  assert.equal(snap2.objectModels.find((o) => o.id === 'obj-1').name, 'Counter 60 Pro');
  assert.equal(snap2.objectVersions.find((v) => v.objectId === 'ext-1').variants.length, 1);
  assert.equal(snap2.materials.length, 0);
  assert.equal(snap2.materialDatas.length, 0);

  const snap3 = await catalogSyncMod.syncWorkspaceCatalog(wsId, userId, deps);
  assert.equal(snap3.objectModels.length, 1);
  assert.equal(snap3.objectModels[0].id, 'obj-1');
  assert.deepEqual(snap3.shortcutObjectIds, []);
});

test('offline project queuing preserves order, remaps temp IDs, and deduplicates retries idempotently', async () => {
  const { store, assets, network, syncManagerMod, projectOfflineRepoMod } = createSyncHarness({
    initialOnline: false,
  });

  let triggerCalls = 0;
  const repo = projectOfflineRepoMod.createProjectOfflineRepo({
    localStore: store,
    assetStore: assets,
    networkMonitor: network,
    triggerSync: () => {
      triggerCalls += 1;
    },
  });

  const created = await repo.saveNewProjectOfflineFirst({
    projectState: sampleState('v1'),
    name: 'Offline Kitchen',
    workspaceId: 'ws-1',
    creatorId: 'user-1',
    capturedThumbnail: { base64: 'AQID', bytes: new Uint8Array([1, 2, 3]) },
  });

  await repo.saveProjectVersionOfflineFirst({
    projectId: created.id,
    projectState: sampleState('v2'),
    creatorId: 'user-1',
  });

  await repo.renameProjectOfflineFirst(created.id, 'Offline Kitchen Final');

  assert.equal(triggerCalls, 0);
  const queued = await store.listOutbox();
  assert.equal(queued.length, 3);
  assert.deepEqual(
    queued.map((op) => op.opType),
    ['CREATE_PROJECT', 'CREATE_PROJECT_VERSION', 'CREATE_PROJECT_VERSION']
  );
  assert.equal(queued[0].payload.name, 'Offline Kitchen Final');

  const callOrder = [];
  let sceneUploadCount = 0;
  let versionPostAttempts = 0;
  let freshAuthCalls = 0;

  const manager = syncManagerMod.createSyncManager(
    {
      localStore: store,
      assetStore: assets,
      networkMonitor: network,
      ensureFreshAuth: async () => {
        freshAuthCalls += 1;
        return 'fresh-jwt-token';
      },
      blobUploader: {
        uploadSceneJson: async (_json, filename) => {
          sceneUploadCount += 1;
          return `https://storage.example.com/${sceneUploadCount}_${filename}`;
        },
        uploadThumbnail: async (_bytes, filename) => `https://storage.example.com/${filename}`,
      },
      apiClient: {
        createProject: async (body) => {
          callOrder.push(`CREATE:${body.clientId}`);
          return {
            id: 'server-proj-1',
            name: body.name,
            createdAt: '2026-11-25T12:00:00Z',
            lastUpdate: '2026-11-25T12:00:00Z',
            lastVersion: 0,
            workspaceId: body.workspaceId ?? null,
            creatorId: body.creatorId,
            clientId: body.clientId,
          };
        },
        createProjectVersion: async (projectId, body) => {
          callOrder.push(`VER:${projectId}:${body.baseVersion}:${body.clientId}`);
          versionPostAttempts += 1;
          if (versionPostAttempts === 1) {
            throw new Error('Network connection lost mid-request');
          }
          return {
            projectId,
            version: body.baseVersion + 1,
            fileURL: body.content,
            thumbnailURL: body.thumbnailURL ?? null,
            creatorId: body.creatorId,
            clientId: body.clientId,
            baseVersion: body.baseVersion,
            conflictResolvedAsNewVersion: false,
          };
        },
        renameProject: async (body) => {
          callOrder.push(`RENAME:${body.id}:${body.name}`);
        },
      },
    },
    {}
  );

  network.setOnline(true);
  const firstRun = await manager.triggerSync();
  assert.equal(freshAuthCalls, 1);
  assert.equal(firstRun.succeeded, 1);
  assert.equal(firstRun.deferred, 2);
  assert.equal(sceneUploadCount, 1);

  const afterFailureQueue = await store.listOutbox();
  assert.equal(afterFailureQueue.length, 2);
  assert.ok(afterFailureQueue[0].uploadedFileUrl);
  const retriedClientId = afterFailureQueue[0].clientId;

  const secondRun = await manager.triggerSync({ includeFailed: true });
  assert.equal(secondRun.succeeded, 2);
  assert.equal(sceneUploadCount, 2);
  assert.equal(await store.countPendingOutbox(), 0);
  assert.equal(await store.resolveMappedProjectId(created.id), 'server-proj-1');

  await repo.renameProjectOfflineFirst(created.id, 'Offline Kitchen Renamed');
  const renameRun = await manager.triggerSync();
  assert.equal(renameRun.succeeded, 1);

  const finalProject = await store.getProject('server-proj-1');
  assert.equal(finalProject.name, 'Offline Kitchen Renamed');
  assert.equal(finalProject.lastVersion, 2);
  assert.equal(finalProject.syncStatus, 'synced');

  const v1Calls = callOrder.filter((entry) => entry.includes(retriedClientId));
  assert.equal(v1Calls.length, 2);
  assert.ok(callOrder[callOrder.length - 1] === 'RENAME:server-proj-1:Offline Kitchen Renamed');
  manager.dispose();
});

test('SyncManager handles server version conflicts non-destructively and shifts subsequent baseVersion', async () => {
  const { store, assets, network, syncManagerMod, projectOfflineRepoMod } = createSyncHarness({
    initialOnline: false,
  });

  await store.saveProject({
    id: 'proj-existing',
    name: 'Existing Project',
    createdAt: '2026-11-25T09:00:00Z',
    lastUpdate: '2026-11-25T09:00:00Z',
    lastVersion: 1,
    workspaceId: 'ws-1',
    creatorId: 'user-1',
    syncStatus: 'synced',
  });

  const repo = projectOfflineRepoMod.createProjectOfflineRepo({
    localStore: store,
    assetStore: assets,
    networkMonitor: network,
    triggerSync: () => {},
  });

  await repo.saveProjectVersionOfflineFirst({
    projectId: 'proj-existing',
    projectState: sampleState('offline-1'),
    creatorId: 'user-1',
  });
  await repo.saveProjectVersionOfflineFirst({
    projectId: 'proj-existing',
    projectState: sampleState('offline-2'),
    creatorId: 'user-1',
  });

  const recordedConflicts = [];
  const receivedBaseVersions = [];
  let serverLastVersion = 2;

  const manager = syncManagerMod.createSyncManager(
    {
      localStore: store,
      assetStore: assets,
      networkMonitor: network,
      ensureFreshAuth: async () => 'token',
      blobUploader: {
        uploadSceneJson: async () => 'https://storage.example.com/scene.json',
        uploadThumbnail: async () => 'https://storage.example.com/thumb.png',
      },
      apiClient: {
        createProject: async () => {
          throw new Error('unused');
        },
        createProjectVersion: async (projectId, body) => {
          receivedBaseVersions.push(body.baseVersion);
          const conflict = body.baseVersion < serverLastVersion;
          serverLastVersion += 1;
          return {
            projectId,
            version: serverLastVersion,
            fileURL: body.content,
            creatorId: body.creatorId,
            clientId: body.clientId,
            baseVersion: body.baseVersion,
            conflictResolvedAsNewVersion: conflict,
          };
        },
        renameProject: async () => {},
      },
    },
    {
      onConflictResolved: (notice) => recordedConflicts.push(notice),
    }
  );

  network.setOnline(true);
  const run = await manager.triggerSync();
  assert.equal(run.succeeded, 2);
  assert.deepEqual(receivedBaseVersions, [1, 3]);
  assert.equal(recordedConflicts.length, 1);
  assert.equal(recordedConflicts[0].version, 3);

  const syncedProject = await store.getProject('proj-existing');
  assert.equal(syncedProject.lastVersion, 4);
  assert.equal(syncedProject.conflictNotice.version, 3);
  manager.dispose();
});

test('Native SQLite LocalStore and FileSystem AssetStore contracts work end-to-end', async () => {
  const tables = new Map();
  const getTable = (name) => {
    if (!tables.has(name)) tables.set(name, []);
    return tables.get(name);
  };
  let outboxSeq = 1;

  const mockDb = {
    async execAsync() {},
    async withTransactionAsync(task) {
      await task();
    },
    async runAsync(sql, ...params) {
      const normalized = sql.trim();
      if (normalized.startsWith('INSERT OR REPLACE INTO session_cache')) {
        const rows = getTable('session_cache').filter((r) => r.id !== params[0]);
        rows.push({ id: params[0], json: params[1] });
        tables.set('session_cache', rows);
      } else if (normalized.startsWith('INSERT OR REPLACE INTO projects')) {
        const rows = getTable('projects').filter((r) => r.id !== params[0]);
        rows.push({
          id: params[0],
          workspaceId: params[1],
          creatorId: params[2],
          clientId: params[3],
          syncStatus: params[4],
          json: params[5],
        });
        tables.set('projects', rows);
      } else if (normalized.startsWith('DELETE FROM projects WHERE id = ?')) {
        tables.set(
          'projects',
          getTable('projects').filter((r) => r.id !== params[0])
        );
      } else if (normalized.startsWith('INSERT OR REPLACE INTO id_mappings')) {
        const rows = getTable('id_mappings').filter((r) => r.localId !== params[0]);
        rows.push({ localId: params[0], serverId: params[1] });
        tables.set('id_mappings', rows);
      } else if (normalized.startsWith('INSERT OR REPLACE INTO project_versions')) {
        const rows = getTable('project_versions').filter((r) => r.key !== params[0]);
        rows.push({
          key: params[0],
          projectId: params[1],
          version: params[2],
          clientId: params[3],
          json: params[4],
        });
        tables.set('project_versions', rows);
      } else if (normalized.startsWith('DELETE FROM project_versions WHERE projectId = ?')) {
        tables.set(
          'project_versions',
          getTable('project_versions').filter((r) => r.projectId !== params[0])
        );
      } else if (normalized.startsWith('INSERT INTO outbox')) {
        getTable('outbox').push({
          seq: outboxSeq++,
          id: params[0],
          entityId: params[1],
          status: params[2],
          nextRetryAt: params[3],
          json: params[4],
        });
      } else if (normalized.startsWith('UPDATE outbox SET entityId = ?, json = ? WHERE seq = ?')) {
        for (const r of getTable('outbox')) {
          if (r.seq === params[2]) {
            r.entityId = params[0];
            r.json = params[1];
          }
        }
      } else if (normalized.startsWith('DELETE FROM outbox WHERE id = ?')) {
        tables.set(
          'outbox',
          getTable('outbox').filter((r) => r.id !== params[0])
        );
      } else if (normalized.startsWith('INSERT OR REPLACE INTO asset_index')) {
        const rows = getTable('asset_index').filter((r) => r.cacheKey !== params[0]);
        rows.push({
          cacheKey: params[0],
          remoteUrl: params[1],
          localPath: params[2],
          sizeBytes: params[3],
          json: params[4],
        });
        tables.set('asset_index', rows);
      } else if (normalized.startsWith('DELETE FROM asset_index WHERE cacheKey = ?')) {
        tables.set(
          'asset_index',
          getTable('asset_index').filter((r) => r.cacheKey !== params[0])
        );
      }
    },
    async getFirstAsync(sql, ...params) {
      const all = await this.getAllAsync(sql, ...params);
      return all[0] ?? null;
    },
    async getAllAsync(sql, ...params) {
      const normalized = sql.trim();
      if (normalized.startsWith('SELECT json FROM session_cache WHERE id = ?')) {
        return getTable('session_cache').filter((r) => r.id === params[0]);
      }
      if (normalized.startsWith('SELECT serverId FROM id_mappings WHERE localId = ?')) {
        return getTable('id_mappings').filter((r) => r.localId === params[0]);
      }
      if (normalized.startsWith('SELECT json FROM projects WHERE id = ?')) {
        return getTable('projects').filter((r) => r.id === params[0]);
      }
      if (normalized.startsWith('SELECT json FROM projects')) {
        return getTable('projects');
      }
      if (normalized.startsWith('SELECT json FROM project_versions WHERE projectId = ?')) {
        return getTable('project_versions')
          .filter((r) => r.projectId === params[0])
          .sort((a, b) => a.version - b.version);
      }
      if (normalized.startsWith('SELECT seq FROM outbox WHERE id = ?')) {
        return getTable('outbox').filter((r) => r.id === params[0]);
      }
      if (normalized.startsWith('SELECT seq, json FROM outbox WHERE entityId = ?')) {
        return getTable('outbox').filter((r) => r.entityId === params[0]);
      }
      if (normalized.startsWith('SELECT seq, json FROM outbox ORDER BY seq ASC')) {
        return [...getTable('outbox')].sort((a, b) => a.seq - b.seq);
      }
      if (normalized.startsWith('SELECT COUNT(*) as count FROM outbox')) {
        return [{ count: getTable('outbox').length }];
      }
      if (normalized.startsWith('SELECT json FROM asset_index WHERE cacheKey = ?')) {
        return getTable('asset_index').filter((r) => r.cacheKey === params[0]);
      }
      if (normalized.startsWith('SELECT json FROM asset_index')) {
        return getTable('asset_index');
      }
      return [];
    },
  };

  const nativeLocalMod = loadTypeScript('services/offline/localStore.native.ts', {
    'expo-sqlite': {},
    './inMemoryStore': inMemoryStoreMod,
    './types': offlineTypes,
  });
  const nativeStore = nativeLocalMod.createNativeLocalStore(async () => mockDb);

  await nativeStore.saveProject({
    id: 'local-1',
    name: 'Tablet Project',
    createdAt: '2026-11-25T10:00:00Z',
    lastUpdate: '2026-11-25T10:00:00Z',
    lastVersion: 1,
    workspaceId: 'ws-1',
    creatorId: 'u-1',
    syncStatus: 'pending',
    isLocalOnly: true,
  });
  await nativeStore.enqueueOutbox({
    id: 'op-1',
    opType: 'CREATE_PROJECT_VERSION',
    workspaceScopeKey: 'ws-1',
    entityId: 'local-1',
    clientId: 'cli-1',
    payload: {
      creatorId: 'u-1',
      localVersion: 1,
      baseVersion: 0,
      sceneJson: '{}',
      filename: 'p.json',
    },
    status: 'pending',
    attempts: 0,
    nextRetryAt: 0,
    createdAt: '2026-11-25T10:00:00Z',
  });
  await nativeStore.remapProjectId('local-1', 'srv-1', {
    id: 'srv-1',
    name: 'Tablet Project',
    createdAt: '2026-11-25T10:00:00Z',
    lastUpdate: '2026-11-25T10:00:00Z',
    lastVersion: 1,
    workspaceId: 'ws-1',
    creatorId: 'u-1',
    syncStatus: 'pending',
  });
  assert.equal(await nativeStore.resolveMappedProjectId('local-1'), 'srv-1');
  const remappedOps = await nativeStore.listOutbox();
  assert.equal(remappedOps[0].entityId, 'srv-1');

  const files = new Map();
  let downloads = 0;
  const mockFs = {
    documentDirectory: 'file:///app-docs/',
    async getInfoAsync(uri) {
      const content = files.get(uri);
      return content ? { exists: true, size: content.length } : { exists: false };
    },
    async makeDirectoryAsync(uri) {
      files.set(uri, new Uint8Array(0));
    },
    async downloadAsync(_remoteUrl, tempUri) {
      downloads += 1;
      files.set(tempUri, new Uint8Array([10, 20, 30, 40]));
      return { uri: tempUri, status: 200 };
    },
    async moveAsync({ from, to }) {
      const data = files.get(from);
      files.delete(from);
      files.set(to, data);
    },
    async readAsStringAsync(uri) {
      return base64Js.fromByteArray(files.get(uri));
    },
    async writeAsStringAsync(uri, contents) {
      files.set(uri, base64Js.toByteArray(contents));
    },
    async deleteAsync(uri) {
      files.delete(uri);
    },
  };

  const nativeAssetMod = loadTypeScript('services/offline/assetStore.native.ts', {
    'expo-file-system': { documentDirectory: 'file:///app-docs/', EncodingType: { Base64: 'base64', UTF8: 'utf8' } },
    'base64-js': base64Js,
    './types': offlineTypes,
  });

  let isOnlineFlag = true;
  let isDeviceOnlineFlag = true;
  const nativeAssets = nativeAssetMod.createNativeAssetStore(
    nativeStore,
    {
      isOnline: () => isOnlineFlag && isDeviceOnlineFlag,
      isDeviceOnline: () => isDeviceOnlineFlag,
      isApiReachable: () => isOnlineFlag,
      getState: () => ({
        isOnline: isOnlineFlag && isDeviceOnlineFlag,
        isDeviceOnline: isDeviceOnlineFlag,
        isApiReachable: isOnlineFlag,
      }),
      subscribe: () => () => {},
      checkReachability: async () => isOnlineFlag && isDeviceOnlineFlag,
      reportApiFailure: () => {
        isOnlineFlag = false;
      },
      reportApiSuccess: () => {
        isOnlineFlag = true;
      },
    },
    mockFs
  );

  const localGlb = await nativeAssets.resolveAssetUri(
    'https://cdn.example.com/cabinet.glb',
    undefined,
    'ws-1'
  );
  assert.ok(localGlb.startsWith('file:///app-docs/offline-assets/'));
  assert.ok(localGlb.endsWith('.glb'));
  assert.equal(downloads, 1);

  isOnlineFlag = false;
  const cdnGlbWhileApiDown = await nativeAssets.resolveAssetUri(
    'https://cdn.example.com/door.glb',
    undefined,
    'ws-1'
  );
  assert.ok(cdnGlbWhileApiDown.startsWith('file:///app-docs/offline-assets/'));
  assert.equal(downloads, 2);

  isDeviceOnlineFlag = false;
  const offlineBytes = await nativeAssets.getAssetBytes('https://cdn.example.com/cabinet.glb');
  assert.deepEqual(Array.from(offlineBytes), [10, 20, 30, 40]);
  assert.equal(downloads, 2);

  await assert.rejects(
    () => nativeAssets.resolveAssetUri('https://cdn.example.com/uncached.glb', undefined, 'ws-1'),
    /Asset unavailable offline/
  );

  const stats = await nativeAssets.getCacheStats('ws-1');
  assert.equal(stats.assetCount, 2);
  assert.equal(stats.totalBytes, 8);

  await nativeAssets.clearWorkspaceAssets('ws-1');
  const clearedStats = await nativeAssets.getCacheStats('ws-1');
  assert.equal(clearedStats.assetCount, 0);
});

test('getCatalogSnapshotOfflineFirst falls back to cached snapshot when backend fetch fails', async () => {
  const { store, catalogSyncMod } = createSyncHarness({ initialOnline: true });
  const deps = {
    localStore: store,
    assetStore: new inMemoryStoreMod.InMemoryAssetStore(),
    networkMonitor: {
      isOnline: () => true,
      subscribe: () => () => {},
      checkReachability: async () => false,
    },
    fetchCatalogSync: async () => {
      throw new TypeError('Failed to fetch');
    },
  };

  const snapshot = await catalogSyncMod.getCatalogSnapshotOfflineFirst('ws-offline', 'user-1', { forceRefresh: true }, deps);
  assert.deepEqual(snapshot.objectModels, []);
  assert.deepEqual(snapshot.materials, []);
});

test('useObjectTemplates does not fetch public catalog on mount or poison modelsError when offline', async () => {
  let states = [];
  let stateCursor = 0;
  const effects = [];

  const mockReact = {
    useState(init) {
      const idx = stateCursor++;
      if (!(idx in states)) {
        states[idx] = typeof init === 'function' ? init() : init;
      }
      const setState = (val) => {
        states[idx] = typeof val === 'function' ? val(states[idx]) : val;
      };
      return [states[idx], setState];
    },
    useRef(init) {
      const idx = stateCursor++;
      if (!(idx in states)) {
        states[idx] = { current: init };
      }
      return states[idx];
    },
    useCallback(fn) {
      return fn;
    },
    useEffect(fn) {
      effects.push(fn);
    },
  };

  let publicFetchCalls = 0;
  let online = true;
  const hookMod = loadTypeScript('services/useFurnitureModels.ts', {
    react: mockReact,
    './AuthContext': { useAuth: () => ({ backendUserId: 'user-1' }) },
    './variants': variantsMod,
    './offline': { networkMonitor: { isOnline: () => online } },
    './api': {
      fetchPublicObjectModels: async () => {
        publicFetchCalls += 1;
        throw new TypeError('Failed to fetch');
      },
    },
    './offline/catalogSync': {
      getWorkspaceCatalogObjectsOfflineFirst: async () => ({
        objects: [],
        categories: [{ id: 'cat-1', categoryName: 'Base', parentCategoryId: null }],
        templates: [
          {
            id: 'obj-1',
            version: 1,
            name: 'Counter 60',
            modelUrl: 'https://cdn.example.com/obj1.glb',
            width: 0.6,
            height: 0.85,
            depth: 0.6,
          },
        ],
      }),
    },
  });

  stateCursor = 0;
  hookMod.useObjectTemplates('ws-1');
  for (const eff of effects.splice(0)) {
    eff();
  }
  await new Promise((r) => setTimeout(r, 10));

  stateCursor = 0;
  const afterMount = hookMod.useObjectTemplates('ws-1');
  assert.equal(publicFetchCalls, 0);
  assert.equal(afterMount.error, null);
  assert.equal(afterMount.isLoading, false);
  assert.equal(afterMount.objectTemplates.length, 1);

  await afterMount.refreshPublic();
  stateCursor = 0;
  const afterFailedPublic = hookMod.useObjectTemplates('ws-1');
  assert.equal(publicFetchCalls, 1);
  assert.equal(afterFailedPublic.error, null);
  assert.ok(afterFailedPublic.publicError instanceof TypeError);

  online = false;
  await afterFailedPublic.refreshPublic();
  assert.equal(publicFetchCalls, 1);
});

test('public/sw.js uses network-first with offline cache fallback for dev bundles instead of stale cache-first', async () => {
  const swSource = fs.readFileSync(
    path.resolve(path.dirname(require.resolve('../package.json')), 'public/sw.js'),
    'utf8'
  );

  const listeners = new Map();
  const cachesStore = new Map();
  let fetchResponder = async () => {
    throw new TypeError('Failed to fetch');
  };

  const selfMock = {
    location: { origin: 'http://localhost:8081' },
    addEventListener(type, handler) {
      listeners.set(type, handler);
    },
    skipWaiting() {},
    clients: { claim() {} },
  };

  const cachesMock = {
    async open(name) {
      if (!cachesStore.has(name)) {
        cachesStore.set(name, new Map());
      }
      const bucket = cachesStore.get(name);
      return {
        async match(req) {
          const key = typeof req === 'string' ? req : req.url;
          return bucket.get(key);
        },
        async put(req, res) {
          const key = typeof req === 'string' ? req : req.url;
          bucket.set(key, res);
        },
      };
    },
    async keys() {
      return [...cachesStore.keys()];
    },
    async delete(name) {
      return cachesStore.delete(name);
    },
  };

  vm.runInNewContext(swSource, {
    self: selfMock,
    caches: cachesMock,
    URL,
    Response,
    fetch: (...args) => fetchResponder(...args),
  });

  const makeResponse = (body) => ({
    ok: true,
    type: 'basic',
    body,
    clone() {
      return makeResponse(body);
    },
  });

  const bundleUrl = 'http://localhost:8081/node_modules/expo-router/entry.bundle?platform=web&dev=true';
  const dispatchFetch = async (url) => {
    let handledPromise = null;
    listeners.get('fetch')({
      request: { method: 'GET', mode: 'cors', url },
      respondWith(p) {
        handledPromise = p;
      },
    });
    return handledPromise;
  };

  fetchResponder = async () => makeResponse('bundle-v1');
  const first = await dispatchFetch(bundleUrl);
  assert.equal(first.body, 'bundle-v1');

  fetchResponder = async () => makeResponse('bundle-v2-with-offline-fixes');
  const second = await dispatchFetch(bundleUrl);
  assert.equal(second.body, 'bundle-v2-with-offline-fixes');

  fetchResponder = async () => {
    throw new TypeError('Failed to fetch');
  };
  const offlineFallback = await dispatchFetch(bundleUrl);
  assert.equal(offlineFallback.body, 'bundle-v2-with-offline-fixes');
});

test('BaseNetworkMonitor switches to offline on API failure while internet is up and recovers via health probe', async () => {
  const networkBaseMod = loadTypeScript('services/offline/networkBase.ts', {
    './types': offlineTypes,
  });

  let healthOk = false;
  let healthCalls = 0;
  const monitor = new networkBaseMod.BaseNetworkMonitor({
    initialDeviceOnline: true,
    apiBaseUrl: 'http://api.test',
    baseRetryDelayMs: 30,
    maxRetryDelayMs: 60,
    probeTimeoutMs: 500,
    fetchFn: async (url, init) => {
      healthCalls += 1;
      assert.equal(url, 'http://api.test/api/health');
      assert.equal(init.method, 'HEAD');
      if (!healthOk) {
        throw new TypeError('Failed to fetch');
      }
      return { ok: true, status: 200 };
    },
  });

  const onlineEvents = [];
  const stateEvents = [];
  monitor.subscribe((online) => onlineEvents.push(online));
  monitor.subscribeState((state) => stateEvents.push(state));

  assert.equal(monitor.isOnline(), true);
  assert.equal(monitor.isDeviceOnline(), true);
  assert.equal(monitor.isApiReachable(), true);

  monitor.reportApiFailure();
  assert.equal(monitor.isOnline(), false);
  assert.equal(monitor.isDeviceOnline(), true);
  assert.equal(monitor.isApiReachable(), false);
  assert.deepEqual(onlineEvents, [false]);
  assert.deepEqual(stateEvents[0], {
    isOnline: false,
    isDeviceOnline: true,
    isApiReachable: false,
  });

  await new Promise((r) => setTimeout(r, 50));
  assert.ok(healthCalls >= 1);
  assert.equal(monitor.isOnline(), false);

  healthOk = true;
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(monitor.isOnline(), true);
  assert.equal(monitor.isApiReachable(), true);
  assert.deepEqual(onlineEvents, [false, true]);

  monitor.dispose();
});

test('SyncManager stops processing queue when API becomes unreachable and resumes once API recovers', async () => {
  const { store, assets, network, syncManagerMod, projectOfflineRepoMod } = createSyncHarness({
    initialDeviceOnline: true,
    initialApiReachable: true,
  });

  const repo = projectOfflineRepoMod.createProjectOfflineRepo({
    localStore: store,
    assetStore: assets,
    networkMonitor: network,
    triggerSync: () => {},
  });

  await repo.saveNewProjectOfflineFirst({
    projectState: sampleState('p1'),
    name: 'Project 1',
    workspaceId: 'ws-1',
    creatorId: 'user-1',
  });
  await repo.saveNewProjectOfflineFirst({
    projectState: sampleState('p2'),
    name: 'Project 2',
    workspaceId: 'ws-1',
    creatorId: 'user-1',
  });

  let apiUp = false;
  let createCalls = 0;
  let blobUploadCalls = 0;

  const manager = syncManagerMod.createSyncManager({
    localStore: store,
    assetStore: assets,
    networkMonitor: network,
    ensureFreshAuth: async () => 'token',
    blobUploader: {
      uploadSceneJson: async (_json, filename) => {
        blobUploadCalls += 1;
        return `https://cdn.example.com/${filename}`;
      },
      uploadThumbnail: async () => 'https://cdn.example.com/thumb.png',
    },
    apiClient: {
      createProject: async (body) => {
        createCalls += 1;
        if (!apiUp) {
          network.reportApiFailure();
          throw new TypeError('Failed to fetch');
        }
        return {
          id: `srv-${createCalls}`,
          name: body.name,
          createdAt: '2026-11-30T12:00:00Z',
          lastUpdate: '2026-11-30T12:00:00Z',
          lastVersion: 0,
          workspaceId: body.workspaceId ?? null,
          creatorId: body.creatorId,
          clientId: body.clientId,
        };
      },
      createProjectVersion: async (projectId, body) => ({
        projectId,
        version: body.baseVersion + 1,
        fileURL: body.content,
        creatorId: body.creatorId,
        clientId: body.clientId,
        baseVersion: body.baseVersion,
        conflictResolvedAsNewVersion: false,
      }),
      renameProject: async () => {},
    },
  });

  const firstRun = await manager.triggerSync();
  assert.equal(createCalls, 1);
  assert.equal(blobUploadCalls, 0);
  assert.equal(network.isOnline(), false);
  assert.equal(network.isDeviceOnline(), true);
  assert.equal(firstRun.deferred, 4);

  const queuedWhileOffline = await store.listOutbox();
  assert.equal(queuedWhileOffline.length, 4);
  assert.equal(queuedWhileOffline[0].nextRetryAt, 0);

  apiUp = true;
  network.reportApiSuccess();
  const recoveryRun = await manager.triggerSync();
  assert.equal(recoveryRun.succeeded, 4);
  assert.equal(blobUploadCalls, 2);
  assert.equal(await store.countPendingOutbox(), 0);
  manager.dispose();
});

test('loadProjectOfflineFirst loads scene JSON from cached CDN fileURL when API is unreachable but internet is available', async () => {
  const { store, assets, network, projectOfflineRepoMod } = createSyncHarness({
    initialDeviceOnline: true,
    initialApiReachable: false,
  });

  await store.saveProject({
    id: 'proj-cdn',
    name: 'CDN Fallback Project',
    createdAt: '2026-11-30T10:00:00Z',
    lastUpdate: '2026-11-30T10:00:00Z',
    lastVersion: 1,
    workspaceId: 'ws-1',
    creatorId: 'user-1',
    syncStatus: 'synced',
  });
  await store.saveProjectVersion({
    key: 'proj-cdn:1',
    projectId: 'proj-cdn',
    version: 1,
    fileURL: 'https://storage.googleapis.com/designer/proj-cdn-v1.json',
    thumbnailURL: null,
    sceneJson: null,
    creatorId: 'user-1',
    syncStatus: 'synced',
    updatedAt: '2026-11-30T10:00:00Z',
  });

  const originalFetch = global.fetch;
  let fetchedUrl = null;
  global.fetch = async (url) => {
    fetchedUrl = url;
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify(sampleState('from-cdn')),
    };
  };

  try {
    const repo = projectOfflineRepoMod.createProjectOfflineRepo({
      localStore: store,
      assetStore: assets,
      networkMonitor: network,
      triggerSync: () => {},
    });

    const loaded = await repo.loadProjectOfflineFirst('proj-cdn');
    assert.equal(fetchedUrl, 'https://storage.googleapis.com/designer/proj-cdn-v1.json');
    assert.equal(loaded.project.id, 'proj-cdn');
    assert.equal(loaded.projectState.instances[0].id, 'inst-from-cdn');

    const persisted = await store.getProjectVersion('proj-cdn', 1);
    assert.ok(persisted.sceneJson);
  } finally {
    global.fetch = originalFetch;
  }
});

test('api.ts reports API unreachability on network errors and 503s, and recovery on reachable responses', async () => {
  const { network } = createSyncHarness({ initialOnline: true });
  const apiMod = loadTypeScript('services/api.ts', {
    './firebaseConfig': { auth: { currentUser: { getIdToken: async () => 'jwt-token' } } },
    './offline': { networkMonitor: network },
  });

  const originalFetch = global.fetch;
  try {
    global.fetch = async () => {
      throw new TypeError('Failed to fetch');
    };
    await assert.rejects(() => apiMod.fetchAllWorkspaces(), TypeError);
    assert.equal(network.isOnline(), false);
    assert.equal(network.isDeviceOnline(), true);
    assert.equal(network.isApiReachable(), false);

    global.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => [],
    });
    await apiMod.fetchAllWorkspaces();
    assert.equal(network.isOnline(), true);
    assert.equal(network.isApiReachable(), true);

    global.fetch = async () => ({
      ok: false,
      status: 503,
      json: async () => ({}),
    });
    await assert.rejects(() => apiMod.fetchAllWorkspaces(), /503/);
    assert.equal(network.isOnline(), false);
    assert.equal(network.isApiReachable(), false);

    global.fetch = async () => ({
      ok: false,
      status: 404,
      json: async () => ({}),
    });
    await assert.rejects(() => apiMod.fetchAccess(null), /permisos/);
    assert.equal(network.isOnline(), true);
    assert.equal(network.isApiReachable(), true);
  } finally {
    global.fetch = originalFetch;
  }
});

test('offline mode defaults to enabled and preserves explicit opt-out across catalog syncs', async () => {
  assert.equal(offlineTypes.DEFAULT_OFFLINE_MODE_ENABLED, true);
  assert.equal(offlineTypes.resolveWorkspaceOfflineEnabled(null), true);
  assert.equal(offlineTypes.resolveWorkspaceOfflineEnabled(undefined), true);
  assert.equal(
    offlineTypes.resolveWorkspaceOfflineEnabled({
      scopeKey: 'ws-1',
      workspaceId: 'ws-1',
      lastCatalogSyncUtc: null,
      lastPreparedAtUtc: null,
      preparedAssetCount: 0,
      preparedBytes: 0,
    }),
    true
  );
  assert.equal(
    offlineTypes.resolveWorkspaceOfflineEnabled({
      scopeKey: 'ws-1',
      workspaceId: 'ws-1',
      offlineEnabled: false,
      lastCatalogSyncUtc: null,
      lastPreparedAtUtc: '2026-11-30T10:00:00Z',
      preparedAssetCount: 0,
      preparedBytes: 0,
    }),
    false
  );

  const { store, assets, network, catalogSyncMod } = createSyncHarness({ initialOnline: true });
  const emptyDelta = (workspaceId) => ({
    serverTimestampUtc: '2026-11-30T12:00:00.000Z',
    workspaceId,
    isFullSnapshot: true,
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
    deletedObjectIds: [],
    deletedObjectVersions: [],
    deletedObjectVariantIds: [],
    deletedObjectMaterialTypes: [],
    deletedObjectCategoryIds: [],
    deletedMaterialIds: [],
    deletedMaterialDatas: [],
    deletedMaterialTypeIds: [],
    deletedMaterialCategoryIds: [],
    removedShortcutObjectIds: [],
    removedShortcutMaterialIds: [],
  });

  const deps = {
    localStore: store,
    assetStore: assets,
    networkMonitor: network,
    fetchCatalogSync: async (wid) => emptyDelta(wid ?? null),
  };

  await catalogSyncMod.syncWorkspaceCatalog('ws-default', 'user-1', deps);
  const defaultMeta = await store.getSyncMeta('ws-default');
  assert.equal(defaultMeta.offlineEnabled, true);

  await store.saveSyncMeta({
    scopeKey: 'ws-optout',
    workspaceId: 'ws-optout',
    offlineEnabled: false,
    lastCatalogSyncUtc: null,
    lastPreparedAtUtc: null,
    preparedAssetCount: 0,
    preparedBytes: 0,
  });
  await catalogSyncMod.syncWorkspaceCatalog('ws-optout', 'user-1', deps);
  const optOutMeta = await store.getSyncMeta('ws-optout');
  assert.equal(optOutMeta.offlineEnabled, false);
});

test('listProjectsForWorkspace caches project thumbnails by default and skips caching when offline mode is disabled', async () => {
  const { store, network, projectOfflineRepoMod } = createSyncHarness({
    initialDeviceOnline: true,
    initialApiReachable: false,
  });

  const resolveCalls = [];
  const trackingAssets = {
    async hasAsset() {
      return false;
    },
    async resolveAssetUri(remoteUrl, _cacheKey, workspaceScopeKey) {
      resolveCalls.push({ remoteUrl, workspaceScopeKey });
      return `cached://${remoteUrl}`;
    },
  };

  await store.saveProject({
    id: 'proj-default',
    name: 'Default Workspace Project',
    createdAt: '2026-11-30T10:00:00Z',
    lastUpdate: '2026-11-30T10:00:00Z',
    lastVersion: 1,
    workspaceId: 'ws-default',
    creatorId: 'user-1',
    syncStatus: 'synced',
    latestThumbnailUri: 'https://cdn.example.com/default-thumb.png',
  });
  await store.saveProject({
    id: 'proj-optout',
    name: 'Opt-out Workspace Project',
    createdAt: '2026-11-30T10:00:00Z',
    lastUpdate: '2026-11-30T10:00:00Z',
    lastVersion: 1,
    workspaceId: 'ws-optout',
    creatorId: 'user-1',
    syncStatus: 'synced',
    latestThumbnailUri: 'https://cdn.example.com/optout-thumb.png',
  });
  await store.saveSyncMeta({
    scopeKey: 'ws-optout',
    workspaceId: 'ws-optout',
    offlineEnabled: false,
    lastCatalogSyncUtc: null,
    lastPreparedAtUtc: null,
    preparedAssetCount: 0,
    preparedBytes: 0,
  });

  const repo = projectOfflineRepoMod.createProjectOfflineRepo({
    localStore: store,
    assetStore: trackingAssets,
    networkMonitor: network,
    triggerSync: () => {},
  });

  const defaultRes = await repo.listProjectsForWorkspace('ws-default');
  assert.equal(
    defaultRes.thumbnails['proj-default'],
    'cached://https://cdn.example.com/default-thumb.png'
  );
  assert.deepEqual(resolveCalls, [
    {
      remoteUrl: 'https://cdn.example.com/default-thumb.png',
      workspaceScopeKey: 'ws-default',
    },
  ]);

  const optOutRes = await repo.listProjectsForWorkspace('ws-optout');
  assert.equal(
    optOutRes.thumbnails['proj-optout'],
    'https://cdn.example.com/optout-thumb.png'
  );
  assert.equal(resolveCalls.length, 1);
});

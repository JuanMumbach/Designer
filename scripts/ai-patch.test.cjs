const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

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

const exprEngine = loadTypeScript('services/parametricExpression.ts');
const parametricModel = loadTypeScript('services/parametricModel.ts', {
  './parametricExpression': exprEngine,
});
const budget = loadTypeScript('services/budget.ts');
const materialParts = loadTypeScript('services/materialParts.ts', {
  './budget': budget,
});
const variants = loadTypeScript('services/variants.ts', {
  './budget': budget,
  './materialParts': materialParts,
  './parametricModel': parametricModel,
});
const defaultDesignMaterials = require('../config/defaultDesignMaterials.json');
const defaultCountertopSurfaces = require('../config/defaultCountertopSurfaces.json');
const designMaterialDefaults = loadTypeScript('services/designMaterialDefaults.ts', {
  '../config/defaultDesignMaterials.json': defaultDesignMaterials,
});
const glbParts = loadTypeScript('services/glbParts.ts');
const countertopSurfaces = loadTypeScript('services/countertopSurfaces.ts', {
  '../config/defaultCountertopSurfaces.json': defaultCountertopSurfaces,
  './designMaterialDefaults': designMaterialDefaults,
  './glbParts': glbParts,
});
const furnitureModels = loadTypeScript('services/useFurnitureModels.ts', {
  react: require('react'),
  './countertopSurfaces': countertopSurfaces,
  './variants': variants,
});

const schema = loadTypeScript('services/aiPatch/schema.ts', {
  '../../config/defaultDesignMaterials.json': defaultDesignMaterials,
});
const catalogIndex = loadTypeScript('services/aiPatch/catalogIndex.ts', {
  '../../config/defaultDesignMaterials.json': defaultDesignMaterials,
  '../parametricModel': parametricModel,
  '../useFurnitureModels': furnitureModels,
  '../variants': variants,
});
const contextExport = loadTypeScript('services/aiPatch/contextExport.ts', {
  './schema': schema,
});
const patchExecutor = loadTypeScript('services/aiPatch/patchExecutor.ts', {
  'three/src/math/MathUtils.js': { generateUUID: () => 'generated-uuid-1' },
  '../countertopSurfaces': countertopSurfaces,
  '../parametricModel': parametricModel,
  '../variants': variants,
  './schema': schema,
});
const patchFormatter = loadTypeScript('services/aiPatch/patchFormatter.ts');

const sampleTemplates = [
  {
    id: 'mod_base_80',
    version: 2,
    name: 'Base Cabinet 80',
    modelUrl: 'https://cdn/base.json',
    width: 0.8,
    height: 0.85,
    depth: 0.6,
    objectProperties: { geometryType: 'parametric', movingBehaviour: 'counter' },
  },
  {
    id: 'mod_wall_60',
    version: 1,
    name: 'Wall Cabinet 60',
    modelUrl: 'https://cdn/wall.glb',
    width: 0.6,
    height: 0.7,
    depth: 0.35,
  },
];

const sampleState = {
  room: {
    width: 4,
    height: 2.7,
    depth: 3,
    leftWall: true,
    rightWall: true,
  },
  objects: [
    {
      id: 'inst_1',
      modelId: 'mod_base_80',
      version: 2,
      name: 'Base Cabinet 80',
      position: [0.4, 0, 0.3],
      rotation: 0,
      dimensions: [0.8, 0.85, 0.6],
      color: '#ffffff',
      modelUrl: 'https://cdn/base.json',
      parametricValues: { width: 800 },
    },
  ],
  globalMaterials: { casco: 'mat_white' },
  defaultHandleType: 'perfil-j',
};

test('parseAiPatchJson strips markdown json fences and rejects invalid syntax', () => {
  const fenced = '```json\n{"version":1,"scope":"project","summary":"ok","actions":[]}\n```';
  const parsed = schema.parseAiPatchJson(fenced);
  assert.equal(parsed.error, undefined);
  assert.equal(parsed.value.version, 1);

  const bad = schema.parseAiPatchJson('{not valid json');
  assert.ok(bad.error);
});

test('validateProjectPatch accepts valid actions and rejects invalid IDs or bounds', () => {
  const ctx = {
    instanceIds: new Set(['inst_1']),
    modelIds: new Set(['mod_base_80', 'mod_wall_60']),
    materialIds: new Set(['mat_white', 'mat_oak']),
  };

  const valid = schema.validateProjectPatch(
    {
      version: 1,
      scope: 'project',
      summary: 'Move cabinet and update room',
      actions: [
        { type: 'update_room', patch: { width: 4.5 } },
        { type: 'update_instance', instanceId: 'inst_1', patch: { rotationDeg: 90, materialOverrides: { '1': 'mat_oak' } } },
        { type: 'add_instance', modelId: 'mod_wall_60', position: [1, 1.5, 0.2], rotationDeg: -90 },
      ],
    },
    ctx
  );
  assert.equal(valid.valid, true);
  assert.equal(valid.errors.length, 0);

  const invalid = schema.validateProjectPatch(
    {
      version: 2,
      scope: 'project',
      summary: '',
      actions: [
        { type: 'update_room', patch: { width: 500 } },
        { type: 'update_instance', instanceId: 'missing_id', patch: { position: [0, 0, 0] } },
        { type: 'add_instance', modelId: 'unknown_model', position: [0, 0, 0] },
        { type: 'set_global_materials', materials: { frente: 'unknown_mat' } },
      ],
    },
    ctx
  );
  assert.equal(invalid.valid, false);
  assert.ok(invalid.errors.length >= 5);
});

test('applyProjectPatch mutates immutably, converts degrees to radians, and supports rollback', () => {
  const rollback = patchExecutor.cloneProjectPatchState(sampleState);
  const patch = {
    version: 1,
    scope: 'project',
    summary: 'Rotate inst_1 90 deg, add wall cabinet, set global material',
    actions: [
      { type: 'update_instance', instanceId: 'inst_1', patch: { rotationDeg: 90, position: [0.5, 0, 0.3] } },
      { type: 'add_instance', modelId: 'mod_wall_60', name: 'Upper 60', position: [1.2, 1.5, 0.2], rotationDeg: 180 },
      { type: 'set_global_materials', materials: { frente: 'mat_oak', casco: null } },
      { type: 'set_default_handle_type', handleType: 'gola' },
    ],
  };

  const result = patchExecutor.applyProjectPatch(sampleState, patch, {
    objectTemplates: sampleTemplates,
    createId: () => 'new_inst_1',
  });

  assert.equal(sampleState.objects.length, 1);
  assert.equal(sampleState.objects[0].rotation, 0);

  assert.equal(result.nextState.objects.length, 2);
  assert.ok(Math.abs(result.nextState.objects[0].rotation - Math.PI / 2) < 1e-6);
  assert.equal(result.nextState.objects[1].id, 'new_inst_1');
  assert.ok(Math.abs(result.nextState.objects[1].rotation - Math.PI) < 1e-6);
  assert.deepEqual(result.nextState.globalMaterials, { frente: 'mat_oak' });
  assert.equal(result.nextState.defaultHandleType, 'gola');

  assert.deepEqual(rollback, sampleState);
});

test('buildCompactProjectContext exports rotationDeg and strips modelUrl', () => {
  const ctx = contextExport.buildCompactProjectContext({
    projectId: 'proj_1',
    projectName: 'Kitchen',
    room: sampleState.room,
    objects: [{ ...sampleState.objects[0], rotation: Math.PI / 2 }],
    globalMaterials: sampleState.globalMaterials,
    defaultHandleType: sampleState.defaultHandleType,
  });

  assert.equal(ctx.contextType, 'project');
  assert.equal(ctx.instances[0].rotationDeg, 90);
  assert.equal('modelUrl' in ctx.instances[0], false);
});

test('buildCatalogIndex strips URLs and tracks cached vs skipped parametric definitions', () => {
  const snapshot = {
    objectModels: [
      { id: 'mod_p1', name: 'Param 1', lastVersion: 1, categoryId: 'cat_1' },
      { id: 'mod_p2', name: 'Param 2', lastVersion: 1, categoryId: 'cat_1' },
    ],
    objectVersions: [
      { objectId: 'mod_p1', version: 1, fileURL: 'https://cdn/p1.json', thumbnailURL: 'https://cdn/t1.png', sizeX: 0.8, sizeY: 0.85, sizeZ: 0.6, objectProperties: 'geometryType:parametric', variants: [] },
      { objectId: 'mod_p2', version: 1, fileURL: 'https://cdn/p2.json', thumbnailURL: 'https://cdn/t2.png', sizeX: 0.6, sizeY: 0.7, sizeZ: 0.35, objectProperties: 'geometryType:parametric', variants: [] },
    ],
    objectVariants: [],
    objectMaterialTypes: [{ objectModelId: 'mod_p1', version: 1, slot: 0, materialTypeId: 'mt_1' }],
    objectCategories: [{ id: 'cat_1', categoryName: 'Counters' }],
    materials: [{ id: 'mat_oak', name: 'Oak', categoryId: 'mc_1', typeId: 'mt_1', pricePerSquareMeter: 100 }],
    materialDatas: [],
    materialTypes: [{ id: 'mt_1', name: 'Melamine' }],
    materialCategories: [{ id: 'mc_1', categoryName: 'Woods' }],
    shortcutObjectIds: [],
    shortcutMaterialIds: [],
  };

  const cachedDefs = new Map([
    ['mod_p1:1', { schemaVersion: 1, units: 'mm', variables: [{ key: 'width', label: 'Width', defaultValue: 800 }], slots: [{ slot: 0, name: 'Body' }], boards: [] }],
  ]);

  const doc = catalogIndex.buildCatalogIndex(snapshot, {
    workspaceId: 'ws_1',
    cachedParametricDefs: cachedDefs,
    nowIso: '2026-12-12T00:00:00.000Z',
  });

  assert.equal(doc.stats.modelCount, 2);
  assert.equal(doc.stats.parametricModelsWithCachedDefs, 1);
  assert.equal(doc.stats.parametricModelsSkippedDefs, 1);
  assert.equal('fileURL' in doc.models[0], false);
  assert.equal(doc.models[0].parametricUnits, 'mm');
  assert.equal(doc.models[0].parametricVariables[0].key, 'width');
  assert.equal(doc.models[0].materialSlots[0].name, 'Body');
});

test('validateProjectPatch rejects manual dimensions on add_instance and update_instance', () => {
  const ctx = {
    instanceIds: new Set(['inst_1']),
    modelIds: new Set(['mod_base_80', 'mod_wall_60']),
    materialIds: new Set(['mat_white']),
  };

  const result = schema.validateProjectPatch(
    {
      version: 1,
      scope: 'project',
      summary: 'Attempt manual dimensions',
      actions: [
        { type: 'add_instance', modelId: 'mod_wall_60', position: [0, 0, 0], dimensions: [0.9, 0.7, 0.35] },
        { type: 'update_instance', instanceId: 'inst_1', patch: { dimensions: [0.9, 0.85, 0.6] } },
      ],
    },
    ctx
  );

  assert.equal(result.valid, false);
  assert.equal(result.errors.length, 2);
  assert.match(result.errors[0], /dimensions cannot be set manually/i);
  assert.match(result.errors[1], /dimensions cannot be modified manually/i);
});

test('applyProjectPatch recomputes parametric dimensions from parametricValues', () => {
  const def = {
    schemaVersion: 1,
    units: 'mm',
    variables: [
      { key: 'width', label: 'Width', defaultValue: 600 },
      { key: 'height', label: 'Height', defaultValue: 880 },
      { key: 'depth', label: 'Depth', defaultValue: 580 },
    ],
    sizeExpressions: { width: 'width', height: 'height', depth: 'depth' },
    boards: [],
  };

  const result = patchExecutor.applyProjectPatch(
    sampleState,
    {
      version: 1,
      scope: 'project',
      summary: 'Resize parametric cabinet to 900mm',
      actions: [
        { type: 'update_instance', instanceId: 'inst_1', patch: { parametricValues: { width: 900 } } },
      ],
    },
    {
      objectTemplates: sampleTemplates,
      parametricDefinitions: new Map([['mod_base_80:2', def]]),
    }
  );

  assert.equal(result.nextState.objects[0].parametricValues.width, 900);
  assert.deepEqual(result.nextState.objects[0].dimensions, [0.9, 0.88, 0.58]);
});

test('formatProjectPatchSummary produces human-readable lines', () => {
  const lines = patchFormatter.formatProjectPatchSummary(
    {
      version: 1,
      scope: 'project',
      summary: 'Test',
      actions: [
        { type: 'update_room', patch: { width: 5 } },
        { type: 'delete_instance', instanceId: 'inst_1' },
      ],
    },
    { objects: sampleState.objects, objectTemplates: sampleTemplates }
  );
  assert.equal(lines.length, 2);
  assert.match(lines[0], /width=5m/);
  assert.match(lines[1], /Delete "Base Cabinet 80"/);
});

test('buildCompactProjectContext always includes walls object skeleton for empty room', () => {
  const ctx = contextExport.buildCompactProjectContext({
    room: { width: 3.7, height: 2.6, depth: 3.2, leftWall: true, rightWall: true },
    objects: [],
    globalMaterials: {},
    defaultHandleType: null,
  });
  assert.deepEqual(ctx.room.walls, { back: {}, left: {}, right: {} });
});

test('validateProjectPatch normalizes string wall materialId and rejects unknown wall materialId', () => {
  const ctx = {
    instanceIds: new Set(['inst_1']),
    modelIds: new Set(['mod_base_80']),
    materialIds: new Set(['mat_tile']),
  };
  const validPatch = {
    version: 1,
    scope: 'project',
    summary: 'Wall shorthand',
    actions: [
      { type: 'update_room', patch: { walls: { back: 'mat_tile', left: { materialId: 'mat_tile' } } } },
    ],
  };
  const ok = schema.validateProjectPatch(validPatch, ctx);
  assert.equal(ok.valid, true);
  assert.deepEqual(ok.patch.actions[0].patch.walls.back, { materialId: 'mat_tile' });

  const bad = schema.validateProjectPatch(
    {
      version: 1,
      scope: 'project',
      summary: 'Bad wall',
      actions: [
        { type: 'update_room', patch: { walls: { back: 'unknown_mat', left: 123 } } },
      ],
    },
    ctx
  );
  assert.equal(bad.valid, false);
  assert.equal(bad.errors.length, 2);
  assert.match(bad.errors[0], /does not exist in catalog/i);
  assert.match(bad.errors[1], /must be an object/i);
});

test('buildCatalogIndex exports mountType and cutout for countertop models', () => {
  const doc = catalogIndex.buildCatalogIndex({
    objectCategories: [],
    materialCategories: [],
    materialTypes: [],
    materials: [],
    objectMaterialTypes: [],
    objectModels: [{ id: 'sink_1', name: 'Bacha z52', lastVersion: 1 }],
    objectVersions: [
      {
        objectId: 'sink_1',
        version: 1,
        sizeX: 0.52,
        sizeY: 0.2,
        sizeZ: 0.37,
        fileURL: 'https://cdn/sink.glb',
        objectProperties: JSON.stringify({
          movingBehaviour: 'countertop',
          mountType: 'under-mount',
          cutout: { width: 0.5, depth: 0.35, offsetX: 0, offsetY: -0.01, offsetZ: 0 },
        }),
      },
    ],
  });
  assert.equal(doc.models[0].movingBehaviour, 'countertop');
  assert.equal(doc.models[0].mountType, 'under-mount');
  assert.deepEqual(doc.models[0].cutout, { shape: 'rect', width: 0.5, depth: 0.35, offsetY: -0.01 });
});

test('applyProjectPatch auto-snaps under-mount countertop sink Y onto host counter', () => {
  const templates = [
    ...sampleTemplates,
    {
      id: 'mod_sink',
      version: 1,
      name: 'Sink 52',
      modelUrl: 'https://cdn/sink.glb',
      width: 0.52,
      height: 0.2,
      depth: 0.37,
      objectProperties: {
        movingBehaviour: 'countertop',
        mountType: 'under-mount',
        cutout: { width: 0.5, depth: 0.35, offsetX: 0, offsetY: 0, offsetZ: 0 },
      },
    },
  ];
  const stateWithCounter = {
    ...sampleState,
    objects: [
      {
        id: 'counter_1',
        modelId: 'mod_base_80',
        version: 2,
        name: 'Base Cabinet 80',
        position: [1.0, 0, 0],
        rotation: 0,
        dimensions: [0.8, 0.9, 0.6],
        color: '#ffffff',
        modelUrl: 'https://cdn/base.json',
        objectProperties: {
          movingBehaviour: 'counter',
          countertopSurface: { topY: 0.9, thickness: 0.02 },
        },
      },
    ],
  };

  const result = patchExecutor.applyProjectPatch(
    stateWithCounter,
    {
      version: 1,
      scope: 'project',
      summary: 'Add sink on counter',
      actions: [
        {
          type: 'add_instance',
          modelId: 'mod_sink',
          version: 1,
          position: [1.14, 0.9, 0.1],
          rotationDeg: 0,
        },
      ],
    },
    { objectTemplates: templates }
  );

  const sink = result.nextState.objects.find((o) => o.modelId === 'mod_sink');
  assert.ok(sink);
  assert.equal(sink.position[1], 0.68);
});

test('buildCatalogIndex exports designMaterialSlots from defaultDesignMaterials.json', () => {
  const doc = catalogIndex.buildCatalogIndex({
    objectCategories: [],
    materialCategories: [],
    materialTypes: [],
    materials: [],
    objectMaterialTypes: [],
    objectModels: [],
    objectVersions: [],
  });

  assert.ok(Array.isArray(doc.designMaterialSlots));
  assert.equal(doc.designMaterialSlots.length, defaultDesignMaterials.designMaterialSlots.length);
  assert.deepEqual(doc.designMaterialSlots[0], {
    key: 'mdf_primary',
    label: 'MDF Primario',
    type: 'MDF',
  });
  assert.equal('materialId' in doc.designMaterialSlots[0], false);
});

test('buildCatalogIndex preserves objectMaterialTypes.displayName into materialSlots.name', () => {
  const doc = catalogIndex.buildCatalogIndex({
    objectCategories: [],
    materialCategories: [],
    materialTypes: [{ id: 'mt_mdf', name: 'MDF' }],
    materials: [],
    objectMaterialTypes: [
      { objectModelId: 'mod_glb', version: 1, slot: 0, materialTypeId: 'mt_mdf', displayName: 'Casco' },
      { objectModelId: 'mod_glb', version: 1, slot: 1, materialTypeId: 'mt_mdf', displayName: '  Frentes  ' },
    ],
    objectModels: [{ id: 'mod_glb', name: 'Cabinet', lastVersion: 1 }],
    objectVersions: [
      {
        objectId: 'mod_glb',
        version: 1,
        sizeX: 0.8,
        sizeY: 0.85,
        sizeZ: 0.6,
        fileURL: 'https://cdn/cab.glb',
        objectProperties: '',
        variants: [],
      },
    ],
  });

  assert.deepEqual(doc.models[0].materialSlots, [
    { slot: 0, name: 'Casco', materialTypeId: 'mt_mdf' },
    { slot: 1, name: 'Frentes', materialTypeId: 'mt_mdf' },
  ]);
});

test('buildCatalogIndex merges board materialSlots and parametric variant slots and variables', () => {
  const snapshot = {
    objectCategories: [],
    materialCategories: [],
    materialTypes: [{ id: 'mt_mdf', name: 'MDF' }],
    materials: [],
    objectMaterialTypes: [
      { objectModelId: 'mod_p1', version: 1, slot: 0, materialTypeId: 'mt_mdf', displayName: 'Estructura' },
    ],
    objectModels: [{ id: 'mod_p1', name: 'Param Base', lastVersion: 1 }],
    objectVersions: [
      {
        objectId: 'mod_p1',
        version: 1,
        sizeX: 0.8,
        sizeY: 0.85,
        sizeZ: 0.6,
        fileURL: 'https://cdn/p1.json',
        objectProperties: 'geometryType:parametric',
        variants: [
          {
            id: 'var_doors',
            name: 'Con Puertas',
            fileURL: 'https://cdn/var_doors.json',
            variantProperties: JSON.stringify({ group: 'doors', geometryType: 'parametric' }),
          },
          {
            id: 'var_static',
            name: 'Tirador',
            fileURL: 'https://cdn/handle.glb',
            variantProperties: JSON.stringify({ group: 'handle' }),
          },
        ],
      },
    ],
  };

  const cachedDefs = new Map([
    [
      'mod_p1:1',
      {
        schemaVersion: 1,
        units: 'mm',
        variables: [{ key: 'width', label: 'Width', defaultValue: 800 }],
        slots: [{ slot: 0, name: 'Casco' }],
        boards: [
          { id: 'b1', materialSlot: 0 },
          { id: 'b2', materialSlot: 2 },
        ],
      },
    ],
  ]);

  const cachedVariantDefs = new Map([
    [
      'var_doors',
      {
        schemaVersion: 1,
        units: 'mm',
        variables: [
          { key: 'width', label: 'Width', defaultValue: 800 },
          { key: 'doorGap', label: 'Door Gap', defaultValue: 3, min: 1, max: 5 },
        ],
        slots: [{ slot: 1, name: 'Puertas' }],
        boards: [
          { id: 'd1', materialSlot: 1 },
          { id: 'd2', materialSlot: 3 },
        ],
      },
    ],
  ]);

  const doc = catalogIndex.buildCatalogIndex(snapshot, {
    cachedParametricDefs: cachedDefs,
    cachedVariantParametricDefs: cachedVariantDefs,
    nowIso: '2026-12-12T00:00:00.000Z',
  });

  const model = doc.models[0];
  assert.deepEqual(model.materialSlots, [
    { slot: 0, name: 'Casco', materialTypeId: 'mt_mdf' },
    { slot: 1, name: 'Puertas' },
    { slot: 2 },
    { slot: 3 },
  ]);
  assert.deepEqual(
    model.parametricVariables.map((v) => v.key),
    ['width', 'doorGap']
  );
  assert.deepEqual(model.variants[0].materialSlots, [
    { slot: 1, name: 'Puertas' },
    { slot: 3 },
  ]);
  assert.equal('materialSlots' in model.variants[1], false);
});

test('validateProjectPatch normalizes known material-type names and rejects unknown set_global_materials keys', () => {
  const ctx = {
    instanceIds: new Set(['inst_1']),
    modelIds: new Set(['mod_base_80']),
    materialIds: new Set(['mat_white', 'mat_marble', 'mat_wall']),
  };

  const normalized = schema.validateProjectPatch(
    {
      version: 1,
      scope: 'project',
      summary: 'Set global materials using type aliases and canonical keys',
      actions: [
        {
          type: 'set_global_materials',
          materials: {
            MDF: 'mat_white',
            marble: 'mat_marble',
            wall: 'mat_wall',
          },
        },
      ],
    },
    ctx
  );

  assert.equal(normalized.valid, true);
  assert.deepEqual(normalized.patch.actions[0].materials, {
    mdf_primary: 'mat_white',
    marble: 'mat_marble',
    wall_base: 'mat_wall',
  });

  const rejected = schema.validateProjectPatch(
    {
      version: 1,
      scope: 'project',
      summary: 'Attempt to set unknown global material slot',
      actions: [
        {
          type: 'set_global_materials',
          materials: {
            orphan_slot: 'mat_white',
          },
        },
      ],
    },
    ctx
  );

  assert.equal(rejected.valid, false);
  assert.ok(rejected.errors.some((e) => e.includes('unknown global material slot "orphan_slot"')));
});

test('applyProjectPatch snaps under-mount sink to additive parametric countertop variant height and seeds defaults', () => {
  const baseCabinetTemplate = {
    id: 'mod_sink_cab',
    version: 1,
    name: 'Sink Cabinet',
    modelUrl: 'https://cdn/sink_cab.json',
    width: 0.8,
    height: 0.85,
    depth: 0.6,
    objectProperties: {
      geometryType: 'parametric',
      movingBehaviour: 'counter',
      defaultVariants: {
        countertop: 'var_ct_thick',
        handle: 'var_handle_default',
      },
    },
    variants: [
      {
        id: 'var_ct_thick',
        name: 'Thick Countertop 40mm',
        fileURL: 'https://cdn/var_ct_thick.json',
        mode: 'additive',
        variantProperties: JSON.stringify({ group: 'countertop', geometryType: 'parametric' }),
      },
      {
        id: 'var_handle_default',
        name: 'Default Handle',
        fileURL: 'https://cdn/handle.glb',
        mode: 'additive',
        variantProperties: JSON.stringify({ group: 'handle' }),
      },
    ],
  };

  const underMountSinkTemplate = {
    id: 'mod_undermount_sink',
    version: 1,
    name: 'Undermount Sink',
    modelUrl: 'https://cdn/sink.glb',
    width: 0.5,
    height: 0.2,
    depth: 0.4,
    objectProperties: {
      movingBehaviour: 'countertop',
      mountType: 'under-mount',
    },
  };

  const baseCabinetDef = {
    schemaVersion: 1,
    units: 'mm',
    variables: [
      { key: 'width', label: 'Width', defaultValue: 800 },
      { key: 'height', label: 'Height', defaultValue: 850 },
      { key: 'depth', label: 'Depth', defaultValue: 600 },
    ],
    slots: [{ slot: 0, name: 'Casco' }],
    boards: [
      {
        id: 'carcass',
        name: 'Carcass',
        size: { width: 'width', height: 'height', depth: 'depth' },
        position: { x: '0', y: '0', z: '0' },
        materialSlot: 0,
      },
    ],
  };

  const countertopVariantDef = {
    schemaVersion: 1,
    units: 'mm',
    variables: [
      { key: 'width', label: 'Width', defaultValue: 800 },
      { key: 'height', label: 'Height', defaultValue: 850 },
      { key: 'depth', label: 'Depth', defaultValue: 600 },
    ],
    slots: [{ slot: 1, name: 'Mesada' }],
    boards: [
      {
        id: 'countertop_slab',
        name: 'Countertop Slab',
        size: { width: 'width', height: '40', depth: 'depth' },
        position: { x: '0', y: 'height', z: '0' },
        materialSlot: 1,
      },
    ],
  };

  let idSeq = 0;
  const result = patchExecutor.applyProjectPatch(
    {
      room: { width: 4, height: 2.7, depth: 3, leftWall: true, rightWall: true },
      objects: [],
      globalMaterials: {},
      defaultHandleType: null,
    },
    {
      version: 1,
      scope: 'project',
      summary: 'Place sink cabinet with countertop variant and under-mount sink',
      actions: [
        {
          type: 'add_instance',
          modelId: 'mod_sink_cab',
          position: [1.0, 0, 0.3],
          parametricValues: { width: 900, height: 860, depth: 600 },
        },
        {
          type: 'add_instance',
          modelId: 'mod_undermount_sink',
          position: [1.0, 0.5, 0.3],
        },
      ],
    },
    {
      objectTemplates: [baseCabinetTemplate, underMountSinkTemplate],
      parametricDefinitions: new Map([['mod_sink_cab:1', baseCabinetDef]]),
      variantParametricDefinitions: new Map([['var_ct_thick', countertopVariantDef]]),
      slotTypesByModel: {
        'mod_sink_cab:1': [
          { objectModelId: 'mod_sink_cab', version: 1, slot: 0, materialTypeId: 'mt_mdf', materialTypeName: 'MDF' },
          { objectModelId: 'mod_sink_cab', version: 1, slot: 1, materialTypeId: 'mt_marble', materialTypeName: 'marble' },
        ],
      },
      materialTypes: [
        { id: 'mt_mdf', name: 'MDF' },
        { id: 'mt_marble', name: 'marble' },
      ],
      materials: [],
      createId: () => `inst_${++idSeq}`,
    }
  );

  const cabinet = result.nextState.objects[0];
  const sink = result.nextState.objects[1];

  assert.deepEqual(cabinet.selectedVariants, { countertop: 'var_ct_thick' });
  assert.deepEqual(cabinet.backsplash, { enabled: true });
  assert.deepEqual(cabinet.dimensions, [0.9, 0.9, 0.6]);

  // Countertop slab spans y=[0.86, 0.90]; under-mount sink (height 0.20) snaps so top aligns with slab bottomY (0.86) => y = 0.66
  assert.ok(Math.abs(sink.position[1] - 0.66) < 1e-4, `Expected sink Y ~0.66, got ${sink.position[1]}`);
});

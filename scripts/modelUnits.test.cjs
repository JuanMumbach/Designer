const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const ROOT_DIR = path.dirname(require.resolve('../package.json'));

function loadTypeScript(relativePath, imports = {}) {
  const filename = path.resolve(ROOT_DIR, relativePath);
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
    (id) => {
      if (id in imports) return imports[id];
      if (id.endsWith('.json')) {
        return JSON.parse(fs.readFileSync(path.resolve(path.dirname(filename), id), 'utf8'));
      }
      return {};
    },
    loaded,
    loaded.exports
  );
  return loaded.exports;
}

const modelUnits = loadTypeScript('services/modelUnits.ts');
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
const furnitureModels = loadTypeScript('services/useFurnitureModels.ts', {
  react: require('react'),
  './modelUnits': modelUnits,
  './variants': variants,
});
const offlineTypes = loadTypeScript('services/offline/types.ts');
const inMemoryStore = loadTypeScript('services/offline/inMemoryStore.ts', {
  './types': offlineTypes,
});
const catalogSync = loadTypeScript('services/offline/catalogSync.ts', {
  './inMemoryStore': inMemoryStore,
  './types': offlineTypes,
  '../useFurnitureModels': furnitureModels,
  '../modelUnits': modelUnits,
  '../parametricModel': parametricModel,
});
const projectStorage = loadTypeScript('services/projectStorage.ts', {
  './budget': budget,
  './materialParts': materialParts,
  './modelUnits': modelUnits,
  './parametricModel': parametricModel,
  './useFurnitureModels': furnitureModels,
});

test('modelUnits maps mm, cm, and m to exact uniform scale factors and defaults legacy missing unit to cm (0.01)', () => {
  assert.equal(modelUnits.DEFAULT_LEGACY_MODEL_UNIT, 'cm');
  assert.equal(modelUnits.getModelUnitScale('mm'), 0.001);
  assert.equal(modelUnits.getModelUnitScale('cm'), 0.01);
  assert.equal(modelUnits.getModelUnitScale('m'), 1);
  assert.equal(modelUnits.getModelUnitScale(undefined), 0.01);
  assert.equal(modelUnits.getModelUnitScale(null), 0.01);

  assert.equal(modelUnits.resolveModelUnit(undefined), 'cm');
  assert.equal(modelUnits.resolveModelUnit(''), 'cm');
  assert.equal(modelUnits.resolveModelUnit('moving-behavior:counter'), 'cm');
  assert.equal(modelUnits.resolveModelUnitScale('moving-behavior:counter'), 0.01);
});

test('modelUnits parses and serializes unit segments inside ObjectProperties strings and JSON objects', () => {
  assert.equal(modelUnits.serializeModelUnitSegment('mm'), 'unit:mm');
  assert.equal(modelUnits.serializeModelUnitSegment('cm'), 'unit:cm');
  assert.equal(modelUnits.serializeModelUnitSegment('m'), 'unit:m');
  assert.equal(modelUnits.serializeModelUnitSegment(undefined), '');

  assert.equal(modelUnits.parseModelUnitSegment('unit:mm;moving-behavior:counter'), 'mm');
  assert.equal(modelUnits.parseModelUnitSegment('moving-behavior:cupboard; unit: m ;height:1.5'), 'm');
  assert.equal(modelUnits.parseModelUnitSegment('model-unit:cm'), 'cm');
  assert.equal(modelUnits.parseModelUnitSegment('{"unit":"mm","movingBehaviour":"counter"}'), 'mm');
  assert.equal(modelUnits.parseModelUnitSegment({ unit: 'm' }), 'm');
  assert.equal(modelUnits.parseModelUnitSegment('moving-behavior:free;unit:invalid'), undefined);

  const props = {
    unit: 'mm',
    movingBehaviour: 'counter',
    height: 0.9,
  };
  const serialized = furnitureModels.serializeObjectProperties(props);
  assert.ok(serialized.includes('unit:mm'));
  assert.ok(serialized.includes('moving-behavior:counter'));

  const parsed = furnitureModels.parseObjectProperties(serialized);
  assert.equal(parsed.unit, 'mm');
  assert.equal(parsed.movingBehaviour, 'counter');
  assert.equal(parsed.height, 0.9);

  const legacyParsed = furnitureModels.parseObjectProperties('moving-behavior:counter');
  assert.equal(legacyParsed.unit, undefined);
  assert.equal(modelUnits.resolveModelUnit(legacyParsed), 'cm');
  assert.equal(modelUnits.resolveModelUnitScale(legacyParsed), 0.01);
});

test('modelUnits auto-suggests default unit from raw GLB bounding box max extent', () => {
  assert.equal(modelUnits.suggestModelUnitFromMaxExtent(600), 'mm');
  assert.equal(modelUnits.suggestModelUnitFromMaxExtent(100.1), 'mm');
  assert.equal(modelUnits.suggestModelUnitFromMaxExtent(100), 'cm');
  assert.equal(modelUnits.suggestModelUnitFromMaxExtent(60), 'cm');
  assert.equal(modelUnits.suggestModelUnitFromMaxExtent(5.01), 'cm');
  assert.equal(modelUnits.suggestModelUnitFromMaxExtent(5), 'm');
  assert.equal(modelUnits.suggestModelUnitFromMaxExtent(0.9), 'm');
  assert.equal(modelUnits.suggestModelUnitFromMaxExtent(0), 'cm');
  assert.equal(modelUnits.suggestModelUnitFromMaxExtent(NaN), 'cm');

  assert.equal(modelUnits.suggestModelUnitFromBoundingSize([600, 850, 580]), 'mm');
  assert.equal(modelUnits.suggestModelUnitFromBoundingSize({ x: 60, y: 85, z: 58 }), 'cm');
  assert.equal(modelUnits.suggestModelUnitFromBoundingSize([0.6, 0.85, 0.58]), 'm');
});

test('catalogSync propagates modelUnit and modelUnitScale into ObjectTemplates', () => {
  const templates = catalogSync.buildObjectTemplatesFromSnapshot({
    objectModels: [
      { id: 'glb-mm', name: 'Counter MM', lastVersion: 1, categoryId: null },
      { id: 'glb-legacy', name: 'Counter Legacy', lastVersion: 1, categoryId: null },
      { id: 'glb-m', name: 'Counter M', lastVersion: 1, categoryId: null },
      { id: 'param-1', name: 'Parametric', lastVersion: 1, categoryId: null },
    ],
    objectVersions: [
      {
        objectId: 'glb-mm',
        version: 1,
        fileURL: 'https://cdn/counter-mm.glb',
        sizeX: 0.6,
        sizeY: 0.9,
        sizeZ: 0.6,
        objectProperties: 'unit:mm;moving-behavior:counter',
      },
      {
        objectId: 'glb-legacy',
        version: 1,
        fileURL: 'https://cdn/counter-legacy.glb',
        sizeX: 0.6,
        sizeY: 0.9,
        sizeZ: 0.6,
        objectProperties: 'moving-behavior:counter',
      },
      {
        objectId: 'glb-m',
        version: 1,
        fileURL: 'https://cdn/counter-m.glb',
        sizeX: 0.6,
        sizeY: 0.9,
        sizeZ: 0.6,
        objectProperties: 'unit:m;moving-behavior:free',
      },
      {
        objectId: 'param-1',
        version: 1,
        fileURL: 'https://cdn/cabinet.json',
        sizeX: 0.6,
        sizeY: 0.85,
        sizeZ: 0.58,
        objectProperties: 'geometryType:parametric;moving-behavior:counter',
      },
    ],
  });

  const mmTpl = templates.find((t) => t.id === 'glb-mm');
  assert.equal(mmTpl.modelUnit, 'mm');
  assert.equal(mmTpl.modelUnitScale, 0.001);

  const legacyTpl = templates.find((t) => t.id === 'glb-legacy');
  assert.equal(legacyTpl.modelUnit, 'cm');
  assert.equal(legacyTpl.modelUnitScale, 0.01);

  const mTpl = templates.find((t) => t.id === 'glb-m');
  assert.equal(mTpl.modelUnit, 'm');
  assert.equal(mTpl.modelUnitScale, 1);

  const paramTpl = templates.find((t) => t.id === 'param-1');
  assert.equal(paramTpl.modelUnit, undefined);
  assert.equal(paramTpl.modelUnitScale, undefined);
});

test('projectStorage hydrates GLB dimensions from catalog ObjectVersion while falling back to saved ProjectInstance.scale when unavailable', async () => {
  const dto = {
    metadata: { version: '2.1.0', savedAt: '2026-12-08T00:00:00.000Z' },
    room: { width: 4, height: 2.7, depth: 3, leftWall: true, rightWall: true },
    instances: [
      {
        id: 'inst-stretched-glb',
        name: 'Stretched Legacy GLB',
        modelId: 'model-counter',
        version: 1,
        position: [0, 0, 0],
        rotation: [0, 0, 0],
        scale: [1.35, 1.1, 0.75],
        color: '#ffffff',
        objectProperties: { movingBehaviour: 'counter' },
      },
      {
        id: 'inst-offline-missing',
        name: 'Missing Catalog GLB',
        modelId: 'model-missing',
        version: 2,
        position: [1.5, 0, 0],
        rotation: [0, 0, 0],
        scale: [0.8, 0.9, 0.6],
        color: '#ffffff',
        objectProperties: { movingBehaviour: 'counter' },
      },
    ],
  };

  const restored = await projectStorage.deserializeProjectState(
    dto,
    async (id) => `https://cdn/${id}.glb`,
    async (modelId) => {
      if (modelId === 'model-counter') {
        return {
          modelUrl: 'https://cdn/model-counter.glb',
          dimensions: [0.6, 0.9, 0.6],
          objectProperties: 'unit:mm;moving-behavior:counter',
          modelUnit: 'mm',
          modelUnitScale: 0.001,
        };
      }
      return undefined;
    }
  );

  assert.deepEqual(restored.objects[0].dimensions, [0.6, 0.9, 0.6]);
  assert.equal(restored.objects[0].modelUnit, 'mm');
  assert.equal(restored.objects[0].modelUnitScale, 0.001);

  assert.deepEqual(restored.objects[1].dimensions, [0.8, 0.9, 0.6]);
  assert.equal(restored.objects[1].modelUnit, 'cm');
  assert.equal(restored.objects[1].modelUnitScale, 0.01);
});

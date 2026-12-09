const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const THREE = require('three');
const threeBvhCsg = require('three-bvh-csg');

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

const defaultDesignMaterials = require('../config/defaultDesignMaterials.json');
const defaultCountertopSurfaces = require('../config/defaultCountertopSurfaces.json');

const budget = loadTypeScript('services/budget.ts');
const designMaterialDefaults = loadTypeScript('services/designMaterialDefaults.ts', {
  '../config/defaultDesignMaterials.json': defaultDesignMaterials,
  './budget': budget,
});
const glbParts = loadTypeScript('services/glbParts.ts');
const countertopSurfaces = loadTypeScript('services/countertopSurfaces.ts', {
  '../config/defaultCountertopSurfaces.json': defaultCountertopSurfaces,
  './designMaterialDefaults': designMaterialDefaults,
  './glbParts': glbParts,
});
const cutoutGuideGeometry = loadTypeScript('services/cutoutGuideGeometry.ts', {
  three: THREE,
  './countertopSurfaces': countertopSurfaces,
});
const csgCutout = loadTypeScript('services/csgCutout.ts', {
  three: THREE,
  'three-bvh-csg': threeBvhCsg,
  './countertopSurfaces': countertopSurfaces,
  './cutoutGuideGeometry': cutoutGuideGeometry,
});
const materialParts = loadTypeScript('services/materialParts.ts', {
  './budget': budget,
  './countertopSurfaces': countertopSurfaces,
});
const exprEngine = loadTypeScript('services/parametricExpression.ts');
const parametricModel = loadTypeScript('services/parametricModel.ts', {
  './parametricExpression': exprEngine,
});

function createCounterFixture({
  id = 'sink-1',
  position = [0.2, 0.85, 0.05],
  rotation = 0,
  dimensions = [0.6, 0.18, 0.5],
  mountType = 'top-mount',
  cutout = { shape: 'rect', width: 0.5, depth: 0.4, height: 0.2, offsetX: 0, offsetY: 0, offsetZ: 0 },
} = {}) {
  return {
    id,
    position,
    rotation,
    dimensions,
    objectProperties: {
      movingBehaviour: 'countertop',
      mountType,
      cutout,
    },
  };
}

function raycastVerticalHitCount(object, worldX, worldZ, fromY = 2.0) {
  object.updateWorldMatrix(true, true);
  const raycaster = new THREE.Raycaster(
    new THREE.Vector3(worldX, fromY, worldZ),
    new THREE.Vector3(0, -1, 0)
  );
  return raycaster.intersectObject(object, true).length;
}

test('3D cutter brush is built directly from fixture cutout dimensions (height and local offsets) in world space with per-mesh Box3 pre-filter', () => {
  const topMount = createCounterFixture({
    id: 'cooktop-top',
    position: [1.0, 0.85, 0.1],
    dimensions: [0.6, 0.06, 0.5],
    mountType: 'top-mount',
    cutout: { shape: 'rect', width: 0.54, depth: 0.44, height: 0.15, offsetX: 0.03, offsetY: 0.01, offsetZ: -0.02 },
  });

  const cutter = csgCutout.buildFixtureWorldCutter(topMount, [-2.0, 0, 0]);
  assert.ok(cutter);
  assert.ok(Math.abs(cutter.height - 0.15) < 1e-6);
  assert.ok(Math.abs(cutter.centerX - (-2.0 + 1.0 + 0.3 + 0.03)) < 1e-6);
  assert.ok(Math.abs(cutter.centerZ - (0.1 + 0.25 - 0.02)) < 1e-6);
  assert.ok(Math.abs(cutter.topY - (0.85 - 0.01)) < 1e-6);
  assert.ok(Math.abs(cutter.bottomY - (0.84 - 0.15)) < 1e-6);

  const underMount = createCounterFixture({
    id: 'sink-under',
    position: [1.0, 0.62, 0.1],
    dimensions: [0.6, 0.2, 0.5],
    mountType: 'under-mount',
    cutout: { shape: 'roundedRect', width: 0.5, depth: 0.4, height: 0.08, cornerRadius: 0.04, offsetY: 0.005 },
  });
  const underCutter = csgCutout.buildFixtureWorldCutter(underMount);
  assert.ok(underCutter);
  assert.ok(Math.abs(underCutter.height - 0.08) < 1e-6);
  assert.ok(Math.abs(underCutter.bottomY - (0.62 + 0.2 - 0.005)) < 1e-6);
  assert.ok(Math.abs(underCutter.topY - (underCutter.bottomY + 0.08)) < 1e-6);

  const cabinet = new THREE.Group();
  cabinet.position.set(-2.0 + 1.0, 0, 0);
  const topSlab = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.03, 0.6), new THREE.MeshStandardMaterial());
  topSlab.position.set(0.4, 0.835, 0.3);
  const bottomToeKick = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.1, 0.6), new THREE.MeshStandardMaterial());
  bottomToeKick.position.set(0.4, 0.05, 0.3);
  cabinet.add(topSlab, bottomToeKick);
  cabinet.updateWorldMatrix(true, true);

  const slabBox = csgCutout.computeMeshWorldBox(topSlab, topSlab.geometry);
  const toeBox = csgCutout.computeMeshWorldBox(bottomToeKick, bottomToeKick.geometry);
  assert.equal(csgCutout.filterIntersectingCutters(slabBox, [cutter]).length, 1);
  assert.equal(csgCutout.filterIntersectingCutters(toeBox, [cutter]).length, 0);
});

test('targeted invalidation skips recomputation on unaffected meshes and modules', () => {
  const fixture = createCounterFixture({
    id: 'cooktop-1',
    position: [0.1, 0.85, 0.05],
    dimensions: [0.6, 0.06, 0.5],
    cutout: { shape: 'rect', width: 0.5, depth: 0.4, height: 0.1 },
  });
  const cutters = csgCutout.extractWorldFixtureCutters([fixture]);

  const cabinet = new THREE.Group();
  const topSlab = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.03, 0.6), new THREE.MeshStandardMaterial());
  topSlab.position.set(0.4, 0.835, 0.3);
  const door = new THREE.Mesh(new THREE.BoxGeometry(0.78, 0.6, 0.02), new THREE.MeshStandardMaterial());
  door.position.set(0.4, 0.4, 0.61);
  cabinet.add(topSlab, door);

  const cache = new Map();
  const firstStats = csgCutout.applyWorldCutoutsToObject(cabinet, cutters, cache, 'v1');
  assert.equal(firstStats.totalMeshes, 2);
  assert.equal(firstStats.cutMeshes, 1);
  assert.equal(firstStats.skippedUnchanged, 1);

  const secondStats = csgCutout.applyWorldCutoutsToObject(cabinet, cutters, cache, 'v1');
  assert.equal(secondStats.cutMeshes, 0);
  assert.equal(secondStats.skippedUnchanged, 2);

  csgCutout.disposeMeshCsgCache(cache, true);
});

test('three-bvh-csg carves interior countertop hole, edge/seam notch across two adjacent modules, and internal vertical divider', () => {
  const sink = createCounterFixture({
    id: 'sink-seam',
    position: [0.5, 0.85, 0.05],
    dimensions: [0.6, 0.18, 0.5],
    cutout: { shape: 'rect', width: 0.5, depth: 0.4, height: 0.22 },
  });
  const cutters = csgCutout.extractWorldFixtureCutters([sink]);

  const leftModule = new THREE.Group();
  leftModule.position.set(0, 0, 0);
  const leftSlab = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.03, 0.6), new THREE.MeshStandardMaterial({ color: '#cccccc' }));
  leftSlab.position.set(0.4, 0.835, 0.3);
  const leftSharedWall = new THREE.Mesh(new THREE.BoxGeometry(0.018, 0.82, 0.56), new THREE.MeshStandardMaterial({ color: '#ffffff' }));
  leftSharedWall.position.set(0.791, 0.41, 0.28);
  const leftDivider = new THREE.Mesh(new THREE.BoxGeometry(0.018, 0.82, 0.56), new THREE.MeshStandardMaterial({ color: '#ffffff' }));
  leftDivider.position.set(0.65, 0.41, 0.28);
  leftModule.add(leftSlab, leftSharedWall, leftDivider);

  const rightModule = new THREE.Group();
  rightModule.position.set(0.8, 0, 0);
  const rightSlab = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.03, 0.6), new THREE.MeshStandardMaterial({ color: '#cccccc' }));
  rightSlab.position.set(0.4, 0.835, 0.3);
  const rightSharedWall = new THREE.Mesh(new THREE.BoxGeometry(0.018, 0.82, 0.56), new THREE.MeshStandardMaterial({ color: '#ffffff' }));
  rightSharedWall.position.set(0.009, 0.41, 0.28);
  rightModule.add(rightSlab, rightSharedWall);

  const leftCache = new Map();
  const rightCache = new Map();
  const leftStats = csgCutout.applyWorldCutoutsToObject(leftModule, cutters, leftCache, 'v1');
  const rightStats = csgCutout.applyWorldCutoutsToObject(rightModule, cutters, rightCache, 'v1');

  assert.equal(leftStats.cutMeshes, 3);
  assert.equal(rightStats.cutMeshes, 2);

  assert.equal(raycastVerticalHitCount(leftSlab, 0.72, 0.3), 0);
  assert.ok(raycastVerticalHitCount(leftSlab, 0.1, 0.3) > 0);
  assert.equal(raycastVerticalHitCount(rightSlab, 0.88, 0.3), 0);
  assert.ok(raycastVerticalHitCount(rightSlab, 1.4, 0.3) > 0);

  const dividerBox = new THREE.Box3().setFromObject(leftDivider);
  assert.ok(dividerBox.max.y <= 0.82 + 1e-3);
  assert.equal(raycastVerticalHitCount(leftDivider, 0.65, 0.3, 0.84), 1);

  csgCutout.disposeMeshCsgCache(leftCache, true);
  csgCutout.disposeMeshCsgCache(rightCache, true);
});

test('graceful fallback on invalid/non-manifold sub-mesh preserves uncut geometry and still cuts sibling meshes', () => {
  const fixture = createCounterFixture({
    id: 'cooktop-fallback',
    position: [0.1, 0.85, 0.05],
    dimensions: [0.6, 0.06, 0.5],
    cutout: { shape: 'rect', width: 0.5, depth: 0.4, height: 0.15 },
  });
  const cutters = csgCutout.extractWorldFixtureCutters([fixture]);

  const group = new THREE.Group();
  const badGeo = new THREE.BufferGeometry();
  badGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0.2, 0.8, 0.2, NaN, 0.8, 0.2, 0.5, 0.85, 0.5]), 3));
  badGeo.boundingBox = new THREE.Box3(new THREE.Vector3(0.2, 0.8, 0.2), new THREE.Vector3(0.5, 0.85, 0.5));
  const badMesh = new THREE.Mesh(badGeo, new THREE.MeshStandardMaterial());
  badMesh.name = 'broken_glb_mesh';

  const goodSlab = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.03, 0.6), new THREE.MeshStandardMaterial());
  goodSlab.position.set(0.4, 0.835, 0.3);
  goodSlab.name = 'good_countertop';

  group.add(badMesh, goodSlab);

  const cache = new Map();
  const stats = csgCutout.applyWorldCutoutsToObject(group, cutters, cache, 'v1');

  assert.equal(stats.fallbackMeshes, 1);
  assert.equal(stats.cutMeshes, 1);
  assert.equal(badMesh.geometry, badGeo);
  assert.equal(raycastVerticalHitCount(goodSlab, 0.4, 0.3), 0);

  csgCutout.disposeMeshCsgCache(cache, true);
});

test('cutting plan keeps structural cabinet boards at full dimensions while excluding non-board countertop surfaces', () => {
  const evaluatedBoards = [
    {
      id: 'side_left',
      sourceId: 'side_left',
      name: 'Lateral Izquierdo',
      materialSlot: 0,
      widthMm: 18,
      heightMm: 720,
      depthMm: 560,
      widthM: 0.018,
      heightM: 0.72,
      depthM: 0.56,
      xM: 0,
      yM: 0.1,
      zM: 0,
      includeInCutList: true,
      grain: 'none',
    },
    {
      id: 'divider_notched',
      sourceId: 'divider_notched',
      name: 'Divisor Central',
      materialSlot: 0,
      widthMm: 18,
      heightMm: 720,
      depthMm: 560,
      widthM: 0.018,
      heightM: 0.72,
      depthM: 0.56,
      xM: 0.4,
      yM: 0.1,
      zM: 0,
      includeInCutList: true,
      grain: 'none',
    },
    {
      id: 'stone_top',
      sourceId: 'stone_top',
      name: 'Mesada Granito',
      materialSlot: 1,
      widthMm: 800,
      heightMm: 30,
      depthMm: 600,
      widthM: 0.8,
      heightM: 0.03,
      depthM: 0.6,
      xM: 0,
      yM: 0.82,
      zM: 0,
      includeInCutList: true,
      isCountertop: true,
      grain: 'none',
    },
  ];

  const parts = parametricModel.parametricBoardsToMaterialParts(evaluatedBoards);
  assert.equal(parts.length, 3);
  assert.equal(parts.find((p) => p.id === 'stone_top').isCountertop, true);

  const materials = [
    { id: 'mat-melamine', name: 'Melamina Blanca', pricePerSquareMeter: 25, typeName: 'Melamina' },
    { id: 'mat-granite', name: 'Granito Negro', pricePerSquareMeter: 180, typeName: 'Mesada' },
  ];

  const budgetResult = materialParts.calculatePartsBudget(parts, [], materials, (slot) =>
    slot === 0 ? 'mat-melamine' : 'mat-granite'
  );
  assert.equal(budgetResult.partCosts.length, 3);

  const demands = materialParts.collectMaterialDemand(
    [{ object: { id: 'mod-1', name: 'Bajo Mesada 80' }, result: budgetResult }],
    materials
  );
  assert.equal(demands.length, 1);
  assert.equal(demands[0].material.id, 'mat-melamine');
  assert.equal(demands[0].pieces.length, 2);
  assert.ok(demands[0].pieces.some((p) => p.name === 'Divisor Central' && p.widthMm === 720 && p.heightMm === 560));
});

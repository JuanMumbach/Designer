const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const THREE = require('three');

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
const glbPartsStub = {
  sanitizeNodeName: (name) => name.replace(/\s/g, '_').replace(/[\[\].:/]/g, ''),
};
const materialSlots = loadTypeScript('services/materialSlots.ts', {
  three: THREE,
  './glbParts': glbPartsStub,
});
const parametricGeometry = loadTypeScript('services/parametricGeometry.ts', {
  three: THREE,
  './glbParts': glbPartsStub,
});
const edgeOutlines = loadTypeScript('services/edgeOutlines.ts', {
  three: THREE,
});
const budget = loadTypeScript('services/budget.ts');
const cuttingPlan = loadTypeScript('services/cuttingPlan.ts');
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
  './variants': variants,
});
const measurements = loadTypeScript('services/measurements.ts');
const elevationModel = loadTypeScript('components/DesignScreen/Measurements/elevationModel.ts', {
  three: THREE,
  '../../../services/measurements': measurements,
});
const projectStorage = loadTypeScript('services/projectStorage.ts', {
  './budget': budget,
  './materialParts': materialParts,
});

test('safe expression engine evaluates arithmetic, functions, comparisons, and ternaries', () => {
  const vars = { width: 800, height: 720, depth: 580, thickness: 18 };
  assert.equal(exprEngine.evaluateMeasureValue(18, vars).value, 18);
  assert.equal(exprEngine.evaluateMeasureValue('width - 2 * thickness', vars).value, 764);
  assert.equal(exprEngine.evaluateMeasureValue('(height - thickness) / 2', vars).value, 351);
  assert.equal(exprEngine.evaluateMeasureValue('clamp(width, 300, 700)', vars).value, 700);
  assert.equal(exprEngine.evaluateMeasureValue('min(width, height) + max(10, 20)', vars).value, 740);
  assert.equal(exprEngine.evaluateMeasureValue('width >= 800 ? 2 : 1', vars).value, 2);
  assert.equal(exprEngine.evaluateMeasureValue('round(10.6) + floor(2.9) + ceil(1.1) + abs(-5)', vars).value, 20);
  assert.equal(exprEngine.evaluateConditionExpression('width >= 600 && depth > 400', vars).visible, true);
  assert.equal(exprEngine.evaluateConditionExpression('width < 600 || !thickness', vars).visible, false);
});

test('safe expression engine rejects invalid syntax, unknown variables, unsafe functions, and division by zero', () => {
  const vars = { width: 600, zero: 0 };
  assert.ok(exprEngine.evaluateMeasureValue('', vars).error);
  assert.ok(exprEngine.evaluateMeasureValue('width + * 2', vars).error);
  assert.ok(exprEngine.evaluateMeasureValue('(width + 10', vars).error);
  assert.ok(exprEngine.evaluateMeasureValue('unknownVar + 10', vars).error);
  assert.ok(exprEngine.evaluateMeasureValue('width / zero', vars).error);
  assert.ok(exprEngine.evaluateMeasureValue('width % 0', vars).error);
  assert.ok(exprEngine.evaluateMeasureValue('eval(width)', vars).error);
  assert.ok(exprEngine.evaluateMeasureValue('constructor(1)', vars).error);
  assert.ok(exprEngine.evaluateMeasureValue('a'.repeat(600), vars).error);
});

test('geometryType detection and file-format fallback work across ObjectProperties and URLs', () => {
  const { resolveGeometryType } = parametricModel;
  const { parseObjectProperties } = furnitureModels;

  assert.equal(resolveGeometryType({ geometryType: 'parametric' }, 'https://cdn/file.glb'), 'parametric');
  assert.equal(resolveGeometryType({ geometryType: 'glb' }, 'https://cdn/file.json'), 'glb');
  assert.equal(resolveGeometryType('moving-behavior:counter;geometryType:parametric', ''), 'parametric');
  assert.equal(resolveGeometryType('geometry-type:parametric;height:1.5', ''), 'parametric');
  assert.equal(resolveGeometryType('{"geometryType":"parametric","movingBehaviour":"counter"}', ''), 'parametric');

  const parsedFromString = parseObjectProperties('geometryType:parametric;moving-behavior:cupboard;height:1.6');
  assert.equal(parsedFromString.geometryType, 'parametric');
  assert.equal(parsedFromString.movingBehaviour, 'cupboard');
  assert.equal(parsedFromString.height, 1.6);

  const parsedFromJson = parseObjectProperties('{"geometryType":"parametric","movingBehaviour":"counter"}');
  assert.equal(parsedFromJson.geometryType, 'parametric');
  assert.equal(parsedFromJson.movingBehaviour, 'counter');

  assert.equal(
    resolveGeometryType(
      undefined,
      'https://firebasestorage.googleapis.com/v0/b/demo/o/models%2F170000_cabinet.json?alt=media&token=xyz'
    ),
    'parametric'
  );
  assert.equal(
    resolveGeometryType(
      'moving-behavior:counter',
      'https://firebasestorage.googleapis.com/v0/b/demo/o/models%2F170000_cabinet.glb?alt=media&token=xyz'
    ),
    'glb'
  );
  assert.equal(resolveGeometryType(undefined, 'data:application/json;base64,e30='), 'parametric');

  const glbHeader = new Uint8Array([0x67, 0x6c, 0x54, 0x46, 2, 0, 0, 0]);
  assert.equal(resolveGeometryType(undefined, 'blob:https://app/1234', glbHeader), 'glb');
  assert.equal(resolveGeometryType(undefined, 'blob:https://app/1234', '  {"schemaVersion":1}'), 'parametric');
  assert.equal(resolveGeometryType(undefined, ''), 'glb');
});

test('parametric evaluation honors [0,0,0] back-bottom-left origin, bounds clamping, conditionals, and repeats', () => {
  const def = parametricModel.createDefaultParametricDefinition();
  def.boards.push({
    id: 'divider',
    name: 'Divisor central',
    position: { x: '(width - thickness) / 2', y: 'thickness', z: 'thickness' },
    size: { width: 'thickness', height: 'height - 2 * thickness', depth: 'depth - thickness' },
    materialSlot: 0,
    grain: 'vertical',
    visibleWhen: 'width >= 900',
  });
  def.boards.push({
    id: 'extra_shelf',
    name: 'Estante repetido',
    position: { x: 'thickness', y: 'thickness + (i + 1) * ((height - 2 * thickness) / 3)', z: 'thickness' },
    size: { width: 'width - 2 * thickness', height: 'thickness', depth: 'depth - thickness' },
    materialSlot: 1,
    grain: 'horizontal',
    repeat: { count: 'width >= 900 ? 2 : 0', indexVar: 'i' },
  });

  const evalDefault = parametricModel.evaluateParametricModel(def, {});
  assert.deepEqual(evalDefault.dimensionsMeters, [0.6, 0.85, 0.58]);
  assert.equal(evalDefault.boards.length, 6);
  for (const board of evalDefault.boards) {
    assert.ok(board.xM >= 0 && board.yM >= 0 && board.zM >= 0);
    assert.ok(board.xM + board.widthM <= 0.6 + 1e-6);
    assert.ok(board.yM + board.heightM <= 0.85 + 1e-6);
    assert.ok(board.zM + board.depthM <= 0.58 + 1e-6);
  }

  const evalCustom = parametricModel.evaluateParametricModel(def, {
    width: 2500,
    height: 100,
    depth: NaN,
    extraUnknown: 42,
  });
  assert.equal(evalCustom.resolvedValues.width, 1600);
  assert.equal(evalCustom.resolvedValues.height, 300);
  assert.equal(evalCustom.resolvedValues.depth, 580);
  assert.equal(evalCustom.resolvedValues.thickness, 18);
  assert.deepEqual(evalCustom.dimensionsMeters, [1.6, 0.3, 0.58]);
  assert.ok(evalCustom.boards.some((b) => b.id === 'divider'));
  assert.ok(evalCustom.boards.some((b) => b.id === 'extra_shelf_0'));
  assert.ok(evalCustom.boards.some((b) => b.id === 'extra_shelf_1'));
});

test('validateParametricDefinition catches out-of-bounds variables, negative origins, and invalid formulas', () => {
  const validDef = parametricModel.createDefaultParametricDefinition();
  assert.equal(parametricModel.validateParametricDefinition(validDef).valid, true);

  const badDef = parametricModel.parseParametricDefinitionJson(JSON.stringify(validDef));
  badDef.variables[0].min = 1000;
  badDef.variables[0].max = 500;
  badDef.boards[0].position.x = -10;
  badDef.boards[1].size.width = 'nonExistentVar * 2';

  const result = parametricModel.validateParametricDefinition(badDef);
  assert.equal(result.valid, false);
  assert.ok(result.variableErrors.width);
  assert.ok(result.boardErrors.left_side.some((msg) => msg.includes('[0,0,0]')));
  assert.ok(result.boardErrors.right_side.some((msg) => msg.includes('nonExistentVar')));
});

test('procedural board geometry generates real-world meter UVs without stretching and honors grain orientation', () => {
  const geo60 = parametricGeometry.createParametricBoardGeometry(0.6, 0.85, 0.018, 'horizontal');
  const geo90 = parametricGeometry.createParametricBoardGeometry(0.9, 0.85, 0.018, 'horizontal');

  const maxFaceUv = (geo, faceIdx) => {
    const uv = geo.getAttribute('uv');
    let maxU = 0;
    let maxV = 0;
    for (let i = faceIdx * 4; i < faceIdx * 4 + 4; i++) {
      maxU = Math.max(maxU, uv.getX(i));
      maxV = Math.max(maxV, uv.getY(i));
    }
    return [maxU, maxV];
  };

  const [u60Front, v60Front] = maxFaceUv(geo60, 4);
  const [u90Front, v90Front] = maxFaceUv(geo90, 4);
  assert.ok(Math.abs(u60Front - 0.6) < 1e-6);
  assert.ok(Math.abs(v60Front - 0.85) < 1e-6);
  assert.ok(Math.abs(u90Front - 0.9) < 1e-6);
  assert.ok(Math.abs(v90Front - 0.85) < 1e-6);

  const [uEdge, vEdge] = maxFaceUv(geo90, 0);
  assert.ok(Math.abs(uEdge - 0.018) < 1e-6);
  assert.ok(Math.abs(vEdge - 0.85) < 1e-6);

  const geoVertical = parametricGeometry.createParametricBoardGeometry(0.6, 0.85, 0.018, 'vertical');
  const [uVertFront, vVertFront] = maxFaceUv(geoVertical, 4);
  assert.ok(Math.abs(uVertFront - 0.85) < 1e-6);
  assert.ok(Math.abs(vVertFront - 0.6) < 1e-6);

  const [repU, repV] = parametricGeometry.computeMeterUvTextureRepeat({ scaleU: 512, scaleV: 1024 }, 1024, 1024);
  assert.ok(Math.abs(repU - 0.5) < 1e-6);
  assert.ok(Math.abs(repV - 1.0) < 1e-6);

  const def = parametricModel.createDefaultParametricDefinition();
  const evaluated = parametricModel.evaluateParametricModel(def, { width: 800, height: 900, depth: 600, thickness: 18 });
  const sceneBuilt = parametricGeometry.buildParametricSceneGroup(evaluated);
  sceneBuilt.group.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(sceneBuilt.group);
  assert.ok(Math.abs(box.min.x) < 1e-6 && Math.abs(box.min.y) < 1e-6 && Math.abs(box.min.z) < 1e-6);
  assert.ok(Math.abs(box.max.x - 0.8) < 1e-6);
  assert.ok(Math.abs(box.max.y - 0.9) < 1e-6);
  assert.ok(Math.abs(box.max.z - 0.6) < 1e-6);

  let meshCount = 0;
  const maps = materialSlots.buildParametricSlotIndexMaps(evaluated.slots);
  sceneBuilt.group.traverse((child) => {
    if (child instanceof THREE.Mesh) {
      meshCount += 1;
      const slot = materialSlots.resolveMeshSlot(child, maps);
      assert.ok(slot === 0 || slot === 1);
    }
  });
  assert.equal(meshCount, 6);

  const elev = elevationModel.createParametricElevationModel(
    sceneBuilt.group,
    { dimensions: evaluated.dimensionsMeters, rotation: 0 },
    measurements.WallView.Front,
    [],
    [sceneBuilt.group]
  );
  elev.scene.updateMatrixWorld(true);
  const elevBox = new THREE.Box3().setFromObject(elev.scene);
  const elevCenter = elevBox.getCenter(new THREE.Vector3());
  assert.ok(Math.abs(elevCenter.x) < 1e-5 && Math.abs(elevCenter.y) < 1e-5);

  const glbBaseStub = new THREE.Group();
  glbBaseStub.add(new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.9, 0.6), new THREE.MeshBasicMaterial()));
  const glbWithParamExtra = elevationModel.createElevationModel(
    glbBaseStub,
    { dimensions: evaluated.dimensionsMeters, rotation: 0 },
    measurements.WallView.Front,
    [],
    [sceneBuilt.group]
  );
  glbWithParamExtra.scene.updateMatrixWorld(true);
  const glbElevBox = new THREE.Box3().setFromObject(glbWithParamExtra.scene);
  const glbElevCenter = glbElevBox.getCenter(new THREE.Vector3());
  assert.ok(Math.abs(glbElevCenter.x) < 1e-5 && Math.abs(glbElevCenter.y) < 1e-5);
  glbWithParamExtra.dispose();

  elev.dispose();
  sceneBuilt.disposeGeometries();
  geo60.dispose();
  geo90.dispose();
  geoVertical.dispose();
});

test('cutting plan, budgeting, elevations, and project persistence integrate with customized parametric instances', async () => {
  const def = parametricModel.createDefaultParametricDefinition();
  const eval600 = parametricModel.evaluateParametricModel(def, { width: 600, height: 850, depth: 580, thickness: 18 });
  const eval900 = parametricModel.evaluateParametricModel(def, { width: 900, height: 850, depth: 580, thickness: 18 });

  const instance600 = {
    id: 'inst-600',
    name: 'Bajo 60',
    modelId: 'param-cabinet',
    version: 1,
    position: [0, 0, 0],
    rotation: 0,
    dimensions: eval600.dimensionsMeters,
    color: '#ffffff',
    modelUrl: 'https://example.com/models/cabinet.json',
    objectProperties: { geometryType: 'parametric', movingBehaviour: 'counter' },
    parametricValues: { width: 600, height: 850, depth: 580, thickness: 18 },
    materialOverrides: { 0: 'mdf-white', 1: 'mdf-oak' },
  };
  const instance900 = {
    ...instance600,
    id: 'inst-900',
    name: 'Bajo 90',
    position: [0.6, 0, 0],
    dimensions: eval900.dimensionsMeters,
    parametricValues: { width: 900, height: 850, depth: 580, thickness: 18 },
  };

  const inv600 = variants.resolveEffectiveModuleInventory(undefined, instance600, null, def);
  const inv900 = variants.resolveEffectiveModuleInventory(undefined, instance900, null, def);
  const bottom600 = inv600.parts.find((p) => p.id === 'bottom_board');
  const bottom900 = inv900.parts.find((p) => p.id === 'bottom_board');
  assert.equal(bottom600.widthMm, 564);
  assert.equal(bottom600.heightMm, 580);
  assert.equal(bottom600.allowRotation, false);
  assert.equal(bottom900.widthMm, 864);
  assert.equal(bottom900.heightMm, 580);

  const catalogMaterials = [
    { id: 'mdf-white', name: 'MDF Blanco', pricePerSquareMeter: 1000 },
    { id: 'mdf-oak', name: 'MDF Roble', pricePerSquareMeter: 2000 },
  ];
  const cost600 = materialParts.calculatePartsBudget(inv600.parts, [], catalogMaterials, (slot) => instance600.materialOverrides[slot]);
  const cost900 = materialParts.calculatePartsBudget(inv900.parts, [], catalogMaterials, (slot) => instance900.materialOverrides[slot]);
  assert.ok(cost900.total > cost600.total);

  const demands = materialParts.collectMaterialDemand(
    [
      { object: instance600, result: cost600 },
      { object: instance900, result: cost900 },
    ],
    catalogMaterials
  );
  assert.equal(demands.length, 2);
  for (const demand of demands) {
    const plan = cuttingPlan.simulateBoardCuts(demand.pieces, 2600, 1600, 3, true);
    assert.equal(plan.unplaced.length, 0);
    for (const board of plan.boards) {
      for (const placed of board.pieces) {
        assert.equal(placed.rotated, false);
      }
    }
  }

  const room = { width: 3, height: 2.6, depth: 2.5, leftWall: true, rightWall: true };
  const frontWall = measurements.getMeasurementWalls(room).find((w) => w.view === measurements.WallView.Front);
  const elevations = measurements.getModuleElevations([instance600, instance900], room, frontWall);
  assert.equal(elevations.length, 2);
  assert.ok(Math.abs(elevations[0].width - 0.6) < 1e-6);
  assert.ok(Math.abs(elevations[1].width - 0.9) < 1e-6);

  const serialized = JSON.parse(JSON.stringify(projectStorage.serializeProjectState(room, [instance600, instance900])));
  serialized.instances[0].parametricValues.corrupted = 'invalid';
  const restored = await projectStorage.deserializeProjectState(serialized, async () => 'https://example.com/models/cabinet.json');
  assert.deepEqual(restored.objects[0].parametricValues, { width: 600, height: 850, depth: 580, thickness: 18 });
  assert.deepEqual(restored.objects[1].parametricValues, { width: 900, height: 850, depth: 580, thickness: 18 });
});

test('parametric edge outlines do not intercept raycasts outside mesh bounds or block move gizmo', () => {
  const def = parametricModel.createDefaultParametricDefinition();
  const evaluated = parametricModel.evaluateParametricModel(def, { width: 600, height: 850, depth: 580, thickness: 18 });
  const built = parametricGeometry.buildParametricSceneGroup(evaluated);
  const lines = edgeOutlines.createEdgeOutlines(built.group);
  assert.equal(lines.length, evaluated.boards.length);

  edgeOutlines.updateEdgeOutlines(lines, false, true);
  assert.ok(lines.every((line) => line.visible === true && line.renderOrder === 990));

  const scene = new THREE.Scene();
  scene.add(built.group);

  const adjacentMesh = new THREE.Mesh(
    new THREE.BoxGeometry(0.6, 0.85, 0.58),
    new THREE.MeshBasicMaterial()
  );
  adjacentMesh.position.set(0.95, 0.425, 0.29);
  scene.add(adjacentMesh);

  const moveSprite = new THREE.Sprite(new THREE.SpriteMaterial());
  moveSprite.position.set(0.3, -0.2, 0.78);
  moveSprite.scale.set(0.3, 0.3, 0.3);
  moveSprite.renderOrder = 1005;
  scene.add(moveSprite);

  scene.updateMatrixWorld(true);

  const camera = new THREE.PerspectiveCamera(75, 1, 0.1, 1000);
  camera.position.set(0.5, 2.0, 3.0);
  camera.lookAt(0.5, 0.5, 0.3);
  camera.updateMatrixWorld();

  const raycaster = new THREE.Raycaster();
  raycaster.camera = camera;

  const adjacentCenter = new THREE.Vector3(0.95, 0.425, 0.29);
  raycaster.set(camera.position, adjacentCenter.clone().sub(camera.position).normalize());
  const adjacentHits = raycaster.intersectObjects([built.group, adjacentMesh], true);
  assert.ok(adjacentHits.length > 0);
  assert.equal(adjacentHits[0].object, adjacentMesh);
  assert.equal(raycaster.intersectObject(built.group, true).length, 0);

  const movePos = new THREE.Vector3(0.3, -0.2, 0.78);
  raycaster.set(camera.position, movePos.clone().sub(camera.position).normalize());
  const moveHits = raycaster.intersectObjects([built.group, moveSprite], true);
  assert.ok(moveHits.length > 0);
  assert.equal(moveHits[0].object, moveSprite);

  edgeOutlines.disposeEdgeOutlines(lines);
  built.disposeGeometries();
  adjacentMesh.geometry.dispose();
  adjacentMesh.material.dispose();
  moveSprite.material.dispose();
});

test('renameExpressionVariable replaces only matching variable tokens while preserving formatting and functions', () => {
  assert.equal(exprEngine.isReservedExpressionFunction('min'), true);
  assert.equal(exprEngine.isReservedExpressionFunction('clamp'), true);
  assert.equal(exprEngine.isReservedExpressionFunction('width'), false);
  assert.equal(exprEngine.isReservedExpressionFunction('toString'), false);

  const basic = exprEngine.renameExpressionVariable('  a + alto + a_1 + (a * 2)  ', 'a', 'ancho');
  assert.equal(basic.changed, true);
  assert.equal(basic.error, undefined);
  assert.equal(basic.result, '  ancho + alto + a_1 + (ancho * 2)  ');

  const fnCall = exprEngine.renameExpressionVariable('min(min, max(min, 10)) + min (1, 2)', 'min', 'minVal');
  assert.equal(fnCall.changed, true);
  assert.equal(fnCall.result, 'min(minVal, max(minVal, 10)) + min (1, 2)');

  const unchanged = exprEngine.renameExpressionVariable('width - 2 * thickness', 'depth', 'prof');
  assert.equal(unchanged.changed, false);
  assert.equal(unchanged.result, 'width - 2 * thickness');

  const sameName = exprEngine.renameExpressionVariable('width + 10', 'width', 'width');
  assert.equal(sameName.changed, false);
  assert.equal(sameName.result, 'width + 10');

  const invalid = exprEngine.renameExpressionVariable('width @ 10', 'width', 'ancho');
  assert.equal(invalid.changed, false);
  assert.ok(invalid.error);
  assert.equal(invalid.result, 'width @ 10');
});

test('findUnknownExpressionVariables identifies unknown variables and reports syntax errors', () => {
  const known = new Set(['width', 'height', 'thickness']);

  const allKnown = exprEngine.findUnknownExpressionVariables('clamp(width - 2 * thickness, 100, height)', known);
  assert.deepEqual(allKnown.unknown, []);
  assert.equal(allKnown.error, undefined);

  const withUnknown = exprEngine.findUnknownExpressionVariables('width + foo - bar + foo', known);
  assert.deepEqual(withUnknown.unknown, ['foo', 'bar']);
  assert.equal(withUnknown.error, undefined);

  const syntaxErr = exprEngine.findUnknownExpressionVariables('width + * 2', known);
  assert.deepEqual(syntaxErr.unknown, []);
  assert.ok(syntaxErr.error);
});

test('validateVariableKey enforces format, reserved functions, and uniqueness', () => {
  const existing = ['width', 'height', 'thickness'];

  assert.equal(parametricModel.validateVariableKey('depth', existing), null);
  assert.equal(parametricModel.validateVariableKey('width', existing, 'width'), null);
  assert.ok(parametricModel.validateVariableKey('', existing));
  assert.ok(parametricModel.validateVariableKey('   ', existing));
  assert.ok(parametricModel.validateVariableKey('123abc', existing));
  assert.ok(parametricModel.validateVariableKey('my-var', existing));
  assert.ok(parametricModel.validateVariableKey('min', existing));
  assert.ok(parametricModel.validateVariableKey('clamp', existing));
  assert.ok(parametricModel.validateVariableKey('width', existing));
  assert.ok(parametricModel.validateVariableKey('width', existing, 'height'));
});

test('renameParametricVariable cascades renames purely, respects repeat.indexVar shadowing, visibleWhen, and sizeExpressions', () => {
  const baseDef = {
    schemaVersion: 1,
    units: 'mm',
    variables: [
      { key: 'width', label: 'Ancho', defaultValue: 800, min: 300, max: 1600, step: 10 },
      { key: 'height', label: 'Alto', defaultValue: 900, min: 300, max: 2400, step: 10 },
      { key: 'i', label: 'Indice global', defaultValue: 2, min: 1, max: 10, step: 1 },
      { key: 'idx', label: 'Indice custom', defaultValue: 3, min: 1, max: 10, step: 1 },
    ],
    boards: [
      {
        id: 'b1',
        name: 'Lateral',
        position: { x: 0, y: 0, z: 0 },
        size: { width: 18, height: 'height', depth: 'width / 2' },
        materialSlot: 0,
        visibleWhen: 'width >= 600',
      },
      {
        id: 'b_default_i',
        name: 'Estante default i',
        position: { x: 'i * 10', y: 'height / 2', z: 0 },
        size: { width: 'width - 36', height: 18, depth: 300 },
        materialSlot: 0,
        visibleWhen: 'i >= 0 && width >= 600',
        repeat: { count: 'i' },
      },
      {
        id: 'b_custom_idx',
        name: 'Estante custom idx',
        position: { x: 'idx * 10', y: 'i * 5', z: 0 },
        size: { width: 'width - 36', height: 18, depth: 300 },
        materialSlot: 0,
        visibleWhen: 'idx >= 0',
        repeat: { count: 'idx', indexVar: 'idx' },
      },
    ],
    sizeExpressions: {
      width: 'width',
      height: 'height + 10',
      depth: 580,
    },
  };

  const snapshot = JSON.stringify(baseDef);

  const renamedWidth = parametricModel.renameParametricVariable(baseDef, 'width', 'ancho');
  assert.equal(JSON.stringify(baseDef), snapshot);
  assert.equal(renamedWidth.changed, true);
  assert.equal(renamedWidth.definition.variables[0].key, 'ancho');
  assert.equal(renamedWidth.definition.boards[0].size.depth, 'ancho / 2');
  assert.equal(renamedWidth.definition.boards[0].visibleWhen, 'ancho >= 600');
  assert.equal(renamedWidth.definition.boards[1].size.width, 'ancho - 36');
  assert.equal(renamedWidth.definition.boards[1].visibleWhen, 'i >= 0 && ancho >= 600');
  assert.equal(renamedWidth.definition.boards[2].size.width, 'ancho - 36');
  assert.equal(renamedWidth.definition.sizeExpressions.width, 'ancho');
  assert.equal(renamedWidth.definition.sizeExpressions.height, 'height + 10');
  assert.equal(renamedWidth.updatedExpressions, 6);

  const renamedI = parametricModel.renameParametricVariable(baseDef, 'i', 'cant');
  assert.equal(renamedI.changed, true);
  assert.equal(renamedI.definition.variables[2].key, 'cant');
  assert.equal(renamedI.definition.boards[1].repeat.count, 'cant');
  assert.equal(renamedI.definition.boards[1].position.x, 'i * 10');
  assert.equal(renamedI.definition.boards[1].visibleWhen, 'i >= 0 && width >= 600');
  assert.equal(renamedI.definition.boards[2].position.y, 'cant * 5');
  assert.equal(renamedI.updatedExpressions, 2);

  const renamedIdx = parametricModel.renameParametricVariable(baseDef, 'idx', 'pasos');
  assert.equal(renamedIdx.changed, true);
  assert.equal(renamedIdx.definition.variables[3].key, 'pasos');
  assert.equal(renamedIdx.definition.boards[2].repeat.count, 'pasos');
  assert.equal(renamedIdx.definition.boards[2].position.x, 'idx * 10');
  assert.equal(renamedIdx.definition.boards[2].visibleWhen, 'idx >= 0');
  assert.equal(renamedIdx.updatedExpressions, 1);
});

test('applyParametricVariableRenames applies sequential renames cleanly', () => {
  const def = parametricModel.createDefaultParametricDefinition();
  const res = parametricModel.applyParametricVariableRenames(def, [
    { from: 'width', to: 'ancho' },
    { from: 'height', to: 'alto' },
    { from: 'ancho', to: 'w_total' },
  ]);

  assert.equal(res.changed, true);
  assert.ok(res.updatedExpressions > 0);
  assert.equal(res.definition.variables[0].key, 'w_total');
  assert.equal(res.definition.variables[1].key, 'alto');
  assert.equal(parametricModel.validateParametricDefinition(res.definition).valid, true);

  const evalBefore = parametricModel.evaluateParametricModel(def, {});
  const evalAfter = parametricModel.evaluateParametricModel(res.definition, {});
  assert.deepEqual(evalAfter.dimensionsMeters, evalBefore.dimensionsMeters);

  const noOp = parametricModel.applyParametricVariableRenames(def, []);
  assert.equal(noOp.changed, false);
  assert.equal(noOp.updatedExpressions, 0);
  assert.equal(noOp.definition, def);
});

test('resolveSlotMaterial resolves materialTypeId via materialTypes and supports case-insensitive global fallbacks', () => {
  const designMaterialDefaults = loadTypeScript('services/designMaterialDefaults.ts', {
    '../constants/designMaterials.json': { designMaterialSlots: [] },
    './budget': budget,
  });
  const remote3dModel = loadTypeScript('components/DesignScreen/3dView/remote3dModel.tsx', {
    react: require('react'),
    three: THREE,
    '../../../services/designMaterialDefaults': designMaterialDefaults,
  });
  const { resolveSlotMaterial } = remote3dModel;

  const appliedWood = { fileURL: 'file:///wood.jpg', scaleU: 100, scaleV: 100, version: 1 };
  const appliedStone = { fileURL: 'file:///stone.jpg', scaleU: 100, scaleV: 100, version: 1 };
  const appliedCustom = { fileURL: 'file:///custom.jpg', scaleU: 100, scaleV: 100, version: 1 };

  // 1. Falls back to looking up materialTypeId in materialTypes when materialTypeName is missing
  const viaMaterialTypes = resolveSlotMaterial({
    slot: 0,
    slotName: 'Slot 0',
    resolvedGlobalIds: { front: 'mat-wood' },
    globalMaterials: { front: appliedWood },
    objectSlotTypes: [{ slot: 0, materialTypeId: 'type-melamina', displayName: 'Frente' }],
    materialTypes: [{ id: 'type-melamina', name: 'Melamina' }],
    typeToDesignSlot: { melamina: 'front' },
  });
  assert.equal(viaMaterialTypes.targetMaterialId, 'mat-wood');
  assert.deepEqual(viaMaterialTypes.override, appliedWood);

  // 2. Case-insensitive globalMaterials / resolvedGlobalIds fallback by slotName
  const viaCaseInsensitiveSlotName = resolveSlotMaterial({
    slot: 1,
    slotName: 'MESADA',
    resolvedGlobalIds: { mesada: 'mat-stone' },
    globalMaterials: { mesada: appliedStone },
    objectSlotTypes: [],
    materialTypes: [],
    typeToDesignSlot: {},
  });
  assert.equal(viaCaseInsensitiveSlotName.targetMaterialId, 'mat-stone');
  assert.deepEqual(viaCaseInsensitiveSlotName.override, appliedStone);

  // 3. Case-insensitive globalMaterials / resolvedGlobalIds fallback by typeName
  const viaCaseInsensitiveTypeName = resolveSlotMaterial({
    slot: 2,
    slotName: 'Board_2',
    resolvedGlobalIds: { granito: 'mat-stone' },
    globalMaterials: { Granito: appliedStone },
    objectSlotTypes: [{ slot: 2, materialTypeId: 'type-granito' }],
    materialTypes: [{ id: 'type-granito', name: 'GRANITO' }],
    typeToDesignSlot: {},
  });
  assert.equal(viaCaseInsensitiveTypeName.targetMaterialId, 'mat-stone');
  assert.deepEqual(viaCaseInsensitiveTypeName.override, appliedStone);

  // 4. Instance override + materialDataById fallback
  const viaInstanceOverride = resolveSlotMaterial({
    slot: 0,
    slotName: 'Slot 0',
    materialOverrides: { 0: 'mat-custom' },
    resolvedGlobalIds: { front: 'mat-wood' },
    materialDataById: { 'mat-custom': appliedCustom },
    objectSlotTypes: [{ slot: 0, materialTypeId: 'type-melamina' }],
    materialTypes: [{ id: 'type-melamina', name: 'Melamina' }],
    typeToDesignSlot: { melamina: 'front' },
  });
  assert.equal(viaInstanceOverride.targetMaterialId, 'mat-custom');
  assert.deepEqual(viaInstanceOverride.override, appliedCustom);
});

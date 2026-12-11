const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const THREE = require('three');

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
const exprEngine = loadTypeScript('services/parametricExpression.ts');
const parametricModel = loadTypeScript('services/parametricModel.ts', {
  './parametricExpression': exprEngine,
});
const materialParts = loadTypeScript('services/materialParts.ts', {
  './budget': budget,
});
const variants = loadTypeScript('services/variants.ts', {
  './budget': budget,
  './materialParts': materialParts,
  './parametricModel': parametricModel,
});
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
const moveBehaviours = loadTypeScript('components/DesignScreen/3dView/moveBehaviours.ts', {
  '../../../services/countertopSurfaces': countertopSurfaces,
});
const cutoutGuideGeometry = loadTypeScript('services/cutoutGuideGeometry.ts', {
  three: THREE,
  './countertopSurfaces': countertopSurfaces,
});
const projectStorage = loadTypeScript('services/projectStorage.ts', {
  './budget': budget,
  './materialParts': materialParts,
});

const ROOM = {
  width: 5.0,
  height: 2.7,
  depth: 4.0,
  leftWall: true,
  rightWall: true,
};

test('config-driven countertop surface resolution cascade handles defaults, module overrides, and instance overrides', () => {
  const materialTypes = [
    { id: 'mt-mdf', name: 'MDF' },
    { id: 'mt-marble', name: 'marble' },
    { id: 'mt-granite', name: 'Granite' },
  ];
  const slotTypes = [
    { objectModelId: 'm1', version: 1, slot: 0, materialTypeId: 'mt-mdf', materialTypeName: 'MDF', displayName: 'Estructura' },
    { objectModelId: 'm1', version: 1, slot: 1, materialTypeId: 'mt-marble', materialTypeName: 'marble', displayName: 'Mesada Marmol' },
    { objectModelId: 'm1', version: 1, slot: 2, materialTypeId: 'mt-marble', materialTypeName: 'marble', displayName: 'Zocalo Marmol' },
  ];

  // 1. Config default: marble slot is cuttable by default, MDF slot is not
  assert.equal(
    countertopSurfaces.resolveIsSlotDefaultCountertop(1, { slotTypes, materialTypes }),
    true
  );
  assert.equal(
    countertopSurfaces.resolveIsSlotDefaultCountertop(0, { slotTypes, materialTypes }),
    false
  );

  // 2. Parametric board cascade: auto inherits slot type, explicit true/false overrides slot type
  const woodBarTopBoard = {
    id: 'bar_top',
    name: 'Tapa Barra Madera',
    materialSlot: 0, // MDF / wood
    isCountertop: true, // Explicit opt-in
  };
  const marbleBacksplashBoard = {
    id: 'backsplash_board',
    name: 'Alzada Vertical Marmol',
    materialSlot: 1, // Marble
    isCountertop: false, // Explicit opt-out
  };
  const autoMarbleTopBoard = {
    id: 'main_top',
    name: 'Mesada Principal',
    materialSlot: 1, // Marble (auto)
  };

  assert.equal(
    countertopSurfaces.resolveParametricBoardIsCountertop(woodBarTopBoard, { slotTypes, materialTypes }),
    true
  );
  assert.equal(
    countertopSurfaces.resolveParametricBoardIsCountertop(marbleBacksplashBoard, { slotTypes, materialTypes }),
    false
  );
  assert.equal(
    countertopSurfaces.resolveParametricBoardIsCountertop(autoMarbleTopBoard, { slotTypes, materialTypes }),
    true
  );

  // 3. GLB part cascade: module-level countertopParts & excludedCountertopParts override config defaults
  const glbWoodTopPart = {
    identifier: 'Wood_Bar_Surface',
    materialIndex: 0,
    materialName: 'Oak_MDF',
    displayName: 'Oak_MDF',
  };
  const glbMarbleSplashPart = {
    identifier: 'Vertical_Splash',
    materialIndex: 2,
    materialName: 'Carrara',
    displayName: 'Carrara',
  };
  const glbMarbleCounterPart = {
    identifier: 'Counter_Slab',
    materialIndex: 1,
    materialName: 'Carrara',
    displayName: 'Carrara',
  };

  // Without module overrides:
  assert.equal(
    countertopSurfaces.resolveGlbPartIsCountertop(glbWoodTopPart, { slotTypes, materialTypes }),
    false
  );
  assert.equal(
    countertopSurfaces.resolveGlbPartIsCountertop(glbMarbleSplashPart, { slotTypes, materialTypes }),
    true
  );

  // With module overrides in ObjectProperties:
  const moduleProps = {
    movingBehaviour: 'counter',
    countertopParts: ['Wood_Bar_Surface'],
    excludedCountertopParts: ['Vertical_Splash'],
  };
  assert.equal(
    countertopSurfaces.resolveGlbPartIsCountertop(glbWoodTopPart, {
      moduleProperties: moduleProps,
      slotTypes,
      materialTypes,
    }),
    true
  );
  assert.equal(
    countertopSurfaces.resolveGlbPartIsCountertop(glbMarbleSplashPart, {
      moduleProperties: moduleProps,
      slotTypes,
      materialTypes,
    }),
    false
  );
  assert.equal(
    countertopSurfaces.resolveGlbPartIsCountertop(glbMarbleCounterPart, {
      moduleProperties: moduleProps,
      slotTypes,
      materialTypes,
    }),
    true
  );

  // 4. Per-instance override takes precedence over module & config defaults
  assert.equal(
    countertopSurfaces.resolveGlbPartIsCountertop(glbMarbleCounterPart, {
      moduleProperties: moduleProps,
      instanceOverride: { excludedCountertopParts: ['slot:1'] },
      slotTypes,
      materialTypes,
    }),
    false
  );
  assert.equal(
    countertopSurfaces.resolveGlbPartIsCountertop(glbMarbleSplashPart, {
      moduleProperties: moduleProps,
      instanceOverride: { countertopParts: ['Vertical_Splash'] },
      slotTypes,
      materialTypes,
    }),
    true
  );
});

test('ObjectProperties round-trips countertop parts, mountType, and cutout specifications cleanly', () => {
  const props = {
    geometryType: 'glb',
    movingBehaviour: 'countertop',
    mountType: 'under-mount',
    cutout: {
      shape: 'roundedRect',
      width: 0.54,
      depth: 0.42,
      cornerRadius: 0.03,
      offsetX: 0.015,
      offsetZ: -0.02,
    },
  };

  const serialized = furnitureModels.serializeObjectProperties(props);
  assert.ok(serialized.includes('moving-behavior:countertop'));
  assert.ok(serialized.includes('mount-type:under-mount'));
  assert.ok(serialized.includes('cutout:shape=roundedRect,width=0.54,depth=0.42,cornerRadius=0.03,offsetX=0.015,offsetZ=-0.02'));

  const parsed = furnitureModels.parseObjectProperties(serialized);
  assert.equal(parsed.movingBehaviour, 'countertop');
  assert.equal(parsed.mountType, 'under-mount');
  assert.deepEqual(parsed.cutout, {
    shape: 'roundedRect',
    width: 0.54,
    depth: 0.42,
    cornerRadius: 0.03,
    offsetX: 0.015,
    offsetZ: -0.02,
  });

  const counterModuleProps = {
    movingBehaviour: 'counter',
    countertopParts: ['Top_Board_Mesh', 'Island_Wing'],
    excludedCountertopParts: ['Backsplash_Mesh'],
  };
  const serializedCounter = furnitureModels.serializeObjectProperties(counterModuleProps);
  const parsedCounter = furnitureModels.parseObjectProperties(serializedCounter);
  assert.deepEqual(parsedCounter.countertopParts, ['Top_Board_Mesh', 'Island_Wing']);
  assert.deepEqual(parsedCounter.excludedCountertopParts, ['Backsplash_Mesh']);
});

test('parametric board isCountertop flag round-trips through JSON and evaluates cleanly', () => {
  const def = parametricModel.createDefaultParametricDefinition();
  const topBoard = def.boards.find((b) => b.id === 'top_board');
  const backBoard = def.boards.find((b) => b.id === 'back_panel');
  topBoard.isCountertop = true;
  backBoard.isCountertop = false;

  const reparsed = parametricModel.parseParametricDefinitionJson(JSON.stringify(def));
  assert.equal(reparsed.boards.find((b) => b.id === 'top_board').isCountertop, true);
  assert.equal(reparsed.boards.find((b) => b.id === 'back_panel').isCountertop, false);
  assert.equal(reparsed.boards.find((b) => b.id === 'left_side').isCountertop, undefined);

  const evaluated = parametricModel.evaluateParametricModel(reparsed);
  assert.equal(evaluated.boards.find((b) => b.id === 'top_board').isCountertop, true);
  assert.equal(evaluated.boards.find((b) => b.id === 'back_panel').isCountertop, false);
});

test('multi-height surface detection snaps top-mount to top face and under-mount to bottom face across counter, island, and bar', () => {
  // Main counter: top at 0.90 m, thickness 0.03 m (bottom 0.87 m)
  const mainCounter = {
    id: 'main-counter',
    position: [0, 0, 0],
    rotation: 0,
    dimensions: [1.2, 0.90, 0.6],
    objectProperties: { movingBehaviour: 'counter' },
    countertopSurfaces: [
      {
        partKey: 'slab',
        localX: 0,
        localY: 0.87,
        localZ: 0,
        width: 1.2,
        height: 0.03,
        depth: 0.6,
      },
    ],
  };

  // Kitchen island: top at 0.95 m, thickness 0.04 m (bottom 0.91 m)
  const islandCounter = {
    id: 'island',
    position: [1.0, 0, 1.8],
    rotation: 0,
    dimensions: [1.8, 0.95, 0.9],
    objectProperties: { movingBehaviour: 'free' },
    countertopSurfaces: [
      {
        partKey: 'island_slab',
        localX: 0,
        localY: 0.91,
        localZ: 0,
        width: 1.8,
        height: 0.04,
        depth: 0.9,
      },
    ],
  };

  // Breakfast bar: elevated bar top at 1.15 m, thickness 0.05 m (bottom 1.10 m)
  const breakfastBar = {
    id: 'breakfast-bar',
    position: [3.2, 0, 1.8],
    rotation: 0,
    dimensions: [1.2, 1.15, 0.5],
    objectProperties: { movingBehaviour: 'free' },
    countertopSurfaces: [
      {
        partKey: 'bar_top',
        localX: 0,
        localY: 1.10,
        localZ: 0,
        width: 1.2,
        height: 0.05,
        depth: 0.5,
      },
    ],
  };

  const allObjects = [mainCounter, islandCounter, breakfastBar];

  const cooktopProps = {
    movingBehaviour: 'countertop',
    mountType: 'top-mount',
    cutout: { shape: 'rect', width: 0.56, depth: 0.48 },
  };
  const cooktopDims = [0.60, 0.06, 0.52];

  const undermountSinkProps = {
    movingBehaviour: 'countertop',
    mountType: 'under-mount',
    cutout: { shape: 'roundedRect', width: 0.50, depth: 0.40, cornerRadius: 0.02 },
  };
  const sinkDims = [0.54, 0.22, 0.44];

  // Drag top-mount cooktop onto main counter -> Y = 0.90
  const snapMainTop = moveBehaviours.computeDragMove(
    {
      objectId: 'cooktop-1',
      origin: [-2.5, 0, 0],
      initialPosition: [0.3, 0, 0.04],
      objectRotation: 0,
      objectDimensions: cooktopDims,
      objectProperties: cooktopProps,
      room3d: ROOM,
      magnetEnabled: true,
      allObjects,
    },
    0,
    0,
    0.3,
    0.04
  );
  assert.ok(Math.abs(snapMainTop.newY - 0.90) < 1e-6);
  assert.ok(snapMainTop.countertopSnap);
  assert.equal(snapMainTop.countertopSnap.matchedSurfaces[0].parentObjectId, 'main-counter');

  // Drag top-mount cooktop onto island -> Y = 0.95
  const snapIslandTop = moveBehaviours.computeDragMove(
    {
      objectId: 'cooktop-1',
      origin: [-2.5, 0, 0],
      initialPosition: [0.3, 0.90, 0.04],
      objectRotation: 0,
      objectDimensions: cooktopDims,
      objectProperties: cooktopProps,
      room3d: ROOM,
      magnetEnabled: true,
      allObjects,
    },
    1.2,
    1.95,
    1.5,
    1.99
  );
  assert.ok(Math.abs(snapIslandTop.newY - 0.95) < 1e-6);
  assert.equal(snapIslandTop.countertopSnap.matchedSurfaces[0].parentObjectId, 'island');

  // Drag top-mount cooktop onto breakfast bar -> Y = 1.15
  const snapBarTop = moveBehaviours.computeDragMove(
    {
      objectId: 'cooktop-1',
      origin: [-2.5, 0, 0],
      initialPosition: [1.5, 0.95, 1.99],
      objectRotation: 0,
      objectDimensions: cooktopDims,
      objectProperties: cooktopProps,
      room3d: ROOM,
      magnetEnabled: true,
      allObjects,
    },
    1.9,
    -0.2,
    3.4,
    1.79
  );
  assert.ok(Math.abs(snapBarTop.newY - 1.15) < 1e-6);
  assert.equal(snapBarTop.countertopSnap.matchedSurfaces[0].parentObjectId, 'breakfast-bar');

  // Drag under-mount sink onto main counter -> attaches flush against bottom face (0.87 - 0.22 = 0.65)
  const snapMainUnder = moveBehaviours.computeDragMove(
    {
      objectId: 'sink-1',
      origin: [-2.5, 0, 0],
      initialPosition: [0.3, 0, 0.08],
      objectRotation: 0,
      objectDimensions: sinkDims,
      objectProperties: undermountSinkProps,
      room3d: ROOM,
      magnetEnabled: true,
      allObjects,
    },
    0,
    0,
    0.3,
    0.08
  );
  assert.ok(Math.abs(snapMainUnder.newY - (0.87 - 0.22)) < 1e-6);
  assert.ok(Math.abs(snapMainUnder.newY + sinkDims[1] - 0.87) < 1e-6);

  // Drag under-mount sink onto island -> attaches flush against island bottom face (0.91 - 0.22 = 0.69)
  const snapIslandUnder = moveBehaviours.computeDragMove(
    {
      objectId: 'sink-1',
      origin: [-2.5, 0, 0],
      initialPosition: [0.3, 0.65, 0.08],
      objectRotation: 0,
      objectDimensions: sinkDims,
      objectProperties: undermountSinkProps,
      room3d: ROOM,
      magnetEnabled: true,
      allObjects,
    },
    1.3,
    1.95,
    1.6,
    2.03
  );
  assert.ok(Math.abs(snapIslandUnder.newY - (0.91 - 0.22)) < 1e-6);
  assert.ok(Math.abs(snapIslandUnder.newY + sinkDims[1] - 0.91) < 1e-6);
});

test('fixture placement seamlessly spans across the seam between two adjacent countertop modules', () => {
  const leftCounter = {
    id: 'counter-left',
    position: [0.6, 0, 0],
    rotation: 0,
    dimensions: [0.6, 0.90, 0.6],
    objectProperties: { movingBehaviour: 'counter' },
    countertopSurfaces: [
      {
        partKey: 'top',
        localX: 0,
        localY: 0.87,
        localZ: 0,
        width: 0.6,
        height: 0.03,
        depth: 0.6,
      },
    ],
  };

  const rightCounter = {
    id: 'counter-right',
    position: [1.2, 0, 0],
    rotation: 0,
    dimensions: [0.6, 0.90, 0.6],
    objectProperties: { movingBehaviour: 'counter' },
    countertopSurfaces: [
      {
        partKey: 'top',
        localX: 0,
        localY: 0.87,
        localZ: 0,
        width: 0.6,
        height: 0.03,
        depth: 0.6,
      },
    ],
  };

  // Wide 0.80m sink centered right on the X = 1.20m seam (from X = 0.80 to X = 1.60)
  const wideSinkDims = [0.80, 0.20, 0.50];
  const wideSinkProps = {
    movingBehaviour: 'countertop',
    mountType: 'top-mount',
    cutout: { shape: 'rect', width: 0.76, depth: 0.44 },
  };

  const seamMove = moveBehaviours.computeDragMove(
    {
      objectId: 'wide-sink',
      origin: [-2.5, 0, 0],
      initialPosition: [0.80, 0, 0.05],
      objectRotation: 0,
      objectDimensions: wideSinkDims,
      objectProperties: wideSinkProps,
      room3d: ROOM,
      magnetEnabled: true,
      allObjects: [leftCounter, rightCounter],
    },
    0,
    0,
    1.20,
    0.30
  );

  assert.ok(seamMove.countertopSnap);
  assert.equal(seamMove.countertopSnap.matchedSurfaces.length, 2);
  const matchedParents = seamMove.countertopSnap.matchedSurfaces.map((s) => s.parentObjectId).sort();
  assert.deepEqual(matchedParents, ['counter-left', 'counter-right']);
  assert.ok(Math.abs(seamMove.newY - 0.90) < 1e-6);
  assert.ok(Math.abs(seamMove.newX - 0.80) < 1e-6);
  // Combined coverage across both adjacent counters should be 100% (1.0)
  assert.ok(seamMove.countertopSnap.totalCoverageRatio > 0.99);
});

test('non-destructive project persistence stores only clean instance state and optional overrides without baked geometry', async () => {
  const counterInstance = {
    id: 'inst-counter',
    name: 'Bajo 60',
    modelId: 'model-counter',
    version: 1,
    position: [0, 0, 0],
    rotation: 0,
    dimensions: [0.6, 0.9, 0.6],
    color: '#ffffff',
    modelUrl: 'https://cdn.example.com/counter.glb',
    objectProperties: { movingBehaviour: 'counter' },
    countertopPartsOverride: {
      countertopParts: ['slot:0'],
    },
    countertopSurfaces: [
      {
        partKey: 'runtime_only_mesh',
        localX: 0,
        localY: 0.87,
        localZ: 0,
        width: 0.6,
        height: 0.03,
        depth: 0.6,
      },
    ],
  };

  const sinkInstance = {
    id: 'inst-sink',
    name: 'Bacha Doble',
    modelId: 'model-sink',
    version: 1,
    position: [0.05, 0.67, 0.05],
    rotation: 0,
    dimensions: [0.5, 0.2, 0.45],
    color: '#ffffff',
    modelUrl: 'https://cdn.example.com/sink.glb',
    objectProperties: {
      movingBehaviour: 'countertop',
      mountType: 'under-mount',
      cutout: { shape: 'roundedRect', width: 0.46, depth: 0.4, cornerRadius: 0.025 },
    },
  };

  const serialized = projectStorage.serializeProjectState(ROOM, [counterInstance, sinkInstance]);
  // Ensure runtime discovered geometry bounds are never persisted into project JSON
  assert.equal('countertopSurfaces' in serialized.instances[0], false);
  assert.deepEqual(serialized.instances[0].countertopPartsOverride, {
    countertopParts: ['slot:0'],
  });
  assert.equal(serialized.instances[1].countertopPartsOverride, undefined);

  const restored = await projectStorage.deserializeProjectState(
    JSON.parse(JSON.stringify(serialized)),
    async (modelId) => `https://cdn.example.com/${modelId}.glb`
  );
  assert.deepEqual(restored.objects[0].countertopPartsOverride, {
    countertopParts: ['slot:0'],
  });
  assert.equal(restored.objects[1].objectProperties.mountType, 'under-mount');
  assert.equal(restored.objects[1].objectProperties.cutout.shape, 'roundedRect');
});

test('3D preview and drag cutout guide geometry helpers support rect, roundedRect, and circle shapes', () => {
  const rectPts = cutoutGuideGeometry.createCutoutOutlinePoints('rect', 0.56, 0.48);
  const roundedPts = cutoutGuideGeometry.createCutoutOutlinePoints('roundedRect', 0.56, 0.48, 0.03);
  const circlePts = cutoutGuideGeometry.createCutoutOutlinePoints('circle', 0.45, 0.45);

  assert.ok(rectPts.length >= 5);
  assert.ok(roundedPts.length > rectPts.length);
  assert.ok(circlePts.length > 16);

  const vol = cutoutGuideGeometry.createCutoutGuideVolumeGeometry(
    { shape: 'roundedRect', width: 0.5, depth: 0.4, cornerRadius: 0.02 },
    0.035
  );
  vol.computeBoundingBox();
  assert.ok(Math.abs(vol.boundingBox.max.x - 0.25) < 1e-3);
  assert.ok(Math.abs(vol.boundingBox.max.y - 0.035) < 1e-3);
  vol.dispose();
});

test('changing sizeX/Y/Z does not alter sanitized cutout dimensions or preview cutout geometry', () => {
  const cutout = {
    shape: 'roundedRect',
    width: 0.72,
    depth: 0.44,
    cornerRadius: 0.03,
    offsetX: 0.05,
    offsetZ: -0.02,
  };

  const specA = countertopSurfaces.sanitizeCutoutSpec(cutout, [0.8, 0.2, 0.5]);
  const specB = countertopSurfaces.sanitizeCutoutSpec(cutout, [2.0, 1.5, 1.2]);
  assert.deepEqual(specA, specB);

  const previewA = cutoutGuideGeometry.mapDesignCutoutToPreviewFrame(specA);
  const previewB = cutoutGuideGeometry.mapDesignCutoutToPreviewFrame(specB);
  assert.deepEqual(previewA, previewB);

  const vol = cutoutGuideGeometry.createCutoutGuideVolumeGeometry(previewA.spec, 0.035);
  vol.computeBoundingBox();
  assert.ok(Math.abs((vol.boundingBox.max.x - vol.boundingBox.min.x) - 0.44) < 1e-3);
  assert.ok(Math.abs((vol.boundingBox.max.z - vol.boundingBox.min.z) - 0.72) < 1e-3);
  assert.ok(Math.abs((vol.boundingBox.max.y - vol.boundingBox.min.y) - 0.035) < 1e-3);
  vol.dispose();
});

test('preview-to-design coordinate mapping aligns width, depth, +offsetX, and +offsetZ across -PI/2 design rotation', () => {
  const designSpec = {
    shape: 'rect',
    width: 0.76,
    depth: 0.46,
    offsetX: 0.1,
    offsetZ: 0.05,
  };

  const preview = cutoutGuideGeometry.mapDesignCutoutToPreviewFrame(designSpec);
  assert.equal(preview.spec.width, 0.46);
  assert.equal(preview.spec.depth, 0.76);
  assert.equal(preview.offsetX, 0.05);
  assert.equal(preview.offsetZ, -0.1);

  // Applying the design runtime's -PI/2 Y-rotation to the preview offset must recover (+offsetX, +offsetZ)
  const theta = -Math.PI / 2;
  const cos = Math.cos(theta);
  const sin = Math.sin(theta);
  const designOffsetX = preview.offsetX * cos + preview.offsetZ * sin;
  const designOffsetZ = -preview.offsetX * sin + preview.offsetZ * cos;
  assert.ok(Math.abs(designOffsetX - designSpec.offsetX) < 1e-9);
  assert.ok(Math.abs(designOffsetZ - designSpec.offsetZ) < 1e-9);

  // Verify resolveFixtureWorldCutout at rotation=0 applies +offsetX and +offsetZ in the same direction
  const world = countertopSurfaces.resolveFixtureWorldCutout(
    [0, 0, 0],
    0,
    [1, 0.2, 1],
    { cutout: designSpec }
  );
  assert.ok(Math.abs(world.centerX - (0.5 + 0.1)) < 1e-9);
  assert.ok(Math.abs(world.centerZ - (0.5 + 0.05)) < 1e-9);
  assert.equal(world.width, 0.76);
  assert.equal(world.depth, 0.46);
});

test('countertop-surface parses, serializes, and round-trips through ObjectProperties cleanly', () => {
  const spec = {
    width: 1.2,
    depth: 0.6,
    height: 0.85,
    offsetX: 0.02,
    offsetZ: -0.05,
  };

  const segment = countertopSurfaces.serializeCountertopSurfaceSegment(spec);
  assert.equal(segment, 'countertop-surface:width=1.2,depth=0.6,height=0.85,offsetX=0.02,offsetZ=-0.05');

  const parsedSegment = countertopSurfaces.parseCountertopSurfaceSegment(segment);
  assert.deepEqual(parsedSegment, spec);

  const props = {
    geometryType: 'glb',
    movingBehaviour: 'counter',
    countertopSurface: spec,
  };
  const serializedProps = furnitureModels.serializeObjectProperties(props);
  assert.ok(serializedProps.includes('moving-behavior:counter'));
  assert.ok(serializedProps.includes(segment));

  const parsedProps = furnitureModels.parseObjectProperties(serializedProps);
  assert.equal(parsedProps.movingBehaviour, 'counter');
  assert.deepEqual(parsedProps.countertopSurface, spec);

  // Zero offsets are omitted during serialization and invalid specs return undefined/empty
  assert.equal(
    countertopSurfaces.serializeCountertopSurfaceSegment({ width: 0.8, depth: 0.6, height: 0.9, offsetX: 0, offsetZ: 0 }),
    'countertop-surface:width=0.8,depth=0.6,height=0.9'
  );
  assert.equal(countertopSurfaces.parseCountertopSurfaceSegment('width=0.8,depth=0.6'), undefined);
  assert.equal(countertopSurfaces.parseCountertopSurfaceSegment('width=-1,depth=0.6,height=0.9'), undefined);
});

test('snapping to a .glb module with countertopSurface.height lower than sizeY uses flat surface below backsplash guard', () => {
  // Module total sizeY is 1.05m (0.85m flat counter + 0.20m rear backsplash guard),
  // with countertopSurface.height = 0.85m and offsetZ = 0.02m (shifted forward away from rear guard).
  const counterWithBacksplash = {
    id: 'glb-counter-guard',
    position: [0.4, 0, 0],
    rotation: 0,
    dimensions: [1.2, 1.05, 0.64],
    objectProperties: {
      geometryType: 'glb',
      movingBehaviour: 'counter',
      countertopSurface: {
        width: 1.2,
        depth: 0.6,
        height: 0.85,
        offsetX: 0,
        offsetZ: 0.02,
      },
    },
  };

  const discoveredWorld = countertopSurfaces.discoverObjectCountertopSurfaces(counterWithBacksplash);
  assert.equal(discoveredWorld.length, 1);
  assert.equal(discoveredWorld[0].partKey, 'countertop_surface');
  assert.ok(Math.abs(discoveredWorld[0].topY - 0.85) < 1e-6);
  assert.ok(Math.abs(discoveredWorld[0].bottomY - 0.82) < 1e-6);
  assert.ok(Math.abs(discoveredWorld[0].centerX - (0.4 + 0.6)) < 1e-6);
  assert.ok(Math.abs(discoveredWorld[0].centerZ - (0.32 + 0.02)) < 1e-6);

  const sinkProps = {
    movingBehaviour: 'countertop',
    mountType: 'top-mount',
    cutout: { shape: 'rect', width: 0.56, depth: 0.44 },
  };
  const sinkDims = [0.6, 0.18, 0.5];

  const dragResult = moveBehaviours.computeDragMove(
    {
      objectId: 'sink-1',
      origin: [-2.5, 0, 0],
      initialPosition: [0.7, 0, 0.09],
      objectRotation: 0,
      objectDimensions: sinkDims,
      objectProperties: sinkProps,
      room3d: ROOM,
      magnetEnabled: true,
      allObjects: [counterWithBacksplash],
    },
    0,
    0,
    1.0,
    0.34
  );

  assert.ok(dragResult.countertopSnap);
  assert.ok(Math.abs(dragResult.newY - 0.85) < 1e-6);
  assert.ok(Math.abs(dragResult.countertopSnap.surfaceTopY - 0.85) < 1e-6);

  const undermountProps = {
    movingBehaviour: 'countertop',
    mountType: 'under-mount',
    cutout: { shape: 'rect', width: 0.56, depth: 0.44 },
  };
  const underSnap = countertopSurfaces.resolveCountertopSnap({
    fixtureId: 'sink-under',
    targetPosition: [0.7, 0, 0.09],
    rotation: 0,
    dimensions: sinkDims,
    objectProperties: undermountProps,
    surfaces: discoveredWorld,
  });
  assert.ok(underSnap);
  assert.ok(Math.abs(underSnap.snappedY - (0.82 - 0.18)) < 1e-6);
});

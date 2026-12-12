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
const materialParts = loadTypeScript('services/materialParts.ts', { './budget': budget });
const variants = loadTypeScript('services/variants.ts', {
  './budget': budget,
  './materialParts': materialParts,
  './parametricModel': parametricModel,
});

console.log('Testing Variant Properties serialization & parsing...');
const rawProps = 'group:handles;label:Tiradores Modernos;allow-none:true;custom:abc';
const parsedProps = variants.parseVariantProperties(rawProps);
assert.equal(parsedProps.group, 'handles');
assert.equal(parsedProps.label, 'Tiradores Modernos');
assert.equal(parsedProps.allowNone, true);
assert.equal(parsedProps.raw.custom, 'abc');

const serializedProps = variants.serializeVariantProperties({
  group: 'legs',
  label: 'Patas de Madera',
  allowNone: false,
});
assert.ok(serializedProps.includes('group:legs'));
assert.ok(serializedProps.includes('label:Patas de Madera'));
assert.ok(serializedProps.includes('allow-none:false'));

console.log('Testing Default Variants segment parsing & serialization...');
const defaultSegment = 'default-variants:handles=var-h1,legs=null,doors=var-d1';
const parsedDefaults = variants.parseDefaultVariantsSegment(defaultSegment);
assert.equal(parsedDefaults.handles, 'var-h1');
assert.equal(parsedDefaults.legs, null);
assert.equal(parsedDefaults.doors, 'var-d1');

const serializedDefaultSeg = variants.serializeDefaultVariantsSegment({
  handles: 'var-h1',
  legs: null,
  doors: 'var-d2',
});
assert.ok(serializedDefaultSeg.startsWith('default-variants:'));
assert.ok(serializedDefaultSeg.includes('handles=var-h1'));
assert.ok(serializedDefaultSeg.includes('legs=null'));
assert.ok(serializedDefaultSeg.includes('doors=var-d2'));

console.log('Testing active variants resolution & variant modes...');
const mockVariants = [
  {
    id: 'handle-metal',
    objectId: 'mod-1',
    version: 1,
    name: 'Tirador Metálico',
    mode: 'additive',
    fileURL: 'https://storage/handle-metal.glb',
    variantProperties: 'group:handles;label:Tiradores;allow-none:true',
    materialPartsDelta: {
      add: [
        {
          id: 'part-handle-bracket',
          name: 'Soporte Tirador',
          materialSlot: 0,
          widthMm: 100,
          heightMm: 20,
          quantity: 2,
        },
      ],
    },
    budgetEntriesDelta: {
      add: [
        {
          id: 'cost-handle-hardware',
          name: 'Tornillería Tirador',
          basePrice: 15,
          materialSlot: null,
          quantity: 2,
        },
      ],
    },
  },
  {
    id: 'handle-none',
    objectId: 'mod-1',
    version: 1,
    name: 'Sin Tirador',
    mode: 'additive',
    fileURL: '',
    variantProperties: 'group:handles;label:Tiradores;allow-none:true',
  },
  {
    id: 'door-jpull',
    objectId: 'mod-1',
    version: 1,
    name: 'Puerta J-Pull',
    mode: 'replace',
    fileURL: 'https://storage/door-jpull.glb',
    variantProperties: 'group:doors;label:Puertas;allow-none:false',
    materialPartsDelta: {
      replace: [
        {
          targetPartId: 'door-panel',
          heightMm: 680,
        },
      ],
      remove: ['standard-trim'],
    },
    budgetEntriesDelta: {
      replace: [
        {
          targetEntryId: 'door-hinge',
          basePrice: 45,
        },
      ],
      remove: ['standard-handle-budget'],
    },
  },
  {
    id: 'legs-wood',
    objectId: 'mod-1',
    version: 1,
    name: 'Patas de Madera',
    mode: 'additive',
    fileURL: 'https://storage/legs-wood.glb',
    variantProperties: 'group:legs;label:Patas;allow-none:true',
    budgetEntriesDelta: {
      add: [
        {
          id: 'cost-wooden-legs',
          name: 'Kit 4 Patas Madera',
          basePrice: 80,
          materialSlot: null,
        },
      ],
    },
  },
];

// Test resolveActiveVariants with defaults:
const defaultMap = { handles: 'handle-metal', doors: 'door-jpull', legs: null };
const activeFromDefaults = variants.resolveActiveVariants(mockVariants, defaultMap);
assert.equal(activeFromDefaults.length, 2);
assert.ok(activeFromDefaults.some((v) => v.id === 'handle-metal'));
assert.ok(activeFromDefaults.some((v) => v.id === 'door-jpull'));

// Test resolveActiveVariants with instance overrides (e.g. choose legs, remove handles):
const instanceSelections = { handles: null, legs: 'legs-wood' };
const activeFromOverrides = variants.resolveActiveVariants(
  mockVariants,
  defaultMap,
  instanceSelections
);
assert.equal(activeFromOverrides.length, 2);
assert.ok(activeFromOverrides.some((v) => v.id === 'door-jpull'));
assert.ok(activeFromOverrides.some((v) => v.id === 'legs-wood'));
assert.ok(!activeFromOverrides.some((v) => v.id === 'handle-metal'));

// Test mesh resolution:
const meshResolution = variants.resolveVariantMeshes(
  'https://storage/base-module.glb',
  activeFromOverrides
);
assert.equal(meshResolution.primaryModelUrl, 'https://storage/door-jpull.glb');
assert.equal(meshResolution.additiveMeshes.length, 1);
assert.equal(meshResolution.additiveMeshes[0].fileURL, 'https://storage/legs-wood.glb');

console.log('Testing material parts deltas application...');
const baseParts = [
  {
    id: 'door-panel',
    name: 'Puerta Base',
    materialSlot: 0,
    widthMm: 400,
    heightMm: 700,
    quantity: 1,
  },
  {
    id: 'standard-trim',
    name: 'Moldura Estándar',
    materialSlot: 0,
    widthMm: 400,
    heightMm: 50,
    quantity: 1,
  },
  {
    id: 'side-panel',
    name: 'Lateral',
    materialSlot: 0,
    widthMm: 550,
    heightMm: 720,
    quantity: 2,
  },
];

// Apply door-jpull delta: replaces door-panel heightMm to 680, removes standard-trim
const updatedParts = variants.applyMaterialPartsDeltas(baseParts, [
  mockVariants.find((v) => v.id === 'door-jpull'),
  mockVariants.find((v) => v.id === 'handle-metal'),
]);
assert.equal(updatedParts.length, 3); // door-panel (modified), side-panel (unchanged), part-handle-bracket (added)
const doorPart = updatedParts.find((p) => p.id === 'door-panel');
assert.ok(doorPart);
assert.equal(doorPart.heightMm, 680);
assert.equal(doorPart.widthMm, 400); // preserved original width
assert.ok(!updatedParts.some((p) => p.id === 'standard-trim')); // removed
assert.ok(updatedParts.some((p) => p.id === 'part-handle-bracket')); // added

console.log('Testing budget entries deltas application...');
const baseBudgetEntries = [
  {
    id: 'door-hinge',
    name: 'Bisagras',
    basePrice: 30,
    materialSlot: null,
  },
  {
    id: 'standard-handle-budget',
    name: 'Tirador Estándar',
    basePrice: 10,
    materialSlot: null,
  },
];

const updatedBudgetEntries = variants.applyBudgetEntriesDeltas(baseBudgetEntries, [
  mockVariants.find((v) => v.id === 'door-jpull'),
  mockVariants.find((v) => v.id === 'legs-wood'),
]);
assert.equal(updatedBudgetEntries.length, 2); // door-hinge (price overridden to 45), cost-wooden-legs (added 80)
const hingeEntry = updatedBudgetEntries.find((e) => e.id === 'door-hinge');
assert.ok(hingeEntry);
assert.equal(hingeEntry.basePrice, 45);
assert.ok(!updatedBudgetEntries.some((e) => e.id === 'standard-handle-budget')); // removed
const legsEntry = updatedBudgetEntries.find((e) => e.id === 'cost-wooden-legs');
assert.ok(legsEntry);
assert.equal(legsEntry.basePrice, 80);

console.log('Testing resolveEffectiveModuleInventory with budget calculation...');
const mockVersion = {
  objectId: 'mod-1',
  version: 1,
  materialParts: baseParts,
  budgetEntries: baseBudgetEntries,
  variants: mockVariants,
  objectProperties: {
    defaultVariants: { handles: 'handle-metal', doors: null, legs: null },
  },
};

const effectiveInventory = variants.resolveEffectiveModuleInventory(mockVersion, {
  selectedVariants: { handles: 'handle-metal', legs: 'legs-wood' },
});

// Should include handle hardware (15) and wooden legs (80) + base hinges (30) + base standard-handle-budget (10)
const materials = [{ id: 'mdf', name: 'MDF', costMultiplier: 1.0 }];
const calculatedBudget = budget.calculateModuleBudget(
  effectiveInventory.entries,
  materials,
  () => 'mdf'
);
// Base entries: door-hinge (30) + standard-handle-budget (10)
// Added deltas: cost-handle-hardware (15) + cost-wooden-legs (80)
// Total budget should be 30 + 10 + 15 + 80 = 135
assert.equal(calculatedBudget.total, 135);

console.log('Testing Handle Type Normalization & Identification...');
assert.equal(variants.normalizeHandleKey('  Tirador Recto Negro  '), 'tirador-recto-negro');
assert.equal(variants.normalizeHandleKey('J-Pull Metálico'), 'j-pull-metalico');
assert.equal(variants.isHandleVariantGroup('handles'), true);
assert.equal(variants.isHandleVariantGroup('Tiradores'), true);
assert.equal(variants.isHandleVariantGroup('legs'), false);

const taggedHandleProps = variants.serializeVariantProperties({
  group: 'handles',
  label: 'Tiradores',
  allowNone: true,
  handleType: 'Recto Negro',
});
assert.ok(taggedHandleProps.includes('handle-type:recto-negro'));
const parsedTaggedHandle = variants.parseVariantProperties(taggedHandleProps);
assert.equal(parsedTaggedHandle.handleType, 'recto-negro');

const moduleAVariants = [
  {
    id: 'modA-h-black',
    objectId: 'mod-a',
    version: 1,
    name: 'Tirador Recto Negro 60cm',
    mode: 'additive',
    fileURL: 'https://storage/modA-black.glb',
    variantProperties: 'group:handles;label:Tiradores;allow-none:true;handle-type:recto-negro',
  },
  {
    id: 'modA-h-gold',
    objectId: 'mod-a',
    version: 1,
    name: 'Tirador Dorado',
    mode: 'additive',
    fileURL: 'https://storage/modA-gold.glb',
    variantProperties: 'group:handles;label:Tiradores;allow-none:true',
  },
];

const moduleBVariants = [
  {
    id: 'modB-h-black',
    objectId: 'mod-b',
    version: 1,
    name: 'Tirador Recto Negro 80cm',
    mode: 'additive',
    fileURL: 'https://storage/modB-black.glb',
    variantProperties: 'group:handles;label:Tiradores;allow-none:true;handle-type:recto-negro',
  },
];

assert.equal(variants.getVariantHandleTypeKey(moduleAVariants[0]), 'recto-negro');
assert.equal(variants.getVariantHandleTypeKey(moduleBVariants[0]), 'recto-negro');
assert.equal(variants.getVariantHandleTypeKey(moduleAVariants[1]), 'tirador-dorado');

const availableHandles = variants.collectAvailableHandleTypes([moduleAVariants, moduleBVariants]);
assert.ok(availableHandles.some((o) => o.key === variants.HANDLE_NONE_KEY));
assert.ok(availableHandles.some((o) => o.key === 'recto-negro'));
assert.ok(availableHandles.some((o) => o.key === 'tirador-dorado'));

console.log('Testing Reactive Design-Wide Handle Switching & Resolution Precedence...');
const modADefaults = { handles: 'modA-h-gold' };

// 1. No override, no design defaultHandleType -> falls back to module default ('modA-h-gold')
const resFallback = variants.resolveActiveVariants(moduleAVariants, modADefaults, undefined, null);
assert.equal(resFallback.length, 1);
assert.equal(resFallback[0].id, 'modA-h-gold');

// 2. Design defaultHandleType set to 'recto-negro', no instance override -> resolves to 'modA-h-black'
const resDesignDefault = variants.resolveActiveVariants(
  moduleAVariants,
  modADefaults,
  undefined,
  'recto-negro'
);
assert.equal(resDesignDefault.length, 1);
assert.equal(resDesignDefault[0].id, 'modA-h-black');

// 3. Design defaultHandleType set to 'tirador-dorado' on Module B (which doesn't have 'tirador-dorado') -> falls back to Module B default
const resUnmatchedDesignDefault = variants.resolveActiveVariants(
  moduleBVariants,
  { handles: 'modB-h-black' },
  undefined,
  'tirador-dorado'
);
assert.equal(resUnmatchedDesignDefault.length, 1);
assert.equal(resUnmatchedDesignDefault[0].id, 'modB-h-black');

// 4. Explicit instance override takes precedence over design defaultHandleType
const resExplicitOverride = variants.resolveActiveVariants(
  moduleAVariants,
  modADefaults,
  { handles: 'modA-h-gold' },
  'recto-negro'
);
assert.equal(resExplicitOverride.length, 1);
assert.equal(resExplicitOverride[0].id, 'modA-h-gold');

// 5. Explicit instance 'None' override (null) takes precedence over design defaultHandleType
const resExplicitNone = variants.resolveActiveVariants(
  moduleAVariants,
  modADefaults,
  { handles: null },
  'recto-negro'
);
assert.equal(resExplicitNone.length, 0);

// 6. Design defaultHandleType set to HANDLE_NONE_KEY removes handles when not overridden
const resGlobalNone = variants.resolveActiveVariants(
  moduleAVariants,
  modADefaults,
  undefined,
  variants.HANDLE_NONE_KEY
);
assert.equal(resGlobalNone.length, 0);

// 7. Active handle usages detection & targeted handle replacement
const sceneInstances = [
  {
    variants: moduleAVariants,
    objectProperties: { defaultVariants: modADefaults },
    selectedVariants: { handles: 'modA-h-gold' },
  },
  {
    variants: moduleBVariants,
    objectProperties: { defaultVariants: { handles: 'modB-h-black' } },
    selectedVariants: undefined,
  },
];
const usages = variants.collectActiveHandleUsages(sceneInstances, null, availableHandles);
assert.equal(usages.length, 2);
assert.ok(usages.some((u) => u.key === 'tirador-dorado' && u.count === 1));
assert.ok(usages.some((u) => u.key === 'recto-negro' && u.count === 1));

const replaceGoldWithBlack = variants.resolveVariantSelectionForHandleKey(moduleAVariants, 'recto-negro');
assert.equal(replaceGoldWithBlack.matched, true);
assert.equal(replaceGoldWithBlack.variantId, 'modA-h-black');

const replaceWithNone = variants.resolveVariantSelectionForHandleKey(moduleAVariants, variants.HANDLE_NONE_KEY);
assert.equal(replaceWithNone.matched, true);
assert.equal(replaceWithNone.variantId, null);

console.log('Testing Dual / Multi-Zone Handle Variants...');
const serializedTopHandle = variants.serializeVariantProperties({
  group: 'handles',
  label: 'Tiradores',
  allowNone: true,
  handlePosition: 'top',
});
assert.ok(serializedTopHandle.includes('group:handles'));
assert.ok(serializedTopHandle.includes('handle-position:top'));

const parsedTopHandle = variants.parseVariantProperties(serializedTopHandle);
assert.equal(parsedTopHandle.group, 'handles-top');
assert.equal(parsedTopHandle.baseGroup, 'handles');
assert.equal(parsedTopHandle.handlePosition, 'top');
assert.equal(parsedTopHandle.label, 'Tiradores Superiores');

const serializedBottomHandle = variants.serializeVariantProperties({
  group: 'handles',
  allowNone: true,
  handlePosition: 'Inferior',
});
assert.ok(serializedBottomHandle.includes('group:handles'));
assert.ok(serializedBottomHandle.includes('handle-position:bottom'));

const parsedBottomHandle = variants.parseVariantProperties(serializedBottomHandle);
assert.equal(parsedBottomHandle.group, 'handles-bottom');
assert.equal(parsedBottomHandle.baseGroup, 'handles');
assert.equal(parsedBottomHandle.handlePosition, 'bottom');
assert.equal(parsedBottomHandle.label, 'Tiradores Inferiores');

assert.ok(variants.compareVariantGroups('handles-top', 'handles-bottom') < 0);

const tallTopRectoNegro = {
  id: 'tall-top-recto',
  objectId: 'tall-1',
  version: 1,
  name: 'Tirador Recto Negro Superior',
  mode: 'additive',
  fileURL: 'https://storage/tall-top-recto.glb',
  variantProperties: 'group:handles;label:Tiradores;allow-none:true;handle-position:top',
};
assert.equal(variants.getVariantHandleTypeKey(tallTopRectoNegro), 'tirador-recto-negro');
assert.equal(variants.getVariantHandleTypeLabel(tallTopRectoNegro), 'Tirador Recto Negro');

const tallFurnitureVariants = [
  {
    id: 'tall-top-j',
    objectId: 'tall-1',
    version: 1,
    name: 'Perfil J Superior',
    mode: 'additive',
    fileURL: 'https://storage/tall-top-j.glb',
    variantProperties: 'group:handles;label:Tiradores;allow-none:true;handle-type:perfil-j;handle-position:top',
    materialPartsDelta: {
      add: [
        {
          id: 'part-top-handle',
          name: 'Tirador Superior Perfil J',
          materialSlot: 0,
          widthMm: 600,
          heightMm: 35,
          quantity: 1,
        },
      ],
    },
    budgetEntriesDelta: {
      add: [
        {
          id: 'cost-top-handle',
          name: 'Mano de obra Perfil J Superior',
          basePrice: 25,
          materialSlot: null,
        },
      ],
    },
  },
  {
    id: 'tall-top-black',
    objectId: 'tall-1',
    version: 1,
    name: 'Recto Negro Superior',
    mode: 'additive',
    fileURL: 'https://storage/tall-top-black.glb',
    variantProperties: 'group:handles;label:Tiradores;allow-none:true;handle-type:recto-negro;handle-position:top',
  },
  {
    id: 'tall-top-gold',
    objectId: 'tall-1',
    version: 1,
    name: 'Tirador Dorado Superior',
    mode: 'additive',
    fileURL: 'https://storage/tall-top-gold.glb',
    variantProperties: 'group:handles;label:Tiradores;allow-none:true;handle-type:tirador-dorado;handle-position:top',
  },
  {
    id: 'tall-bot-j',
    objectId: 'tall-1',
    version: 1,
    name: 'Perfil J Inferior',
    mode: 'additive',
    fileURL: 'https://storage/tall-bot-j.glb',
    variantProperties: 'group:handles;label:Tiradores;allow-none:true;handle-type:perfil-j;handle-position:bottom',
  },
  {
    id: 'tall-bot-black',
    objectId: 'tall-1',
    version: 1,
    name: 'Recto Negro Inferior',
    mode: 'additive',
    fileURL: 'https://storage/tall-bot-black.glb',
    variantProperties: 'group:handles;label:Tiradores;allow-none:true;handle-type:recto-negro;handle-position:bottom',
    materialPartsDelta: {
      add: [
        {
          id: 'part-bot-handle',
          name: 'Tirador Inferior Recto Negro',
          materialSlot: 0,
          widthMm: 200,
          heightMm: 25,
          quantity: 2,
        },
      ],
    },
    budgetEntriesDelta: {
      add: [
        {
          id: 'cost-bot-handle',
          name: 'Herrajes Recto Negro Inferior',
          basePrice: 40,
          materialSlot: null,
        },
      ],
    },
  },
];

const tallDefaults = {
  'handles-top': 'tall-top-black',
  'handles-bottom': 'tall-bot-black',
};
const tallSelected = {
  'handles-top': 'tall-top-j',
  'handles-bottom': 'tall-bot-black',
};
const tallActive = variants.resolveActiveVariants(
  tallFurnitureVariants,
  tallDefaults,
  tallSelected,
  'recto-negro'
);
assert.equal(tallActive.length, 2);
assert.equal(tallActive[0].id, 'tall-top-j');
assert.equal(tallActive[1].id, 'tall-bot-black');

const tallMeshes = variants.resolveVariantMeshes('https://storage/tall-base.glb', tallActive);
assert.equal(tallMeshes.primaryModelUrl, 'https://storage/tall-base.glb');
assert.equal(tallMeshes.additiveMeshes.length, 2);
assert.equal(tallMeshes.additiveMeshes[0].fileURL, 'https://storage/tall-top-j.glb');
assert.equal(tallMeshes.additiveMeshes[1].fileURL, 'https://storage/tall-bot-black.glb');

const tallParts = variants.applyMaterialPartsDeltas(baseParts, tallActive);
assert.ok(tallParts.some((p) => p.id === 'part-top-handle'));
assert.ok(tallParts.some((p) => p.id === 'part-bot-handle'));

const tallBudget = variants.applyBudgetEntriesDeltas(baseBudgetEntries, tallActive);
const topHandleCost = tallBudget.find((e) => e.id === 'cost-top-handle');
const botHandleCost = tallBudget.find((e) => e.id === 'cost-bot-handle');
assert.equal(topHandleCost?.basePrice, 25);
assert.equal(botHandleCost?.basePrice, 40);

const tallAvailableHandles = variants.collectAvailableHandleTypes([tallFurnitureVariants]);
const tallUsages = variants.collectActiveHandleUsages(
  [
    {
      variants: tallFurnitureVariants,
      objectProperties: { defaultVariants: tallDefaults },
      selectedVariants: tallSelected,
    },
  ],
  null,
  tallAvailableHandles
);
assert.equal(tallUsages.length, 2);
assert.ok(tallUsages.some((u) => u.key === 'perfil-j' && u.count === 1));
assert.ok(tallUsages.some((u) => u.key === 'recto-negro' && u.count === 1));

const tallGroupMap = variants.getHandleGroupVariantMap(tallFurnitureVariants);
assert.deepEqual(Array.from(tallGroupMap.keys()), ['handles-top', 'handles-bottom']);

const nextTallSelected = { ...tallSelected };
for (const [grp, grpVariants] of tallGroupMap.entries()) {
  const currentResolved = variants.resolveHandleKeyForVariantGroup(
    grp,
    grpVariants,
    tallDefaults,
    tallSelected,
    null
  );
  if (currentResolved.key !== 'perfil-j') continue;
  const targetSelection = variants.resolveVariantSelectionForHandleKey(grpVariants, 'tirador-dorado');
  if (targetSelection.matched) {
    nextTallSelected[grp] = targetSelection.variantId;
  }
}
assert.equal(nextTallSelected['handles-top'], 'tall-top-gold');
assert.equal(nextTallSelected['handles-bottom'], 'tall-bot-black');

console.log('Testing Parametric Variant Properties & Inventory Resolution...');
const paramVarSerialized = variants.serializeVariantProperties({
  group: 'doors',
  label: 'Puertas',
  allowNone: true,
  geometryType: 'parametric',
});
assert.ok(paramVarSerialized.includes('geometryType:parametric'));
const paramVarParsed = variants.parseVariantProperties(paramVarSerialized);
assert.equal(paramVarParsed.geometryType, 'parametric');

const baseParamDef = parametricModel.createDefaultParametricDefinition();
const replaceParamDef = {
  schemaVersion: 1,
  units: 'mm',
  variables: [
    { key: 'width', label: 'Ancho', defaultValue: 600, min: 300, max: 1200, step: 10 },
    { key: 'height', label: 'Alto', defaultValue: 850, min: 400, max: 1200, step: 10 },
    { key: 'depth', label: 'Profundidad', defaultValue: 580, min: 300, max: 800, step: 10 },
    { key: 'thickness', label: 'Espesor', defaultValue: 18, min: 12, max: 30, step: 1 },
  ],
  boards: [
    {
      id: 'replaced_door',
      name: 'Puerta reemplazo',
      position: { x: 0, y: 0, z: 'depth' },
      size: { width: 'width', height: 'height', depth: 'thickness' },
      materialSlot: 1,
      grain: 'vertical',
      includeInCutList: true,
    },
  ],
};
const additiveShelfDef = {
  schemaVersion: 1,
  units: 'mm',
  variables: [
    { key: 'width', label: 'Ancho', defaultValue: 600, min: 300, max: 1200, step: 10 },
    { key: 'thickness', label: 'Espesor', defaultValue: 18, min: 12, max: 30, step: 1 },
    { key: 'depth', label: 'Profundidad', defaultValue: 580, min: 300, max: 800, step: 10 },
  ],
  boards: [
    {
      id: 'extra_shelf_board',
      name: 'Estante adicional paramétrico',
      position: { x: 'thickness', y: 200, z: 'thickness' },
      size: { width: 'width - 2 * thickness', height: 'thickness', depth: 'depth - thickness' },
      materialSlot: 0,
      grain: 'horizontal',
      includeInCutList: true,
    },
  ],
};

const parametricReplaceVariant = {
  id: 'var-param-replace',
  objectId: 'mod-p',
  version: 1,
  name: 'Frente Paramétrico',
  mode: 'replace',
  fileURL: 'https://storage/front-param.json',
  variantProperties: paramVarSerialized,
};
const glbReplaceVariant = {
  id: 'var-glb-replace',
  objectId: 'mod-p',
  version: 1,
  name: 'Frente GLB',
  mode: 'replace',
  fileURL: 'https://storage/front.glb',
  variantProperties: 'group:doors;label:Puertas',
};
const parametricAdditiveVariant = {
  id: 'var-param-add',
  objectId: 'mod-p',
  version: 1,
  name: 'Estante Paramétrico',
  mode: 'additive',
  fileURL: 'https://storage/shelf-param.json',
  variantProperties: 'group:shelves;geometryType:parametric',
  materialPartsDelta: {
    remove: ['shelf'],
  },
};

assert.equal(variants.isVariantParametric(parametricReplaceVariant), true);
assert.equal(variants.isVariantParametric(glbReplaceVariant), false);
assert.equal(variants.isVariantParametric(parametricAdditiveVariant), true);

const variantDefsMap = {
  'var-param-replace': replaceParamDef,
  'var-param-add': additiveShelfDef,
};

const paramVersion = {
  objectId: 'mod-p',
  version: 1,
  fileURL: 'https://storage/base.json',
  materialParts: [
    { id: 'glb-fallback-part', name: 'Fallback GLB', materialSlot: 0, widthMm: 500, heightMm: 500, quantity: 1 },
  ],
  budgetEntries: [],
  variants: [parametricReplaceVariant, glbReplaceVariant, parametricAdditiveVariant],
};

// 1. Parametric base + parametric replace + parametricValues
const invParamReplace = variants.resolveEffectiveModuleInventory(
  paramVersion,
  {
    selectedVariants: { doors: 'var-param-replace', shelves: null },
    parametricValues: { width: 800, height: 900, depth: 600, thickness: 18 },
  },
  null,
  baseParamDef,
  variantDefsMap
);
assert.equal(invParamReplace.parts.length, 1);
assert.equal(invParamReplace.parts[0].id, 'replaced_door');
assert.equal(invParamReplace.parts[0].widthMm, 900);
assert.equal(invParamReplace.parts[0].heightMm, 800);

// 2. Parametric base + GLB replace falls back to version.materialParts instead of base parametric boards
const invGlbReplace = variants.resolveEffectiveModuleInventory(
  paramVersion,
  {
    selectedVariants: { doors: 'var-glb-replace', shelves: null },
    parametricValues: { width: 800, height: 900, depth: 600, thickness: 18 },
  },
  null,
  baseParamDef,
  variantDefsMap
);
assert.equal(invGlbReplace.parts.length, 1);
assert.equal(invGlbReplace.parts[0].id, 'glb-fallback-part');

// 3. Parametric base + parametric additive (removes base 'shelf', adds dynamic 'var-param-add:extra_shelf_board')
const invParamAdditive = variants.resolveEffectiveModuleInventory(
  paramVersion,
  {
    selectedVariants: { doors: null, shelves: 'var-param-add' },
    parametricValues: { width: 800, height: 850, depth: 580, thickness: 18 },
  },
  null,
  baseParamDef,
  variantDefsMap
);
assert.ok(!invParamAdditive.parts.some((p) => p.id === 'shelf'));
const addedShelfPart = invParamAdditive.parts.find((p) => p.id === 'var-param-add:extra_shelf_board');
assert.ok(addedShelfPart);
assert.equal(addedShelfPart.widthMm, 764);
assert.equal(addedShelfPart.heightMm, 562);

// 4. GLB base + parametric replace
const invGlbBaseParamReplace = variants.resolveEffectiveModuleInventory(
  { ...paramVersion, fileURL: 'https://storage/base.glb' },
  {
    selectedVariants: { doors: 'var-param-replace', shelves: null },
    parametricValues: { width: 700, height: 800, depth: 550, thickness: 18 },
  },
  null,
  null,
  variantDefsMap
);
assert.equal(invGlbBaseParamReplace.parts.length, 1);
assert.equal(invGlbBaseParamReplace.parts[0].widthMm, 800);
assert.equal(invGlbBaseParamReplace.parts[0].heightMm, 700);

console.log('Testing getClonedFromVariantId, getImportablePreviousVariants & checkVariantPartsCompatibility...');
assert.equal(variants.getClonedFromVariantId('group:handles;clonedFrom:abc-123'), 'abc-123');
assert.equal(variants.getClonedFromVariantId('group:handles;label:Tiradores'), null);

const multiVersionVariants = [
  {
    id: 'v1-handle',
    objectId: 'obj-1',
    version: 1,
    name: 'Barral',
    mode: 'additive',
    fileURL: 'https://storage/handle.glb',
    variantProperties: 'group:handles',
  },
  {
    id: 'v1-legs',
    objectId: 'obj-1',
    version: 1,
    name: 'Patas',
    mode: 'additive',
    fileURL: 'https://storage/legs.glb',
    variantProperties: 'group:legs',
  },
  {
    id: 'v2-door',
    objectId: 'obj-1',
    version: 2,
    name: 'Puerta Vidrio',
    mode: 'replace',
    fileURL: 'https://storage/door.glb',
    variantProperties: 'group:doors',
  },
  {
    id: 'v3-handle-clone',
    objectId: 'obj-1',
    version: 3,
    name: 'Barral Renombrado',
    mode: 'additive',
    fileURL: 'https://storage/handle.glb',
    variantProperties: 'group:handles;clonedFrom:v1-handle',
  },
];

const currentV3Variants = multiVersionVariants.filter((v) => v.version === 3);
const importableForV3 = variants.getImportablePreviousVariants(
  multiVersionVariants,
  3,
  currentV3Variants
);
assert.equal(importableForV3.length, 2);
assert.equal(importableForV3[0].id, 'v2-door');
assert.equal(importableForV3[1].id, 'v1-legs');

const compatOk = variants.checkVariantPartsCompatibility(
  {
    materialPartsDelta: {
      replace: [{ targetPartId: 'door-panel', heightDeltaMm: -10 }],
      remove: ['standard-handle'],
    },
  },
  [{ id: 'door-panel' }, { id: 'standard-handle' }]
);
assert.equal(compatOk.compatible, true);
assert.deepEqual(compatOk.missingPartIds, []);

const compatWarn = variants.checkVariantPartsCompatibility(
  {
    materialPartsDelta: {
      replace: [{ targetPartId: 'renamed-door', heightDeltaMm: -10 }],
      remove: ['deleted-part'],
    },
  },
  [{ id: 'door-panel' }]
);
assert.equal(compatWarn.compatible, false);
assert.deepEqual(compatWarn.missingPartIds, ['renamed-door', 'deleted-part']);

console.log('All Object Variant & Accessory System tests passed successfully!');

import { generateUUID } from 'three/src/math/MathUtils.js';
import type {
  DesignObject,
  GlobalMaterials,
  MaterialOverrides,
  ObjectTemplate,
} from '../../components/DesignScreen/3dView/DesignObjects';
import type { Room3dProps, WallConfig } from '../../components/DesignScreen/3dView/Room3d';
import type { MaterialMeta, MaterialType, ObjectMaterialType } from '../api';
import {
  discoverObjectCountertopSurfaces,
  resolveCountertopSnap,
  WorldCountertopSurface,
} from '../countertopSurfaces';
import type { EvaluatedParametricBoard, ParametricModelDefinition } from '../parametricModel';
import { evaluateParametricModel } from '../parametricModel';
import {
  getActiveReplaceVariant,
  isHandleVariant,
  isHandleVariantGroup,
  isVariantParametric,
  parseVariantProperties,
  resolveActiveVariants,
} from '../variants';
import {
  AiProjectPatchEnvelope,
  degreesToRadians,
} from './schema';

export interface ProjectPatchState {
  room: Room3dProps;
  objects: DesignObject[];
  globalMaterials: GlobalMaterials;
  defaultHandleType: string | null;
}

export interface ProjectPatchExecutorDeps {
  objectTemplates: ObjectTemplate[];
  parametricDefinitions?: ReadonlyMap<string, ParametricModelDefinition>;
  variantParametricDefinitions?: ReadonlyMap<string, ParametricModelDefinition>;
  slotTypesByModel?: Record<string, ObjectMaterialType[]> | null;
  materialTypes?: MaterialType[] | null;
  materials?: MaterialMeta[] | null;
  createId?: () => string;
}

export interface ProjectPatchApplyResult {
  nextState: ProjectPatchState;
  appliedCount: number;
  warnings: string[];
  addedIds: string[];
  updatedIds: string[];
  deletedIds: string[];
}

export function cloneProjectPatchState(state: ProjectPatchState): ProjectPatchState {
  return JSON.parse(JSON.stringify(state)) as ProjectPatchState;
}

function resolveTemplate(
  templates: ObjectTemplate[],
  modelId: string,
  version?: number
): ObjectTemplate | undefined {
  if (version !== undefined) {
    const exact = templates.find((t) => t.id === modelId && t.version === version);
    if (exact) return exact;
  }
  return templates.find((t) => t.id === modelId);
}

function createInstanceFromTemplate(
  template: ObjectTemplate,
  position: [number, number, number],
  id: string
): DesignObject {
  const initialSelectedVariants: Record<string, string | null> = {};
  if (template.objectProperties?.defaultVariants) {
    const handleGroups = new Set<string>();
    for (const v of template.variants ?? []) {
      if (isHandleVariant(v)) {
        handleGroups.add(parseVariantProperties(v.variantProperties).group);
      }
    }
    for (const [grp, varId] of Object.entries(template.objectProperties.defaultVariants)) {
      if (!isHandleVariantGroup(grp) && !handleGroups.has(grp)) {
        initialSelectedVariants[grp] = varId;
      }
    }
  }
  if (template.selectedVariants) {
    Object.assign(initialSelectedVariants, template.selectedVariants);
  }
  return {
    id,
    modelId: template.id,
    version: template.version,
    name: template.name,
    position: [position[0], position[1], position[2]],
    rotation: 0,
    dimensions: [template.width, template.height, template.depth],
    color: '#ffffff',
    modelUrl: template.modelUrl,
    objectProperties: template.objectProperties ? { ...template.objectProperties } : undefined,
    ...(template.modelUnit ? { modelUnit: template.modelUnit } : {}),
    ...(template.modelUnitScale !== undefined ? { modelUnitScale: template.modelUnitScale } : {}),
    ...(template.variants ? { variants: template.variants } : {}),
    ...(Object.keys(initialSelectedVariants).length > 0 ? { selectedVariants: initialSelectedVariants } : {}),
    ...(template.objectProperties?.movingBehaviour === 'counter' ? { backsplash: { enabled: true } } : {}),
  };
}

function roundDim(n: number): number {
  return Math.round(n * 10000) / 10000;
}

function evaluateInstanceParametric(
  instance: DesignObject,
  defaultHandleType: string | null,
  deps: ProjectPatchExecutorDeps
): {
  boards: EvaluatedParametricBoard[];
  dimensionsMeters?: [number, number, number];
} {
  const activeVariants = resolveActiveVariants(
    instance.variants,
    instance.objectProperties?.defaultVariants,
    instance.selectedVariants,
    defaultHandleType
  );
  const replaceVariant = getActiveReplaceVariant(activeVariants);
  const baseDef =
    replaceVariant && isVariantParametric(replaceVariant)
      ? deps.variantParametricDefinitions?.get(replaceVariant.id)
      : deps.parametricDefinitions?.get(`${instance.modelId}:${instance.version}`);

  const additiveDefs: ParametricModelDefinition[] = [];
  if (deps.variantParametricDefinitions && deps.variantParametricDefinitions.size > 0) {
    for (const variant of activeVariants) {
      if (variant.mode === 'replace') continue;
      if (!isVariantParametric(variant)) continue;
      const vDef = deps.variantParametricDefinitions.get(variant.id);
      if (vDef) additiveDefs.push(vDef);
    }
  }

  if (!baseDef && additiveDefs.length === 0) {
    return { boards: [] };
  }

  const values = instance.parametricValues ?? {};
  const boards: EvaluatedParametricBoard[] = [];
  let maxW = 0;
  let maxH = 0;
  let maxD = 0;

  if (baseDef) {
    const baseEval = evaluateParametricModel(baseDef, values);
    boards.push(...baseEval.boards);
    maxW = Math.max(maxW, baseEval.dimensionsMeters[0]);
    maxH = Math.max(maxH, baseEval.dimensionsMeters[1]);
    maxD = Math.max(maxD, baseEval.dimensionsMeters[2]);
  }

  for (const vDef of additiveDefs) {
    const varEval = evaluateParametricModel(vDef, values);
    boards.push(...varEval.boards);
    maxW = Math.max(maxW, varEval.dimensionsMeters[0]);
    maxH = Math.max(maxH, varEval.dimensionsMeters[1]);
    maxD = Math.max(maxD, varEval.dimensionsMeters[2]);
  }

  if (boards.length > 0) {
    let minX = Infinity;
    let maxX = -Infinity;
    let maxY = 0;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const b of boards) {
      minX = Math.min(minX, b.xM - b.widthM / 2);
      maxX = Math.max(maxX, b.xM + b.widthM / 2);
      maxY = Math.max(maxY, b.yM + b.heightM);
      minZ = Math.min(minZ, b.zM - b.depthM / 2);
      maxZ = Math.max(maxZ, b.zM + b.depthM / 2);
    }
    if (Number.isFinite(minX) && Number.isFinite(maxX)) {
      maxW = Math.max(maxW, maxX - minX);
    }
    maxH = Math.max(maxH, maxY);
    if (Number.isFinite(minZ) && Number.isFinite(maxZ)) {
      maxD = Math.max(maxD, maxZ - minZ);
    }
  }

  return {
    boards,
    dimensionsMeters: [roundDim(maxW), roundDim(maxH), roundDim(maxD)],
  };
}

function normalizeWallPatch(wall: WallConfig | string | undefined): WallConfig | undefined {
  if (typeof wall === 'string') {
    const trimmed = wall.trim();
    return trimmed ? { materialId: trimmed } : undefined;
  }
  return wall;
}

function snapCountertopInstanceY(
  instance: DesignObject,
  allObjects: DesignObject[],
  globalMaterials: GlobalMaterials,
  defaultHandleType: string | null,
  deps: ProjectPatchExecutorDeps
): void {
  if (instance.objectProperties?.movingBehaviour !== 'countertop') {
    return;
  }
  const surfaces: WorldCountertopSurface[] = [];
  for (const candidate of allObjects) {
    if (candidate.id === instance.id) continue;
    const evaluated = evaluateInstanceParametric(candidate, defaultHandleType, deps);
    const candidateWithBoards =
      evaluated.boards.length > 0
        ? { ...candidate, parametricBoards: evaluated.boards }
        : candidate;
    surfaces.push(
      ...discoverObjectCountertopSurfaces(candidateWithBoards, {
        globalMaterials,
        modelKey: `${candidate.modelId}:${candidate.version}`,
        slotTypesByModel: deps.slotTypesByModel,
        materialTypes: deps.materialTypes,
        materials: deps.materials,
      })
    );
  }
  if (surfaces.length === 0) return;
  const snap = resolveCountertopSnap({
    targetPosition: instance.position,
    rotation: instance.rotation,
    dimensions: instance.dimensions,
    objectProperties: instance.objectProperties,
    surfaces,
  });
  if (snap) {
    instance.position = [
      instance.position[0],
      Math.round(snap.snappedY * 10000) / 10000,
      instance.position[2],
    ];
  }
}

export function applyProjectPatch(
  currentState: ProjectPatchState,
  patch: AiProjectPatchEnvelope,
  deps: ProjectPatchExecutorDeps
): ProjectPatchApplyResult {
  const nextState = cloneProjectPatchState(currentState);
  const warnings: string[] = [];
  const addedIds: string[] = [];
  const updatedIds: string[] = [];
  const deletedIds: string[] = [];
  const tempIdMap = new Map<string, string>();
  const makeId = deps.createId ?? generateUUID;

  const resolveInstanceId = (id: string): string => tempIdMap.get(id) ?? id;

  for (const action of patch.actions) {
    switch (action.type) {
      case 'update_room': {
        const p = action.patch;
        if (p.width !== undefined) nextState.room.width = p.width;
        if (p.height !== undefined) nextState.room.height = p.height;
        if (p.depth !== undefined) nextState.room.depth = p.depth;
        if (p.leftWall !== undefined) nextState.room.leftWall = p.leftWall;
        if (p.rightWall !== undefined) nextState.room.rightWall = p.rightWall;
        if (p.walls) {
          const backWall = normalizeWallPatch(p.walls.back as WallConfig | string | undefined);
          const leftWall = normalizeWallPatch(p.walls.left as WallConfig | string | undefined);
          const rightWall = normalizeWallPatch(p.walls.right as WallConfig | string | undefined);
          nextState.room.walls = {
            ...(nextState.room.walls ?? {}),
            ...(backWall ? { back: { ...(nextState.room.walls?.back ?? {}), ...backWall } } : {}),
            ...(leftWall ? { left: { ...(nextState.room.walls?.left ?? {}), ...leftWall } } : {}),
            ...(rightWall ? { right: { ...(nextState.room.walls?.right ?? {}), ...rightWall } } : {}),
          };
        }
        break;
      }

      case 'add_instance': {
        const template = resolveTemplate(deps.objectTemplates, action.modelId, action.version);
        if (!template) {
          throw new Error(`Model "${action.modelId}" not found in loaded catalog.`);
        }
        const id = makeId();
        if (action.clientTempId) {
          tempIdMap.set(action.clientTempId, id);
        }
        const instance = createInstanceFromTemplate(template, action.position, id);
        if (action.name) instance.name = action.name;
        if (action.rotationDeg !== undefined) {
          instance.rotation = degreesToRadians(action.rotationDeg);
        }
        if (action.materialOverrides) {
          const overrides: MaterialOverrides = {};
          for (const [slotKey, matId] of Object.entries(action.materialOverrides)) {
            overrides[Number(slotKey)] = matId;
          }
          instance.materialOverrides = overrides;
        }
        if (action.selectedVariants) {
          instance.selectedVariants = {
            ...(instance.selectedVariants ?? {}),
            ...action.selectedVariants,
          };
        }
        if (action.hidden !== undefined) {
          instance.hidden = action.hidden;
        }
        if (action.backsplash) {
          instance.backsplash = { ...action.backsplash };
        }
        if (action.parametricValues) {
          instance.parametricValues = { ...action.parametricValues };
        }
        const evaluatedAdd = evaluateInstanceParametric(instance, nextState.defaultHandleType, deps);
        if (evaluatedAdd.dimensionsMeters) {
          instance.dimensions = evaluatedAdd.dimensionsMeters;
        }
        snapCountertopInstanceY(instance, nextState.objects, nextState.globalMaterials, nextState.defaultHandleType, deps);
        nextState.objects.push(instance);
        addedIds.push(id);
        break;
      }

      case 'update_instance': {
        const resolvedId = resolveInstanceId(action.instanceId);
        const index = nextState.objects.findIndex((o) => o.id === resolvedId);
        if (index === -1) {
          throw new Error(`Instance "${action.instanceId}" not found.`);
        }
        const existing = nextState.objects[index];
        const p = action.patch;
        const updated: DesignObject = { ...existing };

        if (p.name !== undefined) updated.name = p.name;
        if (p.position !== undefined) updated.position = [p.position[0], p.position[1], p.position[2]];
        if (p.rotationDeg !== undefined) updated.rotation = degreesToRadians(p.rotationDeg);
        if (p.hidden !== undefined) updated.hidden = p.hidden;
        if (p.backsplash !== undefined) {
          updated.backsplash = p.backsplash === null ? undefined : { ...p.backsplash };
        }
        if (p.selectedVariants !== undefined) {
          updated.selectedVariants = {
            ...(updated.selectedVariants ?? {}),
            ...p.selectedVariants,
          };
        }
        if (p.materialOverrides !== undefined) {
          const nextOverrides: MaterialOverrides = { ...(updated.materialOverrides ?? {}) };
          for (const [slotKey, matId] of Object.entries(p.materialOverrides)) {
            const slotNum = Number(slotKey);
            if (matId === null) {
              delete nextOverrides[slotNum];
            } else {
              nextOverrides[slotNum] = matId;
            }
          }
          updated.materialOverrides = Object.keys(nextOverrides).length > 0 ? nextOverrides : undefined;
        }
        if (p.parametricValues !== undefined) {
          updated.parametricValues = {
            ...(updated.parametricValues ?? {}),
            ...p.parametricValues,
          };
        }
        if (p.parametricValues !== undefined || p.selectedVariants !== undefined) {
          const evaluatedUpdate = evaluateInstanceParametric(updated, nextState.defaultHandleType, deps);
          if (evaluatedUpdate.dimensionsMeters) {
            updated.dimensions = evaluatedUpdate.dimensionsMeters;
          }
        }

        if (p.position !== undefined || p.rotationDeg !== undefined) {
          snapCountertopInstanceY(updated, nextState.objects, nextState.globalMaterials, nextState.defaultHandleType, deps);
        }
        nextState.objects[index] = updated;
        if (!updatedIds.includes(resolvedId)) {
          updatedIds.push(resolvedId);
        }
        break;
      }

      case 'delete_instance': {
        const resolvedId = resolveInstanceId(action.instanceId);
        const beforeLen = nextState.objects.length;
        nextState.objects = nextState.objects.filter((o) => o.id !== resolvedId);
        if (nextState.objects.length === beforeLen) {
          throw new Error(`Instance "${action.instanceId}" not found.`);
        }
        deletedIds.push(resolvedId);
        break;
      }

      case 'set_global_materials': {
        for (const [slotName, matId] of Object.entries(action.materials)) {
          if (matId === null) {
            delete nextState.globalMaterials[slotName];
          } else {
            nextState.globalMaterials[slotName] = matId;
          }
        }
        break;
      }

      case 'set_default_handle_type': {
        nextState.defaultHandleType = action.handleType;
        break;
      }
    }
  }

  return {
    nextState,
    appliedCount: patch.actions.length,
    warnings,
    addedIds,
    updatedIds,
    deletedIds,
  };
}

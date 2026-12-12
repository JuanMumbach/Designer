import type { CounterBacksplashConfig, MaterialOverrides } from '../../components/DesignScreen/3dView/DesignObjects';
import type { Room3dProps, WallConfig } from '../../components/DesignScreen/3dView/Room3d';
import defaultDesignMaterials from '../../config/defaultDesignMaterials.json';

export const AI_PATCH_VERSION = 1 as const;

export type AiPatchScope = 'project' | 'parametric_model' | 'material';

export interface ProjectRoomPatch {
  width?: number;
  height?: number;
  depth?: number;
  leftWall?: boolean;
  rightWall?: boolean;
  walls?: {
    back?: WallConfig;
    left?: WallConfig;
    right?: WallConfig;
  };
}

export interface AddInstanceAction {
  type: 'add_instance';
  modelId: string;
  version?: number;
  name?: string;
  position: [number, number, number];
  rotationDeg?: number;
  parametricValues?: Record<string, number>;
  materialOverrides?: MaterialOverrides;
  selectedVariants?: Record<string, string | null>;
  hidden?: boolean;
  backsplash?: CounterBacksplashConfig;
  clientTempId?: string;
}

export interface UpdateInstancePatch {
  name?: string;
  position?: [number, number, number];
  rotationDeg?: number;
  parametricValues?: Record<string, number>;
  materialOverrides?: Record<string, string | null>;
  selectedVariants?: Record<string, string | null>;
  hidden?: boolean;
  backsplash?: CounterBacksplashConfig | null;
}

export interface UpdateInstanceAction {
  type: 'update_instance';
  instanceId: string;
  patch: UpdateInstancePatch;
}

export interface DeleteInstanceAction {
  type: 'delete_instance';
  instanceId: string;
}

export interface UpdateRoomAction {
  type: 'update_room';
  patch: ProjectRoomPatch;
}

export interface SetGlobalMaterialsAction {
  type: 'set_global_materials';
  materials: Record<string, string | null>;
}

export interface SetDefaultHandleTypeAction {
  type: 'set_default_handle_type';
  handleType: string | null;
}

export type ProjectPatchAction =
  | UpdateRoomAction
  | AddInstanceAction
  | UpdateInstanceAction
  | DeleteInstanceAction
  | SetGlobalMaterialsAction
  | SetDefaultHandleTypeAction;

export interface AiProjectPatchEnvelope {
  version: typeof AI_PATCH_VERSION;
  scope: 'project';
  summary: string;
  actions: ProjectPatchAction[];
}

export interface AiPatchValidationContext {
  instanceIds: ReadonlySet<string>;
  modelIds: ReadonlySet<string>;
  materialIds: ReadonlySet<string>;
}

export interface AiPatchValidationResult {
  valid: boolean;
  patch?: AiProjectPatchEnvelope;
  errors: string[];
}

const MAX_ACTIONS = 200;
const MIN_ROOM_DIM = 0.5;
const MAX_ROOM_DIM = 50;
const MAX_COORD = 100;
const MAX_ROTATION_DEG = 3600;

interface DesignMaterialSlotConfig {
  key: string;
  type: string;
}

const DESIGN_MATERIAL_SLOTS: DesignMaterialSlotConfig[] = Array.isArray(
  (defaultDesignMaterials as { designMaterialSlots?: DesignMaterialSlotConfig[] })?.designMaterialSlots
)
  ? (defaultDesignMaterials as { designMaterialSlots: DesignMaterialSlotConfig[] }).designMaterialSlots
  : [];

const VALID_GLOBAL_MATERIAL_KEYS = new Map<string, string>();
const MATERIAL_TYPE_TO_GLOBAL_KEY = new Map<string, string>();

for (const slot of DESIGN_MATERIAL_SLOTS) {
  if (!slot.key) continue;
  const lowerKey = slot.key.trim().toLowerCase();
  if (!VALID_GLOBAL_MATERIAL_KEYS.has(lowerKey)) {
    VALID_GLOBAL_MATERIAL_KEYS.set(lowerKey, slot.key);
  }
  if (slot.type) {
    const lowerType = slot.type.trim().toLowerCase();
    if (lowerType && !MATERIAL_TYPE_TO_GLOBAL_KEY.has(lowerType)) {
      MATERIAL_TYPE_TO_GLOBAL_KEY.set(lowerType, slot.key);
    }
  }
}

export function normalizeGlobalMaterialSlotKey(rawKey: string): string | null {
  const trimmed = rawKey.trim().toLowerCase();
  if (!trimmed) return null;
  return VALID_GLOBAL_MATERIAL_KEYS.get(trimmed) ?? MATERIAL_TYPE_TO_GLOBAL_KEY.get(trimmed) ?? null;
}

export function degreesToRadians(deg: number): number {
  return (deg * Math.PI) / 180;
}

export function radiansToDegrees(rad: number): number {
  return Math.round(((rad * 180) / Math.PI) * 1000) / 1000;
}

export function stripJsonCodeFences(raw: string): string {
  const trimmed = raw.trim();
  const fenceMatch = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenceMatch ? fenceMatch[1].trim() : trimmed;
}

export function parseAiPatchJson(raw: string): { value?: unknown; error?: string } {
  if (typeof raw !== 'string' || !raw.trim()) {
    return { error: 'Paste a JSON patch first.' };
  }
  const cleaned = stripJsonCodeFences(raw);
  try {
    return { value: JSON.parse(cleaned) };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { error: `Invalid JSON syntax: ${msg}` };
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isVec3(value: unknown, min: number, max: number): value is [number, number, number] {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    value.every((v) => isFiniteNumber(v) && v >= min && v <= max)
  );
}

function validateMaterialOverridesRecord(
  record: unknown,
  materialIds: ReadonlySet<string>,
  prefix: string,
  allowNull: boolean,
  errors: string[]
): void {
  if (!isPlainObject(record)) {
    errors.push(`${prefix}: materialOverrides must be an object.`);
    return;
  }
  for (const [slotKey, matId] of Object.entries(record)) {
    const slotNum = Number(slotKey);
    if (!Number.isInteger(slotNum) || slotNum < 0 || slotNum > 1000) {
      errors.push(`${prefix}: invalid material slot "${slotKey}".`);
      continue;
    }
    if (matId === null) {
      if (!allowNull) {
        errors.push(`${prefix}: materialOverrides[${slotKey}] cannot be null on add_instance.`);
      }
      continue;
    }
    if (typeof matId !== 'string' || !matId.trim()) {
      errors.push(`${prefix}: materialOverrides[${slotKey}] must be a non-empty materialId.`);
      continue;
    }
    if (materialIds.size > 0 && !materialIds.has(matId)) {
      errors.push(`${prefix}: unknown materialId "${matId}" in slot ${slotKey}.`);
    }
  }
}

function validateParametricValuesRecord(
  record: unknown,
  prefix: string,
  errors: string[]
): void {
  if (!isPlainObject(record)) {
    errors.push(`${prefix}: parametricValues must be an object.`);
    return;
  }
  for (const [key, val] of Object.entries(record)) {
    if (!key.trim()) {
      errors.push(`${prefix}: empty parametric variable key.`);
      continue;
    }
    if (!isFiniteNumber(val) || Math.abs(val) > 100000) {
      errors.push(`${prefix}: parametricValues.${key} must be a finite number within bounds.`);
    }
  }
}

function validateSelectedVariantsRecord(
  record: unknown,
  prefix: string,
  errors: string[]
): void {
  if (!isPlainObject(record)) {
    errors.push(`${prefix}: selectedVariants must be an object.`);
    return;
  }
  for (const [group, variantId] of Object.entries(record)) {
    if (!group.trim()) {
      errors.push(`${prefix}: empty variant group key.`);
      continue;
    }
    if (variantId !== null && (typeof variantId !== 'string' || !variantId.trim())) {
      errors.push(`${prefix}: selectedVariants.${group} must be a string or null.`);
    }
  }
}

function validateWallConfig(
  wall: unknown,
  wallName: string,
  materialIds: ReadonlySet<string>,
  prefix: string,
  errors: string[],
  wallsRecord?: Record<string, unknown>
): void {
  if (typeof wall === 'string') {
    const trimmed = wall.trim();
    if (!trimmed) {
      errors.push(`${prefix}: walls.${wallName} must be an object (e.g. { "materialId": "<materialId>" }).`);
      return;
    }
    if (materialIds.size > 0 && !materialIds.has(trimmed)) {
      errors.push(`${prefix}: walls.${wallName}.materialId "${trimmed}" does not exist in catalog.`);
      return;
    }
    if (wallsRecord) {
      wallsRecord[wallName] = { materialId: trimmed };
    }
    return;
  }
  if (!isPlainObject(wall)) {
    errors.push(`${prefix}: walls.${wallName} must be an object (e.g. { "materialId": "<materialId>" }).`);
    return;
  }
  if (wall.materialId !== undefined && wall.materialId !== null) {
    if (typeof wall.materialId !== 'string' || !wall.materialId.trim()) {
      errors.push(`${prefix}: walls.${wallName}.materialId must be a non-empty string.`);
    } else if (materialIds.size > 0 && !materialIds.has(wall.materialId)) {
      errors.push(`${prefix}: walls.${wallName}.materialId "${wall.materialId}" does not exist in catalog.`);
    }
  }
  if (wall.color !== undefined && typeof wall.color !== 'string') {
    errors.push(`${prefix}: walls.${wallName}.color must be a string.`);
  }
  if (wall.autoBacksplash !== undefined && typeof wall.autoBacksplash !== 'boolean') {
    errors.push(`${prefix}: walls.${wallName}.autoBacksplash must be a boolean.`);
  }
  if (wall.defaultTileMaterialId !== undefined && wall.defaultTileMaterialId !== null) {
    if (typeof wall.defaultTileMaterialId !== 'string' || !wall.defaultTileMaterialId.trim()) {
      errors.push(`${prefix}: walls.${wallName}.defaultTileMaterialId must be a non-empty string.`);
    } else if (materialIds.size > 0 && !materialIds.has(wall.defaultTileMaterialId)) {
      errors.push(`${prefix}: walls.${wallName}.defaultTileMaterialId "${wall.defaultTileMaterialId}" does not exist in catalog.`);
    }
  }
  if (wall.defaultTileScale !== undefined && (!isFiniteNumber(wall.defaultTileScale) || wall.defaultTileScale <= 0 || wall.defaultTileScale > 100)) {
    errors.push(`${prefix}: walls.${wallName}.defaultTileScale must be > 0 and <= 100.`);
  }
}

export function validateProjectPatch(
  parsed: unknown,
  context: AiPatchValidationContext
): AiPatchValidationResult {
  const errors: string[] = [];

  if (!isPlainObject(parsed)) {
    return { valid: false, errors: ['Patch root must be a JSON object.'] };
  }

  if (parsed.version !== AI_PATCH_VERSION) {
    errors.push(`Unsupported patch version: expected ${AI_PATCH_VERSION}.`);
  }

  if (parsed.scope !== 'project') {
    errors.push(`Unsupported patch scope "${String(parsed.scope)}": expected "project".`);
  }

  if (typeof parsed.summary !== 'string' || !parsed.summary.trim()) {
    errors.push('Patch must include a non-empty "summary" string.');
  }

  if (!Array.isArray(parsed.actions)) {
    errors.push('Patch must include an "actions" array.');
    return { valid: false, errors };
  }

  if (parsed.actions.length === 0) {
    errors.push('Patch "actions" array cannot be empty.');
  }

  if (parsed.actions.length > MAX_ACTIONS) {
    errors.push(`Patch exceeds maximum of ${MAX_ACTIONS} actions.`);
  }

  const simulatedInstanceIds = new Set<string>(context.instanceIds);

  for (let i = 0; i < parsed.actions.length; i++) {
    const action = parsed.actions[i];
    const prefix = `Action #${i + 1}`;

    if (!isPlainObject(action) || typeof action.type !== 'string') {
      errors.push(`${prefix}: must be an object with a string "type".`);
      continue;
    }

    switch (action.type) {
      case 'update_room': {
        if (!isPlainObject(action.patch)) {
          errors.push(`${prefix} (update_room): "patch" must be an object.`);
          break;
        }
        const p = action.patch;
        for (const dim of ['width', 'height', 'depth'] as const) {
          if (p[dim] !== undefined && (!isFiniteNumber(p[dim]) || p[dim] < MIN_ROOM_DIM || p[dim] > MAX_ROOM_DIM)) {
            errors.push(`${prefix} (update_room): ${dim} must be between ${MIN_ROOM_DIM} and ${MAX_ROOM_DIM} meters.`);
          }
        }
        if (p.leftWall !== undefined && typeof p.leftWall !== 'boolean') {
          errors.push(`${prefix} (update_room): leftWall must be a boolean.`);
        }
        if (p.rightWall !== undefined && typeof p.rightWall !== 'boolean') {
          errors.push(`${prefix} (update_room): rightWall must be a boolean.`);
        }
        if (p.walls !== undefined) {
          if (!isPlainObject(p.walls)) {
            errors.push(`${prefix} (update_room): walls must be an object.`);
          } else {
            for (const wallKey of ['back', 'left', 'right'] as const) {
              if (p.walls[wallKey] !== undefined) {
                validateWallConfig(p.walls[wallKey], wallKey, context.materialIds, `${prefix} (update_room)`, errors, p.walls);
              }
            }
          }
        }
        break;
      }

      case 'add_instance': {
        if (typeof action.modelId !== 'string' || !action.modelId.trim()) {
          errors.push(`${prefix} (add_instance): modelId must be a non-empty string.`);
        } else if (context.modelIds.size > 0 && !context.modelIds.has(action.modelId)) {
          errors.push(`${prefix} (add_instance): unknown modelId "${action.modelId}".`);
        }
        if (action.version !== undefined && (typeof action.version !== 'number' || !Number.isInteger(action.version) || action.version < 1)) {
          errors.push(`${prefix} (add_instance): version must be a positive integer.`);
        }
        if (action.name !== undefined && (typeof action.name !== 'string' || !action.name.trim())) {
          errors.push(`${prefix} (add_instance): name must be a non-empty string.`);
        }
        if (!isVec3(action.position, -MAX_COORD, MAX_COORD)) {
          errors.push(`${prefix} (add_instance): position must be [x, y, z] finite numbers within [-${MAX_COORD}, ${MAX_COORD}].`);
        }
        if (action.rotationDeg !== undefined && (!isFiniteNumber(action.rotationDeg) || Math.abs(action.rotationDeg) > MAX_ROTATION_DEG)) {
          errors.push(`${prefix} (add_instance): rotationDeg must be a finite number.`);
        }
        if (action.dimensions !== undefined) {
          errors.push(`${prefix} (add_instance): dimensions cannot be set manually; GLB models use fixed dimensions and parametric models must use parametricValues.`);
        }
        if (action.parametricValues !== undefined) {
          validateParametricValuesRecord(action.parametricValues, `${prefix} (add_instance)`, errors);
        }
        if (action.materialOverrides !== undefined) {
          validateMaterialOverridesRecord(action.materialOverrides, context.materialIds, `${prefix} (add_instance)`, false, errors);
        }
        if (action.selectedVariants !== undefined) {
          validateSelectedVariantsRecord(action.selectedVariants, `${prefix} (add_instance)`, errors);
        }
        if (action.hidden !== undefined && typeof action.hidden !== 'boolean') {
          errors.push(`${prefix} (add_instance): hidden must be a boolean.`);
        }
        if (typeof action.clientTempId === 'string' && action.clientTempId.trim()) {
          simulatedInstanceIds.add(action.clientTempId.trim());
        }
        break;
      }

      case 'update_instance': {
        if (typeof action.instanceId !== 'string' || !action.instanceId.trim()) {
          errors.push(`${prefix} (update_instance): instanceId must be a non-empty string.`);
        } else if (!simulatedInstanceIds.has(action.instanceId)) {
          errors.push(`${prefix} (update_instance): instanceId "${action.instanceId}" does not exist.`);
        }
        if (!isPlainObject(action.patch)) {
          errors.push(`${prefix} (update_instance): "patch" must be an object.`);
          break;
        }
        const p = action.patch;
        if (p.name !== undefined && (typeof p.name !== 'string' || !p.name.trim())) {
          errors.push(`${prefix} (update_instance): patch.name must be a non-empty string.`);
        }
        if (p.position !== undefined && !isVec3(p.position, -MAX_COORD, MAX_COORD)) {
          errors.push(`${prefix} (update_instance): patch.position must be [x, y, z] finite numbers.`);
        }
        if (p.rotationDeg !== undefined && (!isFiniteNumber(p.rotationDeg) || Math.abs(p.rotationDeg) > MAX_ROTATION_DEG)) {
          errors.push(`${prefix} (update_instance): patch.rotationDeg must be a finite number.`);
        }
        if (p.dimensions !== undefined) {
          errors.push(`${prefix} (update_instance): patch.dimensions cannot be modified manually; GLB models use fixed dimensions and parametric models must use parametricValues.`);
        }
        if (p.parametricValues !== undefined) {
          validateParametricValuesRecord(p.parametricValues, `${prefix} (update_instance)`, errors);
        }
        if (p.materialOverrides !== undefined) {
          validateMaterialOverridesRecord(p.materialOverrides, context.materialIds, `${prefix} (update_instance)`, true, errors);
        }
        if (p.selectedVariants !== undefined) {
          validateSelectedVariantsRecord(p.selectedVariants, `${prefix} (update_instance)`, errors);
        }
        if (p.hidden !== undefined && typeof p.hidden !== 'boolean') {
          errors.push(`${prefix} (update_instance): patch.hidden must be a boolean.`);
        }
        break;
      }

      case 'delete_instance': {
        if (typeof action.instanceId !== 'string' || !action.instanceId.trim()) {
          errors.push(`${prefix} (delete_instance): instanceId must be a non-empty string.`);
        } else if (!simulatedInstanceIds.has(action.instanceId)) {
          errors.push(`${prefix} (delete_instance): instanceId "${action.instanceId}" does not exist.`);
        } else {
          simulatedInstanceIds.delete(action.instanceId);
        }
        break;
      }

      case 'set_global_materials': {
        if (!isPlainObject(action.materials)) {
          errors.push(`${prefix} (set_global_materials): "materials" must be an object.`);
          break;
        }
        const rawMaterials = action.materials;
        const normalizedMaterials: Record<string, string | null> = {};
        const validKeysList = DESIGN_MATERIAL_SLOTS.map((s) => s.key).join(', ');
        for (const [slotName, matId] of Object.entries(rawMaterials)) {
          if (!slotName.trim()) {
            errors.push(`${prefix} (set_global_materials): empty slot name.`);
            continue;
          }
          const canonicalKey = normalizeGlobalMaterialSlotKey(slotName);
          if (!canonicalKey) {
            errors.push(
              `${prefix} (set_global_materials): unknown global material slot "${slotName}". Valid slots: ${validKeysList}.`
            );
            continue;
          }
          if (matId === null) {
            if (slotName === canonicalKey || !(canonicalKey in rawMaterials)) {
              normalizedMaterials[canonicalKey] = null;
            }
            continue;
          }
          if (typeof matId !== 'string' || !matId.trim()) {
            errors.push(`${prefix} (set_global_materials): materials.${slotName} must be a string or null.`);
            continue;
          }
          if (!matId.startsWith('ref:') && context.materialIds.size > 0 && !context.materialIds.has(matId)) {
            errors.push(`${prefix} (set_global_materials): unknown materialId "${matId}" for slot "${slotName}".`);
            continue;
          }
          if (slotName === canonicalKey || !(canonicalKey in rawMaterials)) {
            normalizedMaterials[canonicalKey] = matId;
          }
        }
        action.materials = normalizedMaterials;
        break;
      }

      case 'set_default_handle_type': {
        if (action.handleType !== null && (typeof action.handleType !== 'string' || !action.handleType.trim())) {
          errors.push(`${prefix} (set_default_handle_type): handleType must be a non-empty string or null.`);
        }
        break;
      }

      default:
        errors.push(`${prefix}: unknown action type "${action.type}".`);
    }
  }

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  return {
    valid: true,
    patch: parsed as unknown as AiProjectPatchEnvelope,
    errors: [],
  };
}

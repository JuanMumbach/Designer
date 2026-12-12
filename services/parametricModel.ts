import type { ObjectProperties } from './api';
import type { MaterialPart } from './materialParts';
import {
  evaluateConditionExpression,
  evaluateMeasureValue,
  isReservedExpressionFunction,
  renameExpressionVariable,
} from './parametricExpression';

export type GeometryType = 'glb' | 'parametric';
export type ParametricUnit = 'mm' | 'cm' | 'm';
export type MeasureValue = number | string;
export type GrainOrientation = 'auto' | 'horizontal' | 'vertical' | 'depth';

export interface ParametricVariable {
  key: string;
  label: string;
  defaultValue: number;
  min?: number;
  max?: number;
  step?: number;
}

export interface ParametricMaterialSlot {
  slot: number;
  name: string;
}

export interface ParametricBoard {
  id: string;
  name: string;
  position: {
    x: MeasureValue;
    y: MeasureValue;
    z: MeasureValue;
  };
  size: {
    width: MeasureValue;
    height: MeasureValue;
    depth: MeasureValue;
  };
  materialSlot: number;
  grain?: GrainOrientation;
  includeInCutList?: boolean;
  isCountertop?: boolean;
  visibleWhen?: string;
  repeat?: {
    count: MeasureValue;
    indexVar?: string;
  };
}

export interface ParametricModelDefinition {
  schemaVersion: 1;
  units: ParametricUnit;
  variables: ParametricVariable[];
  slots?: ParametricMaterialSlot[];
  boards: ParametricBoard[];
  sizeExpressions?: {
    width?: MeasureValue;
    height?: MeasureValue;
    depth?: MeasureValue;
  };
}

export interface EvaluatedParametricBoard {
  id: string;
  sourceId: string;
  name: string;
  xM: number;
  yM: number;
  zM: number;
  widthM: number;
  heightM: number;
  depthM: number;
  widthMm: number;
  heightMm: number;
  depthMm: number;
  materialSlot: number;
  grain: GrainOrientation;
  includeInCutList: boolean;
  isCountertop?: boolean;
}

export interface EvaluatedParametricModel {
  units: ParametricUnit;
  resolvedValues: Record<string, number>;
  boards: EvaluatedParametricBoard[];
  dimensionsMeters: [number, number, number];
  slots: { slot: number; displayName: string }[];
  errors: string[];
}

export interface ParametricValidationResult {
  valid: boolean;
  generalErrors: string[];
  variableErrors: Record<string, string>;
  boardErrors: Record<string, string[]>;
}

export const VALID_VAR_KEY = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
const GLB_MAGIC = 0x46546c67;
const MAX_REPEAT_COUNT = 200;

export function unitToMeters(units: ParametricUnit): number {
  if (units === 'mm') return 0.001;
  if (units === 'cm') return 0.01;
  return 1;
}

export function unitToMm(units: ParametricUnit): number {
  if (units === 'mm') return 1;
  if (units === 'cm') return 10;
  return 1000;
}

function normalizeGeometryTypeValue(raw: unknown): GeometryType | undefined {
  if (typeof raw !== 'string') return undefined;
  const norm = raw.trim().toLowerCase();
  if (norm === 'parametric') return 'parametric';
  if (norm === 'glb') return 'glb';
  return undefined;
}

function extractGeometryTypeFromProperties(objectProperties?: ObjectProperties | string | null): GeometryType | undefined {
  if (!objectProperties) return undefined;
  if (typeof objectProperties === 'string') {
    const trimmed = objectProperties.trim();
    if (!trimmed) return undefined;
    if (trimmed.startsWith('{')) {
      try {
        const parsed = JSON.parse(trimmed) as Record<string, unknown>;
        return normalizeGeometryTypeValue(parsed.geometryType ?? parsed['geometry-type']);
      } catch {
        return undefined;
      }
    }
    for (const seg of trimmed.split(';')) {
      const part = seg.trim();
      const colonIdx = part.indexOf(':');
      if (colonIdx === -1) continue;
      const key = part.slice(0, colonIdx).trim().toLowerCase();
      if (key === 'geometrytype' || key === 'geometry-type') {
        const parsed = normalizeGeometryTypeValue(part.slice(colonIdx + 1));
        if (parsed) return parsed;
      }
    }
    return undefined;
  }
  const obj = objectProperties as unknown as Record<string, unknown>;
  return normalizeGeometryTypeValue(obj.geometryType ?? obj['geometry-type']);
}

function inferGeometryTypeFromUrl(fileUrl?: string | null): GeometryType | undefined {
  if (typeof fileUrl !== 'string') return undefined;
  const trimmed = fileUrl.trim();
  if (!trimmed) return undefined;
  const lower = trimmed.toLowerCase();
  if (lower.startsWith('data:application/json')) return 'parametric';
  if (lower.startsWith('data:model/gltf-binary')) return 'glb';

  const clean = trimmed.split('#')[0].split('?')[0];
  let decoded = clean;
  try {
    decoded = decodeURIComponent(clean);
  } catch {
    decoded = clean;
  }
  const normalized = decoded.toLowerCase();
  if (normalized.endsWith('.json')) return 'parametric';
  if (normalized.endsWith('.glb') || normalized.endsWith('.gltf')) return 'glb';
  return undefined;
}

function inferGeometryTypeFromContent(contentHint?: Uint8Array | string | null): GeometryType | undefined {
  if (!contentHint) return undefined;
  if (typeof contentHint === 'string') {
    const trimmed = contentHint.trim();
    if (trimmed.startsWith('{')) return 'parametric';
    return undefined;
  }
  if (contentHint.byteLength >= 4) {
    const view = new DataView(contentHint.buffer, contentHint.byteOffset, contentHint.byteLength);
    if (view.getUint32(0, true) === GLB_MAGIC) return 'glb';
  }
  for (let i = 0; i < contentHint.byteLength; i++) {
    const byte = contentHint[i];
    if (byte === 32 || byte === 9 || byte === 10 || byte === 13) continue;
    if (byte === 123) return 'parametric';
    break;
  }
  return undefined;
}

export function resolveGeometryType(
  objectProperties?: ObjectProperties | string | null,
  fileUrl?: string | null,
  contentHint?: Uint8Array | string | null
): GeometryType {
  const fromProps = extractGeometryTypeFromProperties(objectProperties);
  if (fromProps) return fromProps;
  const fromUrl = inferGeometryTypeFromUrl(fileUrl);
  if (fromUrl) return fromUrl;
  const fromContent = inferGeometryTypeFromContent(contentHint);
  if (fromContent) return fromContent;
  return 'glb';
}

export function clampVariableValue(value: number, variable: ParametricVariable): number {
  let result = value;
  if (typeof variable.min === 'number' && Number.isFinite(variable.min)) {
    result = Math.max(variable.min, result);
  }
  if (typeof variable.max === 'number' && Number.isFinite(variable.max)) {
    result = Math.min(variable.max, result);
  }
  return result;
}

export function resolveParametricValues(
  definition: ParametricModelDefinition,
  instanceValues?: Record<string, number> | null
): Record<string, number> {
  const resolved: Record<string, number> = {};
  for (const variable of definition.variables) {
    const rawDefault = Number.isFinite(variable.defaultValue) ? variable.defaultValue : 0;
    const safeDefault = clampVariableValue(rawDefault, variable);
    const candidate = instanceValues?.[variable.key];
    if (typeof candidate === 'number' && Number.isFinite(candidate)) {
      resolved[variable.key] = clampVariableValue(candidate, variable);
    } else {
      resolved[variable.key] = safeDefault;
    }
  }
  return resolved;
}

export function evaluateParametricModel(
  definition: ParametricModelDefinition,
  instanceValues?: Record<string, number> | null
): EvaluatedParametricModel {
  const toMeters = unitToMeters(definition.units);
  const toMm = unitToMm(definition.units);
  const resolvedValues = resolveParametricValues(definition, instanceValues);
  const evaluatedBoards: EvaluatedParametricBoard[] = [];
  const errors: string[] = [];

  let maxX = 0;
  let maxY = 0;
  let maxZ = 0;

  for (const board of definition.boards) {
    let repeatCount = 1;
    const indexVar = board.repeat?.indexVar?.trim() || 'i';
    if (board.repeat) {
      const countRes = evaluateMeasureValue(board.repeat.count, resolvedValues);
      if (countRes.error || countRes.value === undefined) {
        errors.push(`Placa "${board.name}": ${countRes.error ?? 'repeat.count inválido'}`);
        continue;
      }
      repeatCount = Math.max(0, Math.min(MAX_REPEAT_COUNT, Math.floor(countRes.value)));
    }

    for (let iter = 0; iter < repeatCount; iter++) {
      const scopeVars = board.repeat ? { ...resolvedValues, [indexVar]: iter } : resolvedValues;

      if (board.visibleWhen && board.visibleWhen.trim()) {
        const visRes = evaluateConditionExpression(board.visibleWhen, scopeVars);
        if (visRes.error) {
          errors.push(`Placa "${board.name}": ${visRes.error}`);
          continue;
        }
        if (!visRes.visible) continue;
      }

      const xRes = evaluateMeasureValue(board.position.x, scopeVars);
      const yRes = evaluateMeasureValue(board.position.y, scopeVars);
      const zRes = evaluateMeasureValue(board.position.z, scopeVars);
      const wRes = evaluateMeasureValue(board.size.width, scopeVars);
      const hRes = evaluateMeasureValue(board.size.height, scopeVars);
      const dRes = evaluateMeasureValue(board.size.depth, scopeVars);

      const fieldErrors = [xRes.error, yRes.error, zRes.error, wRes.error, hRes.error, dRes.error].filter(Boolean);
      if (fieldErrors.length > 0) {
        errors.push(`Placa "${board.name}": ${fieldErrors[0]}`);
        continue;
      }

      const xRaw = xRes.value!;
      const yRaw = yRes.value!;
      const zRaw = zRes.value!;
      const wRaw = wRes.value!;
      const hRaw = hRes.value!;
      const dRaw = dRes.value!;

      if (wRaw <= 0 || hRaw <= 0 || dRaw <= 0) {
        errors.push(`Placa "${board.name}": las dimensiones deben ser mayores a 0.`);
        continue;
      }

      const xM = xRaw * toMeters;
      const yM = yRaw * toMeters;
      const zM = zRaw * toMeters;
      const widthM = wRaw * toMeters;
      const heightM = hRaw * toMeters;
      const depthM = dRaw * toMeters;

      maxX = Math.max(maxX, xM + widthM);
      maxY = Math.max(maxY, yM + heightM);
      maxZ = Math.max(maxZ, zM + depthM);

      evaluatedBoards.push({
        id: board.repeat ? `${board.id}_${iter}` : board.id,
        sourceId: board.id,
        name: board.repeat && repeatCount > 1 ? `${board.name} #${iter + 1}` : board.name,
        xM,
        yM,
        zM,
        widthM,
        heightM,
        depthM,
        widthMm: wRaw * toMm,
        heightMm: hRaw * toMm,
        depthMm: dRaw * toMm,
        materialSlot: Number.isInteger(board.materialSlot) && board.materialSlot >= 0 ? board.materialSlot : 0,
        grain: board.grain ?? 'auto',
        includeInCutList: board.includeInCutList !== false,
        ...(typeof board.isCountertop === 'boolean' ? { isCountertop: board.isCountertop } : {}),
      });
    }
  }

  if (definition.sizeExpressions?.width !== undefined) {
    const res = evaluateMeasureValue(definition.sizeExpressions.width, resolvedValues);
    if (res.value !== undefined && res.value > 0) {
      maxX = Math.max(maxX, res.value * toMeters);
    }
  }
  if (definition.sizeExpressions?.height !== undefined) {
    const res = evaluateMeasureValue(definition.sizeExpressions.height, resolvedValues);
    if (res.value !== undefined && res.value > 0) {
      maxY = Math.max(maxY, res.value * toMeters);
    }
  }
  if (definition.sizeExpressions?.depth !== undefined) {
    const res = evaluateMeasureValue(definition.sizeExpressions.depth, resolvedValues);
    if (res.value !== undefined && res.value > 0) {
      maxZ = Math.max(maxZ, res.value * toMeters);
    }
  }

  const slotNameMap = new Map<number, string>();
  for (const s of definition.slots ?? []) {
    if (Number.isInteger(s.slot) && s.slot >= 0) {
      slotNameMap.set(s.slot, s.name.trim() || `Slot ${s.slot}`);
    }
  }
  for (const b of evaluatedBoards) {
    if (!slotNameMap.has(b.materialSlot)) {
      slotNameMap.set(b.materialSlot, `Slot ${b.materialSlot}`);
    }
  }
  const slots = [...slotNameMap.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([slot, displayName]) => ({ slot, displayName }));

  const roundDim = (v: number) => Math.max(0.001, Math.round(v * 100000) / 100000);

  return {
    units: definition.units,
    resolvedValues,
    boards: evaluatedBoards,
    dimensionsMeters: [roundDim(maxX), roundDim(maxY), roundDim(maxZ)],
    slots,
    errors,
  };
}

export function validateParametricDefinition(
  definition: ParametricModelDefinition,
  testValues?: Record<string, number> | null
): ParametricValidationResult {
  const generalErrors: string[] = [];
  const variableErrors: Record<string, string> = {};
  const boardErrors: Record<string, string[]> = {};

  if (definition.schemaVersion !== 1) {
    generalErrors.push('schemaVersion debe ser 1.');
  }
  if (definition.units !== 'mm' && definition.units !== 'cm' && definition.units !== 'm') {
    generalErrors.push('Unidad inválida.');
  }
  if (!Array.isArray(definition.boards) || definition.boards.length === 0) {
    generalErrors.push('El modelo debe tener al menos una placa.');
  }

  const seenVarKeys = new Set<string>();
  const defaultScope: Record<string, number> = {};

  for (const variable of definition.variables) {
    const key = variable.key.trim();
    if (!VALID_VAR_KEY.test(key)) {
      variableErrors[variable.key] = `Clave inválida "${variable.key}". Usá letras, números y "_".`;
      continue;
    }
    if (seenVarKeys.has(key)) {
      variableErrors[variable.key] = `La variable "${key}" está duplicada.`;
      continue;
    }
    seenVarKeys.add(key);

    if (!Number.isFinite(variable.defaultValue)) {
      variableErrors[variable.key] = 'El valor por defecto debe ser un número.';
      continue;
    }
    if (variable.min !== undefined && !Number.isFinite(variable.min)) {
      variableErrors[variable.key] = 'El mínimo debe ser un número válido.';
      continue;
    }
    if (variable.max !== undefined && !Number.isFinite(variable.max)) {
      variableErrors[variable.key] = 'El máximo debe ser un número válido.';
      continue;
    }
    if (variable.min !== undefined && variable.max !== undefined && variable.min > variable.max) {
      variableErrors[variable.key] = 'El mínimo no puede ser mayor que el máximo.';
      continue;
    }
    if (variable.min !== undefined && variable.defaultValue < variable.min) {
      variableErrors[variable.key] = 'El valor por defecto es menor al mínimo.';
      continue;
    }
    if (variable.max !== undefined && variable.defaultValue > variable.max) {
      variableErrors[variable.key] = 'El valor por defecto supera el máximo.';
      continue;
    }
    if (variable.step !== undefined && (!Number.isFinite(variable.step) || variable.step <= 0)) {
      variableErrors[variable.key] = 'El paso debe ser mayor a 0.';
      continue;
    }
    defaultScope[key] = variable.defaultValue;
  }

  const testScope: Record<string, number> = { ...defaultScope };
  if (testValues) {
    for (const variable of definition.variables) {
      const candidate = testValues[variable.key];
      if (candidate === undefined) continue;
      if (!Number.isFinite(candidate)) {
        variableErrors[variable.key] = variableErrors[variable.key] ?? 'El valor de prueba debe ser un número.';
        continue;
      }
      if (variable.min !== undefined && candidate < variable.min) {
        variableErrors[variable.key] = variableErrors[variable.key] ?? `Valor de prueba debajo del mínimo (${variable.min}).`;
        continue;
      }
      if (variable.max !== undefined && candidate > variable.max) {
        variableErrors[variable.key] = variableErrors[variable.key] ?? `Valor de prueba encima del máximo (${variable.max}).`;
        continue;
      }
      testScope[variable.key] = candidate;
    }
  }

  const seenBoardIds = new Set<string>();
  const checkScopes = testValues ? [defaultScope, testScope] : [defaultScope];

  for (const board of definition.boards) {
    const errs: string[] = [];
    if (!board.id.trim()) {
      errs.push('La placa debe tener un identificador.');
    } else if (seenBoardIds.has(board.id)) {
      errs.push(`Identificador de placa duplicado "${board.id}".`);
    } else {
      seenBoardIds.add(board.id);
    }

    if (!board.name.trim()) {
      errs.push('El nombre de la placa es obligatorio.');
    }
    if (!Number.isInteger(board.materialSlot) || board.materialSlot < 0 || board.materialSlot > 1000) {
      errs.push('El slot de material debe ser un entero entre 0 y 1000.');
    }

    const indexVar = board.repeat?.indexVar?.trim() || 'i';
    for (const baseScope of checkScopes) {
      const scope = board.repeat ? { ...baseScope, [indexVar]: 0 } : baseScope;
      if (board.repeat) {
        const countRes = evaluateMeasureValue(board.repeat.count, baseScope);
        if (countRes.error || countRes.value === undefined || countRes.value < 0) {
          errs.push(countRes.error ?? 'La repetición debe ser >= 0.');
        }
      }
      if (board.visibleWhen && board.visibleWhen.trim()) {
        const visRes = evaluateConditionExpression(board.visibleWhen, scope);
        if (visRes.error) errs.push(visRes.error);
      }

      const xRes = evaluateMeasureValue(board.position.x, scope);
      const yRes = evaluateMeasureValue(board.position.y, scope);
      const zRes = evaluateMeasureValue(board.position.z, scope);
      const wRes = evaluateMeasureValue(board.size.width, scope);
      const hRes = evaluateMeasureValue(board.size.height, scope);
      const dRes = evaluateMeasureValue(board.size.depth, scope);

      for (const [label, res] of [
        ['Pos X', xRes],
        ['Pos Y', yRes],
        ['Pos Z', zRes],
        ['Ancho', wRes],
        ['Alto', hRes],
        ['Prof.', dRes],
      ] as const) {
        if (res.error) {
          errs.push(`${label}: ${res.error}`);
        }
      }

      if (xRes.value !== undefined && xRes.value < -1e-6) {
        errs.push('Pos X debe ser >= 0 para respetar el origen [0,0,0].');
      }
      if (yRes.value !== undefined && yRes.value < -1e-6) {
        errs.push('Pos Y debe ser >= 0 para respetar el origen [0,0,0].');
      }
      if (zRes.value !== undefined && zRes.value < -1e-6) {
        errs.push('Pos Z debe ser >= 0 para respetar el origen [0,0,0].');
      }
      if (wRes.value !== undefined && wRes.value <= 0) {
        errs.push('El ancho de la placa debe ser mayor a 0.');
      }
      if (hRes.value !== undefined && hRes.value <= 0) {
        errs.push('El alto de la placa debe ser mayor a 0.');
      }
      if (dRes.value !== undefined && dRes.value <= 0) {
        errs.push('La profundidad de la placa debe ser mayor a 0.');
      }
    }

    if (errs.length > 0) {
      boardErrors[board.id] = [...new Set(errs)];
    }
  }

  return {
    valid:
      generalErrors.length === 0 &&
      Object.keys(variableErrors).length === 0 &&
      Object.keys(boardErrors).length === 0,
    generalErrors,
    variableErrors,
    boardErrors,
  };
}

function roundMm(value: number): number {
  return Math.max(1, Math.round(value * 100) / 100);
}

export function parametricBoardsToMaterialParts(boards: EvaluatedParametricBoard[]): MaterialPart[] {
  const parts: MaterialPart[] = [];
  for (const board of boards) {
    if (!board.includeInCutList) continue;
    const w = board.widthMm;
    const h = board.heightMm;
    const d = board.depthMm;
    if (!(w > 0 && h > 0 && d > 0)) continue;

    let thicknessAxis: 'x' | 'y' | 'z' = 'x';
    if (h <= w && h <= d) thicknessAxis = 'y';
    else if (d <= w && d <= h) thicknessAxis = 'z';

    let widthMm: number;
    let heightMm: number;
    let allowRotation = true;

    if (thicknessAxis === 'x') {
      if (board.grain === 'vertical') {
        widthMm = h;
        heightMm = d;
        allowRotation = false;
      } else if (board.grain === 'depth') {
        widthMm = d;
        heightMm = h;
        allowRotation = false;
      } else {
        widthMm = Math.max(h, d);
        heightMm = Math.min(h, d);
      }
    } else if (thicknessAxis === 'y') {
      if (board.grain === 'horizontal') {
        widthMm = w;
        heightMm = d;
        allowRotation = false;
      } else if (board.grain === 'depth') {
        widthMm = d;
        heightMm = w;
        allowRotation = false;
      } else {
        widthMm = Math.max(w, d);
        heightMm = Math.min(w, d);
      }
    } else {
      if (board.grain === 'horizontal') {
        widthMm = w;
        heightMm = h;
        allowRotation = false;
      } else if (board.grain === 'vertical') {
        widthMm = h;
        heightMm = w;
        allowRotation = false;
      } else {
        widthMm = Math.max(w, h);
        heightMm = Math.min(w, h);
      }
    }

    parts.push({
      id: board.id,
      name: board.name,
      materialSlot: board.materialSlot,
      widthMm: roundMm(widthMm),
      heightMm: roundMm(heightMm),
      quantity: 1,
      allowRotation,
      ...(board.isCountertop ? { isCountertop: true } : {}),
    });
  }
  return parts;
}

export function parseParametricDefinitionJson(raw: unknown): ParametricModelDefinition {
  const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Definición paramétrica inválida.');
  }
  const obj = parsed as Record<string, unknown>;
  const units = obj.units === 'cm' || obj.units === 'm' ? obj.units : 'mm';
  const rawVars = Array.isArray(obj.variables) ? obj.variables : [];
  const rawSlots = Array.isArray(obj.slots) ? obj.slots : [];
  const rawBoards = Array.isArray(obj.boards) ? obj.boards : [];

  const variables: ParametricVariable[] = rawVars
    .filter((v): v is Record<string, unknown> => !!v && typeof v === 'object')
    .map((v) => ({
      key: typeof v.key === 'string' ? v.key.trim() : '',
      label: typeof v.label === 'string' && v.label.trim() ? v.label.trim() : String(v.key ?? ''),
      defaultValue: typeof v.defaultValue === 'number' && Number.isFinite(v.defaultValue) ? v.defaultValue : 0,
      ...(typeof v.min === 'number' && Number.isFinite(v.min) ? { min: v.min } : {}),
      ...(typeof v.max === 'number' && Number.isFinite(v.max) ? { max: v.max } : {}),
      ...(typeof v.step === 'number' && Number.isFinite(v.step) && v.step > 0 ? { step: v.step } : {}),
    }));

  const slots: ParametricMaterialSlot[] = rawSlots
    .filter((s): s is Record<string, unknown> => !!s && typeof s === 'object')
    .map((s) => ({
      slot: typeof s.slot === 'number' && Number.isInteger(s.slot) ? s.slot : 0,
      name: typeof s.name === 'string' ? s.name : `Slot ${String(s.slot ?? 0)}`,
    }));

  const readMeasure = (val: unknown, fallback: MeasureValue): MeasureValue => {
    if (typeof val === 'number' && Number.isFinite(val)) return val;
    if (typeof val === 'string') return val;
    return fallback;
  };

  const boards: ParametricBoard[] = rawBoards
    .filter((b): b is Record<string, unknown> => !!b && typeof b === 'object')
    .map((b, idx) => {
      const pos = (b.position && typeof b.position === 'object' ? b.position : {}) as Record<string, unknown>;
      const size = (b.size && typeof b.size === 'object' ? b.size : {}) as Record<string, unknown>;
      const grain = b.grain === 'horizontal' || b.grain === 'vertical' || b.grain === 'depth' || b.grain === 'auto'
        ? b.grain
        : 'auto';
      const rawRepeat = b.repeat && typeof b.repeat === 'object' ? (b.repeat as Record<string, unknown>) : undefined;
      return {
        id: typeof b.id === 'string' && b.id.trim() ? b.id.trim() : `board_${idx + 1}`,
        name: typeof b.name === 'string' && b.name.trim() ? b.name.trim() : `Placa ${idx + 1}`,
        position: {
          x: readMeasure(pos.x, 0),
          y: readMeasure(pos.y, 0),
          z: readMeasure(pos.z, 0),
        },
        size: {
          width: readMeasure(size.width, 100),
          height: readMeasure(size.height, 100),
          depth: readMeasure(size.depth, 18),
        },
        materialSlot: typeof b.materialSlot === 'number' && Number.isInteger(b.materialSlot) ? b.materialSlot : 0,
        grain,
        includeInCutList: b.includeInCutList !== false,
        ...(typeof b.isCountertop === 'boolean' ? { isCountertop: b.isCountertop } : {}),
        ...(typeof b.visibleWhen === 'string' && b.visibleWhen.trim() ? { visibleWhen: b.visibleWhen.trim() } : {}),
        ...(rawRepeat
          ? {
              repeat: {
                count: readMeasure(rawRepeat.count, 1),
                ...(typeof rawRepeat.indexVar === 'string' && rawRepeat.indexVar.trim()
                  ? { indexVar: rawRepeat.indexVar.trim() }
                  : {}),
              },
            }
          : {}),
      };
    });

  const rawSizeExpr = obj.sizeExpressions && typeof obj.sizeExpressions === 'object'
    ? (obj.sizeExpressions as Record<string, unknown>)
    : undefined;

  return {
    schemaVersion: 1,
    units,
    variables,
    ...(slots.length > 0 ? { slots } : {}),
    boards,
    ...(rawSizeExpr
      ? {
          sizeExpressions: {
            ...(rawSizeExpr.width !== undefined ? { width: readMeasure(rawSizeExpr.width, 0) } : {}),
            ...(rawSizeExpr.height !== undefined ? { height: readMeasure(rawSizeExpr.height, 0) } : {}),
            ...(rawSizeExpr.depth !== undefined ? { depth: readMeasure(rawSizeExpr.depth, 0) } : {}),
          },
        }
      : {}),
  };
}

export function validateVariableKey(
  key: string,
  existingKeys: string[],
  currentKey?: string
): string | null {
  const trimmed = key.trim();
  if (!trimmed) {
    return 'La clave del parámetro es obligatoria.';
  }
  if (!VALID_VAR_KEY.test(trimmed)) {
    return 'Clave inválida. Usá letras, números y "_", sin comenzar con número.';
  }
  if (isReservedExpressionFunction(trimmed)) {
    return `"${trimmed}" es una función reservada y no puede usarse como parámetro.`;
  }
  const normalizedCurrent = currentKey?.trim();
  if (existingKeys.some((k) => k.trim() === trimmed && k.trim() !== normalizedCurrent)) {
    return `La variable "${trimmed}" ya existe.`;
  }
  return null;
}

export function renameParametricVariable(
  definition: ParametricModelDefinition,
  oldKey: string,
  newKey: string
): { definition: ParametricModelDefinition; changed: boolean; updatedExpressions: number } {
  const from = oldKey.trim();
  const to = newKey.trim();
  if (!from || !to || from === to) {
    return { definition, changed: false, updatedExpressions: 0 };
  }

  let updatedExpressions = 0;

  const renameMeasure = (val: MeasureValue): MeasureValue => {
    if (typeof val !== 'string') return val;
    const res = renameExpressionVariable(val, from, to);
    if (res.changed) {
      updatedExpressions += 1;
      return res.result;
    }
    return val;
  };

  let varChanged = false;
  const variables = definition.variables.map((v) => {
    if (v.key === from) {
      varChanged = true;
      return { ...v, key: to };
    }
    return v;
  });

  const boards = definition.boards.map((board) => {
    const indexVar = board.repeat ? (board.repeat.indexVar?.trim() || 'i') : undefined;
    const isShadowed = indexVar === from;

    let nextRepeat = board.repeat;
    if (board.repeat) {
      const nextCount = renameMeasure(board.repeat.count);
      if (nextCount !== board.repeat.count) {
        nextRepeat = { ...board.repeat, count: nextCount };
      }
    }

    if (isShadowed) {
      return nextRepeat !== board.repeat ? { ...board, repeat: nextRepeat } : board;
    }

    const nextX = renameMeasure(board.position.x);
    const nextY = renameMeasure(board.position.y);
    const nextZ = renameMeasure(board.position.z);
    const nextW = renameMeasure(board.size.width);
    const nextH = renameMeasure(board.size.height);
    const nextD = renameMeasure(board.size.depth);

    let nextVisibleWhen = board.visibleWhen;
    if (typeof board.visibleWhen === 'string') {
      const res = renameExpressionVariable(board.visibleWhen, from, to);
      if (res.changed) {
        updatedExpressions += 1;
        nextVisibleWhen = res.result;
      }
    }

    const posChanged = nextX !== board.position.x || nextY !== board.position.y || nextZ !== board.position.z;
    const sizeChanged = nextW !== board.size.width || nextH !== board.size.height || nextD !== board.size.depth;
    const visChanged = nextVisibleWhen !== board.visibleWhen;
    const repeatChanged = nextRepeat !== board.repeat;

    if (!posChanged && !sizeChanged && !visChanged && !repeatChanged) {
      return board;
    }

    return {
      ...board,
      ...(posChanged ? { position: { x: nextX, y: nextY, z: nextZ } } : {}),
      ...(sizeChanged ? { size: { width: nextW, height: nextH, depth: nextD } } : {}),
      ...(visChanged ? { visibleWhen: nextVisibleWhen } : {}),
      ...(repeatChanged ? { repeat: nextRepeat } : {}),
    };
  });

  let nextSizeExpressions = definition.sizeExpressions;
  if (definition.sizeExpressions) {
    const nextWidth =
      definition.sizeExpressions.width !== undefined
        ? renameMeasure(definition.sizeExpressions.width)
        : undefined;
    const nextHeight =
      definition.sizeExpressions.height !== undefined
        ? renameMeasure(definition.sizeExpressions.height)
        : undefined;
    const nextDepth =
      definition.sizeExpressions.depth !== undefined
        ? renameMeasure(definition.sizeExpressions.depth)
        : undefined;

    if (
      nextWidth !== definition.sizeExpressions.width ||
      nextHeight !== definition.sizeExpressions.height ||
      nextDepth !== definition.sizeExpressions.depth
    ) {
      nextSizeExpressions = {
        ...definition.sizeExpressions,
        ...(nextWidth !== undefined ? { width: nextWidth } : {}),
        ...(nextHeight !== undefined ? { height: nextHeight } : {}),
        ...(nextDepth !== undefined ? { depth: nextDepth } : {}),
      };
    }
  }

  const changed = varChanged || updatedExpressions > 0;
  if (!changed) {
    return { definition, changed: false, updatedExpressions: 0 };
  }

  return {
    definition: {
      ...definition,
      variables,
      boards,
      ...(nextSizeExpressions ? { sizeExpressions: nextSizeExpressions } : {}),
    },
    changed: true,
    updatedExpressions,
  };
}

export function applyParametricVariableRenames(
  definition: ParametricModelDefinition,
  renames: { from: string; to: string }[]
): { definition: ParametricModelDefinition; changed: boolean; updatedExpressions: number } {
  let current = definition;
  let changed = false;
  let updatedExpressions = 0;

  for (const { from, to } of renames) {
    const res = renameParametricVariable(current, from, to);
    if (res.changed) {
      current = res.definition;
      changed = true;
      updatedExpressions += res.updatedExpressions;
    }
  }

  return { definition: current, changed, updatedExpressions };
}

export function createDefaultParametricDefinition(): ParametricModelDefinition {
  return {
    schemaVersion: 1,
    units: 'mm',
    variables: [
      { key: 'width', label: 'Ancho', defaultValue: 600, min: 200, max: 1600, step: 10 },
      { key: 'height', label: 'Alto', defaultValue: 850, min: 300, max: 2400, step: 10 },
      { key: 'depth', label: 'Profundidad', defaultValue: 580, min: 200, max: 900, step: 10 },
      { key: 'thickness', label: 'Espesor', defaultValue: 18, min: 12, max: 36, step: 1 },
    ],
    slots: [
      { slot: 0, name: 'Estructura' },
      { slot: 1, name: 'Frente' },
    ],
    boards: [
      {
        id: 'left_side',
        name: 'Lateral izquierdo',
        position: { x: 0, y: 0, z: 0 },
        size: { width: 'thickness', height: 'height', depth: 'depth' },
        materialSlot: 0,
        grain: 'vertical',
        includeInCutList: true,
      },
      {
        id: 'right_side',
        name: 'Lateral derecho',
        position: { x: 'width - thickness', y: 0, z: 0 },
        size: { width: 'thickness', height: 'height', depth: 'depth' },
        materialSlot: 0,
        grain: 'vertical',
        includeInCutList: true,
      },
      {
        id: 'bottom_board',
        name: 'Base',
        position: { x: 'thickness', y: 0, z: 0 },
        size: { width: 'width - 2 * thickness', height: 'thickness', depth: 'depth' },
        materialSlot: 0,
        grain: 'horizontal',
        includeInCutList: true,
      },
      {
        id: 'top_board',
        name: 'Tapa',
        position: { x: 'thickness', y: 'height - thickness', z: 0 },
        size: { width: 'width - 2 * thickness', height: 'thickness', depth: 'depth' },
        materialSlot: 0,
        grain: 'horizontal',
        includeInCutList: true,
      },
      {
        id: 'back_panel',
        name: 'Fondo',
        position: { x: 'thickness', y: 'thickness', z: 0 },
        size: { width: 'width - 2 * thickness', height: 'height - 2 * thickness', depth: 'thickness' },
        materialSlot: 0,
        grain: 'vertical',
        includeInCutList: true,
      },
      {
        id: 'shelf',
        name: 'Estante',
        position: { x: 'thickness', y: '(height - thickness) / 2', z: 'thickness' },
        size: { width: 'width - 2 * thickness', height: 'thickness', depth: 'depth - thickness' },
        materialSlot: 1,
        grain: 'horizontal',
        includeInCutList: true,
      },
    ],
  };
}

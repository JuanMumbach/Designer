import defaultCountertopSurfaces from '../config/defaultCountertopSurfaces.json';
import type {
  CountertopCutoutShape,
  CountertopCutoutSpec,
  CountertopMountType,
  CountertopSurfaceSpec,
  MaterialMeta,
  MaterialType,
  ObjectMaterialType,
  ObjectProperties,
} from './api';
import { designMaterialsConfig, normalizeTypeName, resolveMaterialValue } from './designMaterialDefaults';
import type { GlbPart } from './glbParts';
import { sanitizeNodeName } from './glbParts';
import type { EvaluatedParametricBoard, ParametricBoard } from './parametricModel';

export interface CountertopSurfacesConfig {
  version: number;
  countertopMaterialTypes: string[];
  countertopDesignSlots?: string[];
}

export const countertopSurfacesConfig: CountertopSurfacesConfig =
  defaultCountertopSurfaces as CountertopSurfacesConfig;

export interface CountertopPartOverride {
  countertopParts?: string[];
  excludedCountertopParts?: string[];
}

export interface LocalCountertopPartBounds {
  partKey: string;
  slot?: number;
  label?: string;
  localX: number;
  localY: number;
  localZ: number;
  width: number;
  height: number;
  depth: number;
}

export interface WorldCountertopSurface {
  id: string;
  parentObjectId: string;
  partKey: string;
  centerX: number;
  centerZ: number;
  width: number;
  depth: number;
  rotation: number;
  topY: number;
  bottomY: number;
  thickness: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export interface WorldCutoutFootprint {
  shape: CountertopCutoutShape;
  centerX: number;
  centerZ: number;
  width: number;
  depth: number;
  cornerRadius: number;
  rotation: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export const DEFAULT_COUNTERTOP_THICKNESS_M = 0.03;

export function glbSlotPartKey(slot: number): string {
  return `slot:${slot}`;
}

export function glbPartSelectorKey(part: Pick<GlbPart, 'identifier' | 'materialIndex'>): string {
  return part.identifier;
}

export function normalizeCountertopPartKey(key: string): string {
  return key.trim();
}

export function isMaterialTypeDefaultCountertop(
  typeName: string | undefined | null,
  config: CountertopSurfacesConfig = countertopSurfacesConfig
): boolean {
  if (!typeName) return false;
  const normalized = normalizeTypeName(typeName);
  if (!normalized) return false;
  for (const t of config.countertopMaterialTypes) {
    if (normalizeTypeName(t) === normalized) return true;
  }
  return false;
}

export function isDesignSlotDefaultCountertop(
  designSlotKey: string | undefined | null,
  config: CountertopSurfacesConfig = countertopSurfacesConfig
): boolean {
  if (!designSlotKey) return false;
  const normalized = normalizeTypeName(designSlotKey);
  if (!normalized) return false;
  for (const s of config.countertopDesignSlots ?? []) {
    if (normalizeTypeName(s) === normalized) return true;
  }
  const matchedDesignSlot = designMaterialsConfig.designMaterialSlots.find(
    (s) => normalizeTypeName(s.key) === normalized
  );
  if (matchedDesignSlot && isMaterialTypeDefaultCountertop(matchedDesignSlot.type, config)) {
    return true;
  }
  return false;
}

export function resolveSlotMaterialTypeName(
  slot: number | undefined | null,
  options?: {
    slotTypes?: ObjectMaterialType[] | null;
    materialTypes?: MaterialType[] | null;
    materialOverrides?: Record<number, string> | null;
    globalMaterials?: Record<string, string> | null;
    materials?: MaterialMeta[] | null;
    slotDisplayName?: string | null;
  }
): { typeName?: string; designSlotKey?: string } {
  if (slot === undefined || slot === null || slot < 0) return {};

  const materialTypeById = new Map<string, string>();
  for (const mt of options?.materialTypes ?? []) {
    if (mt.id && mt.name) materialTypeById.set(mt.id, mt.name);
  }

  const rawOverride = options?.materialOverrides?.[slot];
  if (rawOverride) {
    if (rawOverride.startsWith('ref:')) {
      const designKey = rawOverride.slice(4).trim();
      const dSlot = designMaterialsConfig.designMaterialSlots.find((s) => s.key === designKey);
      return {
        designSlotKey: designKey,
        typeName: dSlot?.type,
      };
    }
    const resolvedMatId = resolveMaterialValue(rawOverride, options?.globalMaterials ?? {});
    if (resolvedMatId && options?.materials) {
      const meta = options.materials.find((m) => m.id === resolvedMatId);
      if (meta) {
        const tName = meta.type?.name ?? (meta.typeId ? materialTypeById.get(meta.typeId) : undefined);
        if (tName) return { typeName: tName };
      }
    }
  }

  const slotType = options?.slotTypes?.find((st) => st.slot === slot);
  if (slotType) {
    const tName =
      slotType.materialTypeName ||
      materialTypeById.get(slotType.materialTypeId) ||
      undefined;
    if (tName) return { typeName: tName };
  }

  if (options?.slotDisplayName) {
    const normDisplay = normalizeTypeName(options.slotDisplayName);
    if (isMaterialTypeDefaultCountertop(normDisplay)) {
      return { typeName: options.slotDisplayName };
    }
  }

  return {};
}

export function resolveIsSlotDefaultCountertop(
  slot: number | undefined | null,
  options?: {
    slotTypes?: ObjectMaterialType[] | null;
    materialTypes?: MaterialType[] | null;
    materialOverrides?: Record<number, string> | null;
    globalMaterials?: Record<string, string> | null;
    materials?: MaterialMeta[] | null;
    slotDisplayName?: string | null;
    config?: CountertopSurfacesConfig;
  }
): boolean {
  const config = options?.config ?? countertopSurfacesConfig;
  const { typeName, designSlotKey } = resolveSlotMaterialTypeName(slot, options);
  if (designSlotKey && isDesignSlotDefaultCountertop(designSlotKey, config)) {
    return true;
  }
  if (typeName && isMaterialTypeDefaultCountertop(typeName, config)) {
    return true;
  }
  return false;
}

function matchesPartKeyList(list: string[] | undefined, candidates: string[]): boolean {
  if (!list || list.length === 0) return false;
  const normalizedSet = new Set(list.map((item) => normalizeCountertopPartKey(item)));
  return candidates.some((c) => c && normalizedSet.has(normalizeCountertopPartKey(c)));
}

export function resolveCountertopSurfaceDecision({
  partKeys,
  slot,
  boardExplicitIsCountertop,
  moduleProperties,
  instanceOverride,
  slotContext,
  config = countertopSurfacesConfig,
}: {
  partKeys: string[];
  slot?: number | null;
  boardExplicitIsCountertop?: boolean;
  moduleProperties?: Pick<ObjectProperties, 'countertopParts' | 'excludedCountertopParts'> | null;
  instanceOverride?: CountertopPartOverride | null;
  slotContext?: {
    slotTypes?: ObjectMaterialType[] | null;
    materialTypes?: MaterialType[] | null;
    materialOverrides?: Record<number, string> | null;
    globalMaterials?: Record<string, string> | null;
    materials?: MaterialMeta[] | null;
    slotDisplayName?: string | null;
  };
  config?: CountertopSurfacesConfig;
}): boolean {
  const allCandidateKeys = [...partKeys];
  if (typeof slot === 'number' && slot >= 0) {
    allCandidateKeys.push(glbSlotPartKey(slot));
  }

  if (instanceOverride) {
    if (matchesPartKeyList(instanceOverride.excludedCountertopParts, allCandidateKeys)) {
      return false;
    }
    if (matchesPartKeyList(instanceOverride.countertopParts, allCandidateKeys)) {
      return true;
    }
  }

  if (typeof boardExplicitIsCountertop === 'boolean') {
    return boardExplicitIsCountertop;
  }

  if (moduleProperties) {
    if (matchesPartKeyList(moduleProperties.excludedCountertopParts, allCandidateKeys)) {
      return false;
    }
    if (matchesPartKeyList(moduleProperties.countertopParts, allCandidateKeys)) {
      return true;
    }
  }

  return resolveIsSlotDefaultCountertop(slot, {
    ...slotContext,
    config,
  });
}

export function resolveParametricBoardIsCountertop(
  board: Pick<ParametricBoard, 'id' | 'name' | 'materialSlot' | 'isCountertop'> | EvaluatedParametricBoard,
  options?: {
    moduleProperties?: Pick<ObjectProperties, 'countertopParts' | 'excludedCountertopParts'> | null;
    instanceOverride?: CountertopPartOverride | null;
    slotTypes?: ObjectMaterialType[] | null;
    materialTypes?: MaterialType[] | null;
    materialOverrides?: Record<number, string> | null;
    globalMaterials?: Record<string, string> | null;
    materials?: MaterialMeta[] | null;
    slotDisplayName?: string | null;
    config?: CountertopSurfacesConfig;
  }
): boolean {
  const sourceId = 'sourceId' in board ? board.sourceId : board.id;
  const candidateKeys = [board.id, sourceId, sanitizeNodeName(board.name || board.id)];
  return resolveCountertopSurfaceDecision({
    partKeys: candidateKeys,
    slot: board.materialSlot,
    boardExplicitIsCountertop: board.isCountertop,
    moduleProperties: options?.moduleProperties,
    instanceOverride: options?.instanceOverride,
    slotContext: {
      slotTypes: options?.slotTypes,
      materialTypes: options?.materialTypes,
      materialOverrides: options?.materialOverrides,
      globalMaterials: options?.globalMaterials,
      materials: options?.materials,
      slotDisplayName: options?.slotDisplayName,
    },
    config: options?.config,
  });
}

export function resolveGlbPartIsCountertop(
  part: {
    identifier: string;
    materialIndex: number;
    materialName?: string | null;
    displayName?: string | null;
    nodeName?: string | null;
  },
  options?: {
    moduleProperties?: Pick<ObjectProperties, 'countertopParts' | 'excludedCountertopParts'> | null;
    instanceOverride?: CountertopPartOverride | null;
    slotTypes?: ObjectMaterialType[] | null;
    materialTypes?: MaterialType[] | null;
    materialOverrides?: Record<number, string> | null;
    globalMaterials?: Record<string, string> | null;
    materials?: MaterialMeta[] | null;
    config?: CountertopSurfacesConfig;
  }
): boolean {
  const candidateKeys = [part.identifier];
  if (part.nodeName) candidateKeys.push(part.nodeName);
  if (part.materialName) candidateKeys.push(`mat:${part.materialName}`);

  return resolveCountertopSurfaceDecision({
    partKeys: candidateKeys,
    slot: part.materialIndex >= 0 ? part.materialIndex : null,
    moduleProperties: options?.moduleProperties,
    instanceOverride: options?.instanceOverride,
    slotContext: {
      slotTypes: options?.slotTypes,
      materialTypes: options?.materialTypes,
      materialOverrides: options?.materialOverrides,
      globalMaterials: options?.globalMaterials,
      materials: options?.materials,
      slotDisplayName: part.displayName ?? part.materialName ?? null,
    },
    config: options?.config,
  });
}

export function normalizeMountType(raw: unknown): CountertopMountType | undefined {
  if (typeof raw !== 'string') return undefined;
  const norm = raw.trim().toLowerCase();
  if (norm === 'top-mount' || norm === 'topmount' || norm === 'top_mount' || norm === 'top') {
    return 'top-mount';
  }
  if (norm === 'under-mount' || norm === 'undermount' || norm === 'under_mount' || norm === 'under') {
    return 'under-mount';
  }
  return undefined;
}

export function normalizeCutoutShape(raw: unknown): CountertopCutoutShape | undefined {
  if (typeof raw !== 'string') return undefined;
  const norm = raw.trim().toLowerCase();
  if (norm === 'rect' || norm === 'rectangle') return 'rect';
  if (norm === 'roundedrect' || norm === 'rounded-rect' || norm === 'rounded_rect') return 'roundedRect';
  if (norm === 'circle' || norm === 'round') return 'circle';
  return undefined;
}

export function sanitizeCutoutSpec(
  raw: Partial<CountertopCutoutSpec> | undefined | null,
  fallbackDimensions?: [number, number, number]
): CountertopCutoutSpec | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const shape = normalizeCutoutShape(raw.shape) ?? 'rect';
  const defaultW = fallbackDimensions ? Math.max(0.05, Number((fallbackDimensions[0] * 0.9).toFixed(4))) : 0.56;
  const defaultD = fallbackDimensions ? Math.max(0.05, Number((fallbackDimensions[2] * 0.9).toFixed(4))) : 0.48;
  const rawW = typeof raw.width === 'number' && Number.isFinite(raw.width) && raw.width > 0 ? raw.width : defaultW;
  const rawD =
    shape === 'circle'
      ? (typeof raw.depth === 'number' && Number.isFinite(raw.depth) && raw.depth > 0 ? raw.depth : rawW)
      : (typeof raw.depth === 'number' && Number.isFinite(raw.depth) && raw.depth > 0 ? raw.depth : defaultD);

  const maxRadius = Math.min(rawW, rawD) / 2;
  const cornerRadius =
    shape === 'roundedRect' && typeof raw.cornerRadius === 'number' && Number.isFinite(raw.cornerRadius) && raw.cornerRadius >= 0
      ? Math.min(raw.cornerRadius, maxRadius)
      : undefined;

  const height =
    typeof raw.height === 'number' && Number.isFinite(raw.height) && raw.height > 0
      ? Math.max(0.005, raw.height)
      : undefined;

  const offsetX =
    typeof raw.offsetX === 'number' && Number.isFinite(raw.offsetX) ? raw.offsetX : 0;
  const offsetY =
    typeof raw.offsetY === 'number' && Number.isFinite(raw.offsetY) ? raw.offsetY : 0;
  const offsetZ =
    typeof raw.offsetZ === 'number' && Number.isFinite(raw.offsetZ) ? raw.offsetZ : 0;

  return {
    shape,
    width: rawW,
    depth: shape === 'circle' ? rawW : rawD,
    ...(height !== undefined ? { height } : {}),
    ...(cornerRadius !== undefined ? { cornerRadius } : {}),
    ...(offsetX !== 0 ? { offsetX } : {}),
    ...(offsetY !== 0 ? { offsetY } : {}),
    ...(offsetZ !== 0 ? { offsetZ } : {}),
  };
}

export function createDefaultCutoutSpec(dimensions?: [number, number, number]): CountertopCutoutSpec {
  const w = dimensions && dimensions[0] > 0 ? Math.max(0.05, Math.round(dimensions[0] * 900) / 1000) : 0.56;
  const d = dimensions && dimensions[2] > 0 ? Math.max(0.05, Math.round(dimensions[2] * 900) / 1000) : 0.48;
  return {
    shape: 'rect',
    width: w,
    depth: d,
  };
}

export function parsePartListSegment(raw: string): string[] {
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => Boolean(s));
}

export function serializePartListSegment(prefix: string, parts: string[] | undefined): string {
  if (!parts || parts.length === 0) return '';
  const clean = [...new Set(parts.map((p) => p.trim()).filter(Boolean))];
  return clean.length > 0 ? `${prefix}:${clean.join(',')}` : '';
}

export function parseCutoutSegment(raw: string): CountertopCutoutSpec | undefined {
  let body = raw.trim();
  const prefix = 'cutout:';
  const idx = body.toLowerCase().indexOf(prefix);
  if (idx !== -1) {
    body = body.slice(idx + prefix.length);
    const semi = body.indexOf(';');
    if (semi !== -1) body = body.slice(0, semi);
  }
  if (!body) return undefined;

  const map: Record<string, string> = {};
  for (const pair of body.split(',')) {
    const trimmed = pair.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const k = trimmed.slice(0, eq).trim().toLowerCase();
    const v = trimmed.slice(eq + 1).trim();
    if (k) map[k] = v;
  }

  const shape = normalizeCutoutShape(map.shape);
  const width = map.width !== undefined ? Number(map.width) : map.diameter !== undefined ? Number(map.diameter) : NaN;
  const depth =
    shape === 'circle'
      ? (Number.isFinite(Number(map.depth)) && Number(map.depth) > 0 ? Number(map.depth) : width)
      : (map.depth !== undefined ? Number(map.depth) : NaN);

  if (!shape && !Number.isFinite(width) && !Number.isFinite(depth)) {
    return undefined;
  }

  const height =
    map.height !== undefined
      ? Number(map.height)
      : map.thickness !== undefined
        ? Number(map.thickness)
        : undefined;
  const cornerRadius =
    map.cornerradius !== undefined
      ? Number(map.cornerradius)
      : map['corner-radius'] !== undefined
        ? Number(map['corner-radius'])
        : undefined;
  const offsetX =
    map.offsetx !== undefined
      ? Number(map.offsetx)
      : map['offset-x'] !== undefined
        ? Number(map['offset-x'])
        : undefined;
  const offsetY =
    map.offsety !== undefined
      ? Number(map.offsety)
      : map['offset-y'] !== undefined
        ? Number(map['offset-y'])
        : undefined;
  const offsetZ =
    map.offsetz !== undefined
      ? Number(map.offsetz)
      : map['offset-z'] !== undefined
        ? Number(map['offset-z'])
        : undefined;

  return sanitizeCutoutSpec({
    shape: shape ?? 'rect',
    width: Number.isFinite(width) && width > 0 ? width : 0.56,
    depth: Number.isFinite(depth) && depth > 0 ? depth : (Number.isFinite(width) && width > 0 ? width : 0.48),
    ...(height !== undefined && Number.isFinite(height) && height > 0 ? { height } : {}),
    ...(cornerRadius !== undefined && Number.isFinite(cornerRadius) ? { cornerRadius } : {}),
    ...(offsetX !== undefined && Number.isFinite(offsetX) ? { offsetX } : {}),
    ...(offsetY !== undefined && Number.isFinite(offsetY) ? { offsetY } : {}),
    ...(offsetZ !== undefined && Number.isFinite(offsetZ) ? { offsetZ } : {}),
  });
}

export function serializeCutoutSegment(spec: CountertopCutoutSpec | undefined): string {
  const clean = sanitizeCutoutSpec(spec);
  if (!clean) return '';
  const pairs: string[] = [
    `shape=${clean.shape}`,
    `width=${roundCoord(clean.width)}`,
    `depth=${roundCoord(clean.depth)}`,
  ];
  if (clean.height !== undefined && clean.height > 0) {
    pairs.push(`height=${roundCoord(clean.height)}`);
  }
  if (clean.shape === 'roundedRect' && clean.cornerRadius !== undefined && clean.cornerRadius > 0) {
    pairs.push(`cornerRadius=${roundCoord(clean.cornerRadius)}`);
  }
  if (clean.offsetX !== undefined && Math.abs(clean.offsetX) > 1e-6) {
    pairs.push(`offsetX=${roundCoord(clean.offsetX)}`);
  }
  if (clean.offsetY !== undefined && Math.abs(clean.offsetY) > 1e-6) {
    pairs.push(`offsetY=${roundCoord(clean.offsetY)}`);
  }
  if (clean.offsetZ !== undefined && Math.abs(clean.offsetZ) > 1e-6) {
    pairs.push(`offsetZ=${roundCoord(clean.offsetZ)}`);
  }
  return `cutout:${pairs.join(',')}`;
}

function roundCoord(val: number): number {
  return Math.round(val * 10000) / 10000;
}

export function sanitizeCountertopSurfaceSpec(
  raw: Partial<CountertopSurfaceSpec> | undefined | null,
  fallbackDimensions?: [number, number, number]
): CountertopSurfaceSpec | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const fallbackW = fallbackDimensions && fallbackDimensions[0] > 0 ? fallbackDimensions[0] : NaN;
  const fallbackH = fallbackDimensions && fallbackDimensions[1] >= 0 ? fallbackDimensions[1] : NaN;
  const fallbackD = fallbackDimensions && fallbackDimensions[2] > 0 ? fallbackDimensions[2] : NaN;

  const width =
    typeof raw.width === 'number' && Number.isFinite(raw.width) && raw.width > 0
      ? raw.width
      : fallbackW;
  const depth =
    typeof raw.depth === 'number' && Number.isFinite(raw.depth) && raw.depth > 0
      ? raw.depth
      : fallbackD;
  const height =
    typeof raw.height === 'number' && Number.isFinite(raw.height) && raw.height >= 0
      ? raw.height
      : fallbackH;

  if (!(Number.isFinite(width) && width > 0 && Number.isFinite(depth) && depth > 0 && Number.isFinite(height) && height >= 0)) {
    return undefined;
  }

  const offsetX =
    typeof raw.offsetX === 'number' && Number.isFinite(raw.offsetX) ? raw.offsetX : 0;
  const offsetZ =
    typeof raw.offsetZ === 'number' && Number.isFinite(raw.offsetZ) ? raw.offsetZ : 0;
  const thickness =
    typeof raw.thickness === 'number' && Number.isFinite(raw.thickness) && raw.thickness > 0
      ? Math.max(0.001, raw.thickness)
      : undefined;

  return {
    width,
    depth,
    height,
    ...(offsetX !== 0 ? { offsetX } : {}),
    ...(offsetZ !== 0 ? { offsetZ } : {}),
    ...(thickness !== undefined ? { thickness } : {}),
  };
}

export function createDefaultCountertopSurfaceSpec(
  dimensions?: [number, number, number]
): CountertopSurfaceSpec {
  const width = dimensions && dimensions[0] > 0 ? roundCoord(dimensions[0]) : 0.6;
  const height = dimensions && dimensions[1] > 0 ? roundCoord(dimensions[1]) : 0.9;
  const depth = dimensions && dimensions[2] > 0 ? roundCoord(dimensions[2]) : 0.6;
  return { width, depth, height };
}

export function parseCountertopSurfaceSegment(raw: string): CountertopSurfaceSpec | undefined {
  let body = raw.trim();
  const prefix = 'countertop-surface:';
  const idx = body.toLowerCase().indexOf(prefix);
  if (idx !== -1) {
    body = body.slice(idx + prefix.length);
    const semi = body.indexOf(';');
    if (semi !== -1) body = body.slice(0, semi);
  }
  if (!body) return undefined;

  const map: Record<string, string> = {};
  for (const pair of body.split(',')) {
    const trimmed = pair.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const k = trimmed.slice(0, eq).trim().toLowerCase();
    const v = trimmed.slice(eq + 1).trim();
    if (k) map[k] = v;
  }

  const width = map.width !== undefined ? Number(map.width) : NaN;
  const depth = map.depth !== undefined ? Number(map.depth) : NaN;
  const height = map.height !== undefined ? Number(map.height) : NaN;
  if (!(Number.isFinite(width) && width > 0 && Number.isFinite(depth) && depth > 0 && Number.isFinite(height) && height >= 0)) {
    return undefined;
  }

  const offsetX =
    map.offsetx !== undefined
      ? Number(map.offsetx)
      : map['offset-x'] !== undefined
        ? Number(map['offset-x'])
        : undefined;
  const offsetZ =
    map.offsetz !== undefined
      ? Number(map.offsetz)
      : map['offset-z'] !== undefined
        ? Number(map['offset-z'])
        : undefined;
  const thickness = map.thickness !== undefined ? Number(map.thickness) : undefined;

  return sanitizeCountertopSurfaceSpec({
    width,
    depth,
    height,
    ...(offsetX !== undefined && Number.isFinite(offsetX) ? { offsetX } : {}),
    ...(offsetZ !== undefined && Number.isFinite(offsetZ) ? { offsetZ } : {}),
    ...(thickness !== undefined && Number.isFinite(thickness) && thickness > 0 ? { thickness } : {}),
  });
}

export function serializeCountertopSurfaceSegment(
  spec: CountertopSurfaceSpec | undefined | null
): string {
  const clean = sanitizeCountertopSurfaceSpec(spec);
  if (!clean) return '';
  const pairs: string[] = [
    `width=${roundCoord(clean.width)}`,
    `depth=${roundCoord(clean.depth)}`,
    `height=${roundCoord(clean.height)}`,
  ];
  if (clean.offsetX !== undefined && Math.abs(clean.offsetX) > 1e-6) {
    pairs.push(`offsetX=${roundCoord(clean.offsetX)}`);
  }
  if (clean.offsetZ !== undefined && Math.abs(clean.offsetZ) > 1e-6) {
    pairs.push(`offsetZ=${roundCoord(clean.offsetZ)}`);
  }
  if (clean.thickness !== undefined && clean.thickness > 0) {
    pairs.push(`thickness=${roundCoord(clean.thickness)}`);
  }
  return `countertop-surface:${pairs.join(',')}`;
}

export function countertopSurfaceSpecToLocalBounds(
  spec: CountertopSurfaceSpec,
  dimensions: [number, number, number]
): LocalCountertopPartBounds | null {
  const clean = sanitizeCountertopSurfaceSpec(spec, dimensions);
  if (!clean) return null;
  const thickness =
    clean.thickness !== undefined && clean.thickness > 0
      ? Math.max(0.001, clean.thickness)
      : Math.min(DEFAULT_COUNTERTOP_THICKNESS_M, Math.max(0.001, clean.height));
  const localX = dimensions[0] / 2 + (clean.offsetX ?? 0) - clean.width / 2;
  const localZ = dimensions[2] / 2 + (clean.offsetZ ?? 0) - clean.depth / 2;
  const localY = clean.height - thickness;
  return {
    partKey: 'countertop_surface',
    label: 'Superficie de mesada',
    localX,
    localY,
    localZ,
    width: clean.width,
    height: thickness,
    depth: clean.depth,
  };
}

export function localBoxToWorldSurface(
  parentObjectId: string,
  parentPosition: [number, number, number],
  parentRotation: number,
  localPart: LocalCountertopPartBounds
): WorldCountertopSurface {
  const cos = Math.cos(parentRotation || 0);
  const sin = Math.sin(parentRotation || 0);
  const localCenterX = localPart.localX + localPart.width / 2;
  const localCenterZ = localPart.localZ + localPart.depth / 2;

  const centerX = parentPosition[0] + localCenterX * cos + localCenterZ * sin;
  const centerZ = parentPosition[2] - localCenterX * sin + localCenterZ * cos;

  const halfW = localPart.width / 2;
  const halfD = localPart.depth / 2;
  const extX = Math.abs(cos) * halfW + Math.abs(sin) * halfD;
  const extZ = Math.abs(sin) * halfW + Math.abs(cos) * halfD;

  const bottomY = parentPosition[1] + localPart.localY;
  const thickness = Math.max(0.001, localPart.height);
  const topY = bottomY + thickness;

  return {
    id: `${parentObjectId}:${localPart.partKey}`,
    parentObjectId,
    partKey: localPart.partKey,
    centerX,
    centerZ,
    width: localPart.width,
    depth: localPart.depth,
    rotation: parentRotation || 0,
    topY,
    bottomY,
    thickness,
    minX: centerX - extX,
    maxX: centerX + extX,
    minZ: centerZ - extZ,
    maxZ: centerZ + extZ,
  };
}

export function resolveFixtureWorldCutout(
  position: [number, number, number],
  rotation: number,
  dimensions: [number, number, number],
  objectProperties?: ObjectProperties | null
): WorldCutoutFootprint {
  const spec =
    sanitizeCutoutSpec(objectProperties?.cutout, dimensions) ??
    createDefaultCutoutSpec(dimensions);
  const cos = Math.cos(rotation || 0);
  const sin = Math.sin(rotation || 0);

  const localCenterX = dimensions[0] / 2 + (spec.offsetX ?? 0);
  const localCenterZ = dimensions[2] / 2 + (spec.offsetZ ?? 0);

  const centerX = position[0] + localCenterX * cos + localCenterZ * sin;
  const centerZ = position[2] - localCenterX * sin + localCenterZ * cos;

  const halfW = spec.width / 2;
  const halfD = spec.depth / 2;
  const extX = spec.shape === 'circle' ? halfW : Math.abs(cos) * halfW + Math.abs(sin) * halfD;
  const extZ = spec.shape === 'circle' ? halfW : Math.abs(sin) * halfW + Math.abs(cos) * halfD;

  return {
    shape: spec.shape,
    centerX,
    centerZ,
    width: spec.width,
    depth: spec.depth,
    cornerRadius: spec.shape === 'roundedRect' ? (spec.cornerRadius ?? 0) : 0,
    rotation: rotation || 0,
    minX: centerX - extX,
    maxX: centerX + extX,
    minZ: centerZ - extZ,
    maxZ: centerZ + extZ,
  };
}

type Polygon2D = [number, number][];

function getRotatedRectPolygon(
  centerX: number,
  centerZ: number,
  width: number,
  depth: number,
  rotation: number
): Polygon2D {
  const hw = width / 2;
  const hd = depth / 2;
  const cos = Math.cos(rotation || 0);
  const sin = Math.sin(rotation || 0);
  const localCorners: [number, number][] = [
    [-hw, -hd],
    [hw, -hd],
    [hw, hd],
    [-hw, hd],
  ];
  return localCorners.map(([lx, lz]) => [
    centerX + lx * cos + lz * sin,
    centerZ - lx * sin + lz * cos,
  ]);
}

function getCutoutPolygon(footprint: WorldCutoutFootprint): Polygon2D {
  if (footprint.shape === 'circle') {
    const r = footprint.width / 2;
    const segments = 16;
    const pts: Polygon2D = [];
    for (let i = 0; i < segments; i++) {
      const angle = (i / segments) * Math.PI * 2;
      pts.push([
        footprint.centerX + Math.cos(angle) * r,
        footprint.centerZ + Math.sin(angle) * r,
      ]);
    }
    return pts;
  }
  return getRotatedRectPolygon(
    footprint.centerX,
    footprint.centerZ,
    footprint.width,
    footprint.depth,
    footprint.rotation
  );
}

function polygonArea2D(poly: Polygon2D): number {
  if (poly.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x1, z1] = poly[i];
    const [x2, z2] = poly[(i + 1) % poly.length];
    sum += x1 * z2 - x2 * z1;
  }
  return Math.abs(sum) * 0.5;
}

function signedPolygonOrientation(poly: Polygon2D): number {
  let sum = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x1, z1] = poly[i];
    const [x2, z2] = poly[(i + 1) % poly.length];
    sum += x1 * z2 - x2 * z1;
  }
  return sum >= 0 ? 1 : -1;
}

function clipPolygonByConvexPolygon(subject: Polygon2D, clip: Polygon2D): Polygon2D {
  if (subject.length < 3 || clip.length < 3) return [];
  const orient = signedPolygonOrientation(clip);
  let output = subject;

  for (let i = 0; i < clip.length; i++) {
    const [ax, az] = clip[i];
    const [bx, bz] = clip[(i + 1) % clip.length];
    const edgeX = bx - ax;
    const edgeZ = bz - az;

    const isInside = (p: [number, number]): boolean => {
      const cross = edgeX * (p[1] - az) - edgeZ * (p[0] - ax);
      return cross * orient >= -1e-9;
    };

    const intersect = (s: [number, number], e: [number, number]): [number, number] => {
      const dx = e[0] - s[0];
      const dz = e[1] - s[1];
      const denom = edgeX * dz - edgeZ * dx;
      if (Math.abs(denom) < 1e-12) return e;
      const t = (edgeX * (az - s[1]) - edgeZ * (ax - s[0])) / denom;
      const clampedT = Math.max(0, Math.min(1, t));
      return [s[0] + clampedT * dx, s[1] + clampedT * dz];
    };

    const input = output;
    output = [];
    if (input.length === 0) break;

    let prev = input[input.length - 1];
    let prevInside = isInside(prev);

    for (const curr of input) {
      const currInside = isInside(curr);
      if (currInside) {
        if (!prevInside) {
          output.push(intersect(prev, curr));
        }
        output.push(curr);
      } else if (prevInside) {
        output.push(intersect(prev, curr));
      }
      prev = curr;
      prevInside = currInside;
    }
  }

  return output;
}

export function computeSurfaceCutoutOverlapArea(
  surface: WorldCountertopSurface,
  cutout: WorldCutoutFootprint
): number {
  if (
    surface.maxX <= cutout.minX + 1e-6 ||
    surface.minX >= cutout.maxX - 1e-6 ||
    surface.maxZ <= cutout.minZ + 1e-6 ||
    surface.minZ >= cutout.maxZ - 1e-6
  ) {
    return 0;
  }
  const surfPoly = getRotatedRectPolygon(
    surface.centerX,
    surface.centerZ,
    surface.width,
    surface.depth,
    surface.rotation
  );
  const cutPoly = getCutoutPolygon(cutout);
  const clipped = clipPolygonByConvexPolygon(cutPoly, surfPoly);
  return polygonArea2D(clipped);
}

export interface CountertopCandidateObject {
  id: string;
  position: [number, number, number];
  rotation: number;
  dimensions: [number, number, number];
  hidden?: boolean;
  objectProperties?: ObjectProperties;
  materialOverrides?: Record<number, string>;
  countertopPartsOverride?: CountertopPartOverride;
  countertopSurfaces?: LocalCountertopPartBounds[];
  parametricBoards?: EvaluatedParametricBoard[];
  glbParts?: GlbPart[];
  slotTypes?: ObjectMaterialType[] | null;
}

export function discoverObjectCountertopSurfaces(
  obj: CountertopCandidateObject,
  context?: {
    materialTypes?: MaterialType[] | null;
    globalMaterials?: Record<string, string> | null;
    materials?: MaterialMeta[] | null;
    slotTypesByModel?: Record<string, ObjectMaterialType[]> | null;
    modelKey?: string;
    config?: CountertopSurfacesConfig;
  }
): WorldCountertopSurface[] {
  if (obj.hidden) return [];
  if (obj.objectProperties?.movingBehaviour === 'countertop') return [];

  if (obj.objectProperties?.countertopSurface) {
    const explicitBounds = countertopSurfaceSpecToLocalBounds(
      obj.objectProperties.countertopSurface,
      obj.dimensions
    );
    return explicitBounds
      ? [localBoxToWorldSurface(obj.id, obj.position, obj.rotation || 0, explicitBounds)]
      : [];
  }

  const slotTypes =
    obj.slotTypes ??
    (context?.modelKey && context?.slotTypesByModel
      ? context.slotTypesByModel[context.modelKey] ?? null
      : null);

  if (obj.countertopSurfaces && obj.countertopSurfaces.length > 0) {
    return obj.countertopSurfaces.map((localPart) =>
      localBoxToWorldSurface(obj.id, obj.position, obj.rotation || 0, localPart)
    );
  }

  if (obj.parametricBoards && obj.parametricBoards.length > 0) {
    const surfaces: WorldCountertopSurface[] = [];
    for (const board of obj.parametricBoards) {
      const isCountertop = resolveParametricBoardIsCountertop(board, {
        moduleProperties: obj.objectProperties,
        instanceOverride: obj.countertopPartsOverride,
        slotTypes,
        materialTypes: context?.materialTypes,
        materialOverrides: obj.materialOverrides,
        globalMaterials: context?.globalMaterials,
        materials: context?.materials,
        config: context?.config,
      });
      if (!isCountertop) continue;
      surfaces.push(
        localBoxToWorldSurface(obj.id, obj.position, obj.rotation || 0, {
          partKey: board.id,
          slot: board.materialSlot,
          label: board.name,
          localX: board.xM,
          localY: board.yM,
          localZ: board.zM,
          width: board.widthM,
          height: board.heightM,
          depth: board.depthM,
        })
      );
    }
    return surfaces;
  }

  if (obj.glbParts && obj.glbParts.length > 0) {
    const anyCuttable = obj.glbParts.some((part) =>
      resolveGlbPartIsCountertop(part, {
        moduleProperties: obj.objectProperties,
        instanceOverride: obj.countertopPartsOverride,
        slotTypes,
        materialTypes: context?.materialTypes,
        materialOverrides: obj.materialOverrides,
        globalMaterials: context?.globalMaterials,
        materials: context?.materials,
        config: context?.config,
      })
    );
    if (!anyCuttable) return [];
    const thickness = Math.min(DEFAULT_COUNTERTOP_THICKNESS_M, obj.dimensions[1]);
    return [
      localBoxToWorldSurface(obj.id, obj.position, obj.rotation || 0, {
        partKey: 'fallback_top',
        localX: 0,
        localY: Math.max(0, obj.dimensions[1] - thickness),
        localZ: 0,
        width: obj.dimensions[0],
        height: thickness,
        depth: obj.dimensions[2],
      }),
    ];
  }

  const hasExplicitOptIn =
    (obj.countertopPartsOverride?.countertopParts?.length ?? 0) > 0 ||
    (obj.objectProperties?.countertopParts?.length ?? 0) > 0;
  const hasDefaultSlotMatch =
    (slotTypes ?? []).some((st) =>
      resolveCountertopSurfaceDecision({
        partKeys: [glbSlotPartKey(st.slot)],
        slot: st.slot,
        moduleProperties: obj.objectProperties,
        instanceOverride: obj.countertopPartsOverride,
        slotContext: {
          slotTypes,
          materialTypes: context?.materialTypes,
          materialOverrides: obj.materialOverrides,
          globalMaterials: context?.globalMaterials,
          materials: context?.materials,
          slotDisplayName: st.displayName,
        },
        config: context?.config,
      })
    );

  const isLegacyCounter =
    obj.objectProperties?.movingBehaviour === 'counter' &&
    !(obj.objectProperties?.excludedCountertopParts?.includes('*') ||
      obj.countertopPartsOverride?.excludedCountertopParts?.includes('*'));

  if (hasExplicitOptIn || hasDefaultSlotMatch || (slotTypes === null && isLegacyCounter)) {
    const thickness = Math.min(DEFAULT_COUNTERTOP_THICKNESS_M, obj.dimensions[1]);
    return [
      localBoxToWorldSurface(obj.id, obj.position, obj.rotation || 0, {
        partKey: 'fallback_top',
        localX: 0,
        localY: Math.max(0, obj.dimensions[1] - thickness),
        localZ: 0,
        width: obj.dimensions[0],
        height: thickness,
        depth: obj.dimensions[2],
      }),
    ];
  }

  return [];
}

export interface CountertopSnapMatch {
  snappedY: number;
  mountType: CountertopMountType;
  surfaceTopY: number;
  surfaceBottomY: number;
  surfaceThickness: number;
  matchedSurfaces: WorldCountertopSurface[];
  totalCoverageRatio: number;
  cutout: WorldCutoutFootprint;
}

const ELEVATION_GROUP_TOLERANCE_M = 0.008;

export function resolveCountertopSnap({
  fixtureId,
  targetPosition,
  rotation,
  dimensions,
  objectProperties,
  surfaces,
}: {
  fixtureId?: string;
  targetPosition: [number, number, number];
  rotation: number;
  dimensions: [number, number, number];
  objectProperties?: ObjectProperties | null;
  surfaces: WorldCountertopSurface[];
}): CountertopSnapMatch | null {
  const mountType: CountertopMountType = objectProperties?.mountType ?? 'top-mount';
  const cutout = resolveFixtureWorldCutout(targetPosition, rotation, dimensions, objectProperties);
  const cutoutArea =
    cutout.shape === 'circle'
      ? Math.PI * Math.pow(cutout.width / 2, 2)
      : cutout.width * cutout.depth;

  if (!(cutoutArea > 1e-8)) return null;

  const overlapping: { surface: WorldCountertopSurface; area: number }[] = [];
  for (const surface of surfaces) {
    if (fixtureId && surface.parentObjectId === fixtureId) continue;
    const area = computeSurfaceCutoutOverlapArea(surface, cutout);
    if (area > 1e-6) {
      overlapping.push({ surface, area });
    }
  }

  if (overlapping.length === 0) return null;

  interface ElevationCluster {
    topY: number;
    bottomY: number;
    thickness: number;
    totalArea: number;
    items: WorldCountertopSurface[];
  }

  const clusters: ElevationCluster[] = [];
  for (const { surface, area } of overlapping) {
    let cluster = clusters.find(
      (c) => Math.abs(c.topY - surface.topY) <= ELEVATION_GROUP_TOLERANCE_M
    );
    if (!cluster) {
      cluster = {
        topY: surface.topY,
        bottomY: surface.bottomY,
        thickness: surface.thickness,
        totalArea: 0,
        items: [],
      };
      clusters.push(cluster);
    }
    cluster.totalArea += area;
    cluster.items.push(surface);
    if (surface.topY > cluster.topY) {
      cluster.topY = surface.topY;
    }
    if (surface.bottomY < cluster.bottomY) {
      cluster.bottomY = surface.bottomY;
    }
    cluster.thickness = Math.max(0.001, cluster.topY - cluster.bottomY);
  }

  clusters.sort((a, b) => {
    if (Math.abs(b.totalArea - a.totalArea) > 1e-5) {
      return b.totalArea - a.totalArea;
    }
    return b.topY - a.topY;
  });

  const best = clusters[0];
  const offsetY = objectProperties?.cutout?.offsetY ?? 0;
  const snappedY =
    mountType === 'under-mount'
      ? roundCoord(best.bottomY - dimensions[1] + offsetY)
      : roundCoord(best.topY + offsetY);

  return {
    snappedY,
    mountType,
    surfaceTopY: best.topY,
    surfaceBottomY: best.bottomY,
    surfaceThickness: best.thickness,
    matchedSurfaces: best.items,
    totalCoverageRatio: Math.min(1, best.totalArea / cutoutArea),
    cutout,
  };
}

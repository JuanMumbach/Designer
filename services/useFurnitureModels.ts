import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from './AuthContext';
import { ObjectTemplate } from '../components/DesignScreen/3dView/DesignObjects';
import {
  addObjectShortcut,
  cloneObject,
  CountertopCutoutSpec,
  CountertopSurfaceSpec,
  fetchPublicObjectModels,
  MovingBehaviour,
  removeObjectShortcut,
  ObjectCategory,
  ObjectModel,
  ObjectProperties,
} from './api';
import {
  normalizeMountType,
  parseCountertopSurfaceSegment,
  parseCutoutSegment,
  parsePartListSegment,
  sanitizeCountertopSurfaceSpec,
  sanitizeCutoutSpec,
  serializeCountertopSurfaceSegment,
  serializeCutoutSegment,
  serializePartListSegment,
} from './countertopSurfaces';
import { networkMonitor } from './offline';
import { getWorkspaceCatalogObjectsOfflineFirst } from './offline/catalogSync';
import { normalizeModelUnit, serializeModelUnitSegment } from './modelUnits';
import { parseDefaultVariantsSegment, serializeDefaultVariantsSegment } from './variants';

function normalizeGeometryType(raw: unknown): 'glb' | 'parametric' | undefined {
  if (typeof raw !== 'string') return undefined;
  const norm = raw.trim().toLowerCase();
  if (norm === 'parametric') return 'parametric';
  if (norm === 'glb') return 'glb';
  return undefined;
}

function normalizeMovingBehaviour(raw: unknown): MovingBehaviour | undefined {
  if (typeof raw !== 'string') return undefined;
  const norm = raw.trim().toLowerCase();
  if (norm === 'counter' || norm === 'cupboard' || norm === 'countertop' || norm === 'free') {
    return norm;
  }
  return undefined;
}

function safeNormalizeMountType(raw: unknown): import('./api').CountertopMountType | undefined {
  if (typeof normalizeMountType === 'function') return normalizeMountType(raw);
  if (typeof raw !== 'string') return undefined;
  const norm = raw.trim().toLowerCase();
  if (norm === 'top-mount' || norm === 'topmount' || norm === 'top_mount' || norm === 'top') return 'top-mount';
  if (norm === 'under-mount' || norm === 'undermount' || norm === 'under_mount' || norm === 'under') return 'under-mount';
  return undefined;
}

function safeParsePartList(raw: string): string[] {
  if (typeof parsePartListSegment === 'function') return parsePartListSegment(raw);
  return raw.split(',').map((s) => s.trim()).filter(Boolean);
}

function normalizeStringArray(raw: unknown): string[] | undefined {
  if (Array.isArray(raw)) {
    const clean = raw
      .filter((item): item is string => typeof item === 'string')
      .map((s) => s.trim())
      .filter(Boolean);
    return clean.length > 0 ? clean : undefined;
  }
  if (typeof raw === 'string') {
    const clean = safeParsePartList(raw);
    return clean.length > 0 ? clean : undefined;
  }
  return undefined;
}

export function parseObjectProperties(raw: unknown): ObjectProperties | undefined {
  if (!raw) return undefined;

  if (typeof raw === 'string' && raw.trim().startsWith('{')) {
    try {
      const parsedJson = JSON.parse(raw) as unknown;
      if (parsedJson && typeof parsedJson === 'object') {
        return parseObjectProperties(parsedJson);
      }
    } catch {
      return undefined;
    }
  }

  if (typeof raw !== 'string') {
    const obj = raw as Record<string, unknown>;
    const geometryType = normalizeGeometryType(obj.geometryType ?? obj['geometry-type']);
    const unit =
      typeof normalizeModelUnit === 'function'
        ? normalizeModelUnit(obj.unit ?? obj.modelUnit ?? obj['model-unit'])
        : undefined;
    const behaviour = normalizeMovingBehaviour(
      obj.movingBehaviour ??
      obj['moving-behaviour'] ??
      obj['moving-behavior']
    );
    const h = typeof obj.height === 'number' && Number.isFinite(obj.height) ? obj.height : undefined;
    const defVars = (obj.defaultVariants ?? obj['default-variants']) as Record<string, string | null> | undefined;
    const countertopParts = normalizeStringArray(obj.countertopParts ?? obj['countertop-parts']);
    const excludedCountertopParts = normalizeStringArray(
      obj.excludedCountertopParts ?? obj['excluded-countertop-parts']
    );
    const mountType = safeNormalizeMountType(obj.mountType ?? obj['mount-type']);
    const rawCutout = obj.cutout;
    const cutout =
      typeof rawCutout === 'string' && typeof parseCutoutSegment === 'function'
        ? parseCutoutSegment(rawCutout)
        : rawCutout && typeof rawCutout === 'object' && typeof sanitizeCutoutSpec === 'function'
          ? sanitizeCutoutSpec(rawCutout as Partial<CountertopCutoutSpec>)
          : undefined;
    const rawCountertopSurface = obj.countertopSurface ?? obj['countertop-surface'];
    const countertopSurface =
      typeof rawCountertopSurface === 'string' && typeof parseCountertopSurfaceSegment === 'function'
        ? parseCountertopSurfaceSegment(rawCountertopSurface)
        : rawCountertopSurface &&
            typeof rawCountertopSurface === 'object' &&
            typeof sanitizeCountertopSurfaceSpec === 'function'
          ? sanitizeCountertopSurfaceSpec(rawCountertopSurface as Partial<CountertopSurfaceSpec>)
          : undefined;

    if (
      geometryType ||
      unit ||
      behaviour ||
      h !== undefined ||
      defVars ||
      countertopParts ||
      excludedCountertopParts ||
      countertopSurface ||
      mountType ||
      cutout
    ) {
      const result: ObjectProperties = {};
      if (geometryType) result.geometryType = geometryType;
      if (unit) result.unit = unit;
      if (behaviour) result.movingBehaviour = behaviour;
      if (h !== undefined) result.height = h;
      if (defVars) result.defaultVariants = defVars;
      if (countertopParts) result.countertopParts = countertopParts;
      if (excludedCountertopParts) result.excludedCountertopParts = excludedCountertopParts;
      if (countertopSurface) result.countertopSurface = countertopSurface;
      if (mountType) result.mountType = mountType;
      if (cutout) result.cutout = cutout;
      return result;
    }
    return undefined;
  }

  const result: ObjectProperties = {};
  const segments = raw.split(';');
  for (const segment of segments) {
    const trimmed = segment.trim();
    if (!trimmed) continue;
    const colonIndex = trimmed.indexOf(':');
    if (colonIndex === -1) continue;
    const key = trimmed.slice(0, colonIndex).trim().toLowerCase();
    const value = trimmed.slice(colonIndex + 1).trim();
    if (key === 'geometrytype' || key === 'geometry-type') {
      const parsedGeometryType = normalizeGeometryType(value);
      if (parsedGeometryType) result.geometryType = parsedGeometryType;
    } else if (key === 'unit' || key === 'model-unit' || key === 'modelunit') {
      const parsedUnit =
        typeof normalizeModelUnit === 'function' ? normalizeModelUnit(value) : undefined;
      if (parsedUnit) result.unit = parsedUnit;
    } else if (key === 'moving-behavior' || key === 'moving-behaviour' || key === 'movingbehaviour') {
      const parsedBehaviour = normalizeMovingBehaviour(value);
      if (parsedBehaviour) result.movingBehaviour = parsedBehaviour;
    } else if (key === 'height') {
      const parsed = parseFloat(value);
      if (!isNaN(parsed)) result.height = parsed;
    } else if (key === 'default-variants' || key === 'defaultvariants') {
      result.defaultVariants = parseDefaultVariantsSegment(value);
    } else if (key === 'countertop-parts' || key === 'countertopparts') {
      const list = safeParsePartList(value);
      if (list.length > 0) result.countertopParts = list;
    } else if (key === 'excluded-countertop-parts' || key === 'excludedcountertopparts') {
      const list = safeParsePartList(value);
      if (list.length > 0) result.excludedCountertopParts = list;
    } else if (key === 'mount-type' || key === 'mounttype') {
      const parsedMount = safeNormalizeMountType(value);
      if (parsedMount) result.mountType = parsedMount;
    } else if (key === 'cutout') {
      const parsedCutout = typeof parseCutoutSegment === 'function' ? parseCutoutSegment(value) : undefined;
      if (parsedCutout) result.cutout = parsedCutout;
    } else if (key === 'countertop-surface' || key === 'countertopsurface') {
      const parsedSurface =
        typeof parseCountertopSurfaceSegment === 'function'
          ? parseCountertopSurfaceSegment(value)
          : undefined;
      if (parsedSurface) result.countertopSurface = parsedSurface;
    }
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

export function serializeObjectProperties(
  props: ObjectProperties,
  options?: { extraRaw?: string; forceGlb?: boolean }
): string {
  const segments: string[] = [];
  if (props.geometryType === 'parametric') {
    segments.push('geometryType:parametric');
  } else if (props.geometryType === 'glb' && options?.forceGlb) {
    segments.push('geometryType:glb');
  }
  if (props.unit) {
    const unitSeg =
      typeof serializeModelUnitSegment === 'function'
        ? serializeModelUnitSegment(props.unit)
        : `unit:${props.unit}`;
    if (unitSeg) segments.push(unitSeg);
  }
  if (props.movingBehaviour) {
    segments.push(`moving-behavior:${props.movingBehaviour}`);
  }
  if (props.height !== undefined && Number.isFinite(props.height)) {
    segments.push(`height:${props.height}`);
  }
  if (props.mountType) {
    segments.push(`mount-type:${props.mountType}`);
  }
  if (props.cutout) {
    const cutoutSeg = serializeCutoutSegment(props.cutout);
    if (cutoutSeg) segments.push(cutoutSeg);
  }
  if (props.countertopSurface) {
    const surfaceSeg = serializeCountertopSurfaceSegment(props.countertopSurface);
    if (surfaceSeg) segments.push(surfaceSeg);
  }
  if (props.countertopParts && props.countertopParts.length > 0) {
    const seg = serializePartListSegment('countertop-parts', props.countertopParts);
    if (seg) segments.push(seg);
  }
  if (props.excludedCountertopParts && props.excludedCountertopParts.length > 0) {
    const seg = serializePartListSegment('excluded-countertop-parts', props.excludedCountertopParts);
    if (seg) segments.push(seg);
  }
  if (props.defaultVariants && Object.keys(props.defaultVariants).length > 0) {
    const seg = serializeDefaultVariantsSegment(props.defaultVariants);
    if (seg) segments.push(seg);
  }
  if (options?.extraRaw?.trim()) {
    segments.push(options.extraRaw.trim());
  }
  return segments.join(';');
}

export function useObjectTemplates(workspaceId?: string) {
  const { backendUserId } = useAuth();
  const [objectTemplates, setObjectTemplates] = useState<ObjectTemplate[]>([]);
  const [categories, setCategories] = useState<ObjectCategory[]>([]);
  const [publicObjects, setPublicObjects] = useState<ObjectModel[]>([]);
  const [publicObjectsLoading, setPublicObjectsLoading] = useState(false);
  const [publicError, setPublicError] = useState<Error | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);
  const hasLoadedRef = useRef(false);

  const load = useCallback(async (silent = false) => {
    if (!backendUserId) return;
    try {
      if (!silent) setIsLoading(true);
      if (!silent) setError(null);
      const { categories: categoriesData, templates } =
        await getWorkspaceCatalogObjectsOfflineFirst(workspaceId ?? null, backendUserId, {
          forceRefresh: silent,
        });
      hasLoadedRef.current = true;
      setError(null);
      setCategories(categoriesData);
      setObjectTemplates(templates);
    } catch (err) {
      if (!silent || !hasLoadedRef.current) {
        setError(err as Error);
      }
    } finally {
      if (!silent) setIsLoading(false);
    }
  }, [workspaceId, backendUserId]);

  const loadPublic = useCallback(async () => {
    if (!workspaceId || !networkMonitor.isOnline()) {
      setPublicObjects([]);
      setPublicError(null);
      return;
    }
    try {
      setPublicObjectsLoading(true);
      setPublicError(null);
      const data = await fetchPublicObjectModels(workspaceId);
      const seen = new Set<string>();
      setPublicObjects(data.filter((o) => {
        if (seen.has(o.id)) return false;
        seen.add(o.id);
        return true;
      }));
    } catch (err) {
      setPublicError(err as Error);
    } finally {
      setPublicObjectsLoading(false);
    }
  }, [workspaceId]);

  useEffect(() => {
    hasLoadedRef.current = false;
    load();
  }, [load]);

  const clone = useCallback(
    async (body: { sourceId: string; versionId: number; creatorId: string }) => {
      if (!workspaceId) {
        throw new Error('Workspace ID is required to clone an object');
      }
      const cloned = await cloneObject(workspaceId, body);
      await load();
      await loadPublic();
      return cloned;
    },
    [workspaceId, load, loadPublic]
  );

  const addShortcut = useCallback(
    async (objectId: string) => {
      if (!workspaceId) {
        throw new Error('Workspace ID is required to add an object shortcut');
      }
      await addObjectShortcut({ workspaceId, objectId });
      await load();
      await loadPublic();
    },
    [workspaceId, load, loadPublic]
  );

  const removeShortcut = useCallback(
    async (objectId: string) => {
      if (!workspaceId) {
        throw new Error('Workspace ID is required to remove an object shortcut');
      }
      await removeObjectShortcut({ workspaceId, objectId });
      await load();
      await loadPublic();
    },
    [workspaceId, load, loadPublic]
  );

  return {
    objectTemplates,
    categories,
    publicObjects,
    publicObjectsLoading,
    publicError,
    isLoading,
    error,
    refresh: load,
    refreshPublic: loadPublic,
    cloneObject: clone,
    addShortcut,
    removeShortcut,
  };
}

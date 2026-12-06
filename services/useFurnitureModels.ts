import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from './AuthContext';
import { ObjectTemplate } from '../components/DesignScreen/3dView/DesignObjects';
import {
  addObjectShortcut,
  cloneObject,
  fetchPublicObjectModels,
  removeObjectShortcut,
  ObjectCategory,
  ObjectModel,
  ObjectProperties,
} from './api';
import { networkMonitor } from './offline';
import { getWorkspaceCatalogObjectsOfflineFirst } from './offline/catalogSync';
import { parseDefaultVariantsSegment } from './variants';

function normalizeGeometryType(raw: unknown): 'glb' | 'parametric' | undefined {
  if (typeof raw !== 'string') return undefined;
  const norm = raw.trim().toLowerCase();
  if (norm === 'parametric') return 'parametric';
  if (norm === 'glb') return 'glb';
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
    const behaviour = (
      obj.movingBehaviour ??
      obj['moving-behaviour'] ??
      obj['moving-behavior']
    ) as string | undefined;
    const h = obj.height as number | undefined;
    const defVars = (obj.defaultVariants ?? obj['default-variants']) as Record<string, string | null> | undefined;

    if (geometryType || behaviour || h !== undefined || defVars) {
      const result: ObjectProperties = {};
      if (geometryType) {
        result.geometryType = geometryType;
      }
      if (behaviour) {
        result.movingBehaviour = behaviour.toLowerCase() as 'counter' | 'cupboard' | 'free';
      }
      if (h !== undefined) {
        result.height = h;
      }
      if (defVars) {
        result.defaultVariants = defVars;
      }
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
    } else if (key === 'moving-behavior' || key === 'moving-behaviour') {
      result.movingBehaviour = value.toLowerCase() as 'counter' | 'cupboard' | 'free';
    } else if (key === 'height') {
      const parsed = parseFloat(value);
      if (!isNaN(parsed)) result.height = parsed;
    } else if (key === 'default-variants' || key === 'defaultvariants') {
      result.defaultVariants = parseDefaultVariantsSegment(value);
    }
  }
  return Object.keys(result).length > 0 ? result : undefined;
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

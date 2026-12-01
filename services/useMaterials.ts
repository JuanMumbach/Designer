import { useCallback, useEffect, useState } from 'react';
import { useAuth } from './AuthContext';
import {
  addMaterialShortcut,
  cloneMaterial,
  fetchPublicMaterials,
  removeMaterialShortcut,
  MaterialCategory,
  MaterialMeta,
} from './api';
import { networkMonitor } from './offline';
import { getWorkspaceMaterialsOfflineFirst } from './offline/catalogSync';

export function useMaterials(
  workspaceId?: string,
  options?: { includePublic?: boolean }
) {
  const includePublic = options?.includePublic ?? false;
  const { backendUserId } = useAuth();
  const [materials, setMaterials] = useState<MaterialMeta[]>([]);
  const [categories, setCategories] = useState<MaterialCategory[]>([]);
  const [publicMaterials, setPublicMaterials] = useState<MaterialMeta[]>([]);
  const [publicMaterialsLoading, setPublicMaterialsLoading] = useState(false);
  const [publicError, setPublicError] = useState<Error | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);

  const load = useCallback(async () => {
    try {
      setIsLoading(true);
      setError(null);

      const { materials: materialsData, categories: categoriesData } =
        await getWorkspaceMaterialsOfflineFirst(workspaceId ?? null, backendUserId ?? '');

      const seen = new Set<string>();
      setMaterials(materialsData.filter((m) => {
        if (seen.has(m.id)) return false;
        seen.add(m.id);
        return true;
      }));
      setCategories(categoriesData);
    } catch (err) {
      setError(err as Error);
    } finally {
      setIsLoading(false);
    }
  }, [workspaceId, backendUserId]);

  const loadPublic = useCallback(async () => {
    if (!workspaceId || !networkMonitor.isOnline()) {
      setPublicMaterials([]);
      setPublicError(null);
      return;
    }
    try {
      setPublicMaterialsLoading(true);
      setPublicError(null);
      setPublicMaterials([]);
      const data = await fetchPublicMaterials(workspaceId);
      const seen = new Set<string>();
      setPublicMaterials(data.filter((m) => {
        if (seen.has(m.id)) return false;
        seen.add(m.id);
        return true;
      }));
    } catch (err) {
      setPublicError(err as Error);
    } finally {
      setPublicMaterialsLoading(false);
    }
  }, [workspaceId]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    if (includePublic && workspaceId && networkMonitor.isOnline()) {
      loadPublic();
    } else {
      setPublicMaterials([]);
    }
  }, [includePublic, workspaceId, loadPublic]);

  const clone = useCallback(
    async (body: { sourceId: string; versionId: number; creatorId: string }) => {
      if (!workspaceId) {
        throw new Error('Workspace ID is required to clone a material');
      }
      const cloned = await cloneMaterial(workspaceId, body);
      await load();
      await loadPublic();
      return cloned;
    },
    [workspaceId, load, loadPublic]
  );

  const addShortcut = useCallback(
    async (materialId: string) => {
      if (!workspaceId) {
        throw new Error('Workspace ID is required to add a material shortcut');
      }
      await addMaterialShortcut({ workspaceId, materialId });
      await load();
      await loadPublic();
    },
    [workspaceId, load, loadPublic]
  );

  const removeShortcut = useCallback(
    async (materialId: string) => {
      if (!workspaceId) {
        throw new Error('Workspace ID is required to remove a material shortcut');
      }
      await removeMaterialShortcut({ workspaceId, materialId });
      await load();
      await loadPublic();
    },
    [workspaceId, load, loadPublic]
  );

  return {
    materials,
    categories,
    publicMaterials,
    publicMaterialsLoading,
    publicError,
    isLoading,
    error,
    refresh: load,
    refreshPublic: loadPublic,
    cloneMaterial: clone,
    addShortcut,
    removeShortcut,
  };
}
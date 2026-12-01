import { useCallback, useEffect, useState } from 'react';
import {
  fetchAllObjectMaterialTypes,
  MaterialType,
  ObjectMaterialType,
} from './api';
import { networkMonitor } from './offline';
import { getMaterialTypesOfflineFirst } from './offline/catalogSync';

export interface MaterialTypeUsage {
  slotCount: number;
}

export function useMaterialTypes() {
  const [materialTypes, setMaterialTypes] = useState<MaterialType[]>([]);
  const [slots, setSlots] = useState<ObjectMaterialType[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);

  const usageByType = (typeId: string): MaterialTypeUsage => {
    return {
      slotCount: slots.filter((s) => s.materialTypeId === typeId).length,
    };
  };

  const load = useCallback(async () => {
    try {
      setIsLoading(true);
      setError(null);
      const [typesData, slotsData] = await Promise.all([
        getMaterialTypesOfflineFirst(),
        networkMonitor.isOnline() ? fetchAllObjectMaterialTypes().catch(() => []) : Promise.resolve([]),
      ]);
      setMaterialTypes(typesData);
      setSlots(slotsData);
    } catch (err) {
      setError(err as Error);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  return { materialTypes, slots, usageByType, isLoading, error, refresh: load };
}
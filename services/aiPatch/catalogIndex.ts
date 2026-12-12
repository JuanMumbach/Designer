import defaultDesignMaterials from '../../config/defaultDesignMaterials.json';
import type { CatalogSnapshot } from '../offline/types';
import type { ParametricModelDefinition, ParametricUnit, ParametricVariable } from '../parametricModel';
import { resolveGeometryType } from '../parametricModel';
import { parseObjectProperties } from '../useFurnitureModels';
import { parseVariantProperties } from '../variants';

export interface CatalogIndexDesignMaterialSlot {
  key: string;
  label: string;
  type: string;
}

export interface CatalogIndexModelSlot {
  slot: number;
  name?: string;
  materialTypeId?: string;
}

export interface CatalogIndexVariant {
  id: string;
  name: string;
  group: string;
  materialSlots?: CatalogIndexModelSlot[];
}

export interface CatalogIndexModelCutout {
  width?: number;
  depth?: number;
  offsetX?: number;
  offsetY?: number;
  offsetZ?: number;
}

export interface CatalogIndexModel {
  id: string;
  version: number;
  name: string;
  categoryId?: string;
  geometryType: 'glb' | 'parametric';
  dimensions: [number, number, number];
  movingBehaviour?: string;
  mountType?: string;
  cutout?: CatalogIndexModelCutout;
  materialSlots: CatalogIndexModelSlot[];
  variants?: CatalogIndexVariant[];
  parametricUnits?: ParametricUnit;
  parametricVariables?: ParametricVariable[];
}

export interface CatalogIndexMaterial {
  id: string;
  name: string;
  categoryId?: string;
  typeId?: string;
  pricePerSquareMeter?: number | null;
  boardWidthMm?: number;
  boardHeightMm?: number;
}

export interface CatalogIndexDocument {
  schemaVersion: 1;
  exportedAt: string;
  workspaceId: string | null;
  designMaterialSlots: CatalogIndexDesignMaterialSlot[];
  objectCategories: { id: string; name: string }[];
  materialCategories: { id: string; name: string }[];
  materialTypes: { id: string; name: string }[];
  materials: CatalogIndexMaterial[];
  models: CatalogIndexModel[];
  stats: {
    modelCount: number;
    materialCount: number;
    parametricModelsWithCachedDefs: number;
    parametricModelsSkippedDefs: number;
  };
}

function mapParametricVariable(v: ParametricVariable): ParametricVariable {
  return {
    key: v.key,
    label: v.label,
    defaultValue: v.defaultValue,
    ...(v.min !== undefined ? { min: v.min } : {}),
    ...(v.max !== undefined ? { max: v.max } : {}),
    ...(v.step !== undefined ? { step: v.step } : {}),
  };
}

function collectParametricDefSlots(
  def: ParametricModelDefinition,
  target: Map<number, CatalogIndexModelSlot>
): void {
  for (const s of def.slots ?? []) {
    const existing = target.get(s.slot);
    const name = s.name?.trim() || existing?.name;
    target.set(s.slot, {
      slot: s.slot,
      ...(name ? { name } : {}),
      ...(existing?.materialTypeId ? { materialTypeId: existing.materialTypeId } : {}),
    });
  }
  for (const board of def.boards ?? []) {
    if (typeof board.materialSlot === 'number' && Number.isFinite(board.materialSlot)) {
      if (!target.has(board.materialSlot)) {
        target.set(board.materialSlot, { slot: board.materialSlot });
      }
    }
  }
}

export function buildCatalogIndex(
  snapshot: CatalogSnapshot,
  options?: {
    workspaceId?: string | null;
    cachedParametricDefs?: ReadonlyMap<string, ParametricModelDefinition>;
    cachedVariantParametricDefs?: ReadonlyMap<string, ParametricModelDefinition>;
    nowIso?: string;
  }
): CatalogIndexDocument {
  const versionMap = new Map(
    snapshot.objectVersions.map((v) => [`${v.objectId}:${v.version}`, v])
  );
  const slotsByModelVersion = new Map<string, CatalogIndexModelSlot[]>();

  for (const row of snapshot.objectMaterialTypes) {
    const key = `${row.objectModelId}:${row.version}`;
    const list = slotsByModelVersion.get(key) ?? [];
    const displayName = typeof row.displayName === 'string' ? row.displayName.trim() : '';
    list.push({
      slot: row.slot,
      ...(displayName ? { name: displayName } : {}),
      materialTypeId: row.materialTypeId,
    });
    slotsByModelVersion.set(key, list);
  }

  let parametricModelsWithCachedDefs = 0;
  let parametricModelsSkippedDefs = 0;

  const models: CatalogIndexModel[] = [];

  for (const model of snapshot.objectModels) {
    const version =
      versionMap.get(`${model.id}:${model.lastVersion}`) ??
      snapshot.objectVersions
        .filter((v) => v.objectId === model.id)
        .sort((a, b) => b.version - a.version)[0];
    if (!version) continue;

    const parsedProps = parseObjectProperties(version.objectProperties);
    const geometryType = resolveGeometryType(parsedProps, version.fileURL);
    const key = `${model.id}:${version.version}`;
    const rawSlots = (slotsByModelVersion.get(key) ?? [])
      .slice()
      .sort((a, b) => a.slot - b.slot);

    let parametricVariables: ParametricVariable[] | undefined;
    let parametricUnits: ParametricUnit | undefined;
    const mergedSlots = new Map<number, CatalogIndexModelSlot>(
      rawSlots.map((s) => [s.slot, { ...s }])
    );

    if (geometryType === 'parametric') {
      const def = options?.cachedParametricDefs?.get(key);
      if (def) {
        parametricModelsWithCachedDefs += 1;
        parametricUnits = def.units;
        parametricVariables = (def.variables ?? []).map(mapParametricVariable);
        collectParametricDefSlots(def, mergedSlots);
      } else {
        parametricModelsSkippedDefs += 1;
      }
    }

    const variableKeys = new Set((parametricVariables ?? []).map((vr) => vr.key));

    const variants: CatalogIndexVariant[] = (version.variants ?? []).map((v) => {
      const variantEntry: CatalogIndexVariant = {
        id: v.id,
        name: v.name,
        group: parseVariantProperties(v.variantProperties).group,
      };
      const variantDef = options?.cachedVariantParametricDefs?.get(v.id);
      if (variantDef) {
        if (!parametricUnits && variantDef.units) {
          parametricUnits = variantDef.units;
        }
        for (const vr of variantDef.variables ?? []) {
          if (!variableKeys.has(vr.key)) {
            variableKeys.add(vr.key);
            if (!parametricVariables) parametricVariables = [];
            parametricVariables.push(mapParametricVariable(vr));
          }
        }
        const variantSlotsMap = new Map<number, CatalogIndexModelSlot>();
        collectParametricDefSlots(variantDef, variantSlotsMap);
        for (const [slotNum, slotInfo] of variantSlotsMap.entries()) {
          const existing = mergedSlots.get(slotNum);
          const mergedName = existing?.name || slotInfo.name;
          const mergedTypeId = existing?.materialTypeId || slotInfo.materialTypeId;
          mergedSlots.set(slotNum, {
            slot: slotNum,
            ...(mergedName ? { name: mergedName } : {}),
            ...(mergedTypeId ? { materialTypeId: mergedTypeId } : {}),
          });
          variantSlotsMap.set(slotNum, {
            slot: slotNum,
            ...(slotInfo.name || existing?.name ? { name: slotInfo.name || existing?.name } : {}),
            ...(mergedTypeId ? { materialTypeId: mergedTypeId } : {}),
          });
        }
        const sortedVariantSlots = [...variantSlotsMap.values()].sort((a, b) => a.slot - b.slot);
        if (sortedVariantSlots.length > 0) {
          variantEntry.materialSlots = sortedVariantSlots;
        }
      }
      return variantEntry;
    });

    models.push({
      id: model.id,
      version: version.version,
      name: model.name,
      ...(model.categoryId ? { categoryId: model.categoryId } : {}),
      geometryType,
      dimensions: [version.sizeX, version.sizeY, version.sizeZ],
      ...(parsedProps?.movingBehaviour ? { movingBehaviour: parsedProps.movingBehaviour } : {}),
      ...(parsedProps?.mountType ? { mountType: parsedProps.mountType } : {}),
      ...(parsedProps?.cutout ? { cutout: { ...parsedProps.cutout } } : {}),
      materialSlots: [...mergedSlots.values()].sort((a, b) => a.slot - b.slot),
      ...(variants.length > 0 ? { variants } : {}),
      ...(parametricUnits ? { parametricUnits } : {}),
      ...(parametricVariables && parametricVariables.length > 0 ? { parametricVariables } : {}),
    });
  }

  const materials: CatalogIndexMaterial[] = snapshot.materials.map((m) => ({
    id: m.id,
    name: m.name,
    ...(m.categoryId ? { categoryId: m.categoryId } : {}),
    ...(m.typeId ? { typeId: m.typeId } : {}),
    ...(m.pricePerSquareMeter !== undefined ? { pricePerSquareMeter: m.pricePerSquareMeter } : {}),
    ...(m.boardWidthMm !== undefined ? { boardWidthMm: m.boardWidthMm } : {}),
    ...(m.boardHeightMm !== undefined ? { boardHeightMm: m.boardHeightMm } : {}),
  }));

  const designMaterialSlots: CatalogIndexDesignMaterialSlot[] = (
    defaultDesignMaterials.designMaterialSlots ?? []
  ).map((slot) => ({
    key: slot.key,
    label: slot.label,
    type: slot.type,
  }));

  return {
    schemaVersion: 1,
    exportedAt: options?.nowIso ?? new Date().toISOString(),
    workspaceId: options?.workspaceId ?? null,
    designMaterialSlots,
    objectCategories: snapshot.objectCategories.map((c) => ({ id: c.id, name: c.categoryName })),
    materialCategories: snapshot.materialCategories.map((c) => ({ id: c.id, name: c.categoryName })),
    materialTypes: snapshot.materialTypes.map((t) => ({ id: t.id, name: t.name })),
    materials,
    models,
    stats: {
      modelCount: models.length,
      materialCount: materials.length,
      parametricModelsWithCachedDefs,
      parametricModelsSkippedDefs,
    },
  };
}

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Platform, Pressable, ScrollView, StyleProp, StyleSheet, Switch, Text, TextInput, useWindowDimensions, View, ViewStyle } from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import { DesignObject, GlobalMaterials, MaterialOverrides, resolveGlobalMaterials } from "../3dView/DesignObjects";
import { MaterialCategory, MaterialMeta, MaterialData, MaterialType, ObjectMaterialType } from "../../../services/api";
import { CountertopPartOverride, glbSlotPartKey, resolveCountertopSurfaceDecision } from "../../../services/countertopSurfaces";
import { MaterialSlotInfo } from "../../../services/materialSlots";
import { DesignMaterialSlot, designSlotByKey, isMaterialRef, normalizeTypeName } from "../../../services/designMaterialDefaults";
import MaterialPicker from "./MaterialPicker";
import { COLORS, GLASS, RADII } from "@/constants/theme";
import GlassSurface from "./GlassSurface";
import {
  compareVariantGroups,
  getActiveReplaceVariant,
  isHandleVariant,
  isHandleVariantGroup,
  isVariantParametric,
  parseVariantProperties,
  resolveActiveVariants,
} from "../../../services/variants";
import { assetStore } from "../../../services/offline";
import {
  evaluateParametricModel,
  ParametricModelDefinition,
  ParametricVariable,
  resolveGeometryType,
  resolveParametricValues,
} from "../../../services/parametricModel";
import { loadParametricModelFromUri } from "../../../services/parametricLoader";

const SIZE_STEP = 0.05;
const MIN_SIZE = 0.05;

function parseSize(value: string): number {
  return Number(String(value).trim().replace(",", "."));
}

function formatSize(value: number): string {
  if (!Number.isFinite(value)) return "0";
  for (let decimals = 2; decimals <= 6; decimals += 1) {
    const text = value.toFixed(decimals);
    if (parseSize(text) === value) return text;
  }
  return String(value);
}

export default function EditFurnitureInstanceMenu({
  object,
  onEditComplete,
  onDimensionPreview,
  onParametricPreview,
  onDelete,
  onDuplicate,
  onClose,
  materials,
  materialCategories,
  materialTypes,
  globalMaterials,
  designSlots,
  slotTypesByModel,
  typeToDesignSlot,
  defaultHandleType,
  containerStyle,
}: {
  object: DesignObject;
  onEditComplete: (id: string, updates: { name: string; position: [number, number, number]; materialOverrides?: MaterialOverrides; dimensions?: [number, number, number]; backsplash?: import("../3dView/DesignObjects").CounterBacksplashConfig; selectedVariants?: Record<string, string | null>; parametricValues?: Record<string, number>; countertopPartsOverride?: CountertopPartOverride }) => void;
  onDimensionPreview?: (id: string, dimensions: [number, number, number]) => void;
  onParametricPreview?: (id: string, parametricValues: Record<string, number> | undefined, dimensions: [number, number, number]) => void;
  onDelete?: (id: string) => void;
  onDuplicate?: (object: DesignObject) => void;
  onClose?: () => void;
  materials: MaterialMeta[];
  materialCategories: MaterialCategory[];
  materialTypes?: MaterialType[];
  globalMaterials: GlobalMaterials;
  designSlots: DesignMaterialSlot[];
  slotTypesByModel: Record<string, ObjectMaterialType[]>;
  typeToDesignSlot: Record<string, string>;
  defaultHandleType?: string | null;
  containerStyle?: StyleProp<ViewStyle>;
}) {
  const { width: windowWidth } = useWindowDimensions();
  const [footerWidth, setFooterWidth] = useState(0);
  const isCompactFooter = footerWidth > 0 ? footerWidth < 500 : windowWidth < 540;
  const [name, onChangeName] = useState(object.name);
  const [positionX, setPositionX] = useState(object.position?.[0]?.toFixed(2) ?? "0.00");
  const [positionY, setPositionY] = useState(object.position?.[1]?.toFixed(2) ?? "0.00");
  const [positionZ, setPositionZ] = useState(object.position?.[2]?.toFixed(2) ?? "0.00");
  const [activeTab, setActiveTab] = useState<'transform' | 'materials' | 'variants'>('transform');
  const [dirtyVariants, setDirtyVariants] = useState<Record<string, string | null>>(object.selectedVariants || {});

  const variantGroups = useMemo(() => {
    const map = new Map<string, { group: string; label: string; allowNone: boolean; isHandleGroup: boolean; variants: import("../../../services/variants").ObjectVariant[] }>();
    for (const v of object.variants ?? []) {
      const parsed = parseVariantProperties(v.variantProperties);
      const groupKey = parsed.group;
      let entry = map.get(groupKey);
      if (!entry) {
        entry = {
          group: groupKey,
          label: parsed.label || groupKey.charAt(0).toUpperCase() + groupKey.slice(1),
          allowNone: parsed.allowNone ?? true,
          isHandleGroup: isHandleVariantGroup(groupKey),
          variants: [],
        };
        map.set(groupKey, entry);
      }
      if (isHandleVariant(v)) {
        entry.isHandleGroup = true;
      }
      entry.variants.push(v);
    }
    return Array.from(map.values()).sort((a, b) => compareVariantGroups(a.group, b.group));
  }, [object.variants]);
  const [dirtyOverrides, setDirtyOverrides] = useState<Record<number, string>>(object.materialOverrides || {});
  const [dirtyCountertopOverride, setDirtyCountertopOverride] = useState<CountertopPartOverride>(() => ({
    countertopParts: object.countertopPartsOverride?.countertopParts
      ? [...object.countertopPartsOverride.countertopParts]
      : [],
    excludedCountertopParts: object.countertopPartsOverride?.excludedCountertopParts
      ? [...object.countertopPartsOverride.excludedCountertopParts]
      : [],
  }));
  const [editingSlot, setEditingSlot] = useState<number | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [sizeWidth, setSizeWidth] = useState(formatSize(object.dimensions[0]));
  const [sizeHeight, setSizeHeight] = useState(formatSize(object.dimensions[1]));
  const [sizeDepth, setSizeDepth] = useState(formatSize(object.dimensions[2]));
  const isCounter = object.objectProperties?.movingBehaviour === 'counter';
  const [backsplashEnabled, setBacksplashEnabled] = useState(object.backsplash?.enabled ?? true);
  const [backsplashBottom, setBacksplashBottom] = useState(String(object.backsplash?.bottom ?? 0.90));
  const [backsplashHeight, setBacksplashHeight] = useState(String(object.backsplash?.height ?? 0.60));
  const activeVariants = useMemo(
    () =>
      resolveActiveVariants(
        object.variants ?? [],
        object.objectProperties?.defaultVariants,
        dirtyVariants,
        defaultHandleType
      ),
    [object.variants, object.objectProperties?.defaultVariants, dirtyVariants, defaultHandleType]
  );
  const activeReplaceVariant = useMemo(
    () => getActiveReplaceVariant(activeVariants),
    [activeVariants]
  );
  const primaryModelUrl = activeReplaceVariant?.fileURL || object.modelUrl;
  const isPrimaryParametric = useMemo(
    () =>
      resolveGeometryType(
        activeReplaceVariant ? activeReplaceVariant.variantProperties : object.objectProperties,
        primaryModelUrl
      ) === 'parametric',
    [activeReplaceVariant, primaryModelUrl, object.objectProperties]
  );
  const parametricAdditiveVariants = useMemo(
    () => activeVariants.filter((v) => v.mode === 'additive' && isVariantParametric(v) && Boolean(v.fileURL)),
    [activeVariants]
  );
  const hasAnyParametric = isPrimaryParametric || parametricAdditiveVariants.length > 0;

  const [primaryParametricDef, setPrimaryParametricDef] = useState<ParametricModelDefinition | null>(null);
  const [additiveParametricDefs, setAdditiveParametricDefs] = useState<Record<string, ParametricModelDefinition>>({});
  const [parametricLoading, setParametricLoading] = useState(false);
  const [parametricError, setParametricError] = useState<string | null>(null);
  const [dirtyParametricDrafts, setDirtyParametricDrafts] = useState<Record<string, string>>({});
  const originalParametricValuesRef = useRef<Record<string, number> | undefined>(
    object.parametricValues ? { ...object.parametricValues } : undefined
  );
  const previewedParametricRef = useRef(false);
  const onParametricPreviewRef = useRef(onParametricPreview);
  onParametricPreviewRef.current = onParametricPreview;

  const originalDimensionsRef = useRef<[number, number, number]>([...object.dimensions]);
  const previewedDimensionsRef = useRef(false);
  const trackedObjectIdRef = useRef(object.id);
  const onDimensionPreviewRef = useRef(onDimensionPreview);
  onDimensionPreviewRef.current = onDimensionPreview;

  useEffect(() => {
    if (!isPrimaryParametric || !primaryModelUrl) {
      setPrimaryParametricDef(null);
      if (parametricAdditiveVariants.length === 0) {
        setParametricLoading(false);
        setParametricError(null);
      }
      return;
    }
    let active = true;
    setParametricLoading(true);
    setParametricError(null);
    assetStore
      .resolveAssetUri(primaryModelUrl)
      .then((localUri) => loadParametricModelFromUri(localUri))
      .then((def) => {
        if (!active) return;
        setPrimaryParametricDef(def);
      })
      .catch((err) => {
        if (!active) return;
        setPrimaryParametricDef(null);
        setParametricError(
          err instanceof Error ? err.message : 'No se pudo cargar el modelo paramétrico.'
        );
      })
      .finally(() => {
        if (active) setParametricLoading(false);
      });
    return () => {
      active = false;
    };
  }, [isPrimaryParametric, primaryModelUrl, object.id, parametricAdditiveVariants.length]);

  useEffect(() => {
    if (parametricAdditiveVariants.length === 0) {
      setAdditiveParametricDefs({});
      return;
    }
    let active = true;
    setParametricLoading(true);
    Promise.all(
      parametricAdditiveVariants.map(async (v) => {
        const localUri = await assetStore.resolveAssetUri(v.fileURL);
        const def = await loadParametricModelFromUri(localUri);
        return [v.id, def] as const;
      })
    )
      .then((entries) => {
        if (!active) return;
        setAdditiveParametricDefs(Object.fromEntries(entries));
      })
      .catch((err) => {
        if (!active) return;
        setParametricError(
          err instanceof Error ? err.message : 'No se pudo cargar una variante paramétrica.'
        );
      })
      .finally(() => {
        if (active) setParametricLoading(false);
      });
    return () => {
      active = false;
    };
  }, [parametricAdditiveVariants, object.id]);

  const mergedParametricMeta = useMemo(() => {
    const variables: ParametricVariable[] = [];
    const seenKeys = new Set<string>();
    const defs: ParametricModelDefinition[] = [];
    if (isPrimaryParametric && primaryParametricDef) {
      defs.push(primaryParametricDef);
    }
    for (const v of parametricAdditiveVariants) {
      const def = additiveParametricDefs[v.id];
      if (def) defs.push(def);
    }
    for (const def of defs) {
      for (const variable of def.variables) {
        if (seenKeys.has(variable.key)) continue;
        seenKeys.add(variable.key);
        variables.push(variable);
      }
    }
    const units = defs[0]?.units ?? 'mm';
    return { variables, units, defs };
  }, [isPrimaryParametric, primaryParametricDef, parametricAdditiveVariants, additiveParametricDefs]);

  useEffect(() => {
    if (mergedParametricMeta.defs.length === 0) return;
    const resolved: Record<string, number> = {};
    for (const def of mergedParametricMeta.defs) {
      Object.assign(resolved, resolveParametricValues(def, originalParametricValuesRef.current));
    }
    setDirtyParametricDrafts((prev) => {
      const next = { ...prev };
      let changed = false;
      for (const v of mergedParametricMeta.variables) {
        if (next[v.key] === undefined) {
          next[v.key] = formatSize(resolved[v.key] ?? v.defaultValue);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [mergedParametricMeta]);

  const revertDimensionPreview = useCallback(() => {
    if (previewedParametricRef.current) {
      previewedParametricRef.current = false;
      onParametricPreviewRef.current?.(
        trackedObjectIdRef.current,
        originalParametricValuesRef.current ? { ...originalParametricValuesRef.current } : undefined,
        [...originalDimensionsRef.current]
      );
    }
    if (!previewedDimensionsRef.current) return;
    const preview = onDimensionPreviewRef.current;
    previewedDimensionsRef.current = false;
    if (!preview) return;
    preview(trackedObjectIdRef.current, [...originalDimensionsRef.current]);
  }, []);

  useEffect(() => () => {
    revertDimensionPreview();
  }, [revertDimensionPreview]);

  useEffect(() => {
    if (trackedObjectIdRef.current === object.id) return;
    revertDimensionPreview();
    trackedObjectIdRef.current = object.id;
    originalDimensionsRef.current = [...object.dimensions];
    originalParametricValuesRef.current = object.parametricValues ? { ...object.parametricValues } : undefined;
    setSizeWidth(formatSize(object.dimensions[0]));
    setSizeHeight(formatSize(object.dimensions[1]));
    setSizeDepth(formatSize(object.dimensions[2]));
  }, [object.id, object.dimensions, object.parametricValues, revertDimensionPreview]);

  const sizeWidthValue = parseSize(sizeWidth);
  const sizeHeightValue = parseSize(sizeHeight);
  const sizeDepthValue = parseSize(sizeDepth);
  const sizeValues: [number, number, number] = [sizeWidthValue, sizeHeightValue, sizeDepthValue];
  const isSizeValid = sizeValues.every(value => Number.isFinite(value) && value > 0);

  const parametricAnalysis = useMemo(() => {
    if (!hasAnyParametric || mergedParametricMeta.defs.length === 0) return null;
    const values: Record<string, number> = {};
    const errors: Record<string, string> = {};
    for (const v of mergedParametricMeta.variables) {
      const raw = dirtyParametricDrafts[v.key] ?? String(v.defaultValue);
      const parsed = parseSize(raw);
      if (!Number.isFinite(parsed)) {
        errors[v.key] = 'Ingresá un número válido.';
        continue;
      }
      if (v.min !== undefined && parsed < v.min) {
        errors[v.key] = `Mínimo ${v.min} ${mergedParametricMeta.units}`;
        continue;
      }
      if (v.max !== undefined && parsed > v.max) {
        errors[v.key] = `Máximo ${v.max} ${mergedParametricMeta.units}`;
        continue;
      }
      values[v.key] = parsed;
    }
    const valid = Object.keys(errors).length === 0;
    const evaluated =
      valid && isPrimaryParametric && primaryParametricDef
        ? evaluateParametricModel(primaryParametricDef, values)
        : null;
    return { valid, values, errors, evaluated };
  }, [hasAnyParametric, mergedParametricMeta, dirtyParametricDrafts, isPrimaryParametric, primaryParametricDef]);

  const isParametricSaveReady =
    !hasAnyParametric ||
    (mergedParametricMeta.defs.length > 0 &&
      (!isPrimaryParametric || !!primaryParametricDef) &&
      !!parametricAnalysis?.valid &&
      !parametricLoading);

  useEffect(() => {
    if (!hasAnyParametric || !parametricAnalysis?.valid) return;
    if (isPrimaryParametric && !parametricAnalysis.evaluated) return;
    const preview = onParametricPreviewRef.current;
    if (!preview) return;
    const nextDims: [number, number, number] =
      isPrimaryParametric && parametricAnalysis.evaluated
        ? parametricAnalysis.evaluated.dimensionsMeters
        : isSizeValid
          ? [sizeWidthValue, sizeHeightValue, sizeDepthValue]
          : [...object.dimensions];
    const nextVals = parametricAnalysis.values;
    const currentVals = object.parametricValues ?? {};
    const valsEqual =
      Object.keys(nextVals).length === Object.keys(currentVals).length &&
      Object.keys(nextVals).every((k) => nextVals[k] === currentVals[k]);
    const dimsEqual =
      nextDims[0] === object.dimensions[0] &&
      nextDims[1] === object.dimensions[1] &&
      nextDims[2] === object.dimensions[2];
    if (valsEqual && dimsEqual) return;
    previewedParametricRef.current = true;
    preview(object.id, nextVals, nextDims);
  }, [
    hasAnyParametric,
    isPrimaryParametric,
    isSizeValid,
    sizeWidthValue,
    sizeHeightValue,
    sizeDepthValue,
    parametricAnalysis,
    object.id,
    object.parametricValues,
    object.dimensions,
  ]);

  useEffect(() => {
    if (isPrimaryParametric) return;
    const preview = onDimensionPreviewRef.current;
    if (!preview || !isSizeValid) return;
    if (
      sizeWidthValue === object.dimensions[0] &&
      sizeHeightValue === object.dimensions[1] &&
      sizeDepthValue === object.dimensions[2]
    ) return;
    previewedDimensionsRef.current = true;
    preview(object.id, [sizeWidthValue, sizeHeightValue, sizeDepthValue]);
  }, [
    isPrimaryParametric,
    isSizeValid,
    object.id,
    object.dimensions,
    sizeWidthValue,
    sizeHeightValue,
    sizeDepthValue,
  ]);


  const sizeFields: {
    key: string;
    label: string;
    value: string;
    setValue: React.Dispatch<React.SetStateAction<string>>;
  }[] = [
    { key: "width", label: "W", value: sizeWidth, setValue: setSizeWidth },
    { key: "height", label: "H", value: sizeHeight, setValue: setSizeHeight },
    { key: "depth", label: "D", value: sizeDepth, setValue: setSizeDepth },
  ];

  const stepParametricVar = (variable: ParametricVariable, delta: number) => {
    const step = variable.step && variable.step > 0 ? variable.step : 1;
    const raw = dirtyParametricDrafts[variable.key] ?? String(variable.defaultValue);
    const current = Number.isFinite(parseSize(raw)) ? parseSize(raw) : variable.defaultValue;
    let next = Math.round((current + delta * step) * 1000) / 1000;
    if (variable.min !== undefined) next = Math.max(variable.min, next);
    if (variable.max !== undefined) next = Math.min(variable.max, next);
    setDirtyParametricDrafts((prev) => ({ ...prev, [variable.key]: formatSize(next) }));
  };

  const resetParametricVars = () => {
    if (mergedParametricMeta.variables.length === 0) return;
    const defaults: Record<string, string> = {};
    for (const v of mergedParametricMeta.variables) {
      defaults[v.key] = formatSize(v.defaultValue);
    }
    setDirtyParametricDrafts(defaults);
  };

  const slotTypeRows: ObjectMaterialType[] = slotTypesByModel[`${object.modelId}:${object.version}`] ?? [];

  const slotList: MaterialSlotInfo[] = (() => {
    if (slotTypeRows.length > 0) {
      return slotTypeRows.map(t => ({
        slot: t.slot,
        displayName: t.displayName || `Slot ${t.slot}`,
      }));
    }
    return object.slots ?? [];
  })();

  const stepCoord = (setter: React.Dispatch<React.SetStateAction<string>>, delta: number) => {
    setter(prev => {
      const val = parseFloat(prev) || 0;
      return (Math.round((val + delta) * 100) / 100).toFixed(2);
    });
  };

  const stepSize = (setter: React.Dispatch<React.SetStateAction<string>>, delta: number) => {
    setter(prev => {
      const val = parseSize(prev) || 0;
      return formatSize(Math.max(MIN_SIZE, Math.round((val + delta) * 100) / 100));
    });
  };

  const canSave = (isPrimaryParametric ? true : isSizeValid) && isParametricSaveReady;

  const handleSave = () => {
    if (!canSave) return;
    previewedDimensionsRef.current = false;
    previewedParametricRef.current = false;
    const nextDimensions =
      isPrimaryParametric && parametricAnalysis?.evaluated
        ? parametricAnalysis.evaluated.dimensionsMeters
        : [sizeWidthValue, sizeHeightValue, sizeDepthValue] as [number, number, number];
    onEditComplete(object.id, {
      name: name,
      position: [
        parseFloat(positionX) || 0,
        parseFloat(positionY) || 0,
        parseFloat(positionZ) || 0,
      ],
      materialOverrides: dirtyOverrides,
      dimensions: nextDimensions,
      ...(hasAnyParametric && parametricAnalysis?.valid
        ? { parametricValues: parametricAnalysis.values }
        : {}),
      selectedVariants: dirtyVariants,
      countertopPartsOverride:
        (dirtyCountertopOverride.countertopParts?.length ?? 0) > 0 ||
        (dirtyCountertopOverride.excludedCountertopParts?.length ?? 0) > 0
          ? dirtyCountertopOverride
          : undefined,
      backsplash: isCounter
        ? {
            enabled: backsplashEnabled,
            bottom: Number(backsplashBottom.replace(',', '.')) || 0.90,
            height: Number(backsplashHeight.replace(',', '.')) || 0.60,
            materialId: object.backsplash?.materialId,
            tileScale: object.backsplash?.tileScale,
          }
        : undefined,
    });
  };

  const handleClose = () => {
    revertDimensionPreview();
    if (onClose) onClose();
  };

  const handleDuplicate = () => {
    revertDimensionPreview();
    if (onDuplicate) onDuplicate(object);
  };

  const handleDelete = () => {
    if (Platform.OS === "web") {
      if (window.confirm("Are you sure you want to delete this object?")) {
        if (onDelete) onDelete(object.id);
      }
    } else {
      Alert.alert("Delete Object", "Are you sure you want to delete this object?", [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete",
          style: "destructive",
          onPress: () => {
            if (onDelete) onDelete(object.id);
          },
        },
      ]);
    }
  };

  const handleMaterialSelect = useCallback(async (_materialMeta: MaterialMeta, _materialData: MaterialData) => {
    const slot = editingSlot;
    if (slot === null || slot === undefined) return;
    setDirtyOverrides(prev => ({ ...prev, [slot]: _materialMeta.id }));
    setPickerOpen(false);
    setEditingSlot(null);
  }, [editingSlot]);

  const handleForceDesignSlot = (slot: number, designKey: string) => {
    setDirtyOverrides(prev => ({ ...prev, [slot]: `ref:${designKey}` }));
    setEditingSlot(null);
  };

  const handleResetSlot = (slot: number) => {
    setDirtyOverrides(prev => {
      const next = { ...prev };
      delete next[slot];
      return next;
    });
  };

  const getMaterialName = (materialId: string): string => {
    return materials.find(m => m.id === materialId)?.name ?? "Unknown";
  };

  const resolvedGlobals = useMemo(() => resolveGlobalMaterials(globalMaterials), [globalMaterials]);

  const getInheritedMaterialId = (slot: number, slotInfo: MaterialSlotInfo): { materialId: string; designKey?: string } | undefined => {
    const slotType = slotTypeRows.find(t => t.slot === slot);
    const typeName = slotType?.materialTypeName || slotType?.materialTypeId || "";
    const designKey = typeName ? typeToDesignSlot[normalizeTypeName(typeName)] : undefined;
    if (designKey) {
      const gid = resolvedGlobals[designKey];
      if (gid && !gid.startsWith("ref:")) return { materialId: gid, designKey };
    }
    const explicit = resolvedGlobals[slotInfo.displayName];
    if (explicit && !explicit.startsWith("ref:")) return { materialId: explicit };
    const sanitized = resolvedGlobals[slotInfo.displayName];
    return sanitized && !sanitized.startsWith("ref:") ? { materialId: sanitized } : undefined;
  };

  const describeSlot = (slotInfo: MaterialSlotInfo): string => {
    const override = dirtyOverrides[slotInfo.slot];
    if (override === undefined) {
      const inherited = getInheritedMaterialId(slotInfo.slot, slotInfo);
      if (inherited) {
        const designLabel = inherited.designKey ? designSlotByKey(designSlots, inherited.designKey)?.label : undefined;
        return designLabel
          ? `Inherited: ${designLabel} (${getMaterialName(inherited.materialId)})`
          : `Inherited: ${getMaterialName(inherited.materialId)}`;
      }
      return "Default";
    }
    if (isMaterialRef(override)) {
      const designKey = override.substring(4);
      const designLabel = designSlotByKey(designSlots, designKey)?.label ?? designKey;
      const targetId = resolvedGlobals[designKey];
      return targetId && !targetId.startsWith("ref:")
        ? `Forced: ${designLabel} (${getMaterialName(targetId)})`
        : `Forced: ${designLabel}`;
    }
    return `Custom: ${getMaterialName(override)}`;
  };

  if (pickerOpen && editingSlot !== null) {
    return (
      <MaterialPicker
        materials={materials}
        categories={materialCategories}
        onSelect={handleMaterialSelect}
        onClose={() => setPickerOpen(false)}
        containerStyle={containerStyle}
      />
    );
  }

  if (editingSlot !== null) {
    return (
      <GlassSurface style={[styles.container, containerStyle]}>
        <View style={styles.chooseHeader}>
          <Pressable style={styles.backButton} onPress={() => setEditingSlot(null)}>
            <Ionicons name="arrow-back" size={16} color={COLORS.primary} />
            <Text style={styles.backLabel}>Back</Text>
          </Pressable>
          <Text style={styles.headerTitle} numberOfLines={1}>
            Assign {slotList.find(s => s.slot === editingSlot)?.displayName || `Slot ${editingSlot}`}
          </Text>
        </View>
        <ScrollView
          style={styles.scroll}
          contentContainerStyle={styles.scrollContent}
          keyboardShouldPersistTaps="handled"
        >
          <Text style={styles.sectionTitle}>Design materials</Text>
          {designSlots.map(slot => {
            const isActive = dirtyOverrides[editingSlot] === `ref:${slot.key}`;
            const targetId = resolvedGlobals[slot.key];
            const summary = targetId && !targetId.startsWith("ref:") ? getMaterialName(targetId) : "Not set";
            return (
              <Pressable
                key={slot.key}
                style={[styles.designSlotItem, isActive && styles.designSlotItemActive]}
                onPress={() => handleForceDesignSlot(editingSlot, slot.key)}
              >
                <Text style={styles.designSlotLabel}>{slot.label}</Text>
                <Text style={styles.designSlotSummary}>{summary}</Text>
              </Pressable>
            );
          })}
          <Text style={styles.sectionTitle}>Custom</Text>
          <Pressable style={styles.browseButton} onPress={() => setPickerOpen(true)}>
            <Ionicons name="search" size={16} color={COLORS.primary} style={styles.browseIcon} />
            <Text style={styles.browseLabel}>Browse catalog…</Text>
          </Pressable>
        </ScrollView>
      </GlassSurface>
    );
  }

  return (
    <GlassSurface style={[styles.container, containerStyle]}>
      <View style={styles.menuHeader}>
        <View style={styles.menuHeaderInfo}>
          <Text style={styles.menuTitle}>Edit Module</Text>
          <Text style={styles.menuSubtitle} numberOfLines={1}>{object.name}</Text>
        </View>
        {onClose && (
          <Pressable style={styles.closeBtn} onPress={handleClose}>
            <Ionicons name="close" size={18} color={GLASS.textMuted} />
          </Pressable>
        )}
      </View>

      {/* Tabs */}
      <View style={styles.tabRow}>
        <Pressable
          style={[styles.tabBtn, activeTab === 'transform' && styles.tabBtnActive]}
          onPress={() => setActiveTab('transform')}
        >
          <Text style={[styles.tabBtnText, activeTab === 'transform' && styles.tabBtnTextActive]}>
            General y Medidas
          </Text>
        </Pressable>
        <Pressable
          style={[styles.tabBtn, activeTab === 'materials' && styles.tabBtnActive]}
          onPress={() => setActiveTab('materials')}
        >
          <Text style={[styles.tabBtnText, activeTab === 'materials' && styles.tabBtnTextActive]}>
            Materiales
          </Text>
        </Pressable>
        {variantGroups.length > 0 && (
          <Pressable
            style={[styles.tabBtn, activeTab === 'variants' && styles.tabBtnActive]}
            onPress={() => setActiveTab('variants')}
          >
            <Text style={[styles.tabBtnText, activeTab === 'variants' && styles.tabBtnTextActive]}>
              Variantes
            </Text>
          </Pressable>
        )}
      </View>

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
      >
        {activeTab === 'transform' ? (
          <>
            <Text style={styles.label}>Name</Text>
            <TextInput
              style={styles.input}
              onChangeText={onChangeName}
              value={name}
              placeholder={object.name}
              placeholderTextColor={GLASS.textFaint}
            />

            <Text style={styles.sectionTitle}>Coordinates (m)</Text>
            <View style={styles.coordsRow}>
              {/* Coordinate X */}
              <View style={styles.coordCol}>
                <View style={styles.coordHeader}>
                  <View style={[styles.axisBadge, styles.axisBadgeX]}>
                    <Text style={styles.axisBadgeText}>X</Text>
                  </View>
                  <View style={styles.stepperWrap}>
                    <Pressable
                      style={({ pressed }) => [styles.stepperBtn, pressed && styles.stepperBtnPressed]}
                      onPress={() => stepCoord(setPositionX, -0.05)}
                      hitSlop={4}
                    >
                      <Text style={styles.stepperText}>−</Text>
                    </Pressable>
                    <Pressable
                      style={({ pressed }) => [styles.stepperBtn, pressed && styles.stepperBtnPressed]}
                      onPress={() => stepCoord(setPositionX, 0.05)}
                      hitSlop={4}
                    >
                      <Text style={styles.stepperText}>+</Text>
                    </Pressable>
                  </View>
                </View>
                <TextInput
                  style={styles.coordInput}
                  onChangeText={setPositionX}
                  value={positionX}
                  keyboardType="numeric"
                />
              </View>

              {/* Coordinate Y */}
              <View style={styles.coordCol}>
                <View style={styles.coordHeader}>
                  <View style={[styles.axisBadge, styles.axisBadgeY]}>
                    <Text style={styles.axisBadgeText}>Y</Text>
                  </View>
                  <View style={styles.stepperWrap}>
                    <Pressable
                      style={({ pressed }) => [styles.stepperBtn, pressed && styles.stepperBtnPressed]}
                      onPress={() => stepCoord(setPositionY, -0.05)}
                      hitSlop={4}
                    >
                      <Text style={styles.stepperText}>−</Text>
                    </Pressable>
                    <Pressable
                      style={({ pressed }) => [styles.stepperBtn, pressed && styles.stepperBtnPressed]}
                      onPress={() => stepCoord(setPositionY, 0.05)}
                      hitSlop={4}
                    >
                      <Text style={styles.stepperText}>+</Text>
                    </Pressable>
                  </View>
                </View>
                <TextInput
                  style={styles.coordInput}
                  onChangeText={setPositionY}
                  value={positionY}
                  keyboardType="numeric"
                />
              </View>

              {/* Coordinate Z */}
              <View style={styles.coordCol}>
                <View style={styles.coordHeader}>
                  <View style={[styles.axisBadge, styles.axisBadgeZ]}>
                    <Text style={styles.axisBadgeText}>Z</Text>
                  </View>
                  <View style={styles.stepperWrap}>
                    <Pressable
                      style={({ pressed }) => [styles.stepperBtn, pressed && styles.stepperBtnPressed]}
                      onPress={() => stepCoord(setPositionZ, -0.05)}
                      hitSlop={4}
                    >
                      <Text style={styles.stepperText}>−</Text>
                    </Pressable>
                    <Pressable
                      style={({ pressed }) => [styles.stepperBtn, pressed && styles.stepperBtnPressed]}
                      onPress={() => stepCoord(setPositionZ, 0.05)}
                      hitSlop={4}
                    >
                      <Text style={styles.stepperText}>+</Text>
                    </Pressable>
                  </View>
                </View>
                <TextInput
                  style={styles.coordInput}
                  onChangeText={setPositionZ}
                  value={positionZ}
                  keyboardType="numeric"
                />
              </View>
            </View>

            {!isPrimaryParametric && (
              <>
                <Text style={styles.sectionTitle}>Size (m)</Text>
                <View style={styles.coordsRow}>
                  {sizeFields.map(field => (
                    <View key={field.key} style={styles.coordCol}>
                      <View style={styles.coordHeader}>
                        <View style={[styles.axisBadge, styles.sizeBadge]}>
                          <Text style={styles.axisBadgeText}>{field.label}</Text>
                        </View>
                        <View style={styles.stepperWrap}>
                          <Pressable
                            style={({ pressed }) => [styles.stepperBtn, pressed && styles.stepperBtnPressed]}
                            onPress={() => stepSize(field.setValue, -SIZE_STEP)}
                            accessibilityLabel={`Decrease module ${field.key}`}
                            hitSlop={4}
                          >
                            <Text style={styles.stepperText}>−</Text>
                          </Pressable>
                          <Pressable
                            style={({ pressed }) => [styles.stepperBtn, pressed && styles.stepperBtnPressed]}
                            onPress={() => stepSize(field.setValue, SIZE_STEP)}
                            accessibilityLabel={`Increase module ${field.key}`}
                            hitSlop={4}
                          >
                            <Text style={styles.stepperText}>+</Text>
                          </Pressable>
                        </View>
                      </View>
                      <TextInput
                        style={styles.coordInput}
                        onChangeText={field.setValue}
                        value={field.value}
                        accessibilityLabel={`Module ${field.key} in meters`}
                        keyboardType="numeric"
                      />
                    </View>
                  ))}
                </View>
                {!isSizeValid && (
                  <Text style={styles.sizeError}>Enter a width, height and depth greater than zero.</Text>
                )}
              </>
            )}
            {hasAnyParametric && (
              <View style={styles.parametricSection}>
                <View style={styles.parametricHeaderRow}>
                  <Text style={styles.sectionTitle}>
                    Parámetros ({mergedParametricMeta.units})
                  </Text>
                  {mergedParametricMeta.variables.length > 0 && (
                    <Pressable style={styles.parametricResetBtn} onPress={resetParametricVars}>
                      <Text style={styles.parametricResetText}>Restablecer</Text>
                    </Pressable>
                  )}
                </View>
                {parametricLoading && (
                  <Text style={styles.discoveringText}>Cargando parámetros...</Text>
                )}
                {parametricError && (
                  <Text style={styles.sizeError}>{parametricError}</Text>
                )}
                {mergedParametricMeta.variables.map((v) => {
                  const err = parametricAnalysis?.errors[v.key];
                  return (
                    <View key={v.key} style={styles.parametricVarCard}>
                      <View style={styles.parametricVarTop}>
                        <View style={styles.parametricVarLabels}>
                          <Text style={styles.parametricVarTitle}>{v.label || v.key}</Text>
                          <Text style={styles.parametricVarBounds}>
                            {v.min ?? '−∞'} .. {v.max ?? '+∞'} {mergedParametricMeta.units}
                          </Text>
                        </View>
                        <View style={styles.stepperWrap}>
                          <Pressable
                            style={({ pressed }) => [styles.stepperBtn, pressed && styles.stepperBtnPressed]}
                            onPress={() => stepParametricVar(v, -1)}
                          >
                            <Text style={styles.stepperText}>−</Text>
                          </Pressable>
                          <TextInput
                            style={[styles.parametricVarInput, err && styles.parametricVarInputError]}
                            value={dirtyParametricDrafts[v.key] ?? String(v.defaultValue)}
                            onChangeText={(txt) =>
                              setDirtyParametricDrafts((prev) => ({ ...prev, [v.key]: txt }))
                            }
                            keyboardType="decimal-pad"
                          />
                          <Pressable
                            style={({ pressed }) => [styles.stepperBtn, pressed && styles.stepperBtnPressed]}
                            onPress={() => stepParametricVar(v, 1)}
                          >
                            <Text style={styles.stepperText}>+</Text>
                          </Pressable>
                        </View>
                      </View>
                      {err && <Text style={styles.sizeError}>{err}</Text>}
                    </View>
                  );
                })}
                {parametricAnalysis?.evaluated && (
                  <Text style={styles.parametricCalculatedDims}>
                    Medidas: {parametricAnalysis.evaluated.dimensionsMeters[0].toFixed(2)} × {parametricAnalysis.evaluated.dimensionsMeters[1].toFixed(2)} × {parametricAnalysis.evaluated.dimensionsMeters[2].toFixed(2)} m
                  </Text>
                )}
              </View>
            )}
            {isCounter && (
              <View style={styles.backsplashCard}>
                <View style={styles.backsplashHeader}>
                  <View style={styles.backsplashInfo}>
                    <Text style={styles.backsplashTitle}>Azulejos sobre mesada</Text>
                    <Text style={styles.backsplashSubtitle}>Genera azulejos en la pared trasera de 0.90 m a 1.50 m</Text>
                  </View>
                  <Switch
                    value={backsplashEnabled}
                    onValueChange={setBacksplashEnabled}
                  />
                </View>
                {backsplashEnabled && (
                  <View style={styles.backsplashInputsRow}>
                    <View style={styles.backsplashInputCol}>
                      <Text style={styles.backsplashInputLabel}>Elevación (m)</Text>
                      <TextInput
                        style={styles.backsplashInput}
                        value={backsplashBottom}
                        onChangeText={setBacksplashBottom}
                        keyboardType="decimal-pad"
                      />
                    </View>
                    <View style={styles.backsplashInputCol}>
                      <Text style={styles.backsplashInputLabel}>Altura (m)</Text>
                      <TextInput
                        style={styles.backsplashInput}
                        value={backsplashHeight}
                        onChangeText={setBacksplashHeight}
                        keyboardType="decimal-pad"
                      />
                    </View>
                  </View>
                )}
              </View>
            )}

          </>
        ) : activeTab === 'variants' ? (
          <View style={styles.variantsContainer}>
            {variantGroups.map((group) => {
              const hasExplicitOverride = group.group in dirtyVariants && dirtyVariants[group.group] !== undefined;
              const currentVal = dirtyVariants[group.group];
              const inheritedResolved = resolveActiveVariants(
                group.variants,
                object.objectProperties?.defaultVariants,
                undefined,
                defaultHandleType
              );
              const inheritedVariantName = inheritedResolved[0]?.name ?? "Ninguno";
              const isNoneSelected = group.isHandleGroup
                ? hasExplicitOverride && (currentVal === null || currentVal === '')
                : currentVal === null || currentVal === undefined || currentVal === '';

              return (
                <View key={group.group} style={styles.variantGroupCard}>
                  <View style={styles.variantGroupHeader}>
                    <View style={styles.variantGroupTitleWrap}>
                      <Text style={styles.variantGroupLabel}>{group.label}</Text>
                      <Text style={styles.variantGroupId}>({group.group})</Text>
                    </View>
                    {group.isHandleGroup && hasExplicitOverride && (
                      <Pressable
                        style={({ pressed }) => [styles.variantResetButton, pressed && styles.itemPressed]}
                        onPress={() =>
                          setDirtyVariants((prev) => {
                            const next = { ...prev };
                            delete next[group.group];
                            return next;
                          })
                        }
                      >
                        <Text style={styles.variantResetLabel}>Reset</Text>
                      </Pressable>
                    )}
                  </View>
                  {group.isHandleGroup && (
                    <Text style={styles.variantInheritanceHint} numberOfLines={1}>
                      {hasExplicitOverride
                        ? `Custom override (Design default: ${inheritedVariantName})`
                        : `Inherited: Use design default (${inheritedVariantName})`}
                    </Text>
                  )}
                  <View style={styles.variantChipRow}>
                    {group.isHandleGroup && (
                      <Pressable
                        style={[
                          styles.variantChip,
                          !hasExplicitOverride && styles.variantChipActive,
                        ]}
                        onPress={() =>
                          setDirtyVariants((prev) => {
                            const next = { ...prev };
                            delete next[group.group];
                            return next;
                          })
                        }
                      >
                        <Text
                          style={[
                            styles.variantChipText,
                            !hasExplicitOverride && styles.variantChipTextActive,
                          ]}
                        >
                          Use design default
                        </Text>
                      </Pressable>
                    )}
                    {group.allowNone && (
                      <Pressable
                        style={[
                          styles.variantChip,
                          isNoneSelected && styles.variantChipActive,
                        ]}
                        onPress={() =>
                          setDirtyVariants((prev) => ({
                            ...prev,
                            [group.group]: null,
                          }))
                        }
                      >
                        <Text
                          style={[
                            styles.variantChipText,
                            isNoneSelected && styles.variantChipTextActive,
                          ]}
                        >
                          Ninguno
                        </Text>
                      </Pressable>
                    )}
                    {group.variants.map((v) => {
                      const isSelected = hasExplicitOverride
                        ? currentVal === v.id
                        : !group.isHandleGroup && inheritedResolved[0]?.id === v.id;
                      return (
                        <Pressable
                          key={v.id}
                          style={[styles.variantChip, isSelected && styles.variantChipActive]}
                          onPress={() =>
                            setDirtyVariants((prev) => ({
                              ...prev,
                              [group.group]: v.id,
                            }))
                          }
                        >
                          <Text style={[styles.variantChipText, isSelected && styles.variantChipTextActive]}>
                            {v.name}
                          </Text>
                          <View
                            style={[
                              styles.variantModeBadge,
                              v.mode === 'replace' ? styles.variantModeReplace : styles.variantModeAdditive,
                            ]}
                          >
                            <Text style={styles.variantModeBadgeText}>
                              {v.mode === 'replace' ? 'Reemplazo' : '+'}
                            </Text>
                          </View>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>
              );
            })}
          </View>
        ) : (
          <>
            {slotList.length > 0 ? (
              <>
                <Text style={styles.sectionTitle}>Textures</Text>
                {slotList.map(slotInfo => {
                  const hasOverride = dirtyOverrides[slotInfo.slot] !== undefined;
                  const slotPartKey = glbSlotPartKey(slotInfo.slot);
                  const inheritedCt = resolveCountertopSurfaceDecision({
                    partKeys: [slotPartKey],
                    slot: slotInfo.slot,
                    moduleProperties: object.objectProperties,
                    slotContext: {
                      slotTypes: slotTypeRows,
                      materialTypes,
                      materialOverrides: dirtyOverrides,
                      globalMaterials,
                      materials,
                      slotDisplayName: slotInfo.displayName,
                    },
                  });
                  const isCtIn = dirtyCountertopOverride.countertopParts?.includes(slotPartKey) ?? false;
                  const isCtOut = dirtyCountertopOverride.excludedCountertopParts?.includes(slotPartKey) ?? false;
                  const ctState: 'auto' | 'yes' | 'no' = isCtIn ? 'yes' : isCtOut ? 'no' : 'auto';
                  const setSlotCtState = (next: 'auto' | 'yes' | 'no') => {
                    setDirtyCountertopOverride(prev => ({
                      countertopParts: [
                        ...(prev.countertopParts ?? []).filter(k => k !== slotPartKey),
                        ...(next === 'yes' ? [slotPartKey] : []),
                      ],
                      excludedCountertopParts: [
                        ...(prev.excludedCountertopParts ?? []).filter(k => k !== slotPartKey),
                        ...(next === 'no' ? [slotPartKey] : []),
                      ],
                    }));
                  };
                  return (
                    <View key={slotInfo.slot} style={styles.textureRowWrap}>
                      <View style={styles.textureRow}>
                        <View style={styles.textureInfo}>
                          <Text style={styles.textureMeshName} numberOfLines={1}>
                            {slotInfo.displayName || `Slot ${slotInfo.slot}`}
                          </Text>
                          <Text style={styles.textureStatus} numberOfLines={1}>
                            {describeSlot(slotInfo)}
                          </Text>
                        </View>
                        <View style={styles.textureActions}>
                          <Pressable
                            style={({ pressed }) => [styles.textureButton, pressed && styles.itemPressed]}
                            onPress={() => setEditingSlot(slotInfo.slot)}
                          >
                            <Text style={styles.textureButtonLabel}>Change</Text>
                          </Pressable>
                          {hasOverride && (
                            <Pressable
                              style={({ pressed }) => [styles.textureResetButton, pressed && styles.itemPressed]}
                              onPress={() => handleResetSlot(slotInfo.slot)}
                            >
                              <Text style={styles.textureResetLabel}>Reset</Text>
                            </Pressable>
                          )}
                        </View>
                      </View>
                      {object.objectProperties?.movingBehaviour !== 'countertop' && (
                        <View style={styles.ctSlotOverrideRow}>
                          <Text style={styles.ctSlotOverrideLabel}>Mesada:</Text>
                          <View style={styles.ctSlotOverrideChips}>
                            {[
                              { id: 'auto' as const, label: `Auto (${inheritedCt ? 'Sí' : 'No'})` },
                              { id: 'yes' as const, label: 'Sí' },
                              { id: 'no' as const, label: 'No' },
                            ].map(opt => {
                              const active = ctState === opt.id;
                              return (
                                <Pressable
                                  key={opt.id}
                                  style={[styles.ctSlotChip, active && styles.ctSlotChipActive]}
                                  onPress={() => setSlotCtState(opt.id)}
                                >
                                  <Text style={[styles.ctSlotChipText, active && styles.ctSlotChipTextActive]}>
                                    {opt.label}
                                  </Text>
                                </Pressable>
                              );
                            })}
                          </View>
                        </View>
                      )}
                    </View>
                  );
                })}
              </>
            ) : (
              <Text style={styles.discoveringText}>Discovering textures...</Text>
            )}
          </>
        )}
      </ScrollView>

      {/* Fixed bottom action buttons */}
      <View
        style={[styles.footer, isCompactFooter && styles.footerCompact]}
        onLayout={(e) => setFooterWidth(e.nativeEvent.layout.width)}
      >
        <Pressable
          style={({ pressed }) => [
            styles.footerButton,
            styles.deleteButton,
            isCompactFooter && styles.footerButtonCompact,
            pressed && styles.deleteButtonPressed,
          ]}
          onPress={handleDelete}
          accessibilityRole="button"
          accessibilityLabel="Delete Object"
        >
          <Ionicons
            name="trash-outline"
            size={isCompactFooter ? 14 : 16}
            color={COLORS.dangerStrong}
          />
          <Text
            style={[
              styles.footerButtonLabel,
              styles.deleteButtonLabel,
              isCompactFooter && styles.footerButtonLabelCompact,
            ]}
            numberOfLines={1}
          >
            {isCompactFooter ? "Delete" : "Delete Object"}
          </Text>
        </Pressable>

        {!isCompactFooter && <View style={styles.footerSpacer} />}

        {onDuplicate && (
          <Pressable
            style={({ pressed }) => [
              styles.footerButton,
              styles.duplicateButton,
              isCompactFooter && styles.footerButtonCompact,
              pressed && styles.duplicateButtonPressed,
            ]}
            onPress={handleDuplicate}
            accessibilityRole="button"
            accessibilityLabel="Duplicate Object"
          >
            <Ionicons
              name="copy-outline"
              size={isCompactFooter ? 14 : 16}
              color={COLORS.primary}
            />
            <Text
              style={[
                styles.footerButtonLabel,
                styles.duplicateButtonLabel,
                isCompactFooter && styles.footerButtonLabelCompact,
              ]}
              numberOfLines={1}
            >
              {isCompactFooter ? "Duplicate" : "Duplicate Object"}
            </Text>
          </Pressable>
        )}

        <Pressable
          style={({ pressed }) => [
            styles.footerButton,
            styles.saveButton,
            isCompactFooter && styles.footerButtonCompact,
            !canSave && styles.saveButtonDisabled,
            pressed && canSave && styles.saveButtonPressed,
          ]}
          onPress={handleSave}
          disabled={!canSave}
          accessibilityRole="button"
          accessibilityLabel="Save Changes"
        >
          <Ionicons
            name="checkmark"
            size={isCompactFooter ? 14 : 16}
            color={COLORS.white}
          />
          <Text
            style={[
              styles.footerButtonLabel,
              styles.saveButtonLabel,
              isCompactFooter && styles.footerButtonLabelCompact,
            ]}
            numberOfLines={1}
          >
            {isCompactFooter ? "Save" : "Save Changes"}
          </Text>
        </Pressable>
      </View>
    </GlassSurface>
  );
}

const styles = StyleSheet.create({
  backsplashCard: {
    marginTop: 16,
    padding: 12,
    backgroundColor: GLASS.bgStrong,
    borderRadius: RADII.md,
    borderWidth: 1,
    borderColor: GLASS.border,
  },
  backsplashHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  backsplashInfo: {
    flex: 1,
    marginRight: 8,
  },
  backsplashTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: GLASS.text,
  },
  backsplashSubtitle: {
    fontSize: 11,
    color: GLASS.textMuted,
    marginTop: 2,
  },
  backsplashInputsRow: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 10,
  },
  backsplashInputCol: {
    flex: 1,
  },
  backsplashInputLabel: {
    fontSize: 11,
    color: GLASS.textMuted,
    marginBottom: 4,
  },
  backsplashInput: {
    height: 36,
    borderWidth: 1,
    borderColor: GLASS.border,
    borderRadius: 8,
    paddingHorizontal: 8,
    color: GLASS.text,
    backgroundColor: GLASS.bg,
    fontSize: 13,
    textAlign: 'center',
  },

  container: {
    width: 320,
    maxHeight: "100%",
    borderRadius: RADII.xl,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.25,
    shadowRadius: 12,
    elevation: 10,
    overflow: "hidden",
  },
  menuHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    paddingHorizontal: 18,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: GLASS.border,
    backgroundColor: GLASS.bgStrong,
    flexShrink: 0,
  },
  menuHeaderInfo: {
    flex: 1,
  },
  menuTitle: {
    fontSize: 16,
    fontWeight: "700",
    color: GLASS.text,
  },
  menuSubtitle: {
    fontSize: 12,
    color: GLASS.textMuted,
    marginTop: 2,
  },
  closeBtn: {
    width: 30,
    height: 30,
    borderRadius: RADII.sm,
    backgroundColor: GLASS.bgInput,
    alignItems: "center",
    justifyContent: "center",
  },
  tabRow: {
    flexDirection: "row",
    borderBottomWidth: 1,
    borderBottomColor: GLASS.border,
    backgroundColor: GLASS.bg,
    flexShrink: 0,
  },
  tabBtn: {
    flex: 1,
    paddingVertical: 9,
    alignItems: "center",
    justifyContent: "center",
    borderBottomWidth: 2,
    borderBottomColor: "transparent",
  },
  tabBtnActive: {
    borderBottomColor: COLORS.primary,
  },
  tabBtnText: {
    fontSize: 12,
    fontWeight: "600",
    color: GLASS.textMuted,
  },
  tabBtnTextActive: {
    color: COLORS.primary,
    fontWeight: "700",
  },
  footer: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderTopWidth: 1,
    borderTopColor: GLASS.border,
    backgroundColor: GLASS.bgStrong,
    flexShrink: 0,
  },
  footerCompact: {
    paddingHorizontal: 12,
  },
  footerSpacer: {
    flex: 1,
  },
  scroll: {
    flexGrow: 1,
    flexShrink: 1,
    minHeight: 0,
  },
  scrollContent: {
    paddingHorizontal: 18,
    paddingTop: 14,
    paddingBottom: 20,
  },
  label: {
    marginBottom: 6,
    fontSize: 11,
    fontWeight: "700",
    color: GLASS.textMuted,
    textTransform: "uppercase",
    letterSpacing: 0.5,
  },
  input: {
    height: 40,
    borderColor: GLASS.border,
    borderWidth: 1,
    borderRadius: RADII.md,
    paddingHorizontal: 12,
    marginBottom: 14,
    backgroundColor: GLASS.bgInput,
    fontSize: 14,
    color: GLASS.text,
  },
  sectionTitle: {
    marginTop: 6,
    marginBottom: 10,
    fontSize: 11,
    fontWeight: "700",
    color: GLASS.textMuted,
    textTransform: "uppercase",
    letterSpacing: 0.5,
  },
  coordsRow: {
    flexDirection: "row",
    gap: 8,
    marginBottom: 14,
  },
  coordCol: {
    flex: 1,
    backgroundColor: GLASS.bgInput,
    borderRadius: RADII.md,
    borderWidth: 1,
    borderColor: GLASS.border,
    padding: 6,
  },
  coordHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 4,
  },
  axisBadge: {
    width: 18,
    height: 18,
    borderRadius: RADII.sm,
    alignItems: "center",
    justifyContent: "center",
  },
  axisBadgeX: {
    backgroundColor: "rgba(239, 68, 68, 0.15)",
  },
  axisBadgeY: {
    backgroundColor: "rgba(34, 197, 94, 0.15)",
  },
  axisBadgeZ: {
    backgroundColor: "rgba(59, 130, 246, 0.15)",
  },
  axisBadgeText: {
    fontSize: 10,
    fontWeight: "700",
    color: GLASS.text,
  },
  sizeBadge: {
    backgroundColor: GLASS.bgPressed,
    borderWidth: 1,
    borderColor: GLASS.borderStrong,
  },
  sizeError: {
    marginTop: -6,
    marginBottom: 12,
    fontSize: 12,
    color: COLORS.dangerStrong,
  },
  stepperWrap: {
    flexDirection: "row",
    gap: 3,
  },
  stepperBtn: {
    width: 18,
    height: 18,
    borderRadius: 4,
    backgroundColor: GLASS.bgPressed,
    alignItems: "center",
    justifyContent: "center",
  },
  stepperBtnPressed: {
    backgroundColor: GLASS.borderStrong,
  },
  stepperText: {
    fontSize: 12,
    fontWeight: "700",
    color: GLASS.text,
    lineHeight: 14,
  },
  coordInput: {
    height: 32,
    paddingHorizontal: 4,
    fontSize: 13,
    fontWeight: "600",
    color: GLASS.text,
    textAlign: "center",
  },
  textureRowWrap: {
    backgroundColor: GLASS.bgInput,
    borderRadius: RADII.md,
    marginBottom: 8,
    borderWidth: 1,
    borderColor: GLASS.border,
    overflow: "hidden",
  },
  textureRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 10,
    paddingHorizontal: 12,
  },
  ctSlotOverrideRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 12,
    paddingBottom: 8,
    gap: 8,
  },
  ctSlotOverrideLabel: {
    fontSize: 11,
    fontWeight: "600",
    color: GLASS.textMuted,
  },
  ctSlotOverrideChips: {
    flexDirection: "row",
    gap: 4,
  },
  ctSlotChip: {
    paddingVertical: 3,
    paddingHorizontal: 8,
    borderRadius: RADII.pill,
    backgroundColor: GLASS.bg,
    borderWidth: 1,
    borderColor: GLASS.border,
  },
  ctSlotChipActive: {
    backgroundColor: COLORS.primarySoft,
    borderColor: COLORS.primary,
  },
  ctSlotChipText: {
    fontSize: 10,
    fontWeight: "600",
    color: GLASS.textMuted,
  },
  ctSlotChipTextActive: {
    color: COLORS.primary,
    fontWeight: "700",
  },
  textureInfo: {
    flex: 1,
    marginRight: 8,
  },
  textureMeshName: {
    fontSize: 13,
    fontWeight: "600",
    color: GLASS.text,
    marginBottom: 2,
  },
  textureStatus: {
    fontSize: 11,
    color: GLASS.textMuted,
  },
  textureActions: {
    flexDirection: "row",
    gap: 6,
  },
  textureButton: {
    paddingVertical: 4,
    paddingHorizontal: 10,
    borderRadius: RADII.sm,
    backgroundColor: COLORS.primary,
  },
  textureButtonLabel: {
    fontSize: 12,
    fontWeight: "600",
    color: COLORS.white,
  },
  textureResetButton: {
    paddingVertical: 4,
    paddingHorizontal: 10,
    borderRadius: RADII.sm,
    backgroundColor: GLASS.bgPressed,
    borderWidth: 1,
    borderColor: GLASS.borderStrong,
  },
  textureResetLabel: {
    fontSize: 12,
    fontWeight: "600",
    color: GLASS.text,
  },
  discoveringText: {
    marginVertical: 10,
    fontStyle: "italic",
    color: GLASS.textFaint,
    fontSize: 13,
    textAlign: "center",
  },
  footerButton: {
    flexDirection: "row",
    gap: 6,
    borderRadius: RADII.md,
    paddingVertical: 9,
    paddingHorizontal: 14,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
  },
  footerButtonCompact: {
    flex: 1,
    minWidth: 0,
    paddingHorizontal: 8,
    gap: 4,
  },
  footerButtonLabel: {
    fontSize: 13,
    fontWeight: "600",
  },
  footerButtonLabelCompact: {
    fontSize: 12,
  },
  saveButton: {
    backgroundColor: COLORS.primary,
    borderColor: COLORS.primary,
  },
  saveButtonPressed: {
    backgroundColor: COLORS.primaryPressed,
    borderColor: COLORS.primaryPressed,
  },
  saveButtonDisabled: {
    opacity: 0.5,
  },
  saveButtonLabel: {
    color: COLORS.white,
    fontWeight: "700",
  },
  duplicateButton: {
    backgroundColor: "rgba(37, 99, 235, 0.08)",
    borderColor: "rgba(37, 99, 235, 0.25)",
  },
  duplicateButtonPressed: {
    backgroundColor: "rgba(37, 99, 235, 0.16)",
  },
  duplicateButtonLabel: {
    color: COLORS.primary,
  },
  deleteButton: {
    backgroundColor: "rgba(220, 38, 38, 0.08)",
    borderColor: "rgba(220, 38, 38, 0.25)",
  },
  deleteButtonPressed: {
    backgroundColor: "rgba(220, 38, 38, 0.16)",
  },
  deleteButtonLabel: {
    color: COLORS.dangerStrong,
  },
  chooseHeader: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: GLASS.border,
    backgroundColor: GLASS.bgStrong,
    gap: 8,
    flexShrink: 0,
  },
  backButton: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingVertical: 4,
    paddingHorizontal: 6,
  },
  backLabel: {
    fontSize: 13,
    fontWeight: "600",
    color: COLORS.primary,
  },
  headerTitle: {
    flex: 1,
    textAlign: "center",
    fontSize: 14,
    fontWeight: "700",
    color: GLASS.text,
    marginRight: 32,
  },
  designSlotItem: {
    backgroundColor: GLASS.bgInput,
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: RADII.md,
    marginBottom: 8,
    borderWidth: 1,
    borderColor: GLASS.border,
  },
  designSlotItemActive: {
    borderColor: COLORS.primary,
    backgroundColor: "rgba(37, 99, 235, 0.15)",
  },
  designSlotLabel: {
    fontSize: 13,
    fontWeight: "600",
    color: GLASS.text,
  },
  designSlotSummary: {
    fontSize: 11,
    color: GLASS.textMuted,
    marginTop: 2,
  },
  browseButton: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    backgroundColor: "rgba(37, 99, 235, 0.12)",
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderRadius: RADII.lg,
    borderWidth: 1,
    borderColor: "rgba(147, 197, 253, 0.4)",
    marginBottom: 8,
  },
  browseIcon: {
    marginRight: 2,
  },
  browseLabel: {
    fontSize: 14,
    fontWeight: "700",
    color: COLORS.primary,
  },
  itemPressed: {
    backgroundColor: GLASS.bgPressed,
  },
  variantsContainer: {
    gap: 12,
  },
  variantGroupCard: {
    backgroundColor: GLASS.bgStrong,
    padding: 12,
    borderRadius: RADII.md,
    borderWidth: 1,
    borderColor: GLASS.border,
  },
  variantGroupHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 6,
    marginBottom: 4,
  },
  variantGroupTitleWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flex: 1,
  },
  variantInheritanceHint: {
    fontSize: 11,
    color: GLASS.textMuted,
    marginBottom: 8,
  },
  variantResetButton: {
    paddingVertical: 3,
    paddingHorizontal: 8,
    borderRadius: RADII.sm,
    backgroundColor: GLASS.bgPressed,
    borderWidth: 1,
    borderColor: GLASS.borderStrong,
  },
  variantResetLabel: {
    fontSize: 11,
    fontWeight: '600',
    color: GLASS.text,
  },
  variantGroupLabel: {
    fontSize: 13,
    fontWeight: '700',
    color: GLASS.text,
  },
  variantGroupId: {
    fontSize: 11,
    color: GLASS.textMuted,
  },
  variantChipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  variantChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 6,
    paddingHorizontal: 10,
    borderRadius: RADII.sm,
    borderWidth: 1,
    borderColor: GLASS.border,
    backgroundColor: GLASS.bgInput,
  },
  variantChipActive: {
    borderColor: COLORS.primary,
    backgroundColor: 'rgba(37, 99, 235, 0.15)',
  },
  variantChipText: {
    fontSize: 12,
    color: GLASS.text,
  },
  variantChipTextActive: {
    color: COLORS.primary,
    fontWeight: '700',
  },
  variantModeBadge: {
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: RADII.sm,
  },
  variantModeAdditive: {
    backgroundColor: 'rgba(16, 185, 129, 0.2)',
  },
  variantModeReplace: {
    backgroundColor: 'rgba(245, 158, 11, 0.2)',
  },
  variantModeBadgeText: {
    fontSize: 10,
    fontWeight: '700',
    color: GLASS.text,
  },
  parametricSection: {
    gap: 8,
    marginBottom: 8,
  },
  parametricHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  parametricResetBtn: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: RADII.sm,
    backgroundColor: GLASS.bgInput,
    borderWidth: 1,
    borderColor: GLASS.border,
  },
  parametricResetText: {
    fontSize: 11,
    fontWeight: '600',
    color: GLASS.text,
  },
  parametricVarCard: {
    backgroundColor: GLASS.bgInput,
    borderRadius: RADII.md,
    borderWidth: 1,
    borderColor: GLASS.border,
    padding: 8,
    gap: 4,
  },
  parametricVarTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  parametricVarLabels: {
    flex: 1,
    minWidth: 0,
  },
  parametricVarTitle: {
    fontSize: 13,
    fontWeight: '600',
    color: GLASS.text,
  },
  parametricVarBounds: {
    fontSize: 11,
    color: GLASS.textMuted,
  },
  parametricVarInput: {
    width: 68,
    height: 30,
    borderRadius: RADII.sm,
    borderWidth: 1,
    borderColor: GLASS.border,
    backgroundColor: GLASS.bgStrong,
    textAlign: 'center',
    fontSize: 13,
    color: GLASS.text,
    paddingHorizontal: 4,
  },
  parametricVarInputError: {
    borderColor: COLORS.dangerStrong,
  },
  parametricCalculatedDims: {
    fontSize: 12,
    fontWeight: '600',
    color: GLASS.textMuted,
  },
});

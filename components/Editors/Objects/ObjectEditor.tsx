import React, { useEffect, useState } from 'react';
import BudgetEntriesEditor, { budgetEntryDrafts, readBudgetEntryDrafts } from '../../DesignScreen/Budget/BudgetEntriesEditor';
import { ModelBudgetEntry } from '../../../services/budget';
import { MaterialPart } from '../../../services/materialParts';
import MaterialPartsEditor, { materialPartDrafts, readMaterialPartDrafts } from './MaterialPartsEditor';
import {
  Alert,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import Toggle from '../../Toggle';
import { COLORS } from '../../../constants/theme';
import { uploadBytesToFirebase, uploadFileToFirebase } from '../../../services/firebaseSetup';
import { useAuth } from '../../../services/AuthContext';
import {
  CountertopCutoutShape,
  CountertopCutoutSpec,
  CountertopMountType,
  CountertopSurfaceSpec,
  fetchModelMaterialTypes,
  fetchObjectVariants,
  fetchObjectVersion,
  MaterialType,
  ObjectCategory,
  ObjectMaterialType,
  updateObjectVariant,
} from '../../../services/api';
import {
  createDefaultCountertopSurfaceSpec,
  createDefaultCutoutSpec,
  normalizeMountType,
  parseCountertopSurfaceSegment,
  parseCutoutSegment,
  sanitizeCountertopSurfaceSpec,
  sanitizeCutoutSpec,
  serializeCountertopSurfaceSegment,
  serializeCutoutSegment,
} from '../../../services/countertopSurfaces';
import {
  DEFAULT_LEGACY_MODEL_UNIT,
  getModelUnitScale,
  ModelUnit,
  parseModelUnitSegment,
  serializeModelUnitSegment,
  suggestModelUnitFromBoundingSize,
} from '../../../services/modelUnits';
import {
  isVariantParametric,
  ObjectVariant,
  parseDefaultVariantsSegment,
  resolveActiveVariants,
} from '../../../services/variants';
import {
  applyParametricVariableRenames,
  createDefaultParametricDefinition,
  evaluateParametricModel,
  GeometryType,
  parametricBoardsToMaterialParts,
  ParametricModelDefinition,
  resolveGeometryType,
  validateParametricDefinition,
} from '../../../services/parametricModel';
import {
  clearParametricDefinitionCache,
  loadParametricModelFromUri,
  serializeParametricDefinitionBytes,
} from '../../../services/parametricLoader';
import ModelSlotsSection from './ModelSlotsSection';
import ObjectVariantsSection from './ObjectVariantsSection';
import ObjectVariantEditor from './ObjectVariantEditor';
import ParametricModelEditor from './ParametricModelEditor';
import { CutoutPreviewConfig } from './ObjectPreview';
import FormPanel, { formStyles } from '../FormPanel';

export type ObjectFormData = {
  materialParts: MaterialPart[];
  budgetEntries: ModelBudgetEntry[];
  name: string;
  creatorId: string;
  categoryId: string | null;
  fileURL: string;
  sizeX: string;
  sizeY: string;
  sizeZ: string;
  objectProperties: string;
  isPublic: boolean;
  geometryType?: GeometryType;
  parametricDefinition?: ParametricModelDefinition;
};

const KNOWN_BEHAVIOURS: { id: string; label: string }[] = [
  { id: 'counter', label: 'Counter (Bajo mesada)' },
  { id: 'cupboard', label: 'Cupboard (Alacena)' },
  { id: 'countertop', label: 'Countertop (Anafe / Bacha)' },
  { id: 'free', label: 'Free (Libre)' },
];

function parseInitialProperties(props: string, fileURL?: string): {
  behaviour: string;
  geometryType: GeometryType;
  hadExplicitGlb: boolean;
  modelUnit: ModelUnit;
  mountType: CountertopMountType;
  cutout?: CountertopCutoutSpec;
  countertopSurface?: CountertopSurfaceSpec;
  other: string;
} {
  let behaviour = '';
  let explicitGeometryType: GeometryType | undefined;
  let hadExplicitGlb = false;
  let modelUnit: ModelUnit = DEFAULT_LEGACY_MODEL_UNIT;
  let mountType: CountertopMountType = 'top-mount';
  let cutout: CountertopCutoutSpec | undefined;
  let countertopSurface: CountertopSurfaceSpec | undefined;
  const otherSegments: string[] = [];

  for (const segment of props.split(';')) {
    const trimmed = segment.trim();
    if (!trimmed) continue;
    const colonIndex = trimmed.indexOf(':');
    if (colonIndex === -1) {
      otherSegments.push(trimmed);
      continue;
    }
    const key = trimmed.slice(0, colonIndex).trim().toLowerCase();
    const value = trimmed.slice(colonIndex + 1).trim();
    if (key === 'moving-behavior' || key === 'moving-behaviour') {
      const norm = value.toLowerCase();
      if (KNOWN_BEHAVIOURS.some((b) => b.id === norm)) {
        behaviour = norm;
      } else {
        otherSegments.push(trimmed);
      }
    } else if (key === 'geometrytype' || key === 'geometry-type') {
      const lower = value.toLowerCase();
      if (lower === 'parametric' || lower === 'glb') {
        explicitGeometryType = lower;
        if (lower === 'glb') hadExplicitGlb = true;
      } else {
        otherSegments.push(trimmed);
      }
    } else if (key === 'mount-type' || key === 'mounttype') {
      const parsedMount = normalizeMountType(value);
      if (parsedMount) mountType = parsedMount;
      else otherSegments.push(trimmed);
    } else if (key === 'cutout') {
      const parsedCutout = parseCutoutSegment(value);
      if (parsedCutout) cutout = parsedCutout;
      else otherSegments.push(trimmed);
    } else if (key === 'countertop-surface' || key === 'countertopsurface') {
      const parsedSurface = parseCountertopSurfaceSegment(value);
      if (parsedSurface) countertopSurface = parsedSurface;
      else otherSegments.push(trimmed);
    } else if (
      key === 'countertop-parts' ||
      key === 'countertopparts' ||
      key === 'excluded-countertop-parts' ||
      key === 'excludedcountertopparts'
    ) {
      // Legacy part/material-based countertop selection replaced by countertop-surface.
    } else if (key === 'unit' || key === 'model-unit' || key === 'modelunit') {
      const parsedUnit = parseModelUnitSegment(trimmed);
      if (parsedUnit) modelUnit = parsedUnit;
    } else {
      otherSegments.push(trimmed);
    }
  }

  return {
    behaviour,
    geometryType: explicitGeometryType ?? resolveGeometryType(props, fileURL),
    hadExplicitGlb,
    modelUnit,
    mountType,
    cutout,
    countertopSurface,
    other: otherSegments.join(';'),
  };
}

interface ObjectEditorProps {
  initial?: Partial<ObjectFormData>;
  categories: ObjectCategory[];
  onSave: (
    data: ObjectFormData,
    isEdit: boolean
  ) => Promise<{
    slotAssignment?: { objectId: string; fileUrl: string };
  }>;
  onDelete?: () => Promise<void>;
  onClose: () => void;
  isEdit: boolean;
  disabled?: boolean;
  onPreviewUriChange?: (uri: string | null) => void;
  onPreviewVariantsChange?: (variants: ObjectVariant[]) => void;
  onParametricPreviewChange?: (
    preview: { definition: ParametricModelDefinition; values?: Record<string, number> } | null
  ) => void;
  onCutoutPreviewChange?: (preview: CutoutPreviewConfig | null) => void;
  onCountertopSurfacePreviewChange?: (surface: CountertopSurfaceSpec | null) => void;
  onModelUnitChange?: (unit: ModelUnit) => void;
  onDimensionsChange?: (dimensions: [number, number, number] | undefined) => void;
  measuredDimensions?: [number, number, number] | null;
  materialTypes?: MaterialType[];
  objectId?: string;
  onHighlightSlot?: (slot: number | null) => void;
  onRegenerateThumbnail?: () => Promise<void>;
}

function parseNumericDraft(raw: string, fallback: number): number {
  const n = Number(String(raw).trim().replace(',', '.'));
  return Number.isFinite(n) ? n : fallback;
}

export default function ObjectEditor({
  initial,
  categories,
  onSave,
  onDelete,
  onClose,
  isEdit,
  disabled,
  onPreviewUriChange,
  onPreviewVariantsChange,
  onParametricPreviewChange,
  onCutoutPreviewChange,
  onCountertopSurfacePreviewChange,
  onModelUnitChange,
  onDimensionsChange,
  measuredDimensions,
  materialTypes,
  objectId,
  onHighlightSlot,
  onRegenerateThumbnail,
}: ObjectEditorProps) {
  const { backendUserId } = useAuth();

  const [name, setName] = useState(initial?.name ?? '');
  const [budgetDrafts, setBudgetDrafts] = useState(() => budgetEntryDrafts(initial?.budgetEntries ?? []));
  const [partDrafts, setPartDrafts] = useState(() => materialPartDrafts(initial?.materialParts ?? []));
  const [tab, setTab] = useState<'general' | 'model' | 'parts' | 'costs' | 'variants' | 'materials'>('general');
  const [budgetSlots, setBudgetSlots] = useState<{ slot: number; displayName: string }[]>([]);
  const [modelSlotTypes, setModelSlotTypes] = useState<ObjectMaterialType[]>([]);
  const [variantEditor, setVariantEditor] = useState<{ variant: ObjectVariant | null; version: number } | null>(null);
  const [variantsReloadKey, setVariantsReloadKey] = useState(0);
  useEffect(() => {
    let active = true;
    setBudgetSlots([]);
    setModelSlotTypes([]);
    if (!objectId) {
      onPreviewVariantsChange?.([]);
      return () => { active = false; };
    }
    fetchObjectVersion(objectId)
      .then(async (version) => {
        const [slots, variants] = await Promise.all([
          fetchModelMaterialTypes(objectId, version.version).catch(() => []),
          version.variants
            ? Promise.resolve(version.variants)
            : fetchObjectVariants(objectId, version.version).catch(() => []),
        ]);
        if (!active) return;
        setBudgetSlots(slots);
        setModelSlotTypes(slots);
        const defaultVariants =
          typeof version.objectProperties === 'object' && version.objectProperties !== null
            ? version.objectProperties.defaultVariants
            : typeof version.objectProperties === 'string'
              ? parseDefaultVariantsSegment(version.objectProperties)
              : undefined;
        onPreviewVariantsChange?.(resolveActiveVariants(variants, defaultVariants));
      })
      .catch(() => {});
    return () => { active = false; };
  }, [objectId, onPreviewVariantsChange, variantsReloadKey]);
  const [categoryId, setCategoryId] = useState(initial?.categoryId ?? '');
  const [fileURL, setFileURL] = useState(initial?.fileURL ?? '');
  const [sizeX, setSizeX] = useState(initial?.sizeX ?? '');
  const [sizeY, setSizeY] = useState(initial?.sizeY ?? '');
  const [sizeZ, setSizeZ] = useState(initial?.sizeZ ?? '');
  const pendingAutoDetectUnitRef = React.useRef(false);
  const isNewGlbUploadRef = React.useRef(!isEdit);
  const hasManualSizeEditsRef = React.useRef(false);
  const parsedInitial = parseInitialProperties(initial?.objectProperties ?? '', initial?.fileURL);
  const [geometryType, setGeometryType] = useState<GeometryType>(parsedInitial.geometryType);
  const [parametricDef, setParametricDef] = useState<ParametricModelDefinition>(() =>
    createDefaultParametricDefinition()
  );
  const [parametricPreviewValues, setParametricPreviewValues] = useState<Record<string, number>>({});
  const [parametricLoading, setParametricLoading] = useState(false);
  const [parametricLoadError, setParametricLoadError] = useState<string | null>(null);
  const loadedParametricSnapshotRef = React.useRef<string | null>(null);
  const pendingVarRenamesRef = React.useRef<{ from: string; to: string }[]>([]);
  const [selectedBehaviour, setSelectedBehaviour] = useState(
    parsedInitial.behaviour
  );
  const initialCutout = parsedInitial.cutout ?? createDefaultCutoutSpec();
  const [modelUnit, setModelUnit] = useState<ModelUnit>(parsedInitial.modelUnit);
  const hasInitializedCutoutFromModelRef = React.useRef(Boolean(parsedInitial.cutout));
  const [mountType, setMountType] = useState<CountertopMountType>(parsedInitial.mountType);
  const [cutoutShape, setCutoutShape] = useState<CountertopCutoutShape>(initialCutout.shape);
  const [cutoutWidth, setCutoutWidth] = useState(String(initialCutout.width));
  const [cutoutDepth, setCutoutDepth] = useState(String(initialCutout.depth));
  const [cutoutHeight, setCutoutHeight] = useState(String(initialCutout.height ?? 0.035));
  const [cutoutCornerRadius, setCutoutCornerRadius] = useState(
    String(initialCutout.cornerRadius ?? 0.02)
  );
  const [cutoutOffsetX, setCutoutOffsetX] = useState(String(initialCutout.offsetX ?? 0));
  const [cutoutOffsetY, setCutoutOffsetY] = useState(String(initialCutout.offsetY ?? 0));
  const [cutoutOffsetZ, setCutoutOffsetZ] = useState(String(initialCutout.offsetZ ?? 0));
  const [countertopSurfaceEnabled, setCountertopSurfaceEnabled] = useState<boolean>(
    Boolean(parsedInitial.countertopSurface)
  );
  const [ctSurfaceWidth, setCtSurfaceWidth] = useState<string>(
    parsedInitial.countertopSurface
      ? String(parsedInitial.countertopSurface.width)
      : (initial?.sizeX ?? '')
  );
  const [ctSurfaceDepth, setCtSurfaceDepth] = useState<string>(
    parsedInitial.countertopSurface
      ? String(parsedInitial.countertopSurface.depth)
      : (initial?.sizeZ ?? '')
  );
  const [ctSurfaceHeight, setCtSurfaceHeight] = useState<string>(
    parsedInitial.countertopSurface
      ? String(parsedInitial.countertopSurface.height)
      : (initial?.sizeY ?? '')
  );
  const [ctSurfaceOffsetX, setCtSurfaceOffsetX] = useState<string>(
    String(parsedInitial.countertopSurface?.offsetX ?? 0)
  );
  const [ctSurfaceOffsetZ, setCtSurfaceOffsetZ] = useState<string>(
    String(parsedInitial.countertopSurface?.offsetZ ?? 0)
  );
  const [objectProperties] = useState(
    parsedInitial.other
  );
  const [isPublic, setIsPublic] = useState(initial?.isPublic ?? false);
  const [pendingPublicValue, setPendingPublicValue] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const [pickedFile, setPickedFile] = useState<{
    uri: string;
    name: string;
  } | null>(null);

  useEffect(() => {
    const url = initial?.fileURL;
    if (!url || parsedInitial.geometryType !== 'parametric') return;
    let active = true;
    setParametricLoading(true);
    setParametricLoadError(null);
    loadParametricModelFromUri(url)
      .then((def) => {
        if (!active) return;
        setParametricDef(def);
        loadedParametricSnapshotRef.current = JSON.stringify(def);
        const defaults: Record<string, number> = {};
        for (const v of def.variables) {
          defaults[v.key] = v.defaultValue;
        }
        setParametricPreviewValues(defaults);
      })
      .catch((err) => {
        if (!active) return;
        setParametricLoadError(
          err instanceof Error ? err.message : 'No se pudo cargar la definición paramétrica.'
        );
      })
      .finally(() => {
        if (active) setParametricLoading(false);
      });
    return () => {
      active = false;
    };
  }, [initial?.fileURL, parsedInitial.geometryType]);

  const resolveDefaultSurfaceDims = React.useCallback((): [number, number, number] => {
    if (geometryType === 'parametric') {
      const dims = evaluateParametricModel(parametricDef, parametricPreviewValues).dimensionsMeters;
      return [
        dims[0] > 0 ? dims[0] : 0.6,
        dims[1] > 0 ? dims[1] : 0.9,
        dims[2] > 0 ? dims[2] : 0.6,
      ];
    }
    const sx = parseNumericDraft(sizeX, measuredDimensions?.[0] ?? 0.6);
    const sy = parseNumericDraft(sizeY, measuredDimensions?.[1] ?? 0.9);
    const sz = parseNumericDraft(sizeZ, measuredDimensions?.[2] ?? 0.6);
    return [
      sx > 0 ? sx : 0.6,
      sy > 0 ? sy : 0.9,
      sz > 0 ? sz : 0.6,
    ];
  }, [geometryType, parametricDef, parametricPreviewValues, sizeX, sizeY, sizeZ, measuredDimensions]);

  const handleToggleCountertopSurface = (next: boolean) => {
    setCountertopSurfaceEnabled(next);
    if (next) {
      const def = createDefaultCountertopSurfaceSpec(resolveDefaultSurfaceDims());
      if (!(parseNumericDraft(ctSurfaceWidth, 0) > 0)) setCtSurfaceWidth(String(def.width));
      if (!(parseNumericDraft(ctSurfaceDepth, 0) > 0)) setCtSurfaceDepth(String(def.depth));
      if (!ctSurfaceHeight.trim() || !(parseNumericDraft(ctSurfaceHeight, -1) >= 0)) {
        setCtSurfaceHeight(String(def.height));
      }
      if (!ctSurfaceOffsetX.trim()) setCtSurfaceOffsetX('0');
      if (!ctSurfaceOffsetZ.trim()) setCtSurfaceOffsetZ('0');
    }
  };

  const handleResetCountertopSurfaceToDims = () => {
    const def = createDefaultCountertopSurfaceSpec(resolveDefaultSurfaceDims());
    setCtSurfaceWidth(String(def.width));
    setCtSurfaceDepth(String(def.depth));
    setCtSurfaceHeight(String(def.height));
    setCtSurfaceOffsetX('0');
    setCtSurfaceOffsetZ('0');
  };

  const currentCountertopSurfaceSpec = React.useMemo<CountertopSurfaceSpec | null>(() => {
    if (selectedBehaviour === 'countertop' || !countertopSurfaceEnabled) {
      return null;
    }
    const defaults = createDefaultCountertopSurfaceSpec(resolveDefaultSurfaceDims());
    const w = parseNumericDraft(ctSurfaceWidth, defaults.width);
    const d = parseNumericDraft(ctSurfaceDepth, defaults.depth);
    const h = parseNumericDraft(ctSurfaceHeight, defaults.height);
    const ox = parseNumericDraft(ctSurfaceOffsetX, 0);
    const oz = parseNumericDraft(ctSurfaceOffsetZ, 0);
    return (
      sanitizeCountertopSurfaceSpec({
        width: w > 0 ? w : defaults.width,
        depth: d > 0 ? d : defaults.depth,
        height: h >= 0 ? h : defaults.height,
        offsetX: ox,
        offsetZ: oz,
      }) ?? null
    );
  }, [
    geometryType,
    selectedBehaviour,
    countertopSurfaceEnabled,
    ctSurfaceWidth,
    ctSurfaceDepth,
    ctSurfaceHeight,
    ctSurfaceOffsetX,
    ctSurfaceOffsetZ,
    resolveDefaultSurfaceDims,
  ]);

  useEffect(() => {
    if (variantEditor) {
      onCountertopSurfacePreviewChange?.(null);
      return;
    }
    onCountertopSurfacePreviewChange?.(currentCountertopSurfaceSpec);
  }, [variantEditor, currentCountertopSurfaceSpec, onCountertopSurfacePreviewChange]);

  const currentCutoutSpec = React.useMemo<CountertopCutoutSpec>(() => {
    const w = Math.max(0.01, parseNumericDraft(cutoutWidth, 0.56));
    const d = cutoutShape === 'circle' ? w : Math.max(0.01, parseNumericDraft(cutoutDepth, 0.48));
    const h = Math.max(0.005, parseNumericDraft(cutoutHeight, 0.035));
    const cr = Math.max(0, parseNumericDraft(cutoutCornerRadius, 0.02));
    const ox = parseNumericDraft(cutoutOffsetX, 0);
    const oy = parseNumericDraft(cutoutOffsetY, 0);
    const oz = parseNumericDraft(cutoutOffsetZ, 0);
    return (
      sanitizeCutoutSpec({
        shape: cutoutShape,
        width: w,
        depth: d,
        height: h,
        ...(cutoutShape === 'roundedRect' ? { cornerRadius: cr } : {}),
        offsetX: ox,
        offsetY: oy,
        offsetZ: oz,
      }) ?? createDefaultCutoutSpec()
    );
  }, [
    cutoutShape,
    cutoutWidth,
    cutoutDepth,
    cutoutHeight,
    cutoutCornerRadius,
    cutoutOffsetX,
    cutoutOffsetY,
    cutoutOffsetZ,
  ]);

  useEffect(() => {
    if (variantEditor) {
      onCutoutPreviewChange?.(null);
      return;
    }
    if (geometryType === 'glb' && selectedBehaviour === 'countertop') {
      onCutoutPreviewChange?.({
        mountType,
        cutout: currentCutoutSpec,
      });
    } else {
      onCutoutPreviewChange?.(null);
    }
  }, [
    variantEditor,
    geometryType,
    selectedBehaviour,
    mountType,
    currentCutoutSpec,
    onCutoutPreviewChange,
  ]);

  useEffect(() => {
    if (variantEditor) return;
    if (geometryType === 'parametric') {
      onParametricPreviewChange?.({
        definition: parametricDef,
        values: parametricPreviewValues,
      });
    } else {
      onParametricPreviewChange?.(null);
    }
  }, [variantEditor, geometryType, parametricDef, parametricPreviewValues, onParametricPreviewChange]);

  const handleSelectGeometryType = (nextType: GeometryType) => {
    setGeometryType(nextType);
    if (nextType === 'parametric') {
      if (selectedBehaviour === 'countertop') {
        setSelectedBehaviour('counter');
      }
      onParametricPreviewChange?.({
        definition: parametricDef,
        values: parametricPreviewValues,
      });
    } else {
      onParametricPreviewChange?.(null);
      if (pickedFile) {
        onPreviewUriChange?.(pickedFile.uri);
      } else if (fileURL && resolveGeometryType(undefined, fileURL) === 'glb') {
        onPreviewUriChange?.(fileURL);
      } else {
        onPreviewUriChange?.(null);
      }
    }
  };

  useEffect(() => {
    onModelUnitChange?.(modelUnit);
  }, [modelUnit, onModelUnitChange]);

  useEffect(() => {
    if (geometryType !== 'glb') {
      onDimensionsChange?.(undefined);
      return;
    }
    const sx = parseNumericDraft(sizeX, 0);
    const sy = parseNumericDraft(sizeY, 0);
    const sz = parseNumericDraft(sizeZ, 0);
    if (sx > 0 && sy > 0 && sz > 0) {
      onDimensionsChange?.([sx, sy, sz]);
    } else {
      onDimensionsChange?.(undefined);
    }
  }, [geometryType, sizeX, sizeY, sizeZ, onDimensionsChange]);

  useEffect(() => {
    if (geometryType !== 'glb' || !measuredDimensions) return;

    if (pendingAutoDetectUnitRef.current) {
      pendingAutoDetectUnitRef.current = false;
      const currentScale = getModelUnitScale(modelUnit);
      const rawExtents: [number, number, number] = [
        measuredDimensions[0] / currentScale,
        measuredDimensions[1] / currentScale,
        measuredDimensions[2] / currentScale,
      ];
      const suggested = suggestModelUnitFromBoundingSize(rawExtents);
      if (suggested !== modelUnit) {
        setModelUnit(suggested);
        return;
      }
    }

    if (isNewGlbUploadRef.current && !hasManualSizeEditsRef.current) {
      setSizeX(String(measuredDimensions[0]));
      setSizeY(String(measuredDimensions[1]));
      setSizeZ(String(measuredDimensions[2]));
    }
  }, [geometryType, measuredDimensions, modelUnit]);

  useEffect(() => {
    if (
      geometryType === 'glb' &&
      selectedBehaviour === 'countertop' &&
      !hasInitializedCutoutFromModelRef.current &&
      measuredDimensions
    ) {
      hasInitializedCutoutFromModelRef.current = true;
      const round3 = (n: number) => Math.round(n * 1000) / 1000;
      const w = Math.max(0.05, round3(measuredDimensions[0] * 0.92));
      const d = Math.max(0.05, round3(measuredDimensions[2] * 0.92));
      setCutoutWidth(String(w));
      setCutoutDepth(String(d));
    }
  }, [geometryType, selectedBehaviour, measuredDimensions]);

  const handlePickFile = async () => {
    const file = await DocumentPicker.getDocumentAsync({
      type: '*/*',
      copyToCacheDirectory: true,
    });
    if (file.canceled) return;
    pendingAutoDetectUnitRef.current = true;
    isNewGlbUploadRef.current = true;
    hasManualSizeEditsRef.current = false;
    setPickedFile({
      uri: file.assets[0].uri,
      name: file.assets[0].name,
    });
    onPreviewUriChange?.(file.assets[0].uri);
  };

  const handleSave = async () => {
    const materialBreakdown = readMaterialPartDrafts(partDrafts);
    if (materialBreakdown.error) { Alert.alert('Despiece', materialBreakdown.error); return; }
    const budget = readBudgetEntryDrafts(budgetDrafts);
    if (budget.error) { Alert.alert('Presupuesto', budget.error); return; }
    if (!name.trim()) {
      Alert.alert('Validation', 'Name is required.');
      return;
    }
    if (!isEdit && !backendUserId) {
      Alert.alert('Validation', 'You must be logged in to create objects.');
      return;
    }

    if (geometryType === 'parametric') {
      const validation = validateParametricDefinition(parametricDef);
      if (!validation.valid) {
        const firstErr =
          validation.generalErrors[0] ??
          Object.values(validation.variableErrors)[0] ??
          Object.values(validation.boardErrors)[0]?.[0] ??
          'La definición paramétrica tiene errores.';
        Alert.alert('Modelo paramétrico inválido', firstErr);
        return;
      }
    }

    setSaving(true);
    try {
      let finalUrl = fileURL.trim();
      let finalSizeX = sizeX.trim() || (measuredDimensions ? String(measuredDimensions[0]) : '1');
      let finalSizeY = sizeY.trim() || (measuredDimensions ? String(measuredDimensions[1]) : '1');
      let finalSizeZ = sizeZ.trim() || (measuredDimensions ? String(measuredDimensions[2]) : '1');
      let finalParts = materialBreakdown.parts;
      let savedParametricDef: ParametricModelDefinition | undefined;

      if (geometryType === 'parametric') {
        const defaultEvaluated = evaluateParametricModel(parametricDef);
        finalSizeX = String(defaultEvaluated.dimensionsMeters[0]);
        finalSizeY = String(defaultEvaluated.dimensionsMeters[1]);
        finalSizeZ = String(defaultEvaluated.dimensionsMeters[2]);
        savedParametricDef = parametricDef;

        const serializedNow = JSON.stringify(parametricDef);
        const canReuseExistingUrl =
          !!finalUrl &&
          resolveGeometryType(undefined, finalUrl) === 'parametric' &&
          loadedParametricSnapshotRef.current === serializedNow;

        if (!canReuseExistingUrl) {
          const slug = name
            .trim()
            .toLowerCase()
            .replace(/[^a-z0-9_-]+/g, '_')
            .replace(/^_+|_+$/g, '') || 'parametric_model';
          finalUrl = await uploadBytesToFirebase(
            serializeParametricDefinitionBytes(parametricDef),
            'application/json',
            'models',
            `${slug}.json`
          );
          loadedParametricSnapshotRef.current = serializedNow;
        }

        if (finalParts.length === 0) {
          finalParts = parametricBoardsToMaterialParts(defaultEvaluated.boards);
        }
      } else if (pickedFile) {
        finalUrl = await uploadFileToFirebase(
          pickedFile.uri,
          'models',
          pickedFile.name
        );
      }

      if (geometryType === 'parametric' && selectedBehaviour === 'countertop') {
        Alert.alert('Validación', 'Los anafes y bachas sobre mesada solo se admiten como archivos 3D (.glb).');
        setSaving(false);
        return;
      }

      const manualProps = objectProperties.trim();
      const parts: string[] = [];
      if (geometryType === 'parametric') {
        parts.push('geometryType:parametric');
      } else {
        if (parsedInitial.hadExplicitGlb) {
          parts.push('geometryType:glb');
        }
        const unitSeg = serializeModelUnitSegment(modelUnit);
        if (unitSeg) parts.push(unitSeg);
      }
      if (selectedBehaviour) {
        parts.push(`moving-behavior:${selectedBehaviour}`);
      }
      if (geometryType === 'glb' && selectedBehaviour === 'countertop') {
        parts.push(`mount-type:${mountType}`);
        const cutoutSeg = serializeCutoutSegment(currentCutoutSpec);
        if (cutoutSeg) parts.push(cutoutSeg);
      } else if (selectedBehaviour !== 'countertop' && currentCountertopSurfaceSpec) {
        const surfaceSeg = serializeCountertopSurfaceSegment(currentCountertopSurfaceSpec);
        if (surfaceSeg) parts.push(surfaceSeg);
      }
      if (manualProps) {
        parts.push(manualProps);
      }

      const result = await onSave(
        {
          name: name.trim(),
          creatorId: initial?.creatorId ?? backendUserId ?? '',
          categoryId: categoryId || null,
          fileURL: finalUrl,
          sizeX: finalSizeX,
          sizeY: finalSizeY,
          sizeZ: finalSizeZ,
          objectProperties: parts.join(';'),
          budgetEntries: budget.entries,
          materialParts: finalParts,
          isPublic,
          geometryType,
          parametricDefinition: savedParametricDef,
        },
        isEdit
      );

      if (
        geometryType === 'parametric' &&
        isEdit &&
        objectId &&
        pendingVarRenamesRef.current.length > 0
      ) {
        const pendingRenames = [...pendingVarRenamesRef.current];
        const version = await fetchObjectVersion(objectId);
        const variants =
          version.variants ?? (await fetchObjectVariants(objectId, version.version));
        for (const variant of variants) {
          if (!isVariantParametric(variant) || !variant.fileURL) continue;
          const variantDef = await loadParametricModelFromUri(variant.fileURL);
          const renamed = applyParametricVariableRenames(variantDef, pendingRenames);
          if (!renamed.changed) continue;
          const variantSlug =
            variant.name
              .trim()
              .toLowerCase()
              .replace(/[^a-z0-9_-]+/g, '_')
              .replace(/^_+|_+$/g, '') || 'parametric_variant';
          const nextVariantUrl = await uploadBytesToFirebase(
            serializeParametricDefinitionBytes(renamed.definition),
            'application/json',
            'models',
            `${variantSlug}.json`
          );
          await updateObjectVariant(variant.id, { fileUrl: nextVariantUrl });
          clearParametricDefinitionCache(variant.fileURL);
        }
        pendingVarRenamesRef.current = [];
        setVariantsReloadKey((k) => k + 1);
      }

      setSaving(false);
      if (result?.slotAssignment) {
      } else {
        onClose();
      }
    } catch (error) {
      Alert.alert('Error', error instanceof Error ? error.message : 'No se pudieron guardar los cambios.');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = () => {
    if (!onDelete) return;
    const message = 'Are you sure you want to delete this object?';
    if (Platform.OS === 'web') {
      if (window.confirm(message)) onDelete();
    } else {
      Alert.alert('Delete Object', message, [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: () => onDelete(),
        },
      ]);
    }
  };

  const handleRegenerateThumbnail = async () => {
    if (!onRegenerateThumbnail) return;
    setRegenerating(true);
    try {
      await onRegenerateThumbnail();
    } catch {
      // error handled by caller
    } finally {
      setRegenerating(false);
    }
  };

  const availableCategories = categories.filter(
    (c) => c.parentCategoryId === null || c.id !== categoryId
  );

  const handleRequestPublicChange = (value: boolean) => {
    if (!value) {
      setPendingPublicValue(false);
      return;
    }
    setPendingPublicValue(true);
  };

  const confirmPublicChange = () => {
    if (pendingPublicValue !== null) {
      setIsPublic(pendingPublicValue);
    }
    setPendingPublicValue(null);
  };

  const inputsDisabled = disabled || saving;

  const tabs = [
    { key: 'general', label: 'General' },
    { key: 'model', label: 'Modelo 3D' },
    { key: 'parts', label: 'Despiece' },
    { key: 'costs', label: 'Extras' },
    { key: 'variants', label: 'Variantes' },
    { key: 'materials', label: 'Materiales' },
  ];

  const renderChips = (
    options: { id: string; label: string }[],
    value: string,
    onChange: (id: string) => void
  ) => (
    <View style={formStyles.chipRow}>
      {[{ id: '', label: 'Ninguno' }, ...options].map((option) => {
        const active = value === option.id;
        return (
          <Pressable
            key={option.id || 'none'}
            style={[formStyles.chip, active && formStyles.chipActive]}
            onPress={() => onChange(option.id)}
          >
            <Text style={[formStyles.chipText, active && formStyles.chipTextActive]}>{option.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );

  const renderSizeField = (label: string, value: string, onChange: (value: string) => void) => (
    <View style={[formStyles.field, formStyles.rowItem]}>
      <Text style={formStyles.label}>{label}</Text>
      <TextInput
        style={[formStyles.input, inputsDisabled && formStyles.inputDisabled]}
        value={value}
        onChangeText={onChange}
        keyboardType="decimal-pad"
        placeholder="1.0"
        editable={!inputsDisabled}
      />
    </View>
  );

  const renderGeneral = () => (
    <>
      <View style={formStyles.field}>
        <Text style={formStyles.label}>Nombre *</Text>
        <TextInput
          style={[formStyles.input, inputsDisabled && formStyles.inputDisabled]}
          value={name}
          onChangeText={setName}
          placeholder="Nombre del módulo"
          editable={!inputsDisabled}
        />
      </View>
      <View style={formStyles.field}>
        <Text style={formStyles.label}>Categoría</Text>
        {renderChips(
          availableCategories.map((cat) => ({ id: cat.id, label: cat.categoryName })),
          categoryId,
          setCategoryId
        )}
      </View>
      <View style={formStyles.field}>
        <Text style={formStyles.label}>Comportamiento de movimiento</Text>
        {renderChips(
          KNOWN_BEHAVIOURS.filter(
            (b) => !(geometryType === 'parametric' && b.id === 'countertop')
          ),
          selectedBehaviour,
          setSelectedBehaviour
        )}
      </View>
      {geometryType === 'glb' && selectedBehaviour === 'countertop' && (
        <View style={styles.countertopSectionCard}>
          <Text style={styles.countertopSectionTitle}>
            Configuración de anafe / bacha sobre mesada
          </Text>
          <Text style={formStyles.hint}>
            Calibrá el tipo de montaje y el hueco de calado. La guía translúcida en la vista previa 3D se actualiza en tiempo real.
          </Text>

          <View style={formStyles.field}>
            <Text style={formStyles.label}>Tipo de montaje</Text>
            <View style={formStyles.chipRow}>
              {[
                { id: 'top-mount' as const, label: 'Sobre mesada (Top-mount)' },
                { id: 'under-mount' as const, label: 'Bajo mesada (Under-mount)' },
              ].map((opt) => {
                const active = mountType === opt.id;
                return (
                  <Pressable
                    key={opt.id}
                    style={[formStyles.chip, active && formStyles.chipActive]}
                    onPress={() => setMountType(opt.id)}
                    disabled={inputsDisabled}
                  >
                    <Text style={[formStyles.chipText, active && formStyles.chipTextActive]}>
                      {opt.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>

          <View style={formStyles.field}>
            <Text style={formStyles.label}>Forma del calado</Text>
            <View style={formStyles.chipRow}>
              {[
                { id: 'rect' as const, label: 'Rectangular' },
                { id: 'roundedRect' as const, label: 'Rectángulo redondeado' },
                { id: 'circle' as const, label: 'Circular' },
              ].map((opt) => {
                const active = cutoutShape === opt.id;
                return (
                  <Pressable
                    key={opt.id}
                    style={[formStyles.chip, active && formStyles.chipActive]}
                    onPress={() => setCutoutShape(opt.id)}
                    disabled={inputsDisabled}
                  >
                    <Text style={[formStyles.chipText, active && formStyles.chipTextActive]}>
                      {opt.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>

          <View style={formStyles.row}>
            {renderSizeField(
              cutoutShape === 'circle' ? 'Diámetro (m)' : 'Ancho calado X (m)',
              cutoutWidth,
              setCutoutWidth
            )}
            {cutoutShape !== 'circle' &&
              renderSizeField('Prof. calado Z (m)', cutoutDepth, setCutoutDepth)}
            {cutoutShape === 'roundedRect' &&
              renderSizeField('Radio esquina (m)', cutoutCornerRadius, setCutoutCornerRadius)}
          </View>

          <View style={formStyles.row}>
            {renderSizeField('Alto caja calado (m)', cutoutHeight, setCutoutHeight)}
            {renderSizeField('Desplazamiento Y (m)', cutoutOffsetY, setCutoutOffsetY)}
          </View>

          <View style={formStyles.row}>
            {renderSizeField('Desplazamiento X (m)', cutoutOffsetX, setCutoutOffsetX)}
            {renderSizeField('Desplazamiento Z (m)', cutoutOffsetZ, setCutoutOffsetZ)}
          </View>

          {(() => {
            const parsedSizeY = parseNumericDraft(sizeY, 0);
            const h = currentCutoutSpec.height ?? 0.035;
            const oy = currentCutoutSpec.offsetY ?? 0;
            const countertopTopLocalY =
              mountType === 'under-mount' ? parsedSizeY - oy + h : -oy;
            const aboveCm = Math.max(0, parsedSizeY - countertopTopLocalY) * 100;
            const belowCm = Math.max(0, countertopTopLocalY) * 100;
            return (
              <View style={formStyles.field}>
                <Text style={formStyles.label}>
                  Posición vertical respecto a la mesada
                </Text>
                {parsedSizeY > 0 && (
                  <View style={formStyles.chipRow}>
                    <Pressable
                      style={formStyles.chip}
                      onPress={() => setCutoutOffsetY('0')}
                    >
                      <Text style={formStyles.chipText}>Por defecto (0)</Text>
                    </Pressable>
                    <Pressable
                      style={formStyles.chip}
                      onPress={() =>
                        setCutoutOffsetY(
                          String(Math.round(-(parsedSizeY / 2) * 1000) / 1000)
                        )
                      }
                    >
                      <Text style={formStyles.chipText}>Mitad</Text>
                    </Pressable>
                    <Pressable
                      style={formStyles.chip}
                      onPress={() =>
                        setCutoutOffsetY(
                          String(Math.round(-parsedSizeY * 1000) / 1000)
                        )
                      }
                    >
                      <Text style={formStyles.chipText}>Al ras superior</Text>
                    </Pressable>
                  </View>
                )}
                {parsedSizeY > 0 && (
                  <Text style={formStyles.hint}>
                    Sobre mesada: {aboveCm.toFixed(1)} cm · Bajo mesada:{' '}
                    {belowCm.toFixed(1)} cm (negativo hunde el objeto)
                  </Text>
                )}
              </View>
            );
          })()}
        </View>
      )}
      <Toggle
        label="Compartir en la comunidad (público)"
        value={isPublic}
        onValueChange={handleRequestPublicChange}
      />
    </>
  );

  const renderModel = () => {
    const defaultEvaluatedDims =
      geometryType === 'parametric'
        ? evaluateParametricModel(parametricDef).dimensionsMeters
        : null;
    const parametricModified =
      geometryType === 'parametric' &&
      loadedParametricSnapshotRef.current !== JSON.stringify(parametricDef);

    return (
      <>
        <View style={formStyles.field}>
          <Text style={formStyles.label}>Tipo de modelo</Text>
          <View style={formStyles.chipRow}>
            <Pressable
              style={[formStyles.chip, geometryType === 'glb' && formStyles.chipActive]}
              onPress={() => handleSelectGeometryType('glb')}
              disabled={inputsDisabled}
            >
              <Text style={[formStyles.chipText, geometryType === 'glb' && formStyles.chipTextActive]}>
                Archivo 3D (.glb)
              </Text>
            </Pressable>
            <Pressable
              style={[formStyles.chip, geometryType === 'parametric' && formStyles.chipActive]}
              onPress={() => handleSelectGeometryType('parametric')}
              disabled={inputsDisabled}
            >
              <Text style={[formStyles.chipText, geometryType === 'parametric' && formStyles.chipTextActive]}>
                Paramétrico (Placas)
              </Text>
            </Pressable>
          </View>
        </View>

        {geometryType === 'glb' ? (
          <>
            <View style={formStyles.field}>
              <Text style={formStyles.label}>Archivo del modelo</Text>
              <View style={styles.fileRow}>
                <View style={styles.fileInfo}>
                  <Text
                    style={[styles.fileInfoText, (pickedFile ?? fileURL) && styles.fileInfoTextLoaded]}
                    numberOfLines={1}
                  >
                    {pickedFile
                      ? `Seleccionado: ${pickedFile.name}`
                      : fileURL
                        ? '\u2713 Archivo cargado'
                        : 'Sin archivo'}
                  </Text>
                  {pickedFile && (
                    <Pressable
                      onPress={() => {
                        setPickedFile(null);
                        onPreviewUriChange?.(null);
                      }}
                      hitSlop={8}
                      style={styles.clearButton}
                    >
                      <Text style={styles.clearButtonLabel}>{'\u2715'}</Text>
                    </Pressable>
                  )}
                </View>
                <Pressable style={styles.pickButton} onPress={handlePickFile} disabled={saving}>
                  <Text style={styles.pickButtonLabel}>{pickedFile || fileURL ? 'Cambiar' : 'Elegir'}</Text>
                </Pressable>
              </View>
            </View>
            <View style={styles.unitSectionCard}>
              <Text style={styles.unitSectionTitle}>Unidad del modelo (.glb)</Text>
              <View style={styles.unitSegmentedRow}>
                {(['mm', 'cm', 'm'] as ModelUnit[]).map((u) => {
                  const active = modelUnit === u;
                  return (
                    <Pressable
                      key={u}
                      style={[styles.unitSegmentBtn, active && styles.unitSegmentBtnActive]}
                      onPress={() => setModelUnit(u)}
                    >
                      <Text style={[styles.unitSegmentText, active && styles.unitSegmentTextActive]}>
                        {u}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
              {measuredDimensions && (
                <Text style={styles.measuredReadout}>
                  Modelo 3D: {measuredDimensions[0]} × {measuredDimensions[1]} × {measuredDimensions[2]} m
                </Text>
              )}
            </View>
            <View style={styles.collisionSectionCard}>
              <View style={styles.collisionHeaderRow}>
                <Text style={styles.collisionSectionTitle}>Caja de encastre y colisión (m)</Text>
                {measuredDimensions && (
                  <Pressable
                    style={styles.fitToModelBtn}
                    onPress={() => {
                      hasManualSizeEditsRef.current = false;
                      setSizeX(String(measuredDimensions[0]));
                      setSizeY(String(measuredDimensions[1]));
                      setSizeZ(String(measuredDimensions[2]));
                    }}
                  >
                    <Text style={styles.fitToModelBtnText}>Ajustar al modelo 3D</Text>
                  </Pressable>
                )}
              </View>
              <Text style={formStyles.hint}>
                Define los límites de encastre y colisión en metros. No escala el modelo 3D.
              </Text>
              <View style={formStyles.row}>
                {renderSizeField('Ancho (X)', sizeX, (v) => {
                  hasManualSizeEditsRef.current = true;
                  setSizeX(v);
                })}
                {renderSizeField('Alto (Y)', sizeY, (v) => {
                  hasManualSizeEditsRef.current = true;
                  setSizeY(v);
                })}
                {renderSizeField('Prof. (Z)', sizeZ, (v) => {
                  hasManualSizeEditsRef.current = true;
                  setSizeZ(v);
                })}
              </View>
            </View>
          </>
        ) : parametricLoading ? (
          <Text style={formStyles.hint}>Cargando definición paramétrica…</Text>
        ) : (
          <>
            {parametricLoadError && (
              <Text style={styles.parametricErrorText}>{parametricLoadError}</Text>
            )}
            <ParametricModelEditor
              definition={parametricDef}
              previewValues={parametricPreviewValues}
              onChange={setParametricDef}
              onPreviewValuesChange={setParametricPreviewValues}
              onVariableRenamed={(oldKey, newKey) => {
                pendingVarRenamesRef.current.push({ from: oldKey, to: newKey });
              }}
              onHighlightSlot={onHighlightSlot}
              slotTypes={modelSlotTypes}
              materialTypes={materialTypes}
              disabled={inputsDisabled}
            />
            {defaultEvaluatedDims && (
              <View style={formStyles.field}>
                <Text style={formStyles.label}>Dimensiones por defecto (m)</Text>
                <Text style={formStyles.hint}>
                  {defaultEvaluatedDims[0].toFixed(3)} × {defaultEvaluatedDims[1].toFixed(3)} × {defaultEvaluatedDims[2].toFixed(3)} m
                </Text>
              </View>
            )}
          </>
        )}

        {selectedBehaviour !== 'countertop' && (
          <View style={styles.countertopSectionCard}>
            <View style={styles.collisionHeaderRow}>
              <Text style={styles.countertopSectionTitle}>
                Superficie de mesada
              </Text>
              {countertopSurfaceEnabled && (
                <Pressable
                  style={styles.fitToModelBtn}
                  onPress={handleResetCountertopSurfaceToDims}
                  disabled={inputsDisabled}
                >
                  <Text style={styles.fitToModelBtnText}>Ajustar a medidas</Text>
                </Pressable>
              )}
            </View>
            <Text style={formStyles.hint}>
              Definí la superficie plana de apoyo y calado para bachas o anafes. Ajustá Alto (Y) desde la base del módulo para evitar el zócalo o alzada trasera.
            </Text>
            <Toggle
              label="Habilitar superficie de mesada"
              value={countertopSurfaceEnabled}
              onValueChange={handleToggleCountertopSurface}
            />
            {countertopSurfaceEnabled && (
              <>
                <View style={formStyles.row}>
                  {renderSizeField('Ancho (X) (m)', ctSurfaceWidth, setCtSurfaceWidth)}
                  {renderSizeField('Prof. (Z) (m)', ctSurfaceDepth, setCtSurfaceDepth)}
                  {renderSizeField('Alto Y (m)', ctSurfaceHeight, setCtSurfaceHeight)}
                </View>
                <View style={formStyles.row}>
                  {renderSizeField('Desplazamiento X (m)', ctSurfaceOffsetX, setCtSurfaceOffsetX)}
                  {renderSizeField('Desplazamiento Z (m)', ctSurfaceOffsetZ, setCtSurfaceOffsetZ)}
                </View>
              </>
            )}
          </View>
        )}

        {isEdit && !!onRegenerateThumbnail && (
          <Pressable
            style={[
              styles.regenerateButton,
              (regenerating || pickedFile || parametricModified) && styles.regenerateButtonDisabled,
            ]}
            onPress={handleRegenerateThumbnail}
            disabled={regenerating || saving || !!pickedFile || parametricModified}
          >
            <Text style={styles.regenerateButtonLabel}>
              {regenerating ? 'Regenerando miniatura…' : 'Regenerar miniatura'}
            </Text>
          </Pressable>
        )}
      </>
    );
  };

  const handleSyncPartsFromParametric = () => {
    const evaluated = evaluateParametricModel(parametricDef);
    const derived = parametricBoardsToMaterialParts(evaluated.boards);
    setPartDrafts(materialPartDrafts(derived));
  };

  const renderTab = () => {
    if (tab === 'general') return renderGeneral();
    if (tab === 'model') return renderModel();
    if (tab === 'parts') {
      const derivedSlots =
        geometryType === 'parametric'
          ? evaluateParametricModel(parametricDef).slots
          : [];
      const effectiveSlots = budgetSlots.length > 0 ? budgetSlots : derivedSlots;
      return (
        <>
          {geometryType === 'parametric' && (
            <View style={styles.syncPartsBox}>
              <Text style={formStyles.hint}>
                En los módulos paramétricos, el despiece en proyectos se calcula dinámicamente desde cada placa. También podés generar una copia base acá.
              </Text>
              <Pressable
                style={styles.syncPartsButton}
                onPress={handleSyncPartsFromParametric}
                disabled={inputsDisabled}
              >
                <Text style={styles.syncPartsButtonText}>Generar despiece desde placas</Text>
              </Pressable>
            </View>
          )}
          <MaterialPartsEditor drafts={partDrafts} onChange={setPartDrafts} slots={effectiveSlots} disabled={inputsDisabled} />
        </>
      );
    }
    if (tab === 'costs') {
      return (
        <>
          <Text style={[formStyles.label, styles.costsTitle]}>Costos adicionales del módulo</Text>
          <Text style={[formStyles.hint, styles.costsHint]}>Los materiales definidos en Despiece se calculan por m². Los conceptos vinculados a esos mismos slots se reemplazan para evitar duplicarlos. Los costos fijos siempre se suman.</Text>
          <BudgetEntriesEditor drafts={budgetDrafts} onChange={setBudgetDrafts} slots={budgetSlots} disabled={inputsDisabled} />
        </>
      );
    }
    if (tab === 'variants') {
      return isEdit && objectId ? (
        <ObjectVariantsSection
          objectId={objectId}
          creatorId={initial?.creatorId}
          currentMaterialParts={variantBaseParts}
          disabled={inputsDisabled}
          reloadKey={variantsReloadKey}
          onPreviewVariantsChange={onPreviewVariantsChange}
          onEditVariant={(variant, version) => {
            onPreviewVariantsChange?.([]);
            setVariantEditor({ variant, version });
          }}
        />
      ) : (
        <Text style={formStyles.hint}>Guardá el módulo para configurar sus accesorios y variantes.</Text>
      );
    }
    return isEdit && objectId
      ? <ModelSlotsSection objectId={objectId} materialTypes={materialTypes ?? []} disabled={disabled} onHighlightSlot={onHighlightSlot} />
      : <Text style={formStyles.hint}>Guardá el modelo 3D para descubrir y asignar los materiales de sus slots.</Text>;
  };

  const restoreBasePreview = () => {
    if (geometryType === 'parametric') {
      onParametricPreviewChange?.({
        definition: parametricDef,
        values: parametricPreviewValues,
      });
      onPreviewUriChange?.(fileURL || null);
    } else {
      onParametricPreviewChange?.(null);
      if (pickedFile) {
        onPreviewUriChange?.(pickedFile.uri);
      } else if (fileURL && resolveGeometryType(undefined, fileURL) === 'glb') {
        onPreviewUriChange?.(fileURL);
      } else {
        onPreviewUriChange?.(null);
      }
    }
  };

  const variantBaseParts = React.useMemo(() => {
    const manualParts = readMaterialPartDrafts(partDrafts).parts;
    if (manualParts.length > 0) return manualParts;
    if (geometryType === 'parametric') {
      return parametricBoardsToMaterialParts(evaluateParametricModel(parametricDef).boards);
    }
    return [];
  }, [partDrafts, geometryType, parametricDef]);

  const variantEffectiveSlots = React.useMemo(() => {
    const map = new Map<number, string>();
    for (const s of budgetSlots) map.set(s.slot, s.displayName);
    if (geometryType === 'parametric') {
      for (const s of evaluateParametricModel(parametricDef).slots) {
        if (!map.has(s.slot)) map.set(s.slot, s.displayName);
      }
    }
    return [...map.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([slot, displayName]) => ({ slot, displayName }));
  }, [budgetSlots, geometryType, parametricDef]);

  return (
    <>
      {variantEditor && objectId ? (
        <ObjectVariantEditor
          objectId={objectId}
          version={variantEditor.version}
          variant={variantEditor.variant}
          baseParts={variantBaseParts}
          baseEntries={readBudgetEntryDrafts(budgetDrafts).entries}
          slots={variantEffectiveSlots}
          materialTypes={materialTypes}
          baseParametricDefinition={geometryType === 'parametric' ? parametricDef : undefined}
          onPreviewUriChange={onPreviewUriChange}
          onParametricPreviewChange={onParametricPreviewChange}
          onHighlightSlot={onHighlightSlot}
          onClose={() => {
            setVariantEditor(null);
            restoreBasePreview();
          }}
          onSaved={() => {
            setVariantEditor(null);
            restoreBasePreview();
            setVariantsReloadKey((k) => k + 1);
          }}
        />
      ) : (
      <FormPanel
        title={isEdit ? 'Editar módulo' : 'Nuevo módulo'}
        tabs={tabs}
        activeTab={tab}
        onTabChange={(key) => setTab(key as typeof tab)}
        primaryAction={{ label: saving ? 'Guardando...' : 'Guardar', onPress: handleSave, disabled: inputsDisabled }}
        secondaryAction={{ label: 'Cancelar', onPress: onClose, disabled: saving }}
        dangerAction={isEdit && onDelete ? { label: 'Eliminar', onPress: handleDelete, disabled: inputsDisabled } : undefined}
      >
        {renderTab()}
      </FormPanel>
      )}

      <Modal
        visible={pendingPublicValue !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setPendingPublicValue(null)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>
              {pendingPublicValue ? 'Hacer público el objeto' : 'Hacer privado el objeto'}
            </Text>
            <Text style={styles.modalText}>
              {pendingPublicValue
                ? 'Este objeto será visible para la comunidad y otros usuarios podrán clonarlo o agregarlo como acceso directo. ¿Continuar?'
                : 'Este objeto dejará de ser visible para la comunidad. ¿Continuar?'}
            </Text>
            <View style={styles.modalActions}>
              <Pressable
                style={[styles.modalButton, styles.modalButtonSecondary]}
                onPress={() => setPendingPublicValue(null)}
              >
                <Text style={styles.modalButtonTextSecondary}>Cancelar</Text>
              </Pressable>
              <Pressable
                style={[styles.modalButton, styles.modalButtonPrimary]}
                onPress={confirmPublicChange}
              >
                <Text style={styles.modalButtonTextPrimary}>Confirmar</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  costsTitle: {
    marginBottom: 6,
  },
  costsHint: {
    marginBottom: 12,
  },
  fileRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  fileInfo: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    height: 44,
    borderColor: COLORS.border,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 12,
    backgroundColor: COLORS.bgAlt,
  },
  fileInfoText: {
    flex: 1,
    fontSize: 13,
    color: COLORS.textFaint,
  },
  fileInfoTextLoaded: {
    color: '#16a34a',
  },
  clearButton: {
    marginLeft: 4,
    padding: 2,
  },
  clearButtonLabel: {
    fontSize: 14,
    color: COLORS.textMuted,
  },
  pickButton: {
    height: 44,
    paddingHorizontal: 16,
    borderRadius: 8,
    backgroundColor: COLORS.primary,
    justifyContent: 'center',
    alignItems: 'center',
  },
  pickButtonLabel: {
    color: COLORS.white,
    fontSize: 13,
    fontWeight: '700',
  },
  regenerateButton: {
    borderRadius: 8,
    paddingVertical: 12,
    alignItems: 'center',
    backgroundColor: COLORS.primarySoft,
    borderWidth: 1,
    borderColor: COLORS.primary,
  },
  regenerateButtonDisabled: {
    opacity: 0.5,
  },
  regenerateButtonLabel: {
    color: COLORS.primary,
    fontSize: 14,
    fontWeight: '600',
  },
  parametricErrorText: {
    fontSize: 12,
    color: COLORS.dangerStrong,
    marginBottom: 8,
  },
  unitSectionCard: {
    marginTop: 10,
    padding: 12,
    borderRadius: 10,
    backgroundColor: '#f8fafc',
    borderWidth: 1,
    borderColor: '#e2e8f0',
    gap: 8,
  },
  unitSectionTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: '#0f172a',
  },
  unitSegmentedRow: {
    flexDirection: 'row',
    gap: 6,
  },
  unitSegmentBtn: {
    flex: 1,
    paddingVertical: 7,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    backgroundColor: '#ffffff',
    alignItems: 'center',
  },
  unitSegmentBtnActive: {
    backgroundColor: '#0f172a',
    borderColor: '#0f172a',
  },
  unitSegmentText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#334155',
  },
  unitSegmentTextActive: {
    color: '#ffffff',
  },
  measuredReadout: {
    fontSize: 12,
    fontWeight: '600',
    color: '#334155',
  },
  collisionSectionCard: {
    marginTop: 10,
    padding: 12,
    borderRadius: 10,
    backgroundColor: '#eff6ff',
    borderWidth: 1,
    borderColor: '#bfdbfe',
    gap: 6,
  },
  collisionHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  collisionSectionTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: '#1e3a8a',
  },
  fitToModelBtn: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 6,
    backgroundColor: '#2563eb',
  },
  fitToModelBtnText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#ffffff',
  },
  countertopSectionCard: {
    backgroundColor: COLORS.bgAlt,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 10,
    padding: 12,
    gap: 10,
    marginBottom: 12,
  },
  countertopSectionTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: COLORS.textHeading,
  },
  syncPartsBox: {
    marginBottom: 12,
    gap: 8,
  },
  syncPartsButton: {
    alignSelf: 'flex-start',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
    backgroundColor: COLORS.primarySoft,
    borderWidth: 1,
    borderColor: COLORS.primaryBorder,
  },
  syncPartsButtonText: {
    fontSize: 12,
    fontWeight: '700',
    color: COLORS.primary,
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.4)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
  },
  modalCard: {
    width: '100%',
    maxWidth: 420,
    backgroundColor: 'white',
    borderRadius: 16,
    padding: 24,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.25,
    shadowRadius: 10,
    elevation: 10,
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: '700',
    color: '#111827',
    marginBottom: 12,
  },
  modalText: {
    fontSize: 14,
    color: '#4b5563',
    lineHeight: 20,
    marginBottom: 20,
  },
  modalActions: {
    flexDirection: 'row',
    gap: 10,
    justifyContent: 'flex-end',
  },
  modalButton: {
    paddingVertical: 10,
    paddingHorizontal: 18,
    borderRadius: 8,
  },
  modalButtonPrimary: {
    backgroundColor: '#2563eb',
  },
  modalButtonSecondary: {
    backgroundColor: '#f3f4f6',
  },
  modalButtonTextPrimary: {
    color: '#fff',
    fontSize: 14,
    fontWeight: '600',
  },
  modalButtonTextSecondary: {
    color: '#374151',
    fontSize: 14,
    fontWeight: '600',
  },
});

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import { COLORS, RADII } from '../../../constants/theme';
import FormPanel, { formStyles } from '../FormPanel';
import Toggle from '../../Toggle';
import BudgetEntriesEditor, { budgetEntryDrafts, readBudgetEntryDrafts } from '../../DesignScreen/Budget/BudgetEntriesEditor';
import MaterialPartsEditor, { materialPartDrafts, readMaterialPartDrafts } from './MaterialPartsEditor';
import ParametricModelEditor from './ParametricModelEditor';
import { useAuth } from '../../../services/AuthContext';
import { uploadBytesToFirebase, uploadFileToFirebase } from '../../../services/firebaseSetup';
import {
  createObjectMaterialType,
  createObjectVariant,
  MaterialType,
  updateObjectVariant,
} from '../../../services/api';
import { ModelBudgetEntry } from '../../../services/budget';
import { MaterialPart } from '../../../services/materialParts';
import {
  createDefaultParametricDefinition,
  evaluateParametricModel,
  GeometryType,
  ParametricModelDefinition,
  resolveGeometryType,
  validateParametricDefinition,
} from '../../../services/parametricModel';
import {
  loadParametricModelFromUri,
  serializeParametricDefinitionBytes,
} from '../../../services/parametricLoader';
import {
  BudgetEntriesDelta,
  defaultHandleGroupLabel,
  isHandleVariantGroup,
  MaterialPartsDelta,
  normalizeHandleKey,
  normalizeHandlePosition,
  ObjectVariant,
  parseVariantProperties,
  serializeVariantProperties,
  stripHandlePositionSuffix,
} from '../../../services/variants';

type VariantTab = 'general' | 'model' | 'parts' | 'costs';

function buildInitialVariantParametricDef(
  baseDef?: ParametricModelDefinition
): ParametricModelDefinition {
  if (!baseDef) return createDefaultParametricDefinition();
  const units = baseDef.units;
  const thicknessVar = baseDef.variables.find((v) => v.key === 'thickness');
  const widthVar = baseDef.variables.find((v) => v.key === 'width');
  const depthVar = baseDef.variables.find((v) => v.key === 'depth');
  return {
    schemaVersion: 1,
    units,
    variables: baseDef.variables.map((v) => ({ ...v })),
    slots: baseDef.slots ? baseDef.slots.map((s) => ({ ...s })) : undefined,
    boards: [
      {
        id: 'variant_board_1',
        name: 'Placa variante',
        position: { x: 0, y: 0, z: 0 },
        size: {
          width: widthVar ? 'width' : (units === 'm' ? 0.6 : units === 'cm' ? 60 : 600),
          height: thicknessVar ? 'thickness' : (units === 'm' ? 0.018 : units === 'cm' ? 1.8 : 18),
          depth: depthVar ? 'depth' : (units === 'm' ? 0.5 : units === 'cm' ? 50 : 500),
        },
        materialSlot: baseDef.slots?.[0]?.slot ?? 0,
        grain: 'auto',
        includeInCutList: true,
      },
    ],
  };
}

export default function ObjectVariantEditor({
  objectId,
  version,
  variant,
  baseParts,
  baseEntries,
  slots,
  materialTypes,
  baseParametricDefinition,
  onClose,
  onSaved,
  onPreviewUriChange,
  onParametricPreviewChange,
  onHighlightSlot,
}: {
  objectId: string;
  version: number;
  variant: ObjectVariant | null;
  baseParts: MaterialPart[];
  baseEntries: ModelBudgetEntry[];
  slots: { slot: number; displayName: string }[];
  materialTypes?: MaterialType[];
  baseParametricDefinition?: ParametricModelDefinition;
  onClose: () => void;
  onSaved: () => void;
  onPreviewUriChange?: (uri: string | null) => void;
  onParametricPreviewChange?: (
    preview: { definition: ParametricModelDefinition; values?: Record<string, number> } | null
  ) => void;
  onHighlightSlot?: (slot: number | null) => void;
}) {
  const { backendUserId } = useAuth();
  const parsed = variant ? parseVariantProperties(variant.variantProperties) : undefined;
  const initialGeometryType: GeometryType = variant
    ? resolveGeometryType(variant.variantProperties, variant.fileURL)
    : 'glb';
  const [tab, setTab] = useState<VariantTab>('general');
  const [name, setName] = useState(variant?.name ?? '');
  const [mode, setMode] = useState<'additive' | 'replace'>(variant?.mode ?? 'additive');
  const [geometryType, setGeometryType] = useState<GeometryType>(initialGeometryType);
  const [group, setGroup] = useState(parsed?.baseGroup || parsed?.group || 'handles');
  const [handlePosition, setHandlePosition] = useState(parsed?.handlePosition || '');
  const [label, setLabel] = useState(parsed?.label || 'Tiradores');
  const [handleType, setHandleType] = useState(parsed?.handleType || '');
  const [allowNone, setAllowNone] = useState(parsed?.allowNone ?? true);
  const [fileURL] = useState(variant?.fileURL ?? '');
  const [pickedFile, setPickedFile] = useState<{ uri: string; name: string } | null>(null);
  const [parametricDef, setParametricDef] = useState<ParametricModelDefinition>(() =>
    buildInitialVariantParametricDef(baseParametricDefinition)
  );
  const [parametricPreviewValues, setParametricPreviewValues] = useState<Record<string, number>>(() => {
    const defaults: Record<string, number> = {};
    for (const v of buildInitialVariantParametricDef(baseParametricDefinition).variables) {
      defaults[v.key] = v.defaultValue;
    }
    return defaults;
  });
  const [parametricLoading, setParametricLoading] = useState(false);
  const [parametricLoadError, setParametricLoadError] = useState<string | null>(null);
  const loadedParametricSnapshotRef = useRef<string | null>(null);
  const [removedParts, setRemovedParts] = useState<Set<string>>(
    () => new Set(variant?.materialPartsDelta?.remove ?? [])
  );
  const [removedEntries, setRemovedEntries] = useState<Set<string>>(
    () => new Set(variant?.budgetEntriesDelta?.remove ?? [])
  );
  const [addedParts, setAddedParts] = useState(() => materialPartDrafts(variant?.materialPartsDelta?.add ?? []));
  const [addedEntries, setAddedEntries] = useState(() => budgetEntryDrafts(variant?.budgetEntriesDelta?.add ?? []));
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!variant?.fileURL || initialGeometryType !== 'parametric') return;
    let active = true;
    setParametricLoading(true);
    setParametricLoadError(null);
    loadParametricModelFromUri(variant.fileURL)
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
          err instanceof Error ? err.message : 'No se pudo cargar la definición paramétrica de la variante.'
        );
      })
      .finally(() => {
        if (active) setParametricLoading(false);
      });
    return () => {
      active = false;
    };
  }, [variant?.fileURL, initialGeometryType]);

  useEffect(() => {
    if (geometryType === 'parametric') {
      onParametricPreviewChange?.({
        definition: parametricDef,
        values: parametricPreviewValues,
      });
    } else {
      onParametricPreviewChange?.(null);
      if (pickedFile) {
        onPreviewUriChange?.(pickedFile.uri);
      } else if (fileURL && resolveGeometryType(variant?.variantProperties, fileURL) === 'glb') {
        onPreviewUriChange?.(fileURL);
      } else {
        onPreviewUriChange?.(null);
      }
    }
  }, [
    geometryType,
    parametricDef,
    parametricPreviewValues,
    pickedFile,
    fileURL,
    variant?.variantProperties,
    onParametricPreviewChange,
    onPreviewUriChange,
  ]);

  const effectiveSlots = useMemo(() => {
    const map = new Map<number, string>();
    for (const s of slots) {
      map.set(s.slot, s.displayName);
    }
    if (geometryType === 'parametric') {
      for (const s of evaluateParametricModel(parametricDef).slots) {
        if (!map.has(s.slot)) {
          map.set(s.slot, s.displayName);
        }
      }
    }
    return [...map.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([slot, displayName]) => ({ slot, displayName }));
  }, [slots, geometryType, parametricDef]);

  const normalizedPos = isHandleVariantGroup(group)
    ? normalizeHandlePosition(handlePosition)
    : undefined;
  const autoNameForKey = normalizedPos ? stripHandlePositionSuffix(name) : name;

  const handleSelectHandlePosition = (nextPos: string) => {
    const prevAutoLabel = defaultHandleGroupLabel(normalizeHandlePosition(handlePosition));
    setHandlePosition(nextPos);
    const trimmedLabel = label.trim();
    if (
      !trimmedLabel ||
      trimmedLabel === 'Tiradores' ||
      trimmedLabel === 'Tiradores Superiores' ||
      trimmedLabel === 'Tiradores Inferiores' ||
      trimmedLabel === prevAutoLabel
    ) {
      setLabel(defaultHandleGroupLabel(normalizeHandlePosition(nextPos)));
    }
  };

  const toggleIn = (setter: React.Dispatch<React.SetStateAction<Set<string>>>, id: string) =>
    setter((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const handlePickFile = async () => {
    const res = await DocumentPicker.getDocumentAsync({ type: '*/*', copyToCacheDirectory: true });
    if (res.canceled) return;
    setPickedFile({ uri: res.assets[0].uri, name: res.assets[0].name });
    onPreviewUriChange?.(res.assets[0].uri);
  };

  const handleClose = () => {
    onParametricPreviewChange?.(null);
    onPreviewUriChange?.(null);
    onClose();
  };

  const handleCopyBaseVariablesAndSlots = () => {
    if (!baseParametricDefinition) return;
    const existingKeys = new Set(parametricDef.variables.map((v) => v.key));
    const mergedVars = [
      ...parametricDef.variables,
      ...baseParametricDefinition.variables
        .filter((v) => !existingKeys.has(v.key))
        .map((v) => ({ ...v })),
    ];
    const slotMap = new Map<number, string>();
    for (const s of parametricDef.slots ?? []) slotMap.set(s.slot, s.name);
    for (const s of baseParametricDefinition.slots ?? []) {
      if (!slotMap.has(s.slot)) slotMap.set(s.slot, s.name);
    }
    const mergedSlots = [...slotMap.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([slot, sName]) => ({ slot, name: sName }));
    setParametricDef({
      ...parametricDef,
      units: baseParametricDefinition.units,
      variables: mergedVars,
      ...(mergedSlots.length > 0 ? { slots: mergedSlots } : {}),
    });
    const nextPreview = { ...parametricPreviewValues };
    for (const v of mergedVars) {
      if (nextPreview[v.key] === undefined) {
        nextPreview[v.key] = v.defaultValue;
      }
    }
    setParametricPreviewValues(nextPreview);
  };

  const handleSave = async () => {
    if (!name.trim()) { Alert.alert('Validación', 'El nombre de la variante es obligatorio.'); return; }
    if (!group.trim()) { Alert.alert('Validación', 'El identificador de grupo es obligatorio.'); return; }
    if (geometryType === 'glb' && !pickedFile && !fileURL.trim()) {
      Alert.alert('Validación', 'Debés seleccionar el archivo 3D (GLB).');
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
    const parts = readMaterialPartDrafts(addedParts);
    if (parts.error && addedParts.length > 0) { Alert.alert('Despiece', parts.error); return; }
    const entries = readBudgetEntryDrafts(addedEntries);
    if (entries.error && addedEntries.length > 0) { Alert.alert('Extras', entries.error); return; }

    const basePartIds = new Set(baseParts.map((p) => p.id));
    const baseEntryIds = new Set(baseEntries.map((e) => e.id));
    const partsDelta: MaterialPartsDelta = {
      add: parts.parts,
      replace: variant?.materialPartsDelta?.replace,
      remove: Array.from(removedParts).filter((id) => basePartIds.has(id)),
    };
    const budgetDelta: BudgetEntriesDelta = {
      add: entries.entries,
      replace: variant?.budgetEntriesDelta?.replace,
      remove: Array.from(removedEntries).filter((id) => baseEntryIds.has(id)),
    };

    setSaving(true);
    try {
      let finalUrl: string;
      if (geometryType === 'parametric') {
        const serializedNow = JSON.stringify(parametricDef);
        const canReuseExistingUrl =
          !!fileURL.trim() &&
          resolveGeometryType(variant?.variantProperties, fileURL.trim()) === 'parametric' &&
          loadedParametricSnapshotRef.current === serializedNow;
        if (canReuseExistingUrl) {
          finalUrl = fileURL.trim();
        } else {
          const slug = name
            .trim()
            .toLowerCase()
            .replace(/[^a-z0-9_-]+/g, '_')
            .replace(/^_+|_+$/g, '') || 'parametric_variant';
          finalUrl = await uploadBytesToFirebase(
            serializeParametricDefinitionBytes(parametricDef),
            'application/json',
            'models',
            `${slug}.json`
          );
          loadedParametricSnapshotRef.current = serializedNow;
        }
      } else {
        finalUrl = pickedFile
          ? await uploadFileToFirebase(pickedFile.uri, 'models', pickedFile.name)
          : fileURL.trim();
      }

      const effectiveHandleType = handleType.trim()
        ? normalizeHandleKey(handleType)
        : isHandleVariantGroup(group)
          ? normalizeHandleKey(autoNameForKey)
          : undefined;
      const variantProperties = serializeVariantProperties({
        group: group.trim().toLowerCase(),
        label: label.trim(),
        allowNone,
        handleType: effectiveHandleType,
        handlePosition: normalizedPos,
        geometryType,
        raw: parsed?.raw,
      });
      const payload = {
        name: name.trim(),
        mode,
        fileUrl: finalUrl,
        variantProperties,
        materialPartsDelta: partsDelta,
        budgetEntriesDelta: budgetDelta,
      };
      if (variant) await updateObjectVariant(variant.id, payload);
      else await createObjectVariant(objectId, version, { ...payload, creatorId: backendUserId || '' });

      if (geometryType === 'parametric' && materialTypes && materialTypes.length > 0) {
        const existingSlotNums = new Set(slots.map((s) => s.slot));
        const defaultMatType =
          materialTypes.find((t) => t.name.toLowerCase().trim() === 'default') ?? materialTypes[0];
        const variantSlots = evaluateParametricModel(parametricDef).slots;
        for (const vs of variantSlots) {
          if (!existingSlotNums.has(vs.slot)) {
            await createObjectMaterialType({
              objectModelId: objectId,
              version,
              slot: vs.slot,
              materialTypeId: defaultMatType.id,
              displayName: vs.displayName,
            }).catch(() => {});
          }
        }
      }

      onParametricPreviewChange?.(null);
      onPreviewUriChange?.(null);
      onSaved();
    } catch (err) {
      Alert.alert('Error', err instanceof Error ? err.message : 'No se pudo guardar la variante.');
    } finally {
      setSaving(false);
    }
  };

  const renderChip = (active: boolean, text: string, onPress: () => void) => (
    <Pressable key={text} style={[formStyles.chip, active && formStyles.chipActive]} onPress={onPress} disabled={saving}>
      <Text style={[formStyles.chipText, active && formStyles.chipTextActive]}>{text}</Text>
    </Pressable>
  );

  const renderBaseRow = (id: string, title: string, detail: string, removed: boolean, onToggle: () => void) => (
    <View key={id} style={[styles.baseRow, removed && styles.baseRowRemoved]}>
      <View style={styles.baseInfo}>
        <Text style={[styles.baseTitle, removed && styles.baseTextRemoved]} numberOfLines={1}>{title || 'Sin nombre'}</Text>
        <Text style={[styles.baseDetail, removed && styles.baseTextRemoved]} numberOfLines={1}>{detail}</Text>
      </View>
      <Pressable
        accessibilityRole="button"
        style={[styles.toggleBtn, removed ? styles.toggleBtnRestore : styles.toggleBtnRemove]}
        onPress={onToggle}
        disabled={saving}
      >
        <Text style={[styles.toggleBtnText, removed ? styles.toggleTextRestore : styles.toggleTextRemove]}>
          {removed ? 'Reactivar' : 'Desactivar'}
        </Text>
      </Pressable>
    </View>
  );

  const slotName = (slot: number | null | undefined) => {
    if (slot == null) return 'Costo fijo';
    return effectiveSlots.find((s) => s.slot === slot)?.displayName ?? `Slot ${slot}`;
  };

  const renderGeneral = () => (
    <>
      <View style={formStyles.field}>
        <Text style={formStyles.label}>Nombre *</Text>
        <TextInput style={formStyles.input} value={name} onChangeText={setName} placeholder="ej. Tirador Recto Negro" editable={!saving} />
      </View>
      <View style={formStyles.field}>
        <Text style={formStyles.label}>Modo</Text>
        <View style={formStyles.chipRow}>
          {renderChip(mode === 'additive', '+ Aditiva (superpuesta)', () => setMode('additive'))}
          {renderChip(mode === 'replace', 'Reemplazo (sustituye geometría)', () => setMode('replace'))}
        </View>
      </View>
      <View style={formStyles.row}>
        <View style={[formStyles.field, formStyles.rowItem]}>
          <Text style={formStyles.label}>Grupo *</Text>
          <TextInput style={formStyles.input} value={group} onChangeText={setGroup} placeholder="ej. handles, legs" autoCapitalize="none" editable={!saving} />
        </View>
        <View style={[formStyles.field, formStyles.rowItem]}>
          <Text style={formStyles.label}>Etiqueta visible</Text>
          <TextInput style={formStyles.input} value={label} onChangeText={setLabel} placeholder="ej. Tiradores, Patas" editable={!saving} />
        </View>
      </View>
      {isHandleVariantGroup(group) && (
        <View style={formStyles.field}>
          <Text style={formStyles.label}>Ubicación del tirador (para muebles con múltiples tiradores)</Text>
          <View style={formStyles.chipRow}>
            {renderChip(
              normalizedPos === undefined,
              'General (único)',
              () => handleSelectHandlePosition('')
            )}
            {renderChip(
              normalizedPos === 'top',
              'Superior (top)',
              () => handleSelectHandlePosition('top')
            )}
            {renderChip(
              normalizedPos === 'bottom',
              'Inferior (bottom)',
              () => handleSelectHandlePosition('bottom')
            )}
          </View>
          <TextInput
            style={[formStyles.input, styles.handlePositionInput]}
            value={handlePosition}
            onChangeText={handleSelectHandlePosition}
            placeholder="Opcional: top, bottom, central..."
            autoCapitalize="none"
            editable={!saving}
          />
        </View>
      )}
      {(isHandleVariantGroup(group) || Boolean(handleType.trim())) && (
        <View style={formStyles.field}>
          <Text style={formStyles.label}>Identificador global de tirador</Text>
          <TextInput
            style={formStyles.input}
            value={handleType}
            onChangeText={setHandleType}
            placeholder={
              autoNameForKey.trim()
                ? `ej. ${normalizeHandleKey(autoNameForKey)} (auto desde nombre)`
                : 'ej. recto-negro'
            }
            autoCapitalize="none"
            editable={!saving}
          />
        </View>
      )}
      <Toggle label="Permitir opción 'Ninguno' para este grupo" value={allowNone} onValueChange={setAllowNone} />
    </>
  );

  const renderModel = () => {
    const defaultEvaluatedDims =
      geometryType === 'parametric'
        ? evaluateParametricModel(parametricDef).dimensionsMeters
        : null;

    return (
      <>
        <View style={formStyles.field}>
          <Text style={formStyles.label}>Tipo de modelo</Text>
          <View style={formStyles.chipRow}>
            {renderChip(geometryType === 'glb', 'Archivo 3D (.glb)', () => setGeometryType('glb'))}
            {renderChip(geometryType === 'parametric', 'Paramétrico (Placas)', () => setGeometryType('parametric'))}
          </View>
        </View>

        {geometryType === 'glb' ? (
          <View style={formStyles.field}>
            <Text style={formStyles.label}>Archivo 3D (.glb) *</Text>
            <View style={styles.fileRow}>
              <View style={styles.fileInfo}>
                <Text style={[styles.fileInfoText, (pickedFile || fileURL) && styles.fileInfoTextLoaded]} numberOfLines={1}>
                  {pickedFile
                    ? `Seleccionado: ${pickedFile.name}`
                    : fileURL && resolveGeometryType(variant?.variantProperties, fileURL) === 'glb'
                      ? '\u2713 Archivo cargado'
                      : 'Sin archivo'}
                </Text>
                {pickedFile && (
                  <Pressable hitSlop={8} onPress={() => { setPickedFile(null); onPreviewUriChange?.(null); }}>
                    <Text style={styles.clearText}>{'\u2715'}</Text>
                  </Pressable>
                )}
              </View>
              <Pressable style={styles.pickBtn} onPress={handlePickFile} disabled={saving}>
                <Text style={styles.pickBtnText}>{pickedFile || fileURL ? 'Cambiar' : 'Elegir'}</Text>
              </Pressable>
            </View>
          </View>
        ) : parametricLoading ? (
          <Text style={formStyles.hint}>Cargando definición paramétrica…</Text>
        ) : (
          <>
            {parametricLoadError && (
              <Text style={styles.parametricErrorText}>{parametricLoadError}</Text>
            )}
            {!!baseParametricDefinition && (
              <Pressable
                style={styles.copyBaseBtn}
                onPress={handleCopyBaseVariablesAndSlots}
                disabled={saving}
              >
                <Text style={styles.copyBaseBtnText}>
                  Copiar variables y slots del módulo base
                </Text>
              </Pressable>
            )}
            <ParametricModelEditor
              definition={parametricDef}
              previewValues={parametricPreviewValues}
              onChange={setParametricDef}
              onPreviewValuesChange={setParametricPreviewValues}
              onHighlightSlot={onHighlightSlot}
              disabled={saving}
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
      </>
    );
  };

  const renderParts = () => (
    <>
      {geometryType === 'parametric' && (
        <Text style={[formStyles.hint, styles.sectionHint]}>
          En variantes paramétricas, las placas marcadas para despiece se calculan dinámicamente según las medidas de cada instancia. Acá podés desactivar partes del módulo base o sumar herrajes adicionales.
        </Text>
      )}
      <Text style={formStyles.label}>Despiece del módulo base</Text>
      <Text style={[formStyles.hint, styles.sectionHint]}>Desactivá las partes que esta variante no utiliza.</Text>
      <View style={styles.baseList}>
        {baseParts.length === 0 ? (
          <Text style={formStyles.hint}>El módulo no tiene partes de despiece.</Text>
        ) : (
          baseParts.map((p) =>
            renderBaseRow(
              p.id,
              p.name,
              `${p.widthMm} × ${p.heightMm} mm · x${p.quantity} · ${slotName(p.materialSlot)}`,
              removedParts.has(p.id),
              () => toggleIn(setRemovedParts, p.id)
            )
          )
        )}
      </View>
      <Text style={[formStyles.label, styles.addedTitle]}>Partes agregadas por la variante</Text>
      <MaterialPartsEditor drafts={addedParts} onChange={setAddedParts} slots={effectiveSlots} disabled={saving} />
    </>
  );

  const renderCosts = () => (
    <>
      <Text style={formStyles.label}>Extras del módulo base</Text>
      <Text style={[formStyles.hint, styles.sectionHint]}>Desactivá los conceptos que esta variante no incluye.</Text>
      <View style={styles.baseList}>
        {baseEntries.length === 0 ? (
          <Text style={formStyles.hint}>El módulo no tiene conceptos de presupuesto.</Text>
        ) : (
          baseEntries.map((e) =>
            renderBaseRow(
              e.id,
              e.name,
              `$ ${e.basePrice} · ${slotName(e.materialSlot)}`,
              removedEntries.has(e.id),
              () => toggleIn(setRemovedEntries, e.id)
            )
          )
        )}
      </View>
      <Text style={[formStyles.label, styles.addedTitle]}>Conceptos agregados por la variante</Text>
      <BudgetEntriesEditor drafts={addedEntries} onChange={setAddedEntries} slots={effectiveSlots} disabled={saving} />
    </>
  );

  const renderTab = () => {
    if (tab === 'general') return renderGeneral();
    if (tab === 'model') return renderModel();
    if (tab === 'parts') return renderParts();
    return renderCosts();
  };

  return (
    <FormPanel
      title={variant ? `Editar variante: ${variant.name}` : 'Nueva variante'}
      tabs={[
        { key: 'general', label: 'General' },
        { key: 'model', label: 'Modelo 3D' },
        { key: 'parts', label: 'Despiece' },
        { key: 'costs', label: 'Extras' },
      ]}
      activeTab={tab}
      onTabChange={(key) => setTab(key as VariantTab)}
      primaryAction={{ label: saving ? 'Guardando...' : 'Guardar variante', onPress: handleSave, disabled: saving }}
      secondaryAction={{ label: 'Volver', onPress: handleClose, disabled: saving }}
    >
      {renderTab()}
    </FormPanel>
  );
}

const styles = StyleSheet.create({
  handlePositionInput: {
    marginTop: 8,
  },
  sectionHint: {
    marginBottom: 10,
  },
  baseList: {
    gap: 8,
  },
  baseRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 10,
    borderRadius: RADII.md,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.bgAlt,
  },
  baseRowRemoved: {
    backgroundColor: '#374151',
    borderColor: '#1f2937',
  },
  baseInfo: {
    flex: 1,
  },
  baseTitle: {
    fontSize: 14,
    fontWeight: '600',
    color: COLORS.textHeading,
  },
  baseDetail: {
    fontSize: 12,
    color: COLORS.textMuted,
    marginTop: 2,
  },
  baseTextRemoved: {
    color: '#9ca3af',
    textDecorationLine: 'line-through',
  },
  toggleBtn: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: RADII.sm,
    borderWidth: 1,
  },
  toggleBtnRemove: {
    borderColor: '#dc2626',
  },
  toggleBtnRestore: {
    borderColor: '#4ade80',
  },
  toggleBtnText: {
    fontSize: 12,
    fontWeight: '700',
  },
  toggleTextRemove: {
    color: '#dc2626',
  },
  toggleTextRestore: {
    color: '#4ade80',
  },
  addedTitle: {
    marginTop: 18,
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
  clearText: {
    fontSize: 14,
    color: COLORS.textMuted,
  },
  pickBtn: {
    height: 44,
    paddingHorizontal: 16,
    borderRadius: 8,
    backgroundColor: COLORS.primary,
    justifyContent: 'center',
    alignItems: 'center',
  },
  pickBtnText: {
    color: COLORS.white,
    fontSize: 13,
    fontWeight: '700',
  },
  copyBaseBtn: {
    alignSelf: 'flex-start',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: RADII.sm,
    backgroundColor: COLORS.primarySoft,
    borderWidth: 1,
    borderColor: COLORS.primaryBorder,
    marginBottom: 10,
  },
  copyBaseBtnText: {
    fontSize: 12,
    fontWeight: '700',
    color: COLORS.primary,
  },
  parametricErrorText: {
    fontSize: 12,
    color: COLORS.dangerStrong,
    marginBottom: 8,
  },
});

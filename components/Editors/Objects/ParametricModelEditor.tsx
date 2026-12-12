import React, { useMemo, useRef, useState } from 'react';
import {
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { COLORS, RADII } from '../../../constants/theme';
import { MaterialType, ObjectMaterialType } from '../../../services/api';
import { resolveIsSlotDefaultCountertop } from '../../../services/countertopSurfaces';
import {
  evaluateMeasureValue,
  findUnknownExpressionVariables,
} from '../../../services/parametricExpression';
import {
  evaluateParametricModel,
  GrainOrientation,
  MeasureValue,
  ParametricBoard,
  ParametricMaterialSlot,
  ParametricModelDefinition,
  ParametricUnit,
  ParametricVariable,
  renameParametricVariable,
  resolveParametricValues,
  validateParametricDefinition,
  validateVariableKey,
} from '../../../services/parametricModel';
import Toggle from '../../Toggle';
import { formStyles } from '../FormPanel';

interface ParametricModelEditorProps {
  definition: ParametricModelDefinition;
  previewValues: Record<string, number>;
  onChange: (next: ParametricModelDefinition) => void;
  onPreviewValuesChange: (next: Record<string, number>) => void;
  onVariableRenamed?: (oldKey: string, newKey: string) => void;
  onHighlightSlot?: (slot: number | null) => void;
  slotTypes?: ObjectMaterialType[];
  materialTypes?: MaterialType[];
  disabled?: boolean;
}

const UNIT_OPTIONS: { key: ParametricUnit; label: string }[] = [
  { key: 'mm', label: 'Milímetros (mm)' },
  { key: 'cm', label: 'Centímetros (cm)' },
  { key: 'm', label: 'Metros (m)' },
];

const GRAIN_OPTIONS: { key: GrainOrientation; label: string }[] = [
  { key: 'auto', label: 'Auto' },
  { key: 'horizontal', label: 'Horizontal (X)' },
  { key: 'vertical', label: 'Vertical (Y)' },
  { key: 'depth', label: 'Profundidad (Z)' },
];

function formatNumberInput(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value)) return '';
  return String(value);
}

function parseOptionalNumber(raw: string): number | undefined {
  const trimmed = raw.trim().replace(',', '.');
  if (!trimmed) return undefined;
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : undefined;
}

function parseMeasureInput(raw: string): MeasureValue {
  const trimmed = raw.trim();
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
    const n = Number(trimmed);
    if (Number.isFinite(n)) return n;
  }
  return raw;
}

interface FormulaDisplayToken {
  type: 'ident' | 'text';
  value: string;
  isCall?: boolean;
}

function tokenizeFormulaForDisplay(expr: string): FormulaDisplayToken[] {
  const tokens: FormulaDisplayToken[] = [];
  const regex = /[a-zA-Z_][a-zA-Z0-9_]*/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(expr)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({ type: 'text', value: expr.slice(lastIndex, match.index) });
    }
    const endIndex = match.index + match[0].length;
    const rest = expr.slice(endIndex);
    const isCall = /^\s*\(/.test(rest);
    tokens.push({ type: 'ident', value: match[0], isCall });
    lastIndex = endIndex;
  }
  if (lastIndex < expr.length) {
    tokens.push({ type: 'text', value: expr.slice(lastIndex) });
  }
  return tokens;
}

export default function ParametricModelEditor({
  definition,
  previewValues,
  onChange,
  onPreviewValuesChange,
  onVariableRenamed,
  onHighlightSlot,
  slotTypes,
  materialTypes,
  disabled,
}: ParametricModelEditorProps) {
  const [expandedBoardId, setExpandedBoardId] = useState<string | null>(
    definition.boards[0]?.id ?? null
  );
  const [draftVarNumbers, setDraftVarNumbers] = useState<Record<string, string>>({});
  const [draftVarKeys, setDraftVarKeys] = useState<Record<number, string>>({});
  const [focusedMeasureField, setFocusedMeasureField] = useState<string | null>(null);
  const measureSelectionsRef = useRef<Record<string, { start: number; end: number }>>({});

  const knownVarKeys = useMemo(
    () => definition.variables.map((v) => v.key),
    [definition.variables]
  );

  const knownVarSet = useMemo(
    () => new Set(knownVarKeys),
    [knownVarKeys]
  );

  const resolvedScope = useMemo(
    () => resolveParametricValues(definition, previewValues),
    [definition, previewValues]
  );

  const evaluated = useMemo(
    () => evaluateParametricModel(definition, resolvedScope),
    [definition, resolvedScope]
  );

  const validation = useMemo(
    () => validateParametricDefinition(definition, resolvedScope),
    [definition, resolvedScope]
  );

  const allSlots = useMemo(() => {
    const map = new Map<number, string>();
    for (const s of definition.slots ?? []) {
      map.set(s.slot, s.name);
    }
    for (const b of definition.boards) {
      if (!map.has(b.materialSlot)) {
        map.set(b.materialSlot, `Slot ${b.materialSlot}`);
      }
    }
    return [...map.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([slot, name]) => ({ slot, name }));
  }, [definition.slots, definition.boards]);

  const setUnits = (units: ParametricUnit) => {
    onChange({ ...definition, units });
  };

  const updateVariable = (index: number, patch: Partial<ParametricVariable>) => {
    const nextVars = definition.variables.map((v, i) => (i === index ? { ...v, ...patch } : v));
    onChange({ ...definition, variables: nextVars });
  };

  const addVariable = () => {
    const used = new Set(definition.variables.map((v) => v.key));
    let n = definition.variables.length + 1;
    let key = `param_${n}`;
    while (used.has(key)) {
      n += 1;
      key = `param_${n}`;
    }
    const nextVar: ParametricVariable = {
      key,
      label: `Parámetro ${n}`,
      defaultValue: 100,
      min: 10,
      max: 1000,
      step: 10,
    };
    onChange({ ...definition, variables: [...definition.variables, nextVar] });
  };

  const removeVariable = (index: number) => {
    const removed = definition.variables[index];
    const nextVars = definition.variables.filter((_, i) => i !== index);
    setDraftVarKeys({});
    onChange({ ...definition, variables: nextVars });
    if (removed && removed.key in previewValues) {
      const nextPreview = { ...previewValues };
      delete nextPreview[removed.key];
      onPreviewValuesChange(nextPreview);
    }
  };

  const commitVariableRename = (index: number, currentKey: string) => {
    const draft = draftVarKeys[index];
    setDraftVarKeys((prev) => {
      if (!(index in prev)) return prev;
      const copy = { ...prev };
      delete copy[index];
      return copy;
    });
    if (draft === undefined) return;
    const nextKey = draft.trim();
    if (nextKey === currentKey) return;
    const keyError = validateVariableKey(nextKey, knownVarKeys, currentKey);
    if (keyError) return;

    const renamed = renameParametricVariable(definition, currentKey, nextKey);
    if (!renamed.changed) return;

    onChange(renamed.definition);
    if (currentKey in previewValues) {
      const nextPreview = { ...previewValues };
      nextPreview[nextKey] = nextPreview[currentKey];
      delete nextPreview[currentKey];
      onPreviewValuesChange(nextPreview);
    }
    setDraftVarNumbers((prev) => {
      if (!(`test:${currentKey}` in prev)) return prev;
      const copy = { ...prev };
      delete copy[`test:${currentKey}`];
      return copy;
    });
    onVariableRenamed?.(currentKey, nextKey);
  };

  const setTestValue = (variable: ParametricVariable, rawText: string) => {
    setDraftVarNumbers((prev) => ({ ...prev, [`test:${variable.key}`]: rawText }));
    const parsed = parseOptionalNumber(rawText);
    if (parsed !== undefined) {
      onPreviewValuesChange({ ...previewValues, [variable.key]: parsed });
    }
  };

  const stepTestValue = (variable: ParametricVariable, delta: number) => {
    const current = resolvedScope[variable.key] ?? variable.defaultValue;
    const step = variable.step && variable.step > 0 ? variable.step : 1;
    let next = Math.round((current + delta * step) * 1000) / 1000;
    if (typeof variable.min === 'number') next = Math.max(variable.min, next);
    if (typeof variable.max === 'number') next = Math.min(variable.max, next);
    setDraftVarNumbers((prev) => {
      const copy = { ...prev };
      delete copy[`test:${variable.key}`];
      return copy;
    });
    onPreviewValuesChange({ ...previewValues, [variable.key]: next });
  };

  const resetTestValues = () => {
    setDraftVarNumbers({});
    const defaults: Record<string, number> = {};
    for (const v of definition.variables) {
      defaults[v.key] = v.defaultValue;
    }
    onPreviewValuesChange(defaults);
  };

  const addSlot = () => {
    const existing = definition.slots ?? allSlots;
    const maxSlot = existing.reduce((acc, s) => Math.max(acc, s.slot), -1);
    const nextSlot: ParametricMaterialSlot = {
      slot: maxSlot + 1,
      name: `Material ${maxSlot + 1}`,
    };
    onChange({ ...definition, slots: [...existing, nextSlot] });
  };

  const renameSlot = (slotNum: number, name: string) => {
    const existing = definition.slots ?? allSlots;
    const next = existing.map((s) => (s.slot === slotNum ? { ...s, name } : s));
    onChange({ ...definition, slots: next });
  };

  const removeSlot = (slotNum: number) => {
    const existing = definition.slots ?? allSlots;
    if (existing.length <= 1) return;
    const nextSlots = existing.filter((s) => s.slot !== slotNum);
    const fallbackSlot = nextSlots[0]?.slot ?? 0;
    const nextBoards = definition.boards.map((b) =>
      b.materialSlot === slotNum ? { ...b, materialSlot: fallbackSlot } : b
    );
    onChange({ ...definition, slots: nextSlots, boards: nextBoards });
  };

  const updateBoard = (boardId: string, patch: Partial<ParametricBoard>) => {
    const nextBoards = definition.boards.map((b) => (b.id === boardId ? { ...b, ...patch } : b));
    onChange({ ...definition, boards: nextBoards });
  };

  const addBoard = () => {
    const usedIds = new Set(definition.boards.map((b) => b.id));
    let n = definition.boards.length + 1;
    let id = `board_${n}`;
    while (usedIds.has(id)) {
      n += 1;
      id = `board_${n}`;
    }
    const defaultSize = definition.units === 'm' ? 0.5 : definition.units === 'cm' ? 50 : 500;
    const defaultThick = definition.units === 'm' ? 0.018 : definition.units === 'cm' ? 1.8 : 18;
    const newBoard: ParametricBoard = {
      id,
      name: `Placa ${n}`,
      position: { x: 0, y: 0, z: 0 },
      size: { width: defaultSize, height: defaultThick, depth: defaultSize },
      materialSlot: allSlots[0]?.slot ?? 0,
      grain: 'auto',
      includeInCutList: true,
    };
    onChange({ ...definition, boards: [...definition.boards, newBoard] });
    setExpandedBoardId(id);
  };

  const duplicateBoard = (board: ParametricBoard) => {
    const usedIds = new Set(definition.boards.map((b) => b.id));
    let n = 2;
    let id = `${board.id}_${n}`;
    while (usedIds.has(id)) {
      n += 1;
      id = `${board.id}_${n}`;
    }
    const clone: ParametricBoard = {
      ...board,
      id,
      name: `${board.name} (${n})`,
      position: { ...board.position },
      size: { ...board.size },
    };
    onChange({ ...definition, boards: [...definition.boards, clone] });
    setExpandedBoardId(id);
  };

  const removeBoard = (boardId: string) => {
    if (definition.boards.length <= 1) return;
    onChange({
      ...definition,
      boards: definition.boards.filter((b) => b.id !== boardId),
    });
    if (expandedBoardId === boardId) {
      setExpandedBoardId(null);
    }
  };

  const insertParameterIntoMeasure = (
    fieldId: string,
    currentValue: MeasureValue,
    paramKey: string,
    onUpdate: (next: MeasureValue) => void
  ) => {
    const currentText = String(currentValue);
    const sel = measureSelectionsRef.current[fieldId] ?? {
      start: currentText.length,
      end: currentText.length,
    };
    const start = Math.max(0, Math.min(sel.start, currentText.length));
    const end = Math.max(start, Math.min(sel.end, currentText.length));
    const nextText = currentText.slice(0, start) + paramKey + currentText.slice(end);
    const nextCursor = start + paramKey.length;
    measureSelectionsRef.current[fieldId] = { start: nextCursor, end: nextCursor };
    onUpdate(parseMeasureInput(nextText));
  };

  const renderParameterPicker = (
    fieldId: string,
    currentValue: MeasureValue,
    onUpdate: (next: MeasureValue) => void,
    repeatIndexVar?: string
  ) => {
    if (disabled) return null;
    const hasItems = definition.variables.length > 0 || Boolean(repeatIndexVar);
    if (!hasItems) return null;
    return (
      <View style={styles.paramPickerBox}>
        <View style={styles.paramPickerHeader}>
          <Text style={styles.paramPickerTitle}>Insertar parámetro</Text>
          <Pressable onPress={() => setFocusedMeasureField(null)}>
            <Text style={styles.paramPickerClose}>✕</Text>
          </Pressable>
        </View>
        <View style={styles.paramChipRow}>
          {definition.variables.map((v) => (
            <Pressable
              key={v.key}
              style={styles.paramChip}
              onPress={() => insertParameterIntoMeasure(fieldId, currentValue, v.key, onUpdate)}
            >
              <Text style={styles.paramChipKey}>{v.key}</Text>
              {v.label && v.label !== v.key ? (
                <Text style={styles.paramChipLabel}>{v.label}</Text>
              ) : null}
            </Pressable>
          ))}
          {repeatIndexVar ? (
            <Pressable
              key={`__repeat:${repeatIndexVar}`}
              style={[styles.paramChip, styles.paramChipRepeat]}
              onPress={() =>
                insertParameterIntoMeasure(fieldId, currentValue, repeatIndexVar, onUpdate)
              }
            >
              <Text style={styles.paramChipKey}>{repeatIndexVar}</Text>
              <Text style={styles.paramChipLabel}>índice</Text>
            </Pressable>
          ) : null}
        </View>
      </View>
    );
  };

  const renderMeasureField = (
    fieldId: string,
    label: string,
    value: MeasureValue,
    onUpdate: (next: MeasureValue) => void,
    repeatIndexVar?: string
  ) => {
    const scope = repeatIndexVar
      ? { ...resolvedScope, [repeatIndexVar]: 0 }
      : resolvedScope;
    const evalRes = evaluateMeasureValue(value, scope);
    const allowedVars = repeatIndexVar
      ? new Set([...knownVarSet, repeatIndexVar])
      : knownVarSet;
    let unknownVarError: string | null = null;
    if (typeof value === 'string' && value.trim()) {
      const unknownRes = findUnknownExpressionVariables(value, allowedVars);
      if (unknownRes.unknown.length > 0) {
        unknownVarError =
          unknownRes.unknown.length === 1
            ? `Parámetro desconocido: ${unknownRes.unknown[0]}`
            : `Parámetros desconocidos: ${unknownRes.unknown.join(', ')}`;
      }
    }
    const fieldError = unknownVarError ?? evalRes.error;
    const isFocused = focusedMeasureField === fieldId;
    const formulaTokens =
      typeof value === 'string' && value.trim()
        ? tokenizeFormulaForDisplay(value)
        : [];
    const hasVarTokens = formulaTokens.some((t) => t.type === 'ident' && !t.isCall);
    return (
      <View style={[formStyles.field, formStyles.rowItem]}>
        <Text style={styles.subLabel}>{label}</Text>
        {hasVarTokens && !isFocused ? (
          <Pressable
            style={[
              formStyles.input,
              styles.compactInput,
              styles.formulaInputBox,
              fieldError ? styles.inputError : undefined,
              disabled ? formStyles.inputDisabled : undefined,
            ]}
            onPress={() => {
              if (!disabled) setFocusedMeasureField(fieldId);
            }}
            disabled={disabled}
          >
            {formulaTokens.map((tok, idx) => {
              if (tok.type === 'ident' && !tok.isCall) {
                const isKnown = allowedVars.has(tok.value);
                const isRepeatVar = repeatIndexVar === tok.value;
                return (
                  <View
                    key={idx}
                    style={[
                      styles.formulaVarChip,
                      isRepeatVar && styles.formulaVarChipRepeat,
                      !isKnown && styles.formulaVarChipUnknown,
                    ]}
                  >
                    <Text
                      style={[
                        styles.formulaVarChipText,
                        isRepeatVar && styles.formulaVarChipTextRepeat,
                        !isKnown && styles.formulaVarChipTextUnknown,
                      ]}
                    >
                      {tok.value}
                    </Text>
                  </View>
                );
              }
              const trimmed = tok.value.trim();
              if (!trimmed) return null;
              return (
                <Text key={idx} style={styles.formulaPlainText}>
                  {trimmed}
                </Text>
              );
            })}
          </Pressable>
        ) : (
          <TextInput
            style={[
              formStyles.input,
              styles.compactInput,
              isFocused ? styles.inputFocused : undefined,
              fieldError ? styles.inputError : undefined,
              disabled ? formStyles.inputDisabled : undefined,
            ]}
            value={String(value)}
            onChangeText={(txt) => onUpdate(parseMeasureInput(txt))}
            onFocus={() => setFocusedMeasureField(fieldId)}
            onSelectionChange={(e) => {
              measureSelectionsRef.current[fieldId] = e.nativeEvent.selection;
            }}
            autoFocus={isFocused && hasVarTokens}
            placeholder="0 o fórmula"
            editable={!disabled}
            autoCapitalize="none"
            autoCorrect={false}
          />
        )}
        {fieldError ? (
          <Text style={styles.errorText}>{fieldError}</Text>
        ) : (
          <Text style={styles.evalBadge}>
            = {Math.round((evalRes.value ?? 0) * 100) / 100} {definition.units}
          </Text>
        )}
      </View>
    );
  };

  const totalErrorCount =
    validation.generalErrors.length +
    Object.keys(validation.variableErrors).length +
    Object.keys(validation.boardErrors).length;

  return (
    <View style={styles.container}>
      {totalErrorCount > 0 && (
        <View style={styles.validationBanner}>
          <Text style={styles.validationBannerTitle}>
            Hay {totalErrorCount} problema(s) en la definición paramétrica
          </Text>
          {validation.generalErrors.map((err, idx) => (
            <Text key={idx} style={styles.validationBannerItem}>• {err}</Text>
          ))}
        </View>
      )}

      <View style={formStyles.field}>
        <Text style={formStyles.label}>Unidades de definición</Text>
        <View style={formStyles.chipRow}>
          {UNIT_OPTIONS.map((opt) => {
            const active = definition.units === opt.key;
            return (
              <Pressable
                key={opt.key}
                style={[formStyles.chip, active && formStyles.chipActive]}
                onPress={() => setUnits(opt.key)}
                disabled={disabled}
              >
                <Text style={[formStyles.chipText, active && formStyles.chipTextActive]}>
                  {opt.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      <View style={styles.section}>
        <View style={styles.sectionHeader}>
          <Text style={formStyles.label}>Variables del modelo ({definition.variables.length})</Text>
          <Pressable style={styles.smallAddButton} onPress={addVariable} disabled={disabled}>
            <Text style={styles.smallAddText}>+ Variable</Text>
          </Pressable>
        </View>
        {definition.variables.length === 0 ? (
          <Text style={formStyles.hint}>
            Agregá variables como width, height, depth o thickness para usar en las fórmulas.
          </Text>
        ) : (
          definition.variables.map((v, idx) => {
            const varError = validation.variableErrors[v.key];
            const draftKey = draftVarKeys[idx];
            const draftKeyError =
              draftKey !== undefined
                ? validateVariableKey(draftKey, knownVarKeys, v.key)
                : null;
            return (
              <View key={idx} style={styles.card}>
                <View style={styles.cardTopRow}>
                  <View style={[formStyles.rowItem]}>
                    <Text style={styles.subLabel}>Clave (fórmula)</Text>
                    <TextInput
                      style={[
                        formStyles.input,
                        styles.compactInput,
                        draftKeyError ? styles.inputError : undefined,
                        disabled && formStyles.inputDisabled,
                      ]}
                      value={draftKey ?? v.key}
                      onChangeText={(txt) =>
                        setDraftVarKeys((prev) => ({
                          ...prev,
                          [idx]: txt.replace(/\s+/g, '_'),
                        }))
                      }
                      onBlur={() => commitVariableRename(idx, v.key)}
                      onSubmitEditing={() => commitVariableRename(idx, v.key)}
                      autoCapitalize="none"
                      autoCorrect={false}
                      editable={!disabled}
                    />
                  </View>
                  <View style={[formStyles.rowItem]}>
                    <Text style={styles.subLabel}>Etiqueta</Text>
                    <TextInput
                      style={[formStyles.input, styles.compactInput, disabled && formStyles.inputDisabled]}
                      value={v.label}
                      onChangeText={(txt) => updateVariable(idx, { label: txt })}
                      editable={!disabled}
                    />
                  </View>
                  <Pressable
                    style={styles.removeChip}
                    onPress={() => removeVariable(idx)}
                    disabled={disabled}
                  >
                    <Text style={styles.removeChipText}>✕</Text>
                  </Pressable>
                </View>

                <View style={formStyles.row}>
                  <View style={formStyles.rowItem}>
                    <Text style={styles.subLabel}>Por defecto</Text>
                    <TextInput
                      style={[formStyles.input, styles.compactInput, disabled && formStyles.inputDisabled]}
                      value={draftVarNumbers[`def:${idx}`] ?? formatNumberInput(v.defaultValue)}
                      onChangeText={(txt) => {
                        setDraftVarNumbers((prev) => ({ ...prev, [`def:${idx}`]: txt }));
                        const n = parseOptionalNumber(txt);
                        if (n !== undefined) updateVariable(idx, { defaultValue: n });
                      }}
                      onBlur={() =>
                        setDraftVarNumbers((prev) => {
                          const copy = { ...prev };
                          delete copy[`def:${idx}`];
                          return copy;
                        })
                      }
                      keyboardType="decimal-pad"
                      editable={!disabled}
                    />
                  </View>
                  <View style={formStyles.rowItem}>
                    <Text style={styles.subLabel}>Mínimo</Text>
                    <TextInput
                      style={[formStyles.input, styles.compactInput, disabled && formStyles.inputDisabled]}
                      value={draftVarNumbers[`min:${idx}`] ?? formatNumberInput(v.min)}
                      onChangeText={(txt) => {
                        setDraftVarNumbers((prev) => ({ ...prev, [`min:${idx}`]: txt }));
                        updateVariable(idx, { min: parseOptionalNumber(txt) });
                      }}
                      onBlur={() =>
                        setDraftVarNumbers((prev) => {
                          const copy = { ...prev };
                          delete copy[`min:${idx}`];
                          return copy;
                        })
                      }
                      keyboardType="decimal-pad"
                      editable={!disabled}
                    />
                  </View>
                  <View style={formStyles.rowItem}>
                    <Text style={styles.subLabel}>Máximo</Text>
                    <TextInput
                      style={[formStyles.input, styles.compactInput, disabled && formStyles.inputDisabled]}
                      value={draftVarNumbers[`max:${idx}`] ?? formatNumberInput(v.max)}
                      onChangeText={(txt) => {
                        setDraftVarNumbers((prev) => ({ ...prev, [`max:${idx}`]: txt }));
                        updateVariable(idx, { max: parseOptionalNumber(txt) });
                      }}
                      onBlur={() =>
                        setDraftVarNumbers((prev) => {
                          const copy = { ...prev };
                          delete copy[`max:${idx}`];
                          return copy;
                        })
                      }
                      keyboardType="decimal-pad"
                      editable={!disabled}
                    />
                  </View>
                  <View style={formStyles.rowItem}>
                    <Text style={styles.subLabel}>Paso</Text>
                    <TextInput
                      style={[formStyles.input, styles.compactInput, disabled && formStyles.inputDisabled]}
                      value={draftVarNumbers[`step:${idx}`] ?? formatNumberInput(v.step)}
                      onChangeText={(txt) => {
                        setDraftVarNumbers((prev) => ({ ...prev, [`step:${idx}`]: txt }));
                        updateVariable(idx, { step: parseOptionalNumber(txt) });
                      }}
                      onBlur={() =>
                        setDraftVarNumbers((prev) => {
                          const copy = { ...prev };
                          delete copy[`step:${idx}`];
                          return copy;
                        })
                      }
                      keyboardType="decimal-pad"
                      editable={!disabled}
                    />
                  </View>
                </View>

                {draftKeyError && <Text style={styles.errorText}>{draftKeyError}</Text>}
                {varError && <Text style={styles.errorText}>{varError}</Text>}
              </View>
            );
          })
        )}
      </View>

      {definition.variables.length > 0 && (
        <View style={styles.section}>
          <View style={styles.sectionHeader}>
            <Text style={formStyles.label}>Probar parámetros en vista 3D</Text>
            <Pressable style={styles.smallGhostButton} onPress={resetTestValues} disabled={disabled}>
              <Text style={styles.smallGhostText}>Restablecer</Text>
            </Pressable>
          </View>
          <View style={styles.card}>
            <Text style={styles.summaryLine}>
              Dimensiones totales: {evaluated.dimensionsMeters[0].toFixed(3)} × {evaluated.dimensionsMeters[1].toFixed(3)} × {evaluated.dimensionsMeters[2].toFixed(3)} m
            </Text>
            {definition.variables.map((v) => {
              const val = resolvedScope[v.key] ?? v.defaultValue;
              const draft = draftVarNumbers[`test:${v.key}`];
              return (
                <View key={v.key} style={styles.testerRow}>
                  <View style={styles.testerInfo}>
                    <Text style={styles.testerLabel}>{v.label || v.key}</Text>
                    <Text style={styles.testerBounds}>
                      {v.min ?? '−∞'} .. {v.max ?? '+∞'} {definition.units}
                    </Text>
                  </View>
                  <View style={styles.stepperGroup}>
                    <Pressable style={styles.stepBtn} onPress={() => stepTestValue(v, -1)} disabled={disabled}>
                      <Text style={styles.stepBtnText}>−</Text>
                    </Pressable>
                    <TextInput
                      style={styles.testerInput}
                      value={draft ?? formatNumberInput(val)}
                      onChangeText={(txt) => setTestValue(v, txt)}
                      onBlur={() =>
                        setDraftVarNumbers((prev) => {
                          const copy = { ...prev };
                          delete copy[`test:${v.key}`];
                          return copy;
                        })
                      }
                      keyboardType="decimal-pad"
                      editable={!disabled}
                    />
                    <Pressable style={styles.stepBtn} onPress={() => stepTestValue(v, 1)} disabled={disabled}>
                      <Text style={styles.stepBtnText}>+</Text>
                    </Pressable>
                  </View>
                </View>
              );
            })}
          </View>
        </View>
      )}

      <View style={styles.section}>
        <View style={styles.sectionHeader}>
          <Text style={formStyles.label}>Slots de material ({allSlots.length})</Text>
          <Pressable style={styles.smallAddButton} onPress={addSlot} disabled={disabled}>
            <Text style={styles.smallAddText}>+ Slot</Text>
          </Pressable>
        </View>
        <View style={styles.card}>
          {allSlots.map((slot) => (
            <View key={slot.slot} style={styles.slotEditRow}>
              <Pressable
                style={styles.slotBadge}
                onPress={() => onHighlightSlot?.(slot.slot)}
              >
                <Text style={styles.slotBadgeText}>#{slot.slot}</Text>
              </Pressable>
              <TextInput
                style={[formStyles.input, styles.compactInput, styles.slotNameInput, disabled && formStyles.inputDisabled]}
                value={slot.name}
                onChangeText={(txt) => renameSlot(slot.slot, txt)}
                editable={!disabled}
              />
              {allSlots.length > 1 && (
                <Pressable
                  style={styles.removeChip}
                  onPress={() => removeSlot(slot.slot)}
                  disabled={disabled}
                >
                  <Text style={styles.removeChipText}>✕</Text>
                </Pressable>
              )}
            </View>
          ))}
        </View>
      </View>

      <View style={styles.section}>
        <View style={styles.sectionHeader}>
          <Text style={formStyles.label}>Placas / Piezas ({definition.boards.length})</Text>
          <Pressable style={styles.smallAddButton} onPress={addBoard} disabled={disabled}>
            <Text style={styles.smallAddText}>+ Placa</Text>
          </Pressable>
        </View>
        <Text style={[formStyles.hint, styles.originHint]}>
          Origen [0, 0, 0] en la esquina trasera-inferior-izquierda (+X derecha, +Y arriba, +Z frente).
        </Text>

        {definition.boards.map((board) => {
          const isOpen = expandedBoardId === board.id;
          const bErrors = validation.boardErrors[board.id] ?? [];
          const evalBoard = evaluated.boards.find((eb) => eb.sourceId === board.id);
          return (
            <View key={board.id} style={[styles.card, bErrors.length > 0 && styles.cardError]}>
              <Pressable
                style={styles.boardHeader}
                onPress={() => setExpandedBoardId(isOpen ? null : board.id)}
              >
                <View style={styles.boardHeaderInfo}>
                  <Text style={styles.boardTitle}>{board.name || board.id}</Text>
                  <Text style={styles.boardSubtitle}>
                    {evalBoard
                      ? `${Math.round(evalBoard.widthMm)}×${Math.round(evalBoard.heightMm)}×${Math.round(evalBoard.depthMm)} mm · Slot #${board.materialSlot}`
                      : `Slot #${board.materialSlot}`}
                  </Text>
                </View>
                <Text style={styles.chevron}>{isOpen ? '▲' : '▼'}</Text>
              </Pressable>

              {bErrors.length > 0 && !isOpen && (
                <Text style={styles.errorText}>{bErrors[0]}</Text>
              )}

              {isOpen && (
                <View style={styles.boardBody}>
                  <View style={formStyles.field}>
                    <Text style={styles.subLabel}>Nombre de la placa</Text>
                    <TextInput
                      style={[formStyles.input, styles.compactInput, disabled && formStyles.inputDisabled]}
                      value={board.name}
                      onChangeText={(txt) => updateBoard(board.id, { name: txt })}
                      editable={!disabled}
                    />
                  </View>

                  <Text style={styles.groupHeading}>Dimensiones ({definition.units})</Text>
                  <View style={formStyles.row}>
                    {renderMeasureField(
                      `${board.id}:size.width`,
                      'Ancho (X)',
                      board.size.width,
                      (val) => updateBoard(board.id, { size: { ...board.size, width: val } }),
                      board.repeat ? (board.repeat.indexVar?.trim() || 'i') : undefined
                    )}
                    {renderMeasureField(
                      `${board.id}:size.height`,
                      'Alto (Y)',
                      board.size.height,
                      (val) => updateBoard(board.id, { size: { ...board.size, height: val } }),
                      board.repeat ? (board.repeat.indexVar?.trim() || 'i') : undefined
                    )}
                    {renderMeasureField(
                      `${board.id}:size.depth`,
                      'Prof. (Z)',
                      board.size.depth,
                      (val) => updateBoard(board.id, { size: { ...board.size, depth: val } }),
                      board.repeat ? (board.repeat.indexVar?.trim() || 'i') : undefined
                    )}
                  </View>
                  {focusedMeasureField === `${board.id}:size.width` &&
                    renderParameterPicker(
                      `${board.id}:size.width`,
                      board.size.width,
                      (val) => updateBoard(board.id, { size: { ...board.size, width: val } }),
                      board.repeat ? (board.repeat.indexVar?.trim() || 'i') : undefined
                    )}
                  {focusedMeasureField === `${board.id}:size.height` &&
                    renderParameterPicker(
                      `${board.id}:size.height`,
                      board.size.height,
                      (val) => updateBoard(board.id, { size: { ...board.size, height: val } }),
                      board.repeat ? (board.repeat.indexVar?.trim() || 'i') : undefined
                    )}
                  {focusedMeasureField === `${board.id}:size.depth` &&
                    renderParameterPicker(
                      `${board.id}:size.depth`,
                      board.size.depth,
                      (val) => updateBoard(board.id, { size: { ...board.size, depth: val } }),
                      board.repeat ? (board.repeat.indexVar?.trim() || 'i') : undefined
                    )}

                  <Text style={styles.groupHeading}>Posición desde [0,0,0] ({definition.units})</Text>
                  <View style={formStyles.row}>
                    {renderMeasureField(
                      `${board.id}:pos.x`,
                      'Pos X',
                      board.position.x,
                      (val) => updateBoard(board.id, { position: { ...board.position, x: val } }),
                      board.repeat ? (board.repeat.indexVar?.trim() || 'i') : undefined
                    )}
                    {renderMeasureField(
                      `${board.id}:pos.y`,
                      'Pos Y',
                      board.position.y,
                      (val) => updateBoard(board.id, { position: { ...board.position, y: val } }),
                      board.repeat ? (board.repeat.indexVar?.trim() || 'i') : undefined
                    )}
                    {renderMeasureField(
                      `${board.id}:pos.z`,
                      'Pos Z',
                      board.position.z,
                      (val) => updateBoard(board.id, { position: { ...board.position, z: val } }),
                      board.repeat ? (board.repeat.indexVar?.trim() || 'i') : undefined
                    )}
                  </View>
                  {focusedMeasureField === `${board.id}:pos.x` &&
                    renderParameterPicker(
                      `${board.id}:pos.x`,
                      board.position.x,
                      (val) => updateBoard(board.id, { position: { ...board.position, x: val } }),
                      board.repeat ? (board.repeat.indexVar?.trim() || 'i') : undefined
                    )}
                  {focusedMeasureField === `${board.id}:pos.y` &&
                    renderParameterPicker(
                      `${board.id}:pos.y`,
                      board.position.y,
                      (val) => updateBoard(board.id, { position: { ...board.position, y: val } }),
                      board.repeat ? (board.repeat.indexVar?.trim() || 'i') : undefined
                    )}
                  {focusedMeasureField === `${board.id}:pos.z` &&
                    renderParameterPicker(
                      `${board.id}:pos.z`,
                      board.position.z,
                      (val) => updateBoard(board.id, { position: { ...board.position, z: val } }),
                      board.repeat ? (board.repeat.indexVar?.trim() || 'i') : undefined
                    )}

                  <View style={formStyles.field}>
                    <Text style={styles.subLabel}>Slot de material</Text>
                    <View style={formStyles.chipRow}>
                      {allSlots.map((slot) => {
                        const active = board.materialSlot === slot.slot;
                        return (
                          <Pressable
                            key={slot.slot}
                            style={[formStyles.chip, active && formStyles.chipActive]}
                            onPress={() => {
                              updateBoard(board.id, { materialSlot: slot.slot });
                              onHighlightSlot?.(slot.slot);
                            }}
                            disabled={disabled}
                          >
                            <Text style={[formStyles.chipText, active && formStyles.chipTextActive]}>
                              #{slot.slot} {slot.name}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>
                  </View>

                  <View style={formStyles.field}>
                    <Text style={styles.subLabel}>Orientación de veta / textura</Text>
                    <View style={formStyles.chipRow}>
                      {GRAIN_OPTIONS.map((opt) => {
                        const active = (board.grain ?? 'auto') === opt.key;
                        return (
                          <Pressable
                            key={opt.key}
                            style={[formStyles.chip, active && formStyles.chipActive]}
                            onPress={() => updateBoard(board.id, { grain: opt.key })}
                            disabled={disabled}
                          >
                            <Text style={[formStyles.chipText, active && formStyles.chipTextActive]}>
                              {opt.label}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>
                  </View>

                  <Toggle
                    label="Incluir en despiece y presupuesto"
                    value={board.includeInCutList !== false}
                    onValueChange={(val) => updateBoard(board.id, { includeInCutList: val })}
                  />

                  <View style={formStyles.field}>
                    <Text style={styles.subLabel}>Superficie de mesada (recortable para anafes/bachas)</Text>
                    <View style={formStyles.chipRow}>
                      {[
                        {
                          key: 'auto' as const,
                          label: `Auto (${
                            resolveIsSlotDefaultCountertop(board.materialSlot, {
                              slotTypes,
                              materialTypes,
                              slotDisplayName: allSlots.find((s) => s.slot === board.materialSlot)?.name,
                            })
                              ? 'Mesada'
                              : 'No'
                          })`,
                        },
                        { key: 'yes' as const, label: 'Sí (mesada)' },
                        { key: 'no' as const, label: 'No' },
                      ].map((opt) => {
                        const currentKey =
                          board.isCountertop === true
                            ? 'yes'
                            : board.isCountertop === false
                              ? 'no'
                              : 'auto';
                        const active = currentKey === opt.key;
                        return (
                          <Pressable
                            key={opt.key}
                            style={[formStyles.chip, active && formStyles.chipActive]}
                            onPress={() => {
                              const nextVal =
                                opt.key === 'yes' ? true : opt.key === 'no' ? false : undefined;
                              const nextBoards = definition.boards.map((b) => {
                                if (b.id !== board.id) return b;
                                const copy = { ...b };
                                if (nextVal === undefined) {
                                  delete copy.isCountertop;
                                } else {
                                  copy.isCountertop = nextVal;
                                }
                                return copy;
                              });
                              onChange({ ...definition, boards: nextBoards });
                            }}
                            disabled={disabled}
                          >
                            <Text style={[formStyles.chipText, active && formStyles.chipTextActive]}>
                              {opt.label}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>
                  </View>

                  {bErrors.length > 0 && (
                    <View style={styles.boardErrorBox}>
                      {bErrors.map((err, i) => (
                        <Text key={i} style={styles.errorText}>• {err}</Text>
                      ))}
                    </View>
                  )}

                  <View style={styles.boardFooterActions}>
                    <Pressable
                      style={styles.smallGhostButton}
                      onPress={() => duplicateBoard(board)}
                      disabled={disabled}
                    >
                      <Text style={styles.smallGhostText}>Duplicar</Text>
                    </Pressable>
                    {definition.boards.length > 1 && (
                      <Pressable
                        style={styles.smallDangerButton}
                        onPress={() => removeBoard(board.id)}
                        disabled={disabled}
                      >
                        <Text style={styles.smallDangerText}>Eliminar</Text>
                      </Pressable>
                    )}
                  </View>
                </View>
              )}
            </View>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    gap: 14,
    marginBottom: 14,
  },
  section: {
    gap: 8,
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  originHint: {
    marginBottom: 2,
  },
  card: {
    backgroundColor: COLORS.bgAlt,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: RADII.md,
    padding: 12,
    gap: 8,
  },
  cardError: {
    borderColor: COLORS.error,
  },
  cardTopRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 8,
  },
  subLabel: {
    fontSize: 11,
    fontWeight: '600',
    color: COLORS.textMuted,
    marginBottom: 4,
  },
  groupHeading: {
    fontSize: 11,
    fontWeight: '700',
    color: COLORS.textHeading,
    textTransform: 'uppercase',
    marginTop: 2,
  },
  compactInput: {
    minHeight: 38,
    paddingHorizontal: 10,
    fontSize: 13,
    backgroundColor: COLORS.surface,
  },
  inputFocused: {
    borderColor: COLORS.primary,
  },
  inputError: {
    borderColor: COLORS.dangerStrong,
  },
  paramPickerBox: {
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: RADII.sm,
    padding: 8,
    gap: 6,
  },
  paramPickerHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  paramPickerTitle: {
    fontSize: 11,
    fontWeight: '600',
    color: COLORS.textMuted,
  },
  paramPickerClose: {
    fontSize: 12,
    fontWeight: '700',
    color: COLORS.textMuted,
    paddingHorizontal: 4,
  },
  paramChipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  paramChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: RADII.sm,
    backgroundColor: COLORS.primarySoft,
    borderWidth: 1,
    borderColor: COLORS.primaryBorder,
  },
  paramChipRepeat: {
    backgroundColor: COLORS.surfaceAlt,
    borderColor: COLORS.border,
  },
  paramChipKey: {
    fontSize: 12,
    fontWeight: '700',
    color: COLORS.primary,
  },
  paramChipLabel: {
    fontSize: 11,
    color: COLORS.textMuted,
  },
  formulaInputBox: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 3,
    paddingVertical: 6,
  },
  formulaVarChip: {
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: RADII.sm,
    backgroundColor: COLORS.primarySoft,
    borderWidth: 1,
    borderColor: COLORS.primaryBorder,
  },
  formulaVarChipRepeat: {
    backgroundColor: COLORS.surfaceAlt,
    borderColor: COLORS.border,
  },
  formulaVarChipUnknown: {
    backgroundColor: COLORS.errorSoft,
    borderColor: COLORS.errorBorder,
  },
  formulaVarChipText: {
    fontSize: 12,
    fontWeight: '700',
    color: COLORS.primary,
  },
  formulaVarChipTextRepeat: {
    color: COLORS.textHeading,
  },
  formulaVarChipTextUnknown: {
    color: COLORS.dangerText,
  },
  formulaPlainText: {
    fontSize: 13,
    fontWeight: '500',
    color: COLORS.text,
  },
  evalBadge: {
    fontSize: 11,
    color: COLORS.textMuted,
    marginTop: 2,
  },
  errorText: {
    fontSize: 11,
    color: COLORS.dangerStrong,
    marginTop: 2,
  },
  validationBanner: {
    backgroundColor: COLORS.errorSoft,
    borderColor: COLORS.errorBorder,
    borderWidth: 1,
    borderRadius: RADII.md,
    padding: 10,
    gap: 4,
  },
  validationBannerTitle: {
    fontSize: 12,
    fontWeight: '700',
    color: COLORS.dangerText,
  },
  validationBannerItem: {
    fontSize: 12,
    color: COLORS.dangerText,
  },
  smallAddButton: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: RADII.sm,
    backgroundColor: COLORS.primarySoft,
    borderWidth: 1,
    borderColor: COLORS.primaryBorder,
  },
  smallAddText: {
    fontSize: 12,
    fontWeight: '700',
    color: COLORS.primary,
  },
  smallGhostButton: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: RADII.sm,
    backgroundColor: COLORS.surfaceAlt,
  },
  smallGhostText: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.textHeading,
  },
  smallDangerButton: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: RADII.sm,
    backgroundColor: COLORS.errorSoft,
  },
  smallDangerText: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.dangerText,
  },
  removeChip: {
    width: 34,
    height: 38,
    borderRadius: RADII.sm,
    backgroundColor: COLORS.errorSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  removeChipText: {
    fontSize: 13,
    fontWeight: '700',
    color: COLORS.dangerText,
  },
  summaryLine: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.textHeading,
  },
  testerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingVertical: 4,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
  },
  testerInfo: {
    flex: 1,
    minWidth: 0,
  },
  testerLabel: {
    fontSize: 13,
    fontWeight: '600',
    color: COLORS.text,
  },
  testerBounds: {
    fontSize: 11,
    color: COLORS.textMuted,
  },
  stepperGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  stepBtn: {
    width: 30,
    height: 32,
    borderRadius: RADII.sm,
    backgroundColor: COLORS.surfaceAlt,
    borderWidth: 1,
    borderColor: COLORS.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepBtnText: {
    fontSize: 16,
    fontWeight: '700',
    color: COLORS.text,
  },
  testerInput: {
    width: 72,
    height: 32,
    borderRadius: RADII.sm,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.surface,
    textAlign: 'center',
    fontSize: 13,
    color: COLORS.text,
    paddingHorizontal: 6,
  },
  slotEditRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  slotBadge: {
    paddingHorizontal: 10,
    height: 38,
    borderRadius: RADII.sm,
    backgroundColor: COLORS.primarySoft,
    borderWidth: 1,
    borderColor: COLORS.primaryBorder,
    justifyContent: 'center',
    alignItems: 'center',
  },
  slotBadgeText: {
    fontSize: 12,
    fontWeight: '700',
    color: COLORS.primary,
  },
  slotNameInput: {
    flex: 1,
  },
  boardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  boardHeaderInfo: {
    flex: 1,
    minWidth: 0,
  },
  boardTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: COLORS.text,
  },
  boardSubtitle: {
    fontSize: 12,
    color: COLORS.textMuted,
  },
  chevron: {
    fontSize: 12,
    color: COLORS.textMuted,
  },
  boardBody: {
    marginTop: 6,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
    gap: 8,
  },
  boardErrorBox: {
    backgroundColor: COLORS.errorSoft,
    borderRadius: RADII.sm,
    padding: 8,
    gap: 2,
  },
  boardFooterActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 8,
    marginTop: 4,
  },
});

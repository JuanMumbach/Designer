import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { COLORS, RADII } from '../../../constants/theme';
import {
  deleteObjectVariant,
  fetchAllObjectVariants,
  fetchObjectVariants,
  fetchObjectVersion,
  importObjectVariants,
  updateObjectVersion,
} from '../../../services/api';
import { MaterialPart } from '../../../services/materialParts';
import {
  checkVariantPartsCompatibility,
  compareVariantGroups,
  getImportablePreviousVariants,
  getVariantHandleTypeKey,
  isVariantParametric,
  ObjectVariant,
  parseDefaultVariantsSegment,
  parseVariantProperties,
  resolveActiveVariants,
  serializeDefaultVariantsSegment,
} from '../../../services/variants';
import { serializeObjectProperties } from '../../../services/useFurnitureModels';

interface ObjectVariantsSectionProps {
  objectId: string;
  creatorId?: string;
  currentMaterialParts?: MaterialPart[];
  disabled?: boolean;
  reloadKey?: number;
  onPreviewVariantsChange?: (variants: ObjectVariant[]) => void;
  onEditVariant: (variant: ObjectVariant | null, version: number) => void;
}

interface VariantGroupItem {
  group: string;
  label: string;
  allowNone: boolean;
  variants: ObjectVariant[];
}

export default function ObjectVariantsSection({
  objectId,
  creatorId,
  currentMaterialParts = [],
  disabled,
  reloadKey,
  onPreviewVariantsChange,
  onEditVariant,
}: ObjectVariantsSectionProps) {
  const [version, setVersion] = useState<number | null>(null);
  const [versionCreatorId, setVersionCreatorId] = useState<string>('');
  const [versionProperties, setVersionProperties] = useState<string>('');
  const [variants, setVariants] = useState<ObjectVariant[]>([]);
  const [allVariants, setAllVariants] = useState<ObjectVariant[]>([]);
  const [selectedVariants, setSelectedVariants] = useState<Record<string, string | null>>({});
  const [previewCandidate, setPreviewCandidate] = useState<ObjectVariant | null>(null);
  const [previousExpanded, setPreviousExpanded] = useState(false);
  const [importingIds, setImportingIds] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const verData = await fetchObjectVersion(objectId);
      setVersion(verData.version);
      setVersionCreatorId(verData.creatorId || '');
      let rawProps = '';
      if (typeof verData.objectProperties === 'string') {
        rawProps = verData.objectProperties;
      } else if (verData.objectProperties && typeof verData.objectProperties === 'object') {
        rawProps = serializeObjectProperties(verData.objectProperties);
      }
      setVersionProperties(rawProps);
      const varList = await fetchObjectVariants(objectId, verData.version);
      setVariants(varList);
      if (verData.version > 1) {
        try {
          const allList = await fetchAllObjectVariants(objectId);
          setAllVariants(allList);
        } catch {
          setAllVariants([]);
        }
      } else {
        setAllVariants([]);
      }
    } catch {
      setVariants([]);
      setAllVariants([]);
    } finally {
      setLoading(false);
    }
  }, [objectId]);

  useEffect(() => {
    loadData();
  }, [loadData, reloadKey]);

  const defaultVariants = React.useMemo(
    () => parseDefaultVariantsSegment(versionProperties),
    [versionProperties]
  );

  const importableCandidates = React.useMemo(
    () =>
      version && version > 1
        ? getImportablePreviousVariants(allVariants, version, variants)
        : [],
    [allVariants, version, variants]
  );

  useEffect(() => {
    if (
      previewCandidate &&
      !importableCandidates.some((c) => c.id === previewCandidate.id)
    ) {
      setPreviewCandidate(null);
    }
  }, [importableCandidates, previewCandidate]);

  const activePreviewVariants = React.useMemo(() => {
    const resolved = resolveActiveVariants(variants, defaultVariants, selectedVariants);
    if (!previewCandidate) return resolved;
    const candidateGroup =
      parseVariantProperties(previewCandidate.variantProperties).group || 'default';
    const withoutSameGroup = resolved.filter(
      (v) => (parseVariantProperties(v.variantProperties).group || 'default') !== candidateGroup
    );
    return [...withoutSameGroup, previewCandidate];
  }, [variants, defaultVariants, selectedVariants, previewCandidate]);

  useEffect(() => {
    onPreviewVariantsChange?.(activePreviewVariants);
  }, [activePreviewVariants, onPreviewVariantsChange]);

  const handleSelectPreviewVariant = (groupName: string, variantId: string | null) => {
    setPreviewCandidate(null);
    setSelectedVariants((prev) => ({ ...prev, [groupName]: variantId }));
  };

  const handleImportVariants = async (idsToImport: string[]) => {
    if (!version || idsToImport.length === 0) return;
    const effectiveCreatorId = creatorId || versionCreatorId;
    if (!effectiveCreatorId) {
      Alert.alert('Error', 'No se pudo identificar el usuario para importar variantes.');
      return;
    }

    setImportingIds((prev) => {
      const next = new Set(prev);
      idsToImport.forEach((id) => next.add(id));
      return next;
    });

    try {
      await importObjectVariants(objectId, version, {
        variantIds: idsToImport,
        preserveDefaults: true,
        creatorId: effectiveCreatorId,
      });
      if (previewCandidate && idsToImport.includes(previewCandidate.id)) {
        setPreviewCandidate(null);
      }
      await loadData();
    } catch {
      Alert.alert('Error', 'No se pudieron importar las variantes seleccionadas.');
    } finally {
      setImportingIds((prev) => {
        const next = new Set(prev);
        idsToImport.forEach((id) => next.delete(id));
        return next;
      });
    }
  };

  const groups: VariantGroupItem[] = React.useMemo(() => {
    const map = new Map<string, VariantGroupItem>();
    for (const v of variants) {
      const parsed = parseVariantProperties(v.variantProperties);
      const grp = parsed.group || 'default';
      let entry = map.get(grp);
      if (!entry) {
        entry = {
          group: grp,
          label: parsed.label || grp,
          allowNone: parsed.allowNone ?? true,
          variants: [],
        };
        map.set(grp, entry);
      }
      entry.variants.push(v);
    }
    return Array.from(map.values()).sort((a, b) => compareVariantGroups(a.group, b.group));
  }, [variants]);

  const handleSetDefaultVariant = async (groupName: string, variantId: string | null) => {
    if (!version) return;
    const nextDefaults = { ...defaultVariants, [groupName]: variantId };
    const seg = serializeDefaultVariantsSegment(nextDefaults);

    const filtered = versionProperties
      .split(';')
      .map((s) => s.trim())
      .filter((s) => Boolean(s) && !s.toLowerCase().startsWith('default-variants:'))
      .join(';');

    const nextProps = seg ? (filtered ? `${filtered};${seg}` : seg) : filtered;

    try {
      await updateObjectVersion(objectId, version, { objectProperties: nextProps });
      setVersionProperties(nextProps);
    } catch {
      Alert.alert('Error', 'No se pudo actualizar la variante predeterminada.');
    }
  };

  const handleDeleteVariant = (v: ObjectVariant) => {
    const doDelete = async () => {
      try {
        await deleteObjectVariant(v.id);
        const parsed = parseVariantProperties(v.variantProperties);
        const grp = parsed.group || 'default';
        if (defaultVariants[grp] === v.id) {
          await handleSetDefaultVariant(grp, null);
        }
        await loadData();
      } catch {
        Alert.alert('Error', 'No se pudo eliminar la variante.');
      }
    };

    const msg = `¿Seguro que deseás eliminar la variante "${v.name}"?`;
    if (Platform.OS === 'web') {
      if (window.confirm(msg)) {
        doDelete();
      }
    } else {
      Alert.alert('Eliminar variante', msg, [
        { text: 'Cancelar', style: 'cancel' },
        { text: 'Eliminar', style: 'destructive', onPress: doDelete },
      ]);
    }
  };

  return (
    <View style={styles.container}>
      <View style={styles.headerRow}>
        <View style={styles.headerInfo}>
          <Text style={styles.title}>Accesorios y Variantes</Text>
          <Text style={styles.subtitle}>
            Configurá variaciones geométricas y accesorios intercambiables para este módulo.
          </Text>
        </View>
        <Pressable
          style={[styles.addBtn, (disabled || !version) && styles.addBtnDisabled]}
          disabled={disabled || !version}
          onPress={() => version && onEditVariant(null, version)}
        >
          <Text style={styles.addBtnText}>+ Nueva variante</Text>
        </Pressable>
      </View>

      {loading ? (
        <Text style={styles.loadingText}>Cargando variantes...</Text>
      ) : groups.length === 0 ? (
        <View style={styles.emptyContainer}>
          <Text style={styles.emptyText}>
            No hay variantes configuradas para este módulo. Podés agregar tiradores, patas o acabados alternativos.
          </Text>
        </View>
      ) : (
        groups.map((group) => {
          const currentDefault = defaultVariants[group.group] ?? null;
          const activeInGroup =
            activePreviewVariants.find(
              (v) => (parseVariantProperties(v.variantProperties).group || 'default') === group.group
            )?.id ?? null;
          return (
            <View key={group.group} style={styles.groupCard}>
              <View style={styles.groupHeader}>
                <Text style={styles.groupTitle}>{group.label}</Text>
                <Text style={styles.groupIdBadge}>grupo: {group.group}</Text>
              </View>

              <View style={styles.defaultRow}>
                <Text style={styles.defaultLabel}>Predeterminada:</Text>
                <View style={styles.defaultChips}>
                  {group.allowNone && (
                    <Pressable
                      style={[styles.defaultChip, currentDefault === null && styles.defaultChipActive]}
                      disabled={disabled}
                      onPress={() => handleSetDefaultVariant(group.group, null)}
                    >
                      <Text
                        style={[
                          styles.defaultChipText,
                          currentDefault === null && styles.defaultChipTextActive,
                        ]}
                      >
                        Ninguno
                      </Text>
                    </Pressable>
                  )}
                  {group.variants.map((v) => {
                    const isDef = currentDefault === v.id;
                    return (
                      <Pressable
                        key={v.id}
                        style={[styles.defaultChip, isDef && styles.defaultChipActive]}
                        disabled={disabled}
                        onPress={() => handleSetDefaultVariant(group.group, v.id)}
                      >
                        <Text style={[styles.defaultChipText, isDef && styles.defaultChipTextActive]}>
                          {v.name}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>

              <View style={styles.defaultRow}>
                <Text style={styles.defaultLabel}>Vista previa:</Text>
                <View style={styles.defaultChips}>
                  {group.allowNone && (
                    <Pressable
                      style={[styles.defaultChip, activeInGroup === null && styles.defaultChipActive]}
                      onPress={() => handleSelectPreviewVariant(group.group, null)}
                    >
                      <Text
                        style={[
                          styles.defaultChipText,
                          activeInGroup === null && styles.defaultChipTextActive,
                        ]}
                      >
                        Ninguno
                      </Text>
                    </Pressable>
                  )}
                  {group.variants.map((v) => {
                    const isPreviewed = activeInGroup === v.id;
                    return (
                      <Pressable
                        key={v.id}
                        style={[styles.defaultChip, isPreviewed && styles.defaultChipActive]}
                        onPress={() => handleSelectPreviewVariant(group.group, v.id)}
                      >
                        <Text
                          style={[
                            styles.defaultChipText,
                            isPreviewed && styles.defaultChipTextActive,
                          ]}
                        >
                          {v.name}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>

              <View style={styles.variantList}>
                {group.variants.map((v) => {
                  const isPreviewed = activeInGroup === v.id;
                  return (
                    <View key={v.id} style={styles.variantItem}>
                      <View style={styles.variantItemHeader}>
                        <View style={styles.variantTitleRow}>
                          <Text style={styles.variantName}>{v.name}</Text>
                          <View
                            style={[
                              styles.modeBadge,
                              v.mode === 'replace' ? styles.modeBadgeReplace : styles.modeBadgeAdditive,
                            ]}
                          >
                            <Text style={styles.modeBadgeText}>
                              {v.mode === 'replace' ? 'Reemplazo' : '+ Aditiva'}
                            </Text>
                          </View>
                          {isVariantParametric(v) && (
                            <View style={styles.parametricBadge}>
                              <Text style={styles.parametricBadgeText}>Paramétrico</Text>
                            </View>
                          )}
                          {defaultVariants[group.group] === v.id && (
                            <View style={styles.defaultBadge}>
                              <Text style={styles.defaultBadgeText}>Predeterminada</Text>
                            </View>
                          )}
                          {!!getVariantHandleTypeKey(v) && (
                            <View style={styles.handleTypeBadge}>
                              <Text style={styles.handleTypeBadgeText}>
                                handle: {getVariantHandleTypeKey(v)}
                              </Text>
                            </View>
                          )}
                        </View>
                        <View style={styles.variantActions}>
                          <Pressable
                            style={styles.actionBtn}
                            onPress={() =>
                              handleSelectPreviewVariant(
                                group.group,
                                isPreviewed && group.allowNone ? null : v.id
                              )
                            }
                          >
                            <Text style={styles.actionBtnText}>
                              {isPreviewed ? 'Viendo' : 'Vista previa'}
                            </Text>
                          </Pressable>
                          <Pressable
                            style={styles.actionBtn}
                            disabled={disabled}
                            onPress={() => version && onEditVariant(v, version)}
                          >
                            <Text style={styles.actionBtnText}>Editar</Text>
                          </Pressable>
                          <Pressable
                            style={styles.actionBtn}
                            disabled={disabled}
                            onPress={() => handleDeleteVariant(v)}
                          >
                            <Text style={styles.deleteBtnText}>Eliminar</Text>
                          </Pressable>
                        </View>
                      </View>
                      {!!v.fileURL && (
                        <Text style={styles.fileUrlText} numberOfLines={1}>
                          Modelo: {v.fileURL.split('/').pop()?.split('?')[0] || v.fileURL}
                        </Text>
                      )}
                    </View>
                  );
                })}
              </View>
            </View>
          );
        })
      )}

      {!loading && importableCandidates.length > 0 && (
        <View style={styles.previousSection}>
          <Pressable
            style={styles.previousHeader}
            onPress={() => setPreviousExpanded((prev) => !prev)}
          >
            <View style={styles.previousHeaderLeft}>
              <Text style={styles.previousTitle}>
                Disponibles de versiones anteriores ({importableCandidates.length})
              </Text>
              <Text style={styles.previousSubtitle}>
                Previsualizá variantes de versiones previas sobre la geometría actual e importalas sin duplicar archivos.
              </Text>
            </View>
            <Text style={styles.previousToggle}>
              {previousExpanded ? 'Ocultar ▲' : 'Mostrar ▼'}
            </Text>
          </Pressable>

          {previousExpanded && (
            <View style={styles.previousBody}>
              <View style={styles.previousBulkRow}>
                <Pressable
                  style={[
                    styles.importAllBtn,
                    (disabled || importingIds.size > 0) && styles.addBtnDisabled,
                  ]}
                  disabled={disabled || importingIds.size > 0}
                  onPress={() =>
                    handleImportVariants(importableCandidates.map((c) => c.id))
                  }
                >
                  <Text style={styles.importAllBtnText}>
                    {importingIds.size > 0 ? 'Importando...' : 'Habilitar todas'}
                  </Text>
                </Pressable>
              </View>

              <View style={styles.variantList}>
                {importableCandidates.map((cand) => {
                  const isPreviewed = previewCandidate?.id === cand.id;
                  const isImporting = importingIds.has(cand.id);
                  const parsed = parseVariantProperties(cand.variantProperties);
                  const compat = checkVariantPartsCompatibility(cand, currentMaterialParts);

                  return (
                    <View key={cand.id} style={styles.variantItem}>
                      <View style={styles.variantItemHeader}>
                        <View style={styles.variantTitleRow}>
                          <Text style={styles.variantName}>{cand.name}</Text>
                          <View style={styles.versionBadge}>
                            <Text style={styles.versionBadgeText}>v{cand.version}</Text>
                          </View>
                          <View
                            style={[
                              styles.modeBadge,
                              cand.mode === 'replace'
                                ? styles.modeBadgeReplace
                                : styles.modeBadgeAdditive,
                            ]}
                          >
                            <Text style={styles.modeBadgeText}>
                              {cand.mode === 'replace' ? 'Reemplazo' : '+ Aditiva'}
                            </Text>
                          </View>
                          <Text style={styles.groupIdBadge}>
                            grupo: {parsed.group || 'default'}
                          </Text>
                          {!compat.compatible && (
                            <View style={styles.warningBadge}>
                              <Text style={styles.warningBadgeText}>
                                ⚠ Piezas no encontradas ({compat.missingPartIds.length})
                              </Text>
                            </View>
                          )}
                        </View>
                        <View style={styles.variantActions}>
                          <Pressable
                            style={styles.actionBtn}
                            onPress={() =>
                              setPreviewCandidate((prev) =>
                                prev?.id === cand.id ? null : cand
                              )
                            }
                          >
                            <Text style={styles.actionBtnText}>
                              {isPreviewed ? 'Viendo' : 'Vista previa'}
                            </Text>
                          </Pressable>
                          <Pressable
                            style={[
                              styles.enableBtn,
                              (disabled || isImporting) && styles.addBtnDisabled,
                            ]}
                            disabled={disabled || isImporting}
                            onPress={() => handleImportVariants([cand.id])}
                          >
                            <Text style={styles.enableBtnText}>
                              {isImporting ? 'Habilitando...' : 'Habilitar en esta versión'}
                            </Text>
                          </Pressable>
                        </View>
                      </View>
                      {!compat.compatible && (
                        <Text style={styles.warningDetailText} numberOfLines={2}>
                          Referencias faltantes en despiece actual: {compat.missingPartIds.join(', ')}
                        </Text>
                      )}
                    </View>
                  );
                })}
              </View>
            </View>
          )}
        </View>
      )}

    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    gap: 16,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  headerInfo: {
    flex: 1,
  },
  title: {
    fontSize: 16,
    fontWeight: '700',
    color: COLORS.textHeading,
  },
  subtitle: {
    fontSize: 12,
    color: COLORS.textMuted,
    marginTop: 2,
  },
  addBtn: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: RADII.sm,
    backgroundColor: COLORS.primary,
  },
  addBtnDisabled: {
    opacity: 0.5,
  },
  addBtnText: {
    fontSize: 12,
    fontWeight: '700',
    color: COLORS.white,
  },
  loadingText: {
    fontSize: 13,
    color: COLORS.textMuted,
    paddingVertical: 12,
  },
  emptyContainer: {
    padding: 16,
    backgroundColor: COLORS.bgAlt,
    borderRadius: RADII.md,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  emptyText: {
    fontSize: 13,
    color: COLORS.textMuted,
    lineHeight: 18,
  },
  groupCard: {
    backgroundColor: COLORS.bgAlt,
    borderRadius: RADII.md,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 14,
    gap: 12,
  },
  groupHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  groupTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: COLORS.textHeading,
  },
  groupIdBadge: {
    fontSize: 11,
    color: COLORS.textMuted,
  },
  defaultRow: {
    gap: 6,
  },
  defaultLabel: {
    fontSize: 11,
    fontWeight: '600',
    color: COLORS.textHeading,
    textTransform: 'uppercase',
  },
  defaultChips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  defaultChip: {
    paddingVertical: 4,
    paddingHorizontal: 10,
    borderRadius: RADII.pill,
    backgroundColor: COLORS.surfaceAlt,
    borderWidth: 1,
    borderColor: COLORS.borderStrong,
  },
  defaultChipActive: {
    backgroundColor: COLORS.primarySoft,
    borderColor: COLORS.primary,
  },
  defaultChipText: {
    fontSize: 11,
    color: COLORS.textHeading,
  },
  defaultChipTextActive: {
    color: COLORS.primary,
    fontWeight: '700',
  },
  variantList: {
    gap: 8,
  },
  variantItem: {
    backgroundColor: COLORS.bg,
    borderRadius: RADII.sm,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 10,
    gap: 6,
  },
  variantItemHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  variantTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
  },
  variantName: {
    fontSize: 13,
    fontWeight: '600',
    color: COLORS.text,
  },
  modeBadge: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: RADII.sm,
  },
  modeBadgeAdditive: {
    backgroundColor: 'rgba(16, 185, 129, 0.15)',
  },
  modeBadgeReplace: {
    backgroundColor: 'rgba(245, 158, 11, 0.15)',
  },
  modeBadgeText: {
    fontSize: 10,
    fontWeight: '700',
    color: COLORS.textHeading,
  },
  parametricBadge: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: RADII.sm,
    backgroundColor: 'rgba(139, 92, 246, 0.15)',
  },
  parametricBadgeText: {
    fontSize: 10,
    fontWeight: '700',
    color: '#6d28d9',
  },
  defaultBadge: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: RADII.sm,
    backgroundColor: 'rgba(37, 99, 235, 0.15)',
  },
  defaultBadgeText: {
    fontSize: 10,
    fontWeight: '700',
    color: COLORS.primary,
  },
  handleTypeBadge: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: RADII.sm,
    backgroundColor: COLORS.surfaceAlt,
    borderWidth: 1,
    borderColor: COLORS.borderStrong,
  },
  handleTypeBadgeText: {
    fontSize: 10,
    fontWeight: '600',
    color: COLORS.textMuted,
  },
  variantActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  actionBtn: {
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  actionBtnText: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.primary,
  },
  deleteBtnText: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.danger,
  },
  fileUrlText: {
    fontSize: 11,
    color: COLORS.textMuted,
  },
  previousSection: {
    backgroundColor: COLORS.bgAlt,
    borderRadius: RADII.md,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 14,
    gap: 12,
  },
  previousHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  previousHeaderLeft: {
    flex: 1,
  },
  previousTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: COLORS.textHeading,
  },
  previousSubtitle: {
    fontSize: 12,
    color: COLORS.textMuted,
    marginTop: 2,
  },
  previousToggle: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.primary,
  },
  previousBody: {
    gap: 10,
  },
  previousBulkRow: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
  },
  importAllBtn: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: RADII.sm,
    backgroundColor: COLORS.primary,
  },
  importAllBtnText: {
    fontSize: 12,
    fontWeight: '700',
    color: COLORS.white,
  },
  versionBadge: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: RADII.sm,
    backgroundColor: COLORS.surfaceAlt,
    borderWidth: 1,
    borderColor: COLORS.borderStrong,
  },
  versionBadgeText: {
    fontSize: 10,
    fontWeight: '700',
    color: COLORS.textHeading,
  },
  warningBadge: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: RADII.sm,
    backgroundColor: 'rgba(245, 158, 11, 0.18)',
  },
  warningBadgeText: {
    fontSize: 10,
    fontWeight: '700',
    color: '#b45309',
  },
  warningDetailText: {
    fontSize: 11,
    color: '#b45309',
  },
  enableBtn: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: RADII.sm,
    backgroundColor: COLORS.primarySoft,
    borderWidth: 1,
    borderColor: COLORS.primary,
  },
  enableBtnText: {
    fontSize: 11,
    fontWeight: '700',
    color: COLORS.primary,
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.5)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 16,
  },
  modalCard: {
    width: '100%',
    maxWidth: 520,
    maxHeight: '90%',
    backgroundColor: COLORS.bg,
    borderRadius: RADII.lg,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 20,
    elevation: 8,
  },
  modalScroll: {
    gap: 12,
  },
  modalTitle: {
    fontSize: 17,
    fontWeight: '700',
    color: COLORS.textHeading,
    marginBottom: 8,
  },
  toggleRow: {
    marginBottom: 10,
  },
  filePickerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  fileInfo: {
    flex: 1,
    minHeight: 40,
    justifyContent: 'center',
    paddingHorizontal: 12,
    backgroundColor: COLORS.bgAlt,
    borderRadius: RADII.sm,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  fileInfoText: {
    fontSize: 12,
    color: COLORS.textMuted,
  },
  pickBtn: {
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: RADII.sm,
    backgroundColor: COLORS.surfaceAlt,
    borderWidth: 1,
    borderColor: COLORS.borderStrong,
  },
  pickBtnText: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.textHeading,
  },
  modalActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 10,
    marginTop: 14,
  },
  modalCancelBtn: {
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: RADII.md,
    borderWidth: 1,
    borderColor: COLORS.borderStrong,
  },
  modalCancelBtnText: {
    fontSize: 13,
    fontWeight: '600',
    color: COLORS.textHeading,
  },
  modalSaveBtn: {
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: RADII.md,
    backgroundColor: COLORS.primary,
  },
  modalSaveBtnDisabled: {
    opacity: 0.5,
  },
  modalSaveBtnText: {
    fontSize: 13,
    fontWeight: '700',
    color: COLORS.white,
  },
});

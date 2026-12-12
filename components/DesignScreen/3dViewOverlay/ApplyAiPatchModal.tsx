import React, { useMemo, useState } from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { COLORS, GLASS, RADII } from '@/constants/theme';
import type { MaterialMeta } from '@/services/api';
import type { DesignObject, ObjectTemplate } from '../3dView/DesignObjects';
import { formatProjectPatchSummary } from '@/services/aiPatch/patchFormatter';
import {
  AiProjectPatchEnvelope,
  parseAiPatchJson,
  validateProjectPatch,
} from '@/services/aiPatch/schema';

export default function ApplyAiPatchModal({
  visible,
  objects,
  objectTemplates,
  materials,
  onApplyPreview,
  onClose,
}: {
  visible: boolean;
  objects: DesignObject[];
  objectTemplates: ObjectTemplate[];
  materials: MaterialMeta[];
  onApplyPreview: (patch: AiProjectPatchEnvelope) => void;
  onClose: () => void;
}) {
  const [rawJson, setRawJson] = useState('');
  const [validatedPatch, setValidatedPatch] = useState<AiProjectPatchEnvelope | null>(null);
  const [errors, setErrors] = useState<string[]>([]);

  const materialNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of materials) {
      map.set(m.id, m.name);
    }
    return map;
  }, [materials]);

  const formattedActions = useMemo(() => {
    if (!validatedPatch) return [];
    return formatProjectPatchSummary(validatedPatch, {
      objects,
      objectTemplates,
      materialNameById,
    });
  }, [validatedPatch, objects, objectTemplates, materialNameById]);

  const handleValidate = () => {
    const parsed = parseAiPatchJson(rawJson);
    if (parsed.error) {
      setValidatedPatch(null);
      setErrors([parsed.error]);
      return;
    }

    const result = validateProjectPatch(parsed.value, {
      instanceIds: new Set(objects.map((o) => o.id)),
      modelIds: new Set(objectTemplates.map((t) => t.id)),
      materialIds: new Set(materials.map((m) => m.id)),
    });

    if (!result.valid || !result.patch) {
      setValidatedPatch(null);
      setErrors(result.errors);
      return;
    }

    setErrors([]);
    setValidatedPatch(result.patch);
  };

  const handleApply = () => {
    if (!validatedPatch) return;
    const patchToApply = validatedPatch;
    setRawJson('');
    setValidatedPatch(null);
    setErrors([]);
    onApplyPreview(patchToApply);
  };

  const handleClose = () => {
    setValidatedPatch(null);
    setErrors([]);
    onClose();
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={handleClose}>
      <View style={styles.backdrop}>
        <View style={styles.card}>
          <View style={styles.header}>
            <View style={styles.headerTitleRow}>
              <Ionicons name="sparkles-outline" size={18} color={COLORS.primary} />
              <Text style={styles.title}>Apply AI Changes</Text>
            </View>
            <Pressable onPress={handleClose} style={styles.closeBtn}>
              <Ionicons name="close" size={20} color={GLASS.text} />
            </Pressable>
          </View>

          <Text style={styles.subtitle}>
            Paste the JSON patch from your AI chat. Changes will preview in memory until you Save or Discard.
          </Text>

          <TextInput
            style={styles.input}
            multiline
            value={rawJson}
            onChangeText={(text) => {
              setRawJson(text);
              if (validatedPatch) setValidatedPatch(null);
              if (errors.length > 0) setErrors([]);
            }}
            placeholder='{"version": 1, "scope": "project", "summary": "...", "actions": [...]}'
            placeholderTextColor="#888"
            textAlignVertical="top"
            autoCapitalize="none"
            autoCorrect={false}
          />

          {errors.length > 0 && (
            <ScrollView style={styles.errorBox}>
              <Text style={styles.errorTitle}>Validation Errors ({errors.length})</Text>
              {errors.map((err, idx) => (
                <Text key={idx} style={styles.errorItem}>
                  • {err}
                </Text>
              ))}
            </ScrollView>
          )}

          {validatedPatch && (
            <ScrollView style={styles.previewBox}>
              <Text style={styles.previewSummary}>{validatedPatch.summary}</Text>
              <Text style={styles.previewCount}>
                {formattedActions.length} proposed {formattedActions.length === 1 ? 'operation' : 'operations'}:
              </Text>
              {formattedActions.map((line, idx) => (
                <Text key={idx} style={styles.previewLine}>
                  {idx + 1}. {line}
                </Text>
              ))}
            </ScrollView>
          )}

          <View style={styles.footer}>
            <Pressable style={styles.secondaryBtn} onPress={handleClose}>
              <Text style={styles.secondaryBtnText}>Cancel</Text>
            </Pressable>
            {!validatedPatch ? (
              <Pressable style={styles.primaryBtn} onPress={handleValidate}>
                <Text style={styles.primaryBtnText}>Validate Patch</Text>
              </Pressable>
            ) : (
              <Pressable style={styles.primaryBtn} onPress={handleApply}>
                <Text style={styles.primaryBtnText}>Preview in 3D</Text>
              </Pressable>
            )}
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.45)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 16,
  },
  card: {
    width: '100%',
    maxWidth: 560,
    maxHeight: '85%',
    backgroundColor: '#ffffff',
    borderRadius: RADII.lg,
    padding: 18,
    shadowColor: '#000',
    shadowOpacity: 0.2,
    shadowRadius: 16,
    elevation: 8,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 6,
  },
  headerTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  title: {
    fontSize: 17,
    fontWeight: '700',
    color: '#1a1a1a',
  },
  closeBtn: {
    padding: 4,
  },
  subtitle: {
    fontSize: 13,
    color: '#555',
    marginBottom: 12,
  },
  input: {
    minHeight: 140,
    maxHeight: 220,
    borderWidth: 1,
    borderColor: '#d0d5dd',
    borderRadius: RADII.md,
    padding: 10,
    fontSize: 12,
    fontFamily: 'monospace',
    color: '#1a1a1a',
    backgroundColor: '#f8fafc',
    marginBottom: 12,
  },
  errorBox: {
    maxHeight: 140,
    backgroundColor: '#fef2f2',
    borderWidth: 1,
    borderColor: '#fecaca',
    borderRadius: RADII.md,
    padding: 10,
    marginBottom: 12,
  },
  errorTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: '#b91c1c',
    marginBottom: 4,
  },
  errorItem: {
    fontSize: 12,
    color: '#991b1b',
    marginBottom: 2,
  },
  previewBox: {
    maxHeight: 160,
    backgroundColor: '#f0fdf4',
    borderWidth: 1,
    borderColor: '#bbf7d0',
    borderRadius: RADII.md,
    padding: 10,
    marginBottom: 12,
  },
  previewSummary: {
    fontSize: 13,
    fontWeight: '700',
    color: '#166534',
    marginBottom: 4,
  },
  previewCount: {
    fontSize: 12,
    color: '#15803d',
    marginBottom: 6,
  },
  previewLine: {
    fontSize: 12,
    color: '#14532d',
    marginBottom: 3,
  },
  footer: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 10,
  },
  secondaryBtn: {
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: RADII.md,
    borderWidth: 1,
    borderColor: '#d0d5dd',
  },
  secondaryBtnText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#344054',
  },
  primaryBtn: {
    paddingHorizontal: 16,
    paddingVertical: 9,
    borderRadius: RADII.md,
    backgroundColor: COLORS.primary,
  },
  primaryBtnText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#ffffff',
  },
});

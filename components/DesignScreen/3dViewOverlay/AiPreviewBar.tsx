import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { COLORS, RADII } from '@/constants/theme';
import GlassSurface from './GlassSurface';

export default function AiPreviewBar({
  summary,
  onSave,
  onDiscard,
}: {
  summary: string;
  onSave: () => void;
  onDiscard: () => void;
}) {
  return (
    <View style={styles.wrapper} pointerEvents="box-none">
      <GlassSurface style={styles.bar}>
        <View style={styles.info}>
          <Ionicons name="sparkles" size={16} color={COLORS.primary} />
          <View style={styles.textWrap}>
            <Text style={styles.badge}>AI PREVIEW (UNSAVED)</Text>
            <Text style={styles.summary} numberOfLines={1}>
              {summary}
            </Text>
          </View>
        </View>
        <View style={styles.actions}>
          <Pressable style={styles.discardBtn} onPress={onDiscard}>
            <Text style={styles.discardText}>Discard</Text>
          </Pressable>
          <Pressable style={styles.saveBtn} onPress={onSave}>
            <Text style={styles.saveText}>Save</Text>
          </Pressable>
        </View>
      </GlassSurface>
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    position: 'absolute',
    top: 14,
    left: 0,
    right: 0,
    alignItems: 'center',
    zIndex: 50,
    paddingHorizontal: 16,
  },
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: RADII.lg,
    maxWidth: 640,
    width: '100%',
  },
  info: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flex: 1,
    minWidth: 0,
  },
  textWrap: {
    flex: 1,
    minWidth: 0,
  },
  badge: {
    fontSize: 10,
    fontWeight: '700',
    color: COLORS.primary,
    letterSpacing: 0.5,
  },
  summary: {
    fontSize: 13,
    fontWeight: '600',
    color: '#1a1a1a',
  },
  actions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  discardBtn: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: RADII.md,
    borderWidth: 1,
    borderColor: '#dc2626',
    backgroundColor: 'rgba(220, 38, 38, 0.08)',
  },
  discardText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#dc2626',
  },
  saveBtn: {
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: RADII.md,
    backgroundColor: COLORS.primary,
  },
  saveText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#ffffff',
  },
});

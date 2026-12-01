import Ionicons from '@expo/vector-icons/Ionicons';
import { useRouter } from 'expo-router';
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { COLORS, RADII } from '../../constants/theme';
import { useOffline } from '../../services/OfflineContext';

export default function OfflineFeatureGuard({
  title,
  description,
}: {
  title: string;
  description: string;
}) {
  const router = useRouter();
  const { isDeviceOnline, isApiReachable, isCheckingConnection, checkConnectionNow } = useOffline();
  const isServerUnreachable = isDeviceOnline && !isApiReachable;

  return (
    <View style={styles.container}>
      <View style={styles.card}>
        <View style={styles.iconWrap}>
          <Ionicons name="cloud-offline-outline" size={28} color={COLORS.primary} />
        </View>
        <Text style={styles.badge}>
          {isServerUnreachable ? 'SERVIDOR NO DISPONIBLE' : 'DISPONIBLE SOLO CON CONEXIÓN'}
        </Text>
        <Text style={styles.title}>{title}</Text>
        <Text style={styles.description}>{description}</Text>
        <Text style={styles.hint}>
          {isServerUnreachable
            ? 'No se pudo conectar con el servidor. La aplicación cambió a modo local para que puedas seguir explorando el catálogo en caché, editar diseños en 3D y guardar proyectos localmente.'
            : 'Mientras estés sin conexión podés seguir explorando el catálogo del espacio activo en modo lectura, editar diseños en 3D y guardar proyectos y versiones localmente.'}
        </Text>
        <View style={styles.actions}>
          {isServerUnreachable && (
            <Pressable
              style={({ pressed }) => [
                styles.secondaryButton,
                pressed && styles.secondaryPressed,
                isCheckingConnection && styles.disabledButton,
              ]}
              disabled={isCheckingConnection}
              onPress={() => {
                void checkConnectionNow();
              }}
              accessibilityRole="button"
            >
              <Text style={styles.secondaryText}>
                {isCheckingConnection ? 'Comprobando...' : 'Reintentar conexión'}
              </Text>
            </Pressable>
          )}
          <Pressable
            style={({ pressed }) => [styles.primaryButton, pressed && styles.primaryPressed]}
            onPress={() => router.replace('/projectManager')}
            accessibilityRole="button"
          >
            <Text style={styles.primaryText}>Ir a Proyectos</Text>
          </Pressable>
          <Pressable
            style={({ pressed }) => [styles.secondaryButton, pressed && styles.secondaryPressed]}
            onPress={() => router.replace('/design')}
            accessibilityRole="button"
          >
            <Text style={styles.secondaryText}>Abrir Diseño</Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: COLORS.bgAlt,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  card: {
    width: '100%',
    maxWidth: 480,
    backgroundColor: COLORS.surface,
    borderRadius: RADII.xl,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 24,
    alignItems: 'center',
    gap: 12,
  },
  iconWrap: {
    width: 56,
    height: 56,
    borderRadius: RADII.full,
    backgroundColor: COLORS.primarySoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badge: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.7,
    color: COLORS.primary,
  },
  title: {
    fontSize: 20,
    fontWeight: '700',
    color: COLORS.text,
    textAlign: 'center',
  },
  description: {
    fontSize: 14,
    lineHeight: 20,
    color: COLORS.textBody,
    textAlign: 'center',
  },
  hint: {
    fontSize: 13,
    lineHeight: 19,
    color: COLORS.textMuted,
    textAlign: 'center',
    backgroundColor: COLORS.bgAlt,
    borderRadius: RADII.md,
    padding: 12,
  },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
    marginTop: 4,
  },
  primaryButton: {
    backgroundColor: COLORS.primary,
    paddingVertical: 10,
    paddingHorizontal: 18,
    borderRadius: RADII.md,
  },
  primaryPressed: {
    backgroundColor: COLORS.primaryPressed,
  },
  primaryText: {
    color: COLORS.white,
    fontWeight: '700',
    fontSize: 14,
  },
  secondaryButton: {
    backgroundColor: COLORS.surfaceAlt,
    paddingVertical: 10,
    paddingHorizontal: 18,
    borderRadius: RADII.md,
  },
  secondaryPressed: {
    backgroundColor: COLORS.border,
  },
  secondaryText: {
    color: COLORS.textHeading,
    fontWeight: '600',
    fontSize: 14,
  },
  disabledButton: {
    opacity: 0.5,
  },
});

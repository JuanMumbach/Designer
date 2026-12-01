import Ionicons from '@expo/vector-icons/Ionicons';
import React from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { COLORS, RADII } from '../../constants/theme';
import { useOffline } from '../../services/OfflineContext';

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 MB';
  const mb = bytes / (1024 * 1024);
  if (mb < 0.1) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${mb.toFixed(1)} MB`;
}

function formatSyncDate(iso?: string | null): string {
  if (!iso) return 'Nunca';
  const date = new Date(iso);
  if (isNaN(date.getTime())) return 'Nunca';
  return date.toLocaleString();
}

export default function WorkspaceOfflineModal({
  visible,
  workspaceName,
  onClose,
}: {
  visible: boolean;
  workspaceName: string;
  onClose: () => void;
}) {
  const {
    isOnline,
    isDeviceOnline,
    isApiReachable,
    isCheckingConnection,
    checkConnectionNow,
    isOfflineModeEnabled,
    setOfflineModeEnabled,
    pendingSyncCount,
    failedSyncCount,
    isSyncing,
    lastSyncError,
    syncNow,
    workspaceMeta,
    workspaceStats,
    prepareProgress,
    isPreparingWorkspace,
  } = useOffline();
  const isServerUnreachable = isDeviceOnline && !isApiReachable;
  const isPendingOfflineDownload =
    !isOnline && isOfflineModeEnabled && !workspaceMeta?.lastPreparedAtUtc && !isPreparingWorkspace;

  const progressRatio =
    prepareProgress && prepareProgress.total > 0
      ? Math.min(1, prepareProgress.completed / prepareProgress.total)
      : 0;

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.scrim}>
        <View style={styles.card}>
          <View style={styles.header}>
            <View style={styles.headerTitleWrap}>
              <Ionicons
                name={isOnline ? 'cloud-done-outline' : 'cloud-offline-outline'}
                size={20}
                color={isOnline ? COLORS.primary : '#d97706'}
              />
              <Text style={styles.title}>Modo sin conexión</Text>
            </View>
            <Pressable onPress={onClose} hitSlop={8} accessibilityRole="button" accessibilityLabel="Cerrar">
              <Ionicons name="close" size={20} color={COLORS.textMuted} />
            </Pressable>
          </View>

          <Text style={styles.workspaceLabel}>{workspaceName}</Text>

          <View style={styles.toggleRow}>
            <View style={styles.toggleTextWrap}>
              <Text style={styles.toggleTitle}>Activar modo sin conexión</Text>
              <Text style={styles.toggleSubtitle}>
                {isOfflineModeEnabled
                  ? 'Los recursos se actualizan automáticamente en segundo plano.'
                  : 'Actívalo para trabajar en este espacio sin conexión.'}
              </Text>
            </View>
            <Pressable
              accessibilityRole="switch"
              accessibilityState={{ checked: isOfflineModeEnabled }}
              style={[styles.switchTrack, isOfflineModeEnabled && styles.switchTrackActive]}
              onPress={() => {
                void setOfflineModeEnabled(!isOfflineModeEnabled);
              }}
            >
              <View style={[styles.switchThumb, isOfflineModeEnabled && styles.switchThumbActive]} />
            </Pressable>
          </View>

          {isPendingOfflineDownload && (
            <View style={styles.pendingBanner}>
              <Ionicons
                name="cloud-offline-outline"
                size={18}
                color="#d97706"
                style={styles.pendingBannerIcon}
              />
              <Text style={styles.pendingBannerText}>
                {isServerUnreachable
                  ? 'El modo sin conexión estará disponible cuando la aplicación vuelva a conectarse con el servidor y se descarguen los archivos necesarios.'
                  : 'El modo sin conexión estará disponible cuando la aplicación vuelva a conectarse a internet y se descarguen los archivos necesarios.'}
              </Text>
            </View>
          )}

          <View style={styles.statsBox}>
            <View style={styles.statRow}>
              <Text style={styles.statLabel}>Estado de red</Text>
              <Text style={[styles.statValue, !isOnline && styles.statWarn]}>
                {isOnline
                  ? 'En línea'
                  : isServerUnreachable
                  ? 'Servidor no disponible (modo local)'
                  : 'Sin conexión a internet'}
              </Text>
            </View>
            <View style={styles.statRow}>
              <Text style={styles.statLabel}>Modo sin conexión</Text>
              <Text style={styles.statValue}>
                {isOfflineModeEnabled ? 'Activado' : 'Desactivado'}
              </Text>
            </View>
            <View style={styles.statRow}>
              <Text style={styles.statLabel}>Última sincronización de catálogo</Text>
              <Text style={styles.statValue}>{formatSyncDate(workspaceMeta?.lastCatalogSyncUtc)}</Text>
            </View>
            <View style={styles.statRow}>
              <Text style={styles.statLabel}>Última actualización sin conexión</Text>
              <Text style={styles.statValue}>{formatSyncDate(workspaceMeta?.lastPreparedAtUtc)}</Text>
            </View>
            <View style={styles.statRow}>
              <Text style={styles.statLabel}>Archivos en caché</Text>
              <Text style={styles.statValue}>
                {workspaceStats.assetCount} ({formatBytes(workspaceStats.totalBytes)})
              </Text>
            </View>
            <View style={styles.statRow}>
              <Text style={styles.statLabel}>Cambios pendientes</Text>
              <Text style={[styles.statValue, pendingSyncCount > 0 && styles.statWarn]}>
                {pendingSyncCount}
                {failedSyncCount > 0 ? ` (${failedSyncCount} con error)` : ''}
              </Text>
            </View>
          </View>

          {isPreparingWorkspace && prepareProgress && (
            <View style={styles.progressBox}>
              <View style={styles.progressHeader}>
                <Text style={styles.progressTitle}>
                  {prepareProgress.phase === 'catalog'
                    ? 'Sincronizando catálogo...'
                    : prepareProgress.phase === 'projects'
                    ? 'Sincronizando proyectos...'
                    : `Actualizando modelos 3D, texturas y miniaturas (${prepareProgress.completed}/${prepareProgress.total})`}
                </Text>
                <ActivityIndicator size="small" color={COLORS.primary} />
              </View>
              <View style={styles.progressTrack}>
                <View style={[styles.progressFill, { width: `${Math.round(progressRatio * 100)}%` }]} />
              </View>
              <Text style={styles.progressMeta}>
                {formatBytes(prepareProgress.bytesDownloaded)}
                {prepareProgress.failedCount > 0 ? ` · ${prepareProgress.failedCount} fallidos` : ''}
              </Text>
            </View>
          )}

          {!!lastSyncError && (
            <Text style={styles.errorText}>{lastSyncError}</Text>
          )}

          {isServerUnreachable && (
            <Pressable
              style={[styles.secondaryButton, isCheckingConnection && styles.disabled]}
              disabled={isCheckingConnection}
              onPress={() => {
                void checkConnectionNow();
              }}
            >
              <Ionicons name="refresh-outline" size={16} color={COLORS.primary} />
              <Text style={styles.secondaryText}>
                {isCheckingConnection ? 'Comprobando conexión...' : 'Reintentar conexión con el servidor'}
              </Text>
            </Pressable>
          )}

          {pendingSyncCount > 0 && (
            <Pressable
              style={[styles.secondaryButton, (!isOnline || isSyncing) && styles.disabled]}
              disabled={!isOnline || isSyncing}
              onPress={() => {
                void syncNow();
              }}
            >
              <Ionicons name="sync-outline" size={16} color={COLORS.primary} />
              <Text style={styles.secondaryText}>
                {isSyncing ? 'Sincronizando...' : `Sincronizar ahora (${pendingSyncCount})`}
              </Text>
            </Pressable>
          )}

          <View style={styles.infoBox}>
            <Ionicons name="information-circle-outline" size={16} color={COLORS.textMuted} />
            <Text style={styles.infoText}>
              Para liberar espacio de almacenamiento, debes desactivar el modo sin conexión.
            </Text>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  scrim: {
    flex: 1,
    backgroundColor: 'rgba(17, 24, 39, 0.45)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 16,
  },
  card: {
    width: '100%',
    maxWidth: 460,
    backgroundColor: COLORS.surface,
    borderRadius: RADII.xl,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 20,
    gap: 14,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  headerTitleWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  title: {
    fontSize: 18,
    fontWeight: '700',
    color: COLORS.text,
  },
  workspaceLabel: {
    fontSize: 13,
    fontWeight: '600',
    color: COLORS.primary,
  },
  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    padding: 12,
    borderRadius: RADII.md,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.surface,
  },
  toggleTextWrap: {
    flex: 1,
    gap: 2,
  },
  toggleTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: COLORS.textHeading,
  },
  toggleSubtitle: {
    fontSize: 12,
    color: COLORS.textMuted,
    lineHeight: 16,
  },
  switchTrack: {
    width: 44,
    height: 26,
    borderRadius: 13,
    backgroundColor: COLORS.borderStrong,
    justifyContent: 'center',
    paddingHorizontal: 2,
  },
  switchTrackActive: {
    backgroundColor: COLORS.primary,
  },
  switchThumb: {
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: COLORS.white,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.2,
    shadowRadius: 2,
    elevation: 2,
  },
  switchThumbActive: {
    alignSelf: 'flex-end',
  },
  pendingBanner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: RADII.md,
    backgroundColor: COLORS.goldSoft,
    borderWidth: 1,
    borderColor: COLORS.goldBorder,
  },
  pendingBannerIcon: {
    marginTop: 1,
  },
  pendingBannerText: {
    flex: 1,
    fontSize: 12,
    color: COLORS.textBody,
    lineHeight: 17,
  },
  statsBox: {
    backgroundColor: COLORS.bgAlt,
    borderRadius: RADII.md,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 12,
    gap: 8,
  },
  statRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: 12,
  },
  statLabel: {
    fontSize: 12,
    color: COLORS.textMuted,
    flex: 1,
  },
  statValue: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.text,
    textAlign: 'right',
  },
  statWarn: {
    color: '#d97706',
  },
  progressBox: {
    gap: 6,
    padding: 12,
    borderRadius: RADII.md,
    backgroundColor: COLORS.primarySoft,
    borderWidth: 1,
    borderColor: COLORS.primaryBorder,
  },
  progressHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  progressTitle: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.primary,
    flex: 1,
  },
  progressTrack: {
    height: 8,
    borderRadius: 4,
    backgroundColor: COLORS.white,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    backgroundColor: COLORS.primary,
  },
  progressMeta: {
    fontSize: 11,
    color: COLORS.textMuted,
  },
  errorText: {
    fontSize: 12,
    color: COLORS.dangerStrong,
  },
  secondaryButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: COLORS.primarySoft,
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: RADII.md,
  },
  secondaryText: {
    color: COLORS.primary,
    fontSize: 13,
    fontWeight: '600',
  },
  infoBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: RADII.md,
    backgroundColor: COLORS.surfaceAlt,
  },
  infoText: {
    flex: 1,
    fontSize: 12,
    color: COLORS.textMuted,
    lineHeight: 17,
  },
  disabled: {
    opacity: 0.45,
  },
});

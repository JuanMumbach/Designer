import Ionicons from "@expo/vector-icons/Ionicons";
import { usePathname, useRouter } from "expo-router";
import React, { useEffect, useState } from "react";
import {
  Pressable,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { COLORS, RADII } from "../../constants/theme";
import { useAuth } from "../../services/AuthContext";
import { fetchUser } from "../../services/api";
import { useAccess } from "../../services/AccessContext";
import { useOffline } from "../../services/OfflineContext";
import { localStore } from "../../services/offline";
import Thumbnail from "../Thumbnail";
import WorkspaceOfflineModal from "../Offline/WorkspaceOfflineModal";
import WorkspaceSwitcher from "./WorkspaceSwitcher";

const EXPANDED_WIDTH = 220;
const COLLAPSED_WIDTH = 64;
const NARROW_BREAKPOINT = 768;

const navItems: {
  key: string;
  label: string;
  icon: React.ComponentProps<typeof Ionicons>["name"];
  iconActive: React.ComponentProps<typeof Ionicons>["name"];
  href: "/projectManager" | "/materials" | "/roles" | "/workspaces" | "/profile";
  prefixes: string[];
}[] = [
  {
    key: "projects",
    label: "Proyectos",
    icon: "folder-outline",
    iconActive: "folder",
    href: "/projectManager",
    prefixes: ["/projectManager", "/design", "/budget", "/cuts", "/measures"],
  },
  {
    key: "assets",
    label: "Gestión de Recursos",
    icon: "layers-outline",
    iconActive: "layers",
    href: "/materials",
    prefixes: ["/materials", "/objects", "/explorer"],
  },
  {
    key: "environment",
    label: "Administración de App",
    icon: "settings-outline",
    iconActive: "settings",
    href: "/roles",
    prefixes: ["/roles", "/rules", "/materialTypes", "/users"],
  },
  {
    key: "workspace", label: "Administrar Espacios", icon: "business-outline", iconActive: "business",
    href: "/workspaces", prefixes: ["/workspaces"],
  },
  {
    key: "profile",
    label: "Perfil",
    icon: "person-circle-outline",
    iconActive: "person-circle",
    href: "/profile",
    prefixes: ["/profile"],
  },
];

export default function AppSidebar() {
  const access = useAccess();
  const router = useRouter();
  const pathname = usePathname();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const { user, backendUserId, selectedWorkspaceId, signOut } = useAuth();
  const {
    isOnline,
    isDeviceOnline,
    isApiReachable,
    isOfflineModeEnabled,
    pendingSyncCount,
    isSyncing,
    syncNow,
  } = useOffline();
  const isServerUnreachable = isDeviceOnline && !isApiReachable;
  const [manuallyCollapsed, setManuallyCollapsed] = useState(false);
  const [profilePictureURL, setProfilePictureURL] = useState<string | null>(null);
  const [offlineModalOpen, setOfflineModalOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    if (!backendUserId) {
      setProfilePictureURL(null);
      return;
    }
    if (!isOnline) {
      localStore
        .getSession()
        .then((cached) => {
          if (!cancelled) {
            setProfilePictureURL(cached?.userProfile?.profilePictureURL ?? null);
          }
        })
        .catch(() => {});
      return () => {
        cancelled = true;
      };
    }
    fetchUser(backendUserId)
      .then((p) => {
        if (!cancelled) setProfilePictureURL(p.profilePictureURL ?? null);
      })
      .catch(() => {
        localStore
          .getSession()
          .then((cached) => {
            if (!cancelled && cached?.userProfile?.profilePictureURL) {
              setProfilePictureURL(cached.userProfile.profilePictureURL);
            }
          })
          .catch(() => {});
      });
    return () => {
      cancelled = true;
    };
  }, [backendUserId, isOnline]);

  const isNarrow = width < NARROW_BREAKPOINT;
  const collapsed = isNarrow || manuallyCollapsed;

  const isActive = (prefixes: string[]) =>
    prefixes.some((p) => pathname === p || pathname.startsWith(`${p}/`));

  const handleSignOut = () => {
    signOut();
  };

  return (
    <View
      style={[
        styles.container,
        {
          width: collapsed ? COLLAPSED_WIDTH : EXPANDED_WIDTH,
          paddingTop: insets.top,
          paddingBottom: insets.bottom,
        },
      ]}
    >
      <View style={[styles.header, collapsed && styles.headerCollapsed]}>
        <View style={[styles.brandIcon, collapsed && styles.brandIconCollapsed]}>
          <Ionicons name="cube" size={18} color={COLORS.primary} />
        </View>
        {!collapsed && <Text style={styles.brandText}>Designer</Text>}
        {!isNarrow && (
          <Pressable
            style={({ pressed }) => [
              styles.toggleButton,
              pressed && styles.togglePressed,
            ]}
            onPress={() => setManuallyCollapsed((v) => !v)}
            accessibilityRole="button"
            accessibilityLabel={
              collapsed ? "Expandir menú lateral" : "Contraer menú lateral"
            }
          >
            <Ionicons
              name={collapsed ? "chevron-forward" : "chevron-back"}
              size={14}
              color={COLORS.textMuted}
            />
          </Pressable>
        )}
      </View>

      <WorkspaceSwitcher collapsed={collapsed} />

      <View style={styles.nav}>
        {navItems.filter((item) =>
          (item.key !== "assets" || access.canManageResources) &&
          (item.key !== "environment" || access.canManageApplication) &&
          (item.key !== "workspace" || access.canManageApplication || access.manageableWorkspaceIds.length > 0)
        ).map((item) => {
          const active = isActive(item.prefixes);
          const onlineOnlyBlocked =
            !isOnline &&
            (item.key === "assets" || item.key === "environment" || item.key === "workspace");
          return (
            <Pressable
              key={item.key}
              style={({ pressed }) => [
                styles.item,
                collapsed && styles.itemCollapsed,
                active && styles.itemActive,
                pressed && styles.itemPressed,
                onlineOnlyBlocked && styles.itemOfflineMuted,
              ]}
              onPress={() => router.push(item.href)}
              accessibilityRole="button"
              accessibilityLabel={item.label}
              accessibilityState={{ selected: active }}
            >
              <Ionicons
                name={active ? item.iconActive : item.icon}
                size={20}
                color={active ? COLORS.primary : COLORS.textMuted}
              />
              {!collapsed && (
                <>
                  <Text
                    numberOfLines={1}
                    style={[styles.itemLabel, active && styles.itemLabelActive]}
                  >
                    {item.label}
                  </Text>
                  {onlineOnlyBlocked && (
                    <Ionicons name="cloud-offline-outline" size={14} color={COLORS.textFaint} />
                  )}
                </>
              )}
            </Pressable>
          );
        })}
      </View>

      <View style={styles.footer}>
        <Pressable
          style={({ pressed }) => [
            styles.syncPill,
            collapsed && styles.itemCollapsed,
            !isOnline && styles.syncPillOffline,
            pressed && styles.signOutPressed,
          ]}
          onPress={() => {
            if (isOnline && pendingSyncCount > 0 && !isSyncing) {
              void syncNow();
            } else {
              setOfflineModalOpen(true);
            }
          }}
          onLongPress={() => setOfflineModalOpen(true)}
          accessibilityRole="button"
          accessibilityLabel="Estado sin conexión y sincronización"
        >
          <Ionicons
            name={
              !isOnline
                ? "cloud-offline-outline"
                : pendingSyncCount > 0
                ? "cloud-upload-outline"
                : isOfflineModeEnabled
                ? "cloud-done-outline"
                : "cloud-outline"
            }
            size={17}
            color={
              !isOnline || pendingSyncCount > 0
                ? "#d97706"
                : isOfflineModeEnabled
                ? "#16a34a"
                : COLORS.textMuted
            }
          />
          {!collapsed && (
            <Text style={styles.syncPillText} numberOfLines={1}>
              {!isOnline
                ? pendingSyncCount > 0
                  ? `${isServerUnreachable ? "API sin conexión" : "Offline"} · ${pendingSyncCount} pend.`
                  : isServerUnreachable
                  ? "Servidor no disponible"
                  : "Sin conexión"
                : isSyncing
                ? "Sincronizando..."
                : pendingSyncCount > 0
                ? `Sincronizar (${pendingSyncCount})`
                : isOfflineModeEnabled
                ? "Modo offline activo"
                : "Modo offline inactivo"}
            </Text>
          )}
          {collapsed && pendingSyncCount > 0 && <View style={styles.syncDot} />}
        </Pressable>
        <Pressable
          style={({ pressed }) => [
            styles.profileItem,
            collapsed && styles.itemCollapsed,
            pressed && styles.signOutPressed,
          ]}
          onPress={() => router.push("/profile")}
          accessibilityRole="button"
          accessibilityLabel="Perfil"
        >
          <Thumbnail
            uri={profilePictureURL}
            size={22}
            icon="person"
            radius={RADII.full}
          />
          {!collapsed && (
            <Text style={styles.signOutText} numberOfLines={1}>
              {user?.email ? user.email.split("@")[0] : "Perfil"}
            </Text>
          )}
        </Pressable>
        <Pressable
          style={({ pressed }) => [
            styles.signOut,
            collapsed && styles.signOutCollapsed,
            pressed && styles.signOutPressed,
          ]}
          onPress={handleSignOut}
          accessibilityRole="button"
          accessibilityLabel="Cerrar sesión"
        >
          <Ionicons name="log-out-outline" size={18} color={COLORS.textMuted} />
          {!collapsed && (
            <Text style={styles.signOutText} numberOfLines={1}>
              {user?.email ? user.email.split("@")[0] : "Salir"}
            </Text>
          )}
        </Pressable>
        {!collapsed && (
          <Text style={styles.versionText}>v1.0.0</Text>
        )}
      </View>
      <WorkspaceOfflineModal
        visible={offlineModalOpen}
        workspaceName={selectedWorkspaceId ? "Espacio activo" : "Espacio personal"}
        onClose={() => setOfflineModalOpen(false)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    backgroundColor: COLORS.bgAlt,
    borderRightWidth: 1,
    borderRightColor: COLORS.border,
    paddingTop: 12,
    paddingBottom: 12,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    marginBottom: 14,
  },
  headerCollapsed: {
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "flex-start",
    paddingHorizontal: 0,
    gap: 8,
  },
  brandIcon: {
    width: 32,
    height: 32,
    borderRadius: RADII.sm,
    backgroundColor: COLORS.primarySoft,
    alignItems: "center",
    justifyContent: "center",
  },
  brandIconCollapsed: {
    width: 28,
    height: 28,
  },
  brandText: {
    flex: 1,
    fontSize: 15,
    fontWeight: "700",
    color: COLORS.textHeading,
    letterSpacing: 0.2,
  },
  toggleButton: {
    width: 24,
    height: 24,
    borderRadius: RADII.sm,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  togglePressed: {
    backgroundColor: COLORS.surfaceAlt,
  },
  nav: {
    gap: 4,
    paddingHorizontal: 8,
  },
  item: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: 10,
    paddingHorizontal: 10,
    borderRadius: RADII.sm,
    minHeight: 40,
  },
  itemCollapsed: {
    justifyContent: "center",
    paddingHorizontal: 0,
  },
  itemActive: {
    backgroundColor: COLORS.primarySoft,
  },
  itemPressed: {
    backgroundColor: COLORS.surfaceAlt,
  },
  itemOfflineMuted: {
    opacity: 0.65,
  },
  syncPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingVertical: 7,
    paddingHorizontal: 10,
    borderRadius: RADII.sm,
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  syncPillOffline: {
    backgroundColor: COLORS.goldSoft,
    borderColor: COLORS.goldBorder,
  },
  syncPillText: {
    flex: 1,
    fontSize: 11,
    fontWeight: "600",
    color: COLORS.textBody,
  },
  syncDot: {
    position: "absolute",
    top: 4,
    right: 6,
    width: 7,
    height: 7,
    borderRadius: 4,
    backgroundColor: "#d97706",
  },
  itemLabel: {
    flex: 1,
    fontSize: 13,
    fontWeight: "600",
    color: COLORS.textMuted,
  },
  itemLabelActive: {
    color: COLORS.primary,
  },
  footer: {
    marginTop: "auto",
    paddingHorizontal: 8,
    gap: 8,
  },
  signOut: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingVertical: 8,
    paddingHorizontal: 10,
    borderRadius: RADII.sm,
    minHeight: 36,
  },
  profileItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingVertical: 8,
    paddingHorizontal: 8,
    borderRadius: RADII.sm,
    minHeight: 36,
  },
  signOutCollapsed: {
    justifyContent: "center",
    paddingHorizontal: 0,
  },
  signOutPressed: {
    backgroundColor: COLORS.surfaceAlt,
  },
  signOutText: {
    flex: 1,
    fontSize: 12,
    color: COLORS.textMuted,
  },
  versionText: {
    fontSize: 11,
    color: COLORS.textFaint,
    textAlign: "center",
    letterSpacing: 0.4,
  },
});

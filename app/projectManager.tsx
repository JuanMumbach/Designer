import { useFocusEffect, useRouter } from "expo-router";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useAccess } from "../services/AccessContext";
import { useAuth } from "../services/AuthContext";
import { useOffline } from "../services/OfflineContext";
import { COLORS } from "../constants/theme";
import {
  BackendUser,
  fetchAllUsers,
  Workspace,
} from "../services/api";
import { getWorkspacesOfflineFirst } from "../services/offline/catalogSync";
import { projectOfflineRepo } from "../services/offline/projectOfflineRepo";
import { LocalProjectRecord } from "../services/offline/types";
import CatalogueView, { CatalogueGroup, InspectorRow } from "../components/Catalogue/CatalogueView";
import { ManagerAction } from "../components/Editors/ManagerControls";

const MONTH_NAMES = [
  "enero",
  "febrero",
  "marzo",
  "abril",
  "mayo",
  "junio",
  "julio",
  "agosto",
  "septiembre",
  "octubre",
  "noviembre",
  "diciembre",
];

const CARD_SIZE_KEY = "@design:projectCardSize";

const GROUP_OPTIONS = [
  { key: "lastUpdate", label: "Actualizado" },
  { key: "createdAt", label: "Creado" },
];

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

const hasUsableDate = (iso?: string) => {
  if (!iso) return false;
  const date = new Date(iso);
  return !isNaN(date.getTime()) && date.getFullYear() >= 1753;
};

export default function ProjectManagerScreen() {
  const { canManageApplication } = useAccess();
  const router = useRouter();
  const { selectedWorkspaceId } = useAuth();
  const {
    isOnline,
    pendingSyncCount,
    isSyncing,
    syncNow,
    conflictNotices,
    dismissConflictNotice,
    lastSyncedRevision,
  } = useOffline();

  const [query, setQuery] = useState("");
  const [loadError, setLoadError] = useState("");
  const [projects, setProjects] = useState<LocalProjectRecord[]>([]);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [users, setUsers] = useState<BackendUser[]>([]);
  const [thumbnails, setThumbnails] = useState<Record<string, string>>({});
  const [selectedProject, setSelectedProject] = useState<LocalProjectRecord | null>(null);
  const [groupBy, setGroupBy] = useState<"lastUpdate" | "createdAt">("lastUpdate");
  const [loading, setLoading] = useState(true);

  const loadData = useCallback(async () => {
    setLoading(true);
    setLoadError("");
    try {
      const [ws, scopedData, us] = await Promise.all([
        getWorkspacesOfflineFirst().catch(() => []),
        projectOfflineRepo.listProjectsForWorkspace(selectedWorkspaceId ?? null),
        canManageApplication && isOnline ? fetchAllUsers().catch(() => []) : Promise.resolve([]),
      ]);
      setWorkspaces(ws);
      setProjects(scopedData.projects);
      setThumbnails(scopedData.thumbnails);
      setUsers(us);
    } catch {
      setLoadError("No se pudieron cargar los proyectos. Inténtalo de nuevo.");
    } finally {
      setLoading(false);
    }
  }, [canManageApplication, selectedWorkspaceId, isOnline]);

  useFocusEffect(
    useCallback(() => {
      loadData();
    }, [loadData])
  );

  useEffect(() => {
    if (lastSyncedRevision > 0) {
      void loadData();
    }
  }, [lastSyncedRevision, loadData]);

  const workspaceNameById = useMemo(() => {
    const map: Record<string, string> = {};
    for (const ws of workspaces) {
      map[ws.id] = ws.name;
    }
    return map;
  }, [workspaces]);

  const userNameById = useMemo(() => {
    const map: Record<string, BackendUser> = {};
    for (const user of users) {
      map[user.id] = user;
    }
    return map;
  }, [users]);

  const visibleProjects = useMemo(() => {
    const filtered = selectedWorkspaceId === null
      ? projects.filter((p) => p.workspaceId == null)
      : projects.filter((p) => p.workspaceId === selectedWorkspaceId);
    return filtered.filter(project => project.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())).sort(
      (a, b) => new Date(b.lastUpdate).getTime() - new Date(a.lastUpdate).getTime()
    );
  }, [projects, selectedWorkspaceId, query]);

  const projectGroups = useMemo((): CatalogueGroup[] => {
    const now = new Date();
    const currentYear = now.getFullYear();
    const currentMonth = now.getMonth();
    const prevMonthDate = new Date(currentYear, currentMonth - 1, 1);
    const prevYear = prevMonthDate.getFullYear();
    const prevMonth = prevMonthDate.getMonth();

    const groups: { key: string; label: string; projects: LocalProjectRecord[] }[] = [];
    const groupMap = new Map<string, { key: string; label: string; projects: LocalProjectRecord[] }>();
    const getGroup = (key: string, label: string) => {
      let group = groupMap.get(key);
      if (!group) {
        group = { key, label, projects: [] };
        groupMap.set(key, group);
        groups.push(group);
      }
      return group;
    };

    for (const project of visibleProjects) {
      const iso = groupBy === "lastUpdate" ? project.lastUpdate : project.createdAt;
      const date = new Date(iso);
      if (!hasUsableDate(iso)) {
        getGroup("unknown", "Sin fecha").projects.push(project);
        continue;
      }
      const year = date.getFullYear();
      const month = date.getMonth();
      if (year === currentYear && month === currentMonth) {
        getGroup("currentMonth", "Este mes").projects.push(project);
      } else if (year === prevYear && month === prevMonth) {
        getGroup("prevMonth", capitalize(MONTH_NAMES[month])).projects.push(project);
      } else if (year === currentYear) {
        getGroup("currentYear", "Este año").projects.push(project);
      } else {
        getGroup(`year-${year}`, `${year}`).projects.push(project);
      }
    }

    const sortKey = (iso: string) => (hasUsableDate(iso) ? new Date(iso).getTime() : 0);
    for (const group of groups) {
      group.projects.sort(
        (a, b) =>
          sortKey(groupBy === "lastUpdate" ? b.lastUpdate : b.createdAt) -
          sortKey(groupBy === "lastUpdate" ? a.lastUpdate : a.createdAt)
      );
    }

    return groups
      .filter((g) => g.projects.length > 0)
      .map((g) => ({
        key: g.key,
        label: g.label,
        items: g.projects.map((project) => ({
          id: project.id,
          name: project.name,
          subtitle: `v${project.lastVersion}`,
          badge:
            project.syncStatus === "error"
              ? "Error sync"
              : project.syncStatus === "pending"
              ? "Pendiente"
              : project.conflictNotice && !project.conflictNotice.dismissed
              ? `Conflicto v${project.conflictNotice.version}`
              : undefined,
          thumbnailUri: thumbnails[project.id],
        })),
      }));
  }, [visibleProjects, groupBy, thumbnails]);

  const currentWorkspaceName =
    selectedWorkspaceId === null
      ? "Personal workspace"
      : workspaceNameById[selectedWorkspaceId ?? ''] ?? "Select workspace";

  const goBack = () => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace("/projectManager");
    }
  };

  const openProject = (project: LocalProjectRecord) => {
    router.push({ pathname: "/design", params: { projectId: project.id } });
  };

  const createNewProject = () => {
    router.push("/design");
  };

  const findProject = (id: string) => projects.find((p) => p.id === id);

  const formatRelativeTime = (iso?: string) => {
    if (!hasUsableDate(iso)) return "";
    const date = new Date(iso as string);
    const diffMs = Date.now() - date.getTime();
    const minutes = Math.floor(diffMs / 60000);
    if (minutes < 1) return "ahora";
    if (minutes < 60) return `hace ${minutes} min`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `hace ${hours} h`;
    const days = Math.floor(hours / 24);
    if (days < 7) return `hace ${days} día${days === 1 ? "" : "s"}`;
    return date.toLocaleDateString();
  };

  const formatDate = (iso?: string) => {
    if (!hasUsableDate(iso)) return "—";
    return new Date(iso as string).toLocaleDateString();
  };

  const workspaceLabel = (project: LocalProjectRecord) =>
    project.workspaceId
      ? workspaceNameById[project.workspaceId]
      : "Personal workspace";

  const creatorLabel = (project: LocalProjectRecord) => {
    const user = userNameById[project.creatorId];
    if (user) {
      const fullName = [user.name, user.lastname].filter(Boolean).join(" ").trim();
      if (fullName) return fullName;
      if (user.username) return user.username;
    }
    return `${project.creatorId.slice(0, 8)}…`;
  };

  const creationDateLabel = (project: LocalProjectRecord) =>
    hasUsableDate(project.createdAt) ? formatDate(project.createdAt) : "—";

  const inspector = selectedProject ? (
    <View>
      <Text style={styles.sectionTitle}>PROYECTO</Text>
      <InspectorRow label="Nombre" value={selectedProject.name} />
      <InspectorRow label="Espacio de trabajo" value={workspaceLabel(selectedProject) ?? ""} />
      <InspectorRow label="Creador" value={creatorLabel(selectedProject)} />
      <InspectorRow label="Versión" value={`v${selectedProject.lastVersion}`} />
      <InspectorRow label="Creado" value={creationDateLabel(selectedProject)} />
      <InspectorRow label="Última actualización" value={formatRelativeTime(selectedProject.lastUpdate)} />
    </View>
  ) : null;

  const searchToolbar = (
    <View style={styles.toolbarContainer}>
      {conflictNotices.length > 0 && (
        <View style={styles.conflictStack}>
          {conflictNotices.map((notice) => (
            <View key={notice.projectId} style={styles.conflictBanner}>
              <Text style={styles.conflictText}>
                {notice.projectName}: había cambios más recientes en la nube; tu trabajo sin conexión se guardó como v{notice.version}.
              </Text>
              <Pressable
                onPress={() => dismissConflictNotice(notice.projectId)}
                style={styles.conflictDismiss}
              >
                <Text style={styles.conflictDismissText}>Cerrar</Text>
              </Pressable>
            </View>
          ))}
        </View>
      )}
      <View style={styles.actionRow}>
        <ManagerAction label="Nuevo Proyecto" onPress={createNewProject} primary />
        {pendingSyncCount > 0 && (
          <ManagerAction
            label={isSyncing ? "Sincronizando..." : `Sincronizar (${pendingSyncCount})`}
            onPress={() => {
              void syncNow();
            }}
            disabled={!isOnline || isSyncing}
          />
        )}
      </View>
    </View>
  );

  return (
    <CatalogueView
      title="Proyectos"
      backLabel={router.canGoBack() ? "← Volver" : "← Inicio"}
      onBack={goBack}
      contextLabel={currentWorkspaceName}
      toolbar={searchToolbar}
      groups={projectGroups}
      groupOptions={GROUP_OPTIONS}
      groupKey={groupBy}
      onGroupKeyChange={(key) => setGroupBy(key as "lastUpdate" | "createdAt")}
      query={query}
      onQueryChange={setQuery}
      searchPlaceholder="Buscar proyectos por nombre"
      loading={loading}
      loadingText="Cargando proyectos..."
      error={loadError}
      onRetry={loadData}
      emptyText={query ? "No hay proyectos que coincidan con la búsqueda." : "Tu próximo diseño empieza aquí. Crea tu primer proyecto."}
      selectedId={selectedProject?.id ?? null}
      onSelect={(id) => setSelectedProject(findProject(id) ?? null)}
      onOpen={(id) => {
        const project = findProject(id);
        if (project) openProject(project);
      }}
      openLabel="Abrir"
      itemIcon="folder-outline"
      storageKey={CARD_SIZE_KEY}
      inspectorContent={inspector}
      inspectorEmptyText="Selecciona un proyecto para ver sus detalles."
      inspectorActions={selectedProject ? { primary: { label: "Abrir", onPress: () => openProject(selectedProject) } } : undefined}
    />
  );
}

const styles = StyleSheet.create({
  sectionTitle: {
    fontSize: 14,
    fontWeight: "700",
    color: COLORS.textHeading,
    marginBottom: 12,
    marginTop: 4,
    textTransform: "uppercase",
    letterSpacing: 0.5,
  },
  toolbarContainer: {
    gap: 10,
  },
  actionRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "flex-start",
    gap: 8,
  },
  conflictStack: {
    gap: 8,
  },
  conflictBanner: {
    backgroundColor: "#fffbeb",
    borderWidth: 1,
    borderColor: "#f59e0b",
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  conflictText: {
    flex: 1,
    fontSize: 12,
    fontWeight: "600",
    color: "#92400e",
  },
  conflictDismiss: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
    backgroundColor: "#fef3c7",
  },
  conflictDismissText: {
    fontSize: 11,
    fontWeight: "700",
    color: "#92400e",
  },
});

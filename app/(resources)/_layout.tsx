import Ionicons from "@expo/vector-icons/Ionicons";
import { Tabs } from "expo-router";
import React from "react";
import OfflineFeatureGuard from "@/components/Offline/OfflineFeatureGuard";
import { COLORS } from "@/constants/theme";
import { useAuth } from "@/services/AuthContext";

export default function ResourcesLayout() {
  const { isOffline } = useAuth();
  if (isOffline) {
    return (
      <OfflineFeatureGuard
        title="Gestión de recursos y comunidad sin conexión"
        description="La edición de materiales, módulos y la exploración de la comunidad requieren conexión a internet."
      />
    );
  }
  return (
    <Tabs
      screenOptions={{
        tabBarActiveTintColor: COLORS.primary,
        tabBarInactiveTintColor: COLORS.textFaint,
        headerStyle: {
          backgroundColor: COLORS.bgAlt,
        },
        headerShadowVisible: false,
        headerTintColor: COLORS.text,
        tabBarStyle: {
          backgroundColor: COLORS.bg,
          borderTopColor: COLORS.border,
        },
      }}
    >
      <Tabs.Screen
        name="materials"
        options={{
          title: "Materiales",
          tabBarIcon: ({ color, focused }) => (
            <Ionicons
              name={focused ? "layers" : "layers-outline"}
              color={color}
              size={24}
            />
          ),
        }}
      />
      <Tabs.Screen
        name="objects"
        options={{
          title: "Módulos",
          tabBarIcon: ({ color, focused }) => (
            <Ionicons
              name={focused ? "grid" : "grid-outline"}
              color={color}
              size={24}
            />
          ),
        }}
      />
      <Tabs.Screen
        name="explorer"
        options={{
          title: "Comunidad",
          tabBarIcon: ({ color, focused }) => (
            <Ionicons
              name={focused ? "globe" : "globe-outline"}
              color={color}
              size={24}
            />
          ),
        }}
      />
    </Tabs>
  );
}

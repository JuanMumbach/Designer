import { useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, StyleProp, StyleSheet, Text, View, ViewStyle } from "react-native";
import Button from "../../Button";
import { MaterialCategory, MaterialMeta, MaterialData } from "../../../services/api";
import { getMaterialVersionOfflineFirst } from "../../../services/offline/catalogSync";
import { COLORS, GLASS, RADII } from "@/constants/theme";
import GlassSurface from "./GlassSurface";
import Thumbnail from "../../Thumbnail";

interface MaterialPickerProps {
  materials: MaterialMeta[];
  categories: MaterialCategory[];
  onSelect: (materialMeta: MaterialMeta, materialData: MaterialData) => Promise<void>;
  onClose: () => void;
  containerStyle?: StyleProp<ViewStyle>;
}

function getBreadcrumbPath(categoryId: string | null, categories: MaterialCategory[]): string {
  if (!categoryId) return "Root";
  const path: string[] = [];
  let current = categories.find(c => c.id === categoryId);
  while (current) {
    path.unshift(current.categoryName);
    current = current.parentCategoryId ? categories.find(c => c.id === current!.parentCategoryId) : undefined;
  }
  return "Root > " + path.join(" > ");
}

export default function MaterialPicker({ materials, categories, onSelect, onClose, containerStyle }: MaterialPickerProps) {
  const [currentCategoryId, setCurrentCategoryId] = useState<string | null>(null);
  const [categoryStack, setCategoryStack] = useState<string[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [thumbnails, setThumbnails] = useState<Record<string, string>>({});
  const thumbnailAttemptedRef = useRef<Set<string>>(new Set());

  const rootCategories = categories.filter(c => c.parentCategoryId === null);
  const currentSubcategories = categories.filter(c => c.parentCategoryId === currentCategoryId);
  const materialsInCategory = materials.filter(m => m.categoryId === currentCategoryId);
  const uncategorizedMaterials = materials.filter(m => !m.categoryId);

  useEffect(() => {
    const target =
      currentCategoryId === null ? uncategorizedMaterials : materialsInCategory;
    const missing = target
      .filter(m => !(m.id in thumbnails))
      .filter(m => !thumbnailAttemptedRef.current.has(m.id));
    if (missing.length === 0) return;
    let cancelled = false;
    Promise.all(
      missing.map(m =>
        getMaterialVersionOfflineFirst(m.id, m.lastVersion)
          .then(v => (v.thumbnailURL ? ([m.id, v.thumbnailURL] as const) : null))
          .catch(() => null)
      )
    ).then(results => {
      if (cancelled) return;
      setThumbnails(prev => {
        const next = { ...prev };
        for (const r of results) {
          if (r) next[r[0]] = r[1];
        }
        return next;
      });
    });
    for (const m of missing) thumbnailAttemptedRef.current.add(m.id);
    return () => {
      cancelled = true;
    };
  }, [currentCategoryId, materials, thumbnails]);

  const handleCategoryPress = (cat: MaterialCategory) => {
    setCategoryStack(prev => [...prev, cat.id]);
    setCurrentCategoryId(cat.id);
  };

  const handleBack = () => {
    if (categoryStack.length === 0) {
      setCurrentCategoryId(null);
    } else {
      const newStack = [...categoryStack];
      newStack.pop();
      setCategoryStack(newStack);
      setCurrentCategoryId(newStack.length > 0 ? newStack[newStack.length - 1] : null);
    }
  };

  const handleMaterialPress = async (material: MaterialMeta) => {
    setSelectedId(material.id);
    try {
      const materialData = await getMaterialVersionOfflineFirst(material.id, material.lastVersion);
      await onSelect(material, materialData);
    } catch {
      setSelectedId(null);
    }
  };

  const hasContent = currentCategoryId === null
    ? rootCategories.length > 0 || uncategorizedMaterials.length > 0
    : currentSubcategories.length > 0 || materialsInCategory.length > 0;

  return (
    <GlassSurface style={[styles.container, containerStyle]}>
      <View style={styles.header}>
        <Pressable style={styles.backButton} onPress={handleBack}>
          <Text style={styles.backButtonText}>← Back</Text>
        </Pressable>
        <Text style={styles.breadcrumb} numberOfLines={1}>
          {getBreadcrumbPath(currentCategoryId, categories)}
        </Text>
      </View>

      <ScrollView style={styles.scrollView}>
        {!hasContent ? (
          <Text style={styles.emptyText}>No materials in this category.</Text>
        ) : (
          <>
            {currentCategoryId === null && rootCategories
              .sort((a, b) => a.categoryName.localeCompare(b.categoryName))
              .map(cat => (
                <Pressable key={cat.id} style={styles.folderItem} onPress={() => handleCategoryPress(cat)}>
                  <Text style={styles.folderIcon}>📁</Text>
                  <Text style={styles.folderText}>{cat.categoryName}</Text>
                </Pressable>
              ))}
            {currentCategoryId !== null && currentSubcategories
              .sort((a, b) => a.categoryName.localeCompare(b.categoryName))
              .map(cat => (
                <Pressable key={cat.id} style={styles.folderItem} onPress={() => handleCategoryPress(cat)}>
                  <Text style={styles.folderIcon}>📁</Text>
                  <Text style={styles.folderText}>{cat.categoryName}</Text>
                </Pressable>
              ))}
            {currentCategoryId === null && uncategorizedMaterials
              .sort((a, b) => a.name.localeCompare(b.name))
              .map(mat => (
                <Pressable
                  key={mat.id}
                  style={[styles.materialItem, selectedId === mat.id && styles.materialItemSelected]}
                  onPress={() => handleMaterialPress(mat)}
                  disabled={!!selectedId}
                >
                  <View style={styles.materialThumb}>
                    <Thumbnail
                      uri={thumbnails[mat.id]}
                      size={32}
                      icon="layers-outline"
                      radius={RADII.md}
                    />
                  </View>
                  <View style={styles.materialInfo}>
                    <Text style={styles.materialName}>{mat.name}</Text>
                    <Text style={styles.materialMeta}>v{mat.lastVersion}</Text>
                  </View>
                  <Text style={styles.selectIcon}>{selectedId === mat.id ? "..." : "→"}</Text>
                </Pressable>
              ))}
            {materialsInCategory
              .sort((a, b) => a.name.localeCompare(b.name))
              .map(mat => (
                <Pressable
                  key={mat.id}
                  style={[styles.materialItem, selectedId === mat.id && styles.materialItemSelected]}
                  onPress={() => handleMaterialPress(mat)}
                  disabled={!!selectedId}
                >
                  <View style={styles.materialThumb}>
                    <Thumbnail
                      uri={thumbnails[mat.id]}
                      size={32}
                      icon="layers-outline"
                      radius={RADII.md}
                    />
                  </View>
                  <View style={styles.materialInfo}>
                    <Text style={styles.materialName}>{mat.name}</Text>
                    <Text style={styles.materialMeta}>v{mat.lastVersion}</Text>
                  </View>
                  <Text style={styles.selectIcon}>{selectedId === mat.id ? "..." : "→"}</Text>
                </Pressable>
              ))}
          </>
        )}
      </ScrollView>

      <View style={styles.footer}>
        <Button label="Cancel" onPress={onClose} />
      </View>
    </GlassSurface>
  );
}

const styles = StyleSheet.create({
  container: {
    width: 300,
    maxHeight: "85%",
    borderRadius: RADII.xl,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.25,
    shadowRadius: 10,
    elevation: 10,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 12,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: GLASS.border,
    backgroundColor: GLASS.bgStrong,
  },
  backButton: {
    paddingVertical: 6,
    paddingHorizontal: 10,
    borderRadius: RADII.sm,
    backgroundColor: GLASS.bgPressed,
    marginRight: 8,
  },
  backButtonText: {
    fontSize: 14,
    fontWeight: "600",
    color: GLASS.text,
  },
  breadcrumb: {
    flex: 1,
    fontSize: 13,
    color: GLASS.textMuted,
    fontWeight: "500",
  },
  scrollView: {
    flex: 1,
    paddingHorizontal: 12,
    paddingVertical: 12,
  },
  folderItem: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: GLASS.bgInput,
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderRadius: RADII.lg,
    marginBottom: 8,
    borderWidth: 1,
    borderColor: GLASS.border,
  },
  folderIcon: {
    fontSize: 18,
    marginRight: 10,
  },
  folderText: {
    fontSize: 15,
    fontWeight: "600",
    color: GLASS.text,
  },
  materialItem: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: GLASS.bgInput,
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderRadius: RADII.lg,
    marginBottom: 8,
    borderWidth: 1,
    borderColor: GLASS.border,
  },
  materialItemSelected: {
    backgroundColor: "rgba(37, 99, 235, 0.35)",
    borderColor: COLORS.primary,
  },
  materialInfo: {
    flex: 1,
    marginRight: 10,
  },
  materialThumb: {
    marginRight: 10,
  },
  materialName: {
    fontSize: 14,
    fontWeight: "700",
    color: GLASS.text,
    marginBottom: 4,
  },
  materialMeta: {
    fontSize: 11,
    color: GLASS.textMuted,
  },
  selectIcon: {
    fontSize: 18,
    color: COLORS.primary,
  },
  emptyText: {
    textAlign: "center",
    color: GLASS.textMuted,
    fontSize: 14,
    paddingVertical: 30,
  },
  footer: {
    alignItems: "center",
    paddingVertical: 12,
    borderTopWidth: 1,
    borderTopColor: GLASS.border,
  },
});

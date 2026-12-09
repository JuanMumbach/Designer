import { DesignObject, GlobalMaterials, MaterialOverrides } from '@/components/DesignScreen/3dView/DesignObjects';
import { Room3dProps } from '@/components/DesignScreen/3dView/Room3d';
import { createProject, createProjectVersion, Project } from '@/services/api';
import { uploadFileToFirebase } from '@/services/firebaseSetup';
import * as DocumentPicker from 'expo-document-picker';
import * as FileSystem from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { Alert, Platform } from 'react-native';
import { BudgetSettings, emptyBudgetSettings, ModelBudgetEntry, validateBudgetEntries, validateBudgetSettings } from './budget';
import { CountertopPartOverride } from './countertopSurfaces';
import { SavedView } from './currentProject';
import { MaterialPart, validateMaterialParts } from './materialParts';
import { getModelUnitScale, ModelUnit, resolveModelUnit } from './modelUnits';
import { resolveGeometryType } from './parametricModel';
import { parseObjectProperties } from './useFurnitureModels';

export interface ProjectMetadata {
  version: string;
  savedAt: string;
}

export interface ProjectRoom {
  width: number;
  height: number;
  depth: number;
  leftWall: boolean;
  rightWall: boolean;
  walls?: Room3dProps['walls'];
}

export interface ProjectTextureOverride {
  slot: number;
  materialId: string;
  version: number;
  slotName?: string;
}

export interface ProjectInstance {
  materialParts?: MaterialPart[];
  budgetEntries?: ModelBudgetEntry[];
  id: string;
  name: string;
  modelId: string;
  version: number;
  position: [number, number, number];
  rotation: [number, number, number];
  scale: [number, number, number];
  color: string;
  objectProperties?: any;
  textureOverrides?: ProjectTextureOverride[];
  materialOverrides?: MaterialOverrides;
  hidden?: boolean;
  backsplash?: import('@/components/DesignScreen/3dView/DesignObjects').CounterBacksplashConfig;
  selectedVariants?: Record<string, string | null>;
  parametricValues?: Record<string, number>;
  countertopPartsOverride?: CountertopPartOverride;
}

export interface ProjectStateDTO {
  budgetSettings?: BudgetSettings;
  metadata: ProjectMetadata;
  room: ProjectRoom;
  instances: ProjectInstance[];
  globalMaterials?: GlobalMaterials;
  defaultHandleType?: string | null;
  savedViews?: SavedView[];
}

export function validateSavedViews(views: SavedView[]): string | undefined {
  if (!Array.isArray(views)) return 'Saved views must be an array.';
  if (views.length > 200) return 'Maximum of 200 saved views exceeded.';
  const ids = new Set<string>();
  for (const view of views) {
    if (!view || typeof view.id !== 'string' || !view.id.trim() || ids.has(view.id)) {
      return 'Each saved view must have a unique id.';
    }
    ids.add(view.id);
    if (typeof view.name !== 'string' || !view.name.trim()) {
      return 'Each saved view must have a non-empty name.';
    }
    if (
      !Array.isArray(view.cameraPosition) ||
      view.cameraPosition.length !== 3 ||
      !view.cameraPosition.every(Number.isFinite)
    ) {
      return 'Invalid cameraPosition in saved view.';
    }
    if (
      !Array.isArray(view.cameraTarget) ||
      view.cameraTarget.length !== 3 ||
      !view.cameraTarget.every(Number.isFinite)
    ) {
      return 'Invalid cameraTarget in saved view.';
    }
    if (!Number.isFinite(view.fov) || view.fov <= 0 || view.fov >= 180) {
      return 'Invalid fov in saved view.';
    }
    if (view.zoom !== undefined && (!Number.isFinite(view.zoom) || view.zoom <= 0)) {
      return 'Invalid zoom in saved view.';
    }
    if (
      !view.resolution ||
      typeof view.resolution.preset !== 'string' ||
      !Number.isFinite(view.resolution.width) ||
      !Number.isFinite(view.resolution.height) ||
      view.resolution.width < 64 ||
      view.resolution.height < 64 ||
      view.resolution.width > 8192 ||
      view.resolution.height > 8192
    ) {
      return 'Invalid resolution in saved view.';
    }
    if (view.previewDataUrl !== undefined && typeof view.previewDataUrl !== 'string') {
      return 'Invalid previewDataUrl in saved view.';
    }
  }
  return undefined;
}

export function serializeProjectState(
  room3d: Room3dProps,
  designObjects: DesignObject[],
  globalMaterials?: GlobalMaterials,
  budgetSettings?: BudgetSettings,
  savedViews?: SavedView[],
  defaultHandleType?: string | null
): ProjectStateDTO {
  return {
    ...(budgetSettings ? { budgetSettings } : {}),
    metadata: {
      version: '2.1.0',
      savedAt: new Date().toISOString(),
    },
    room: {
      width: room3d.width,
      height: room3d.height,
      depth: room3d.depth,
      leftWall: room3d.leftWall,
      rightWall: room3d.rightWall,
      ...(room3d.walls ? { walls: room3d.walls } : {}),
    },
    ...(globalMaterials ? { globalMaterials } : {}),
    ...(defaultHandleType !== undefined && defaultHandleType !== null ? { defaultHandleType } : {}),
    ...(savedViews && savedViews.length > 0 ? { savedViews } : {}),
    instances: designObjects.map((obj) => ({
      ...(obj.materialParts !== undefined ? { materialParts: obj.materialParts } : {}),
      ...(obj.budgetEntries !== undefined ? { budgetEntries: obj.budgetEntries } : {}),
      id: obj.id,
      name: obj.name,
      modelId: obj.modelId,
      version: obj.version,
      position: obj.position,
      rotation: [0, obj.rotation, 0],
      scale: obj.dimensions,
      color: obj.color,
      objectProperties: obj.objectProperties,
      ...(obj.materialOverrides ? { materialOverrides: obj.materialOverrides } : {}),
      ...(obj.hidden !== undefined ? { hidden: obj.hidden } : {}),
      ...(obj.backsplash ? { backsplash: obj.backsplash } : {}),
      ...(obj.selectedVariants !== undefined ? { selectedVariants: obj.selectedVariants } : {}),
      ...(obj.parametricValues && Object.keys(obj.parametricValues).length > 0
        ? { parametricValues: obj.parametricValues }
        : {}),
      ...(obj.countertopPartsOverride &&
      ((obj.countertopPartsOverride.countertopParts?.length ?? 0) > 0 ||
        (obj.countertopPartsOverride.excludedCountertopParts?.length ?? 0) > 0)
        ? { countertopPartsOverride: obj.countertopPartsOverride }
        : {}),
    })),
  };
}

export interface CatalogModelMeta {
  modelUrl?: string;
  dimensions?: [number, number, number];
  objectProperties?: import('@/services/api').ObjectProperties | string;
  modelUnit?: ModelUnit;
  modelUnitScale?: number;
}

function isValidDimensionsTuple(dims: unknown): dims is [number, number, number] {
  return (
    Array.isArray(dims) &&
    dims.length === 3 &&
    dims.every((v) => typeof v === 'number' && Number.isFinite(v) && v > 0)
  );
}

export async function deserializeProjectState(
  dto: ProjectStateDTO,
  getModelUrl: (modelId: string, version: number) => Promise<string | undefined>,
  getCatalogModelMeta?: (modelId: string, version: number) => Promise<CatalogModelMeta | undefined>
): Promise<{
  room: Room3dProps;
  objects: DesignObject[];
  globalMaterials?: GlobalMaterials;
  defaultHandleType: string | null;
  budgetSettings: BudgetSettings;
  savedViews: SavedView[];
}> {
  if (dto.budgetSettings && validateBudgetSettings(dto.budgetSettings)) throw new Error('Invalid project budget settings.');
  if (dto.savedViews !== undefined && validateSavedViews(dto.savedViews)) throw new Error('Invalid project saved views.');
  const objects = await Promise.all(dto.instances.map(async (inst) => {
    if (inst.materialParts !== undefined && validateMaterialParts(inst.materialParts)) throw new Error('Invalid module material parts.');
    if (inst.budgetEntries !== undefined && (!Array.isArray(inst.budgetEntries) || validateBudgetEntries(inst.budgetEntries))) throw new Error('Invalid module budget entries.');
    const catalogMeta = getCatalogModelMeta
      ? await getCatalogModelMeta(inst.modelId, inst.version)
      : undefined;
    const modelUrl = catalogMeta?.modelUrl ?? (await getModelUrl(inst.modelId, inst.version));

    const legacyOverrides: MaterialOverrides = {};
    for (const ov of inst.textureOverrides ?? []) {
      if (typeof ov.slot === 'number' && ov.materialId) {
        legacyOverrides[ov.slot] = ov.materialId;
      } else if (typeof ov.slotName === 'string') {
        console.warn(`Dropping legacy material override with unresolved slot name "${ov.slotName}".`);
      }
    }
    const hasLegacyOverrides = Object.keys(legacyOverrides).length > 0;
    const materialOverrides = inst.materialOverrides
      ?? (hasLegacyOverrides ? legacyOverrides : undefined);

    const sanitizedParametricValues = (() => {
      if (!inst.parametricValues || typeof inst.parametricValues !== 'object') return undefined;
      const clean: Record<string, number> = {};
      for (const [key, val] of Object.entries(inst.parametricValues)) {
        if (typeof val === 'number' && Number.isFinite(val)) {
          clean[key] = val;
        }
      }
      return Object.keys(clean).length > 0 ? clean : undefined;
    })();

    const sanitizedCountertopOverride = (() => {
      const raw = inst.countertopPartsOverride;
      if (!raw || typeof raw !== 'object') return undefined;
      const optIn = Array.isArray(raw.countertopParts)
        ? raw.countertopParts.filter((p): p is string => typeof p === 'string' && p.trim().length > 0).map((p) => p.trim())
        : [];
      const optOut = Array.isArray(raw.excludedCountertopParts)
        ? raw.excludedCountertopParts.filter((p): p is string => typeof p === 'string' && p.trim().length > 0).map((p) => p.trim())
        : [];
      if (optIn.length === 0 && optOut.length === 0) return undefined;
      return {
        ...(optIn.length > 0 ? { countertopParts: optIn } : {}),
        ...(optOut.length > 0 ? { excludedCountertopParts: optOut } : {}),
      };
    })();

    const parsedCatalogProps =
      typeof parseObjectProperties === 'function'
        ? parseObjectProperties(catalogMeta?.objectProperties)
        : typeof catalogMeta?.objectProperties === 'object'
          ? catalogMeta.objectProperties
          : undefined;
    const parsedInstProps =
      typeof parseObjectProperties === 'function'
        ? parseObjectProperties(inst.objectProperties)
        : typeof inst.objectProperties === 'object'
          ? inst.objectProperties
          : undefined;
    const effectiveObjectProperties = parsedCatalogProps || parsedInstProps
      ? {
          ...(parsedCatalogProps ?? {}),
          ...(parsedInstProps ?? {}),
          ...(parsedCatalogProps?.unit ? { unit: parsedCatalogProps.unit } : {}),
          ...(parsedCatalogProps?.geometryType ? { geometryType: parsedCatalogProps.geometryType } : {}),
        }
      : inst.objectProperties;

    const geometryType =
      typeof resolveGeometryType === 'function'
        ? resolveGeometryType(effectiveObjectProperties, modelUrl || '')
        : effectiveObjectProperties?.geometryType === 'parametric'
          ? 'parametric'
          : 'glb';

    const fallbackDims: [number, number, number] = isValidDimensionsTuple(inst.scale)
      ? [inst.scale[0], inst.scale[1], inst.scale[2]]
      : [1, 1, 1];
    const resolvedDimensions: [number, number, number] =
      geometryType === 'glb' && isValidDimensionsTuple(catalogMeta?.dimensions)
        ? [catalogMeta.dimensions[0], catalogMeta.dimensions[1], catalogMeta.dimensions[2]]
        : fallbackDims;

    const resolvedModelUnit =
      geometryType === 'glb'
        ? catalogMeta?.modelUnit ??
          (typeof resolveModelUnit === 'function' ? resolveModelUnit(effectiveObjectProperties) : 'cm')
        : undefined;
    const resolvedModelUnitScale =
      geometryType === 'glb'
        ? catalogMeta?.modelUnitScale ??
          (typeof getModelUnitScale === 'function' ? getModelUnitScale(resolvedModelUnit) : 0.01)
        : undefined;

    return {
      ...(inst.materialParts !== undefined ? { materialParts: inst.materialParts } : {}),
      ...(inst.budgetEntries !== undefined ? { budgetEntries: inst.budgetEntries } : {}),
      id: inst.id,
      modelId: inst.modelId,
      version: inst.version,
      name: inst.name,
      position: inst.position,
      rotation: inst.rotation[1],
      dimensions: resolvedDimensions,
      color: inst.color || '#ffffff',
      modelUrl: modelUrl || '',
      objectProperties: effectiveObjectProperties,
      ...(resolvedModelUnit ? { modelUnit: resolvedModelUnit } : {}),
      ...(resolvedModelUnitScale !== undefined ? { modelUnitScale: resolvedModelUnitScale } : {}),
      materialOverrides,
      hidden: inst.hidden,
      backsplash: inst.backsplash,
      selectedVariants: inst.selectedVariants,
      ...(sanitizedParametricValues ? { parametricValues: sanitizedParametricValues } : {}),
      ...(sanitizedCountertopOverride ? { countertopPartsOverride: sanitizedCountertopOverride } : {}),
    };
  }));

  return {
    budgetSettings: dto.budgetSettings ?? emptyBudgetSettings(),
    room: {
      width: dto.room.width,
      height: dto.room.height,
      depth: dto.room.depth,
      leftWall: dto.room.leftWall,
      rightWall: dto.room.rightWall,
      ...(dto.room.walls ? { walls: dto.room.walls } : {}),
    },
    objects,
    globalMaterials: dto.globalMaterials,
    defaultHandleType: typeof dto.defaultHandleType === 'string' && dto.defaultHandleType.trim() ? dto.defaultHandleType.trim() : null,
    savedViews: dto.savedViews ?? [],
  };
}

export async function saveProject(projectState: ProjectStateDTO, filename: string = 'project.json'): Promise<void> {
  try {
    const jsonString = JSON.stringify(projectState, null, 2);

    if (Platform.OS === 'web') {
      const blob = new Blob([jsonString], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      link.click();
      URL.revokeObjectURL(url);
      return;
    }

    const fileUri = `${FileSystem.documentDirectory}${filename}`;
    await FileSystem.writeAsStringAsync(fileUri, jsonString, {
      encoding: FileSystem.EncodingType.UTF8,
    });

    const isSharingAvailable = await Sharing.isAvailableAsync();
    if (isSharingAvailable) {
      await Sharing.shareAsync(fileUri, {
        mimeType: 'application/json',
        dialogTitle: 'Save Project',
        UTI: 'public.json',
      });
    } else {
      Alert.alert('Sharing not available', 'Sharing is not supported on this device.');
    }
  } catch (error) {
    console.error('Error saving project:', error);
    Alert.alert('Error', 'Failed to save the project.');
  }
}

export async function loadProject(): Promise<ProjectStateDTO | null> {
  try {
    if (Platform.OS === 'web') {
      return new Promise((resolve) => {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = '.json,application/json';
        input.onchange = async (e) => {
          const files = (e.target as HTMLInputElement).files;
          if (!files || files.length === 0) {
            resolve(null);
            return;
          }
          const file = files[0];
          const reader = new FileReader();
          reader.onload = (event) => {
            try {
              const parsed = JSON.parse(event.target?.result as string);
              resolve(parsed as ProjectStateDTO);
            } catch (err) {
              Alert.alert('Error', 'Invalid JSON file format.');
              resolve(null);
            }
          };
          reader.readAsText(file);
        };
        input.click();
      });
    }

    const result = await DocumentPicker.getDocumentAsync({
      type: ['application/json', 'text/json', '*/*'],
      copyToCacheDirectory: true,
    });

    if (result.canceled || !result.assets || result.assets.length === 0) {
      return null;
    }

    const selectedFile = result.assets[0];
    const fileContent = await FileSystem.readAsStringAsync(selectedFile.uri);
    const projectState = JSON.parse(fileContent);

    if (!projectState.metadata || !projectState.room || !Array.isArray(projectState.instances)) {
      Alert.alert('Error', 'Invalid project file structure.');
      return null;
    }

    return projectState as ProjectStateDTO;
  } catch (error) {
    console.error('Error loading project:', error);
    Alert.alert('Error', 'Failed to load the project.');
    return null;
  }
}

export async function saveProjectToCloud(
  projectState: ProjectStateDTO,
  projectId: string,
  creatorId: string,
  description?: string,
  filename: string = 'project.json',
  thumbnailURL?: string
): Promise<string> {
  const jsonString = JSON.stringify(projectState, null, 2);
  let uri: string;

  if (Platform.OS === 'web') {
    const blob = new Blob([jsonString], { type: 'application/json' });
    uri = URL.createObjectURL(blob);
  } else {
    uri = `${FileSystem.cacheDirectory}${filename}`;
    await FileSystem.writeAsStringAsync(uri, jsonString, {
      encoding: FileSystem.EncodingType.UTF8,
    });
  }

  try {
    const fileURL = await uploadFileToFirebase(uri, 'projects', filename);
    await createProjectVersion(projectId, {
      content: fileURL,
      creatorId,
      ...(description ? { description } : {}),
      ...(thumbnailURL ? { thumbnailURL } : {}),
    });
    return fileURL;
  } finally {
    if (Platform.OS === 'web') {
      URL.revokeObjectURL(uri);
    }
  }
}

export async function createProjectInCloud(
  projectState: ProjectStateDTO,
  options: {
    name: string;
    workspaceId?: string;
    creatorId: string;
    description?: string;
    thumbnailURL?: string;
  }
): Promise<{ project: Project; fileURL: string }> {
  const project = await createProject({
    name: options.name,
    workspaceId: options.workspaceId,
    creatorId: options.creatorId,
  });
  const safeName = options.name.trim().replace(/[^a-zA-Z0-9-_]/g, '_');
  const fileURL = await saveProjectToCloud(
    projectState,
    project.id,
    options.creatorId,
    options.description,
    `${safeName || 'project'}.json`,
    options.thumbnailURL
  );
  return { project, fileURL };
}

export async function loadProjectFromCloud(
  fileURL: string
): Promise<ProjectStateDTO | null> {
  try {
    const response = await fetch(fileURL);
    if (!response.ok) {
      throw new Error(`Failed to download project: ${response.status}`);
    }
    const fileContent = await response.text();
    const projectState = JSON.parse(fileContent);

    if (!projectState.metadata || !projectState.room || !Array.isArray(projectState.instances)) {
      Alert.alert('Error', 'Invalid project file structure.');
      return null;
    }

    return projectState as ProjectStateDTO;
  } catch (error) {
    console.error('Error loading project from cloud:', error);
    Alert.alert('Error', 'Failed to load the project from cloud.');
    return null;
  }
}

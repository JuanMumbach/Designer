import { Billboard, Box, Gltf, Line, ScreenSizer, Text } from '@react-three/drei/native';
import { ThreeEvent, useFrame } from '@react-three/fiber';
import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Platform } from 'react-native';
import * as THREE from 'three';
import { MaterialMeta, MaterialType, ObjectMaterialType } from '../../../services/api';
import {
    CountertopSnapMatch,
    countertopSurfaceSpecToLocalBounds,
    createDefaultCutoutSpec,
    LocalCountertopPartBounds,
    resolveCountertopSnap,
    resolveCountertopSurfaceDecision,
    resolveParametricBoardIsCountertop,
    sanitizeCutoutSpec,
} from '../../../services/countertopSurfaces';
import { buildCutout2DShape, createCutoutOutlinePoints } from '../../../services/cutoutGuideGeometry';
import {
    applyWorldCutoutsToObject,
    disposeMeshCsgCache,
    extractWorldFixtureCutters,
    MeshCsgCacheEntry,
    WorldFixtureCutter,
} from '../../../services/csgCutout';
import { normalizeTypeName, resolveMaterialValue } from '../../../services/designMaterialDefaults';
import { extractGlbParts, GlbPart, readGlbBytes, sanitizeNodeName } from '../../../services/glbParts';
import { createEdgeOutlines, disposeEdgeOutlines, updateEdgeOutlines } from '../../../services/edgeOutlines';
import { resolveModelUnitScale } from '../../../services/modelUnits';
import {
    buildParametricSlotIndexMaps,
    buildSlotIndexMaps,
    collectSlots,
    MaterialSlotInfo,
    resolveMeshSlot,
    SlotIndexMaps,
} from '../../../services/materialSlots';
import {
    evaluateParametricModel,
    ParametricModelDefinition,
    resolveGeometryType,
} from '../../../services/parametricModel';
import { loadParametricModelFromUri } from '../../../services/parametricLoader';
import {
    buildParametricSceneGroup,
    computeMeterUvTextureRepeat,
} from '../../../services/parametricGeometry';
import { AppliedMaterial, DesignObject, GlobalMaterials, resolveGlobalMaterials } from './DesignObjects';
import ObjectMeasurements3D from './ObjectMeasurements3D';
import { Room3dProps } from './Room3d';
import ViewportClampedScreenSizer from './ViewportClampedScreenSizer';
import { collectSceneCountertopSurfaces, computeDragMove, MoveContext } from './moveBehaviours';
import {
    getActiveReplaceVariant,
    isVariantParametric,
    ObjectVariant,
    resolveActiveVariants,
    resolveVariantMeshes,
} from '../../../services/variants';
import {
    BUNDLED_3D_UI_ASSETS,
    BundledAssetSpec,
    resolveBundledAssetUri,
    useBundledThreeFontUri,
} from '../../../services/threeFont';
import { assetStore } from '../../../services/offline';

let globalIsDragging = false;

export function hashString(value: string): string {
    let hash = 5381;
    for (let i = 0; i < value.length; i++) {
        hash = ((hash << 5) + hash + value.charCodeAt(i)) | 0;
    }
    return (hash >>> 0).toString(36);
}

const uiPixelScale = 10;
const menuPanelWidthUnits = 2.2;
const menuPanelHeightUnits = 2.6;
const menuBasePxPerUnit = uiPixelScale * uiPixelScale;
const menuBaseSizePx = {
    width: menuPanelWidthUnits * menuBasePxPerUnit,
    height: menuPanelHeightUnits * menuBasePxPerUnit,
};
const menuGapPx = 16;
const menuButtonScale = 0.66 * uiPixelScale;
const menuButtonPxPerUnit = menuButtonScale * menuButtonScale;
const menuButtonSizePx = {
    width: menuButtonPxPerUnit,
    height: menuButtonPxPerUnit,
};

function createWhitePlaceholderMaterial(baseMaterial: THREE.Material): THREE.Material {
    const mat = baseMaterial.clone() as THREE.MeshStandardMaterial;
    if ('map' in mat) {
        mat.map = null;
    }
    if (mat.color instanceof THREE.Color) {
        mat.color.set('#ffffff');
    }
    mat.needsUpdate = true;
    return mat;
}

function LoadingSpinner3D({ position }: { position: [number, number, number] }) {
    const spinnerRef = useRef<THREE.Mesh>(null);

    useFrame((_, delta) => {
        if (spinnerRef.current) {
            spinnerRef.current.rotation.z -= delta * 5;
        }
    });

    return (
        <ScreenSizer position={position} scale={0.45 * uiPixelScale}>
            <Billboard>
                <mesh renderOrder={998}>
                    <ringGeometry args={[0.32, 0.48, 32]} />
                    <meshBasicMaterial
                        color="#e5e7eb"
                        transparent
                        opacity={0.75}
                        depthTest={false}
                        side={THREE.DoubleSide}
                    />
                </mesh>
                <mesh ref={spinnerRef} renderOrder={999}>
                    <ringGeometry args={[0.32, 0.48, 24, 1, 0, Math.PI * 1.35]} />
                    <meshBasicMaterial
                        color="#2563eb"
                        transparent
                        opacity={0.95}
                        depthTest={false}
                        side={THREE.DoubleSide}
                    />
                </mesh>
            </Billboard>
        </ScreenSizer>
    );
}

interface GltfErrorBoundaryProps {
    children: React.ReactNode;
    onError: () => void;
}

class GltfErrorBoundary extends React.Component<GltfErrorBoundaryProps, { failed: boolean }> {
    state = { failed: false };
    static getDerivedStateFromError() {
        return { failed: true };
    }
    componentDidCatch() {
        this.props.onError();
    }
    render() {
        return this.state.failed ? null : this.props.children;
    }
}

const uiTextureCache = new Map<string, THREE.Texture>();
const uiTextureLoadPromises = new Map<string, Promise<THREE.Texture | null>>();

function loadUiTextureOnce(spec: BundledAssetSpec): Promise<THREE.Texture | null> {
    const cached = uiTextureCache.get(spec.cacheKey);
    if (cached) return Promise.resolve(cached);

    const existing = uiTextureLoadPromises.get(spec.cacheKey);
    if (existing) return existing;

    const promise = (async (): Promise<THREE.Texture | null> => {
        const uri = await resolveBundledAssetUri(spec);
        if (!uri) return null;
        return new Promise<THREE.Texture | null>((resolve) => {
            const loader = new THREE.TextureLoader();
            loader.load(
                uri,
                (texture) => {
                    texture.needsUpdate = true;
                    uiTextureCache.set(spec.cacheKey, texture);
                    resolve(texture);
                },
                undefined,
                () => {
                    resolve(null);
                }
            );
        });
    })().finally(() => {
        uiTextureLoadPromises.delete(spec.cacheKey);
    });

    uiTextureLoadPromises.set(spec.cacheKey, promise);
    return promise;
}

function useBundledUiTexture(spec: BundledAssetSpec): THREE.Texture | null {
    const [texture, setTexture] = useState<THREE.Texture | null>(
        () => uiTextureCache.get(spec.cacheKey) ?? null
    );

    useEffect(() => {
        if (texture) return;
        let cancelled = false;
        loadUiTextureOnce(spec).then((loaded) => {
            if (!cancelled && loaded) {
                setTexture(loaded);
            }
        });
        return () => {
            cancelled = true;
        };
    }, [spec, texture]);

    return texture;
}

export function useDownload3dModel(remoteUrl: string, _assetName: string = 'asset') {
    const [assetUri, setAssetUri] = useState<string | null>(null);
    const [isLoading, setIsLoading] = useState(true);
    const [error, setError] = useState<Error | null>(null);

    useEffect(() => {
        if (!remoteUrl) {
            setAssetUri(null);
            setIsLoading(false);
            return;
        }

        let cancelled = false;
        const loadAsset = async () => {
            setIsLoading(true);
            setError(null);

            if (remoteUrl.startsWith('file://') || remoteUrl.startsWith('blob:') || remoteUrl.startsWith('data:')) {
                setAssetUri(remoteUrl);
                setIsLoading(false);
                return;
            }

            try {
                const resolved = await assetStore.resolveAssetUri(remoteUrl);
                if (!cancelled) {
                    setAssetUri(resolved);
                }
            } catch (err) {
                if (!cancelled) {
                    setError(err as Error);
                }
            } finally {
                if (!cancelled) {
                    setIsLoading(false);
                }
            }
        };

        loadAsset();
        return () => {
            cancelled = true;
        };
    }, [remoteUrl]);

    return { localUri: assetUri, isLoading, error };
}

function findCaseInsensitive<T>(record: Record<string, T> | undefined, key: string): T | undefined {
    if (!record || !key) return undefined;
    if (key in record) return record[key];
    const normalized = normalizeTypeName(key);
    for (const [k, v] of Object.entries(record)) {
        if (normalizeTypeName(k) === normalized) return v;
    }
    return undefined;
}

export function resolveSlotMaterial({
    slot,
    slotName,
    materialOverrides,
    instanceOverrides,
    globalMaterials,
    globalMaterialsRaw,
    resolvedGlobalIds,
    materialDataById,
    objectSlotTypes,
    materialTypes,
    typeToDesignSlot,
}: {
    slot: number;
    slotName: string;
    materialOverrides?: Record<number, string>;
    instanceOverrides?: Record<number, AppliedMaterial>;
    globalMaterials?: Record<string, AppliedMaterial>;
    globalMaterialsRaw?: GlobalMaterials;
    resolvedGlobalIds: Record<string, string>;
    materialDataById?: Record<string, AppliedMaterial>;
    objectSlotTypes?: ObjectMaterialType[] | null;
    materialTypes?: MaterialType[];
    typeToDesignSlot?: Record<string, string>;
}): { targetMaterialId?: string; override?: AppliedMaterial } {
    const slotType = objectSlotTypes?.find(t => t.slot === slot);
    const typeName =
        slotType?.materialTypeName ||
        (slotType?.materialTypeId ? materialTypes?.find(mt => mt.id === slotType.materialTypeId)?.name : undefined) ||
        slotType?.materialTypeId ||
        '';
    const designKey = typeName && typeToDesignSlot ? typeToDesignSlot[normalizeTypeName(typeName)] : undefined;

    let targetMaterialId: string | undefined;
    const rawOverride = materialOverrides?.[slot];
    if (rawOverride) {
        targetMaterialId = resolveMaterialValue(rawOverride, globalMaterialsRaw ?? {});
    }
    if (!targetMaterialId) {
        if (designKey && resolvedGlobalIds[designKey]) {
            targetMaterialId = resolvedGlobalIds[designKey];
        } else {
            targetMaterialId =
                findCaseInsensitive(resolvedGlobalIds, slotName) ??
                findCaseInsensitive(resolvedGlobalIds, typeName);
        }
    }

    let override: AppliedMaterial | undefined = instanceOverrides?.[slot];
    if (!override && globalMaterials) {
        if (designKey && globalMaterials[designKey]) {
            override = globalMaterials[designKey];
        } else {
            override =
                findCaseInsensitive(globalMaterials, slotName) ??
                findCaseInsensitive(globalMaterials, typeName);
        }
    }
    if (!override && targetMaterialId && materialDataById?.[targetMaterialId]) {
        override = materialDataById[targetMaterialId];
    }
    return { targetMaterialId, override };
}

function AdditiveVariantMesh({
    variant,
    modelScale,
    gltfHandlers,
    hideObject,
    isSelected,
    dimensions,
    parametricValues,
    materialOverrides,
    instanceOverrides,
    globalMaterials,
    globalMaterialsRaw,
    materialDataById,
    objectSlotTypes,
    hasSlotTypesMap,
    typeToDesignSlot,
    worldCutters,
    isCountertopFixture,
    isDragging,
    position,
    rotation,
    origin,
    moduleProperties,
    countertopPartsOverride,
    materialTypes,
    materials,
    onVariantCountertopSurfaces,
    onVariantSlotsDiscovered,
}: {
    variant: ObjectVariant;
    modelScale?: number;
    gltfHandlers: Record<string, any>;
    hideObject?: boolean;
    isSelected?: boolean;
    dimensions: [number, number, number];
    parametricValues?: Record<string, number>;
    materialOverrides?: Record<number, string>;
    instanceOverrides?: Record<number, AppliedMaterial>;
    globalMaterials?: Record<string, AppliedMaterial>;
    globalMaterialsRaw?: GlobalMaterials;
    materialDataById?: Record<string, AppliedMaterial>;
    objectSlotTypes?: ObjectMaterialType[] | null;
    hasSlotTypesMap?: boolean;
    typeToDesignSlot?: Record<string, string>;
    worldCutters: WorldFixtureCutter[];
    isCountertopFixture: boolean;
    isDragging: boolean;
    position: [number, number, number];
    rotation?: number;
    origin: [number, number, number];
    moduleProperties?: import('../../../services/api').ObjectProperties;
    countertopPartsOverride?: import('../../../services/countertopSurfaces').CountertopPartOverride;
    materialTypes?: MaterialType[];
    materials?: MaterialMeta[];
    onVariantCountertopSurfaces?: (variantId: string, surfaces: LocalCountertopPartBounds[]) => void;
    onVariantSlotsDiscovered?: (variantId: string, slots: MaterialSlotInfo[]) => void;
}) {
    const isParametric = isVariantParametric(variant);
    const { localUri, isLoading, error } = useDownload3dModel(variant.fileURL, `${variant.id}:${hashString(variant.fileURL)}`);
    const [parametricDef, setParametricDef] = useState<ParametricModelDefinition | null>(null);
    const parametricHostGroup = useMemo(() => new THREE.Group(), []);
    const groupRef = useRef<THREE.Group | null>(null);
    const edgeLinesRef = useRef<THREE.LineSegments[]>([]);
    const csgCacheRef = useRef<Map<THREE.Mesh, MeshCsgCacheEntry>>(new Map());
    const meshOriginalsRef = useRef<WeakMap<THREE.Mesh, THREE.Material>>(new WeakMap());
    const groupVersionRef = useRef(0);
    const [groupVersion, setGroupVersion] = useState(0);
    const [groupReady, setGroupReady] = useState(false);
    const [slotMaps, setSlotMaps] = useState<SlotIndexMaps | null>(null);
    const [slotMapsReady, setSlotMapsReady] = useState(false);
    const applyVersionRef = useRef(0);
    const textureLoaderRef = useRef<THREE.TextureLoader | null>(null);
    const onVariantSlotsDiscoveredRef = useRef(onVariantSlotsDiscovered);
    onVariantSlotsDiscoveredRef.current = onVariantSlotsDiscovered;

    const handleGltfReady = useCallback((group: THREE.Group | null) => {
        disposeMeshCsgCache(csgCacheRef.current, true);
        groupRef.current = group;
        if (!group) {
            setGroupReady(false);
            return;
        }
        group.traverse((child) => {
            if (child instanceof THREE.Mesh && child.material && !Array.isArray(child.material)) {
                if (!meshOriginalsRef.current.has(child)) {
                    meshOriginalsRef.current.set(child, child.material.clone());
                }
            }
        });
        groupVersionRef.current += 1;
        setGroupReady(true);
        setGroupVersion(groupVersionRef.current);
    }, []);

    useEffect(() => {
        if (!isParametric || !localUri) {
            setParametricDef(null);
            return;
        }
        let cancelled = false;
        setSlotMapsReady(false);
        setGroupReady(false);
        loadParametricModelFromUri(localUri)
            .then((def) => {
                if (!cancelled) setParametricDef(def);
            })
            .catch((err) => {
                console.warn('Failed to load parametric additive variant:', err);
                if (!cancelled) setParametricDef(null);
            });
        return () => {
            cancelled = true;
        };
    }, [isParametric, localUri]);

    const evaluatedParametric = React.useMemo(
        () => (isParametric && parametricDef ? evaluateParametricModel(parametricDef, parametricValues) : null),
        [isParametric, parametricDef, parametricValues]
    );

    const onVariantCountertopSurfacesRef = useRef(onVariantCountertopSurfaces);
    onVariantCountertopSurfacesRef.current = onVariantCountertopSurfaces;

    useEffect(() => {
        if (!isParametric || isCountertopFixture || !evaluatedParametric) {
            onVariantCountertopSurfacesRef.current?.(variant.id, []);
            return;
        }
        const slotMap = new Map<number, string>();
        for (const s of evaluatedParametric.slots) slotMap.set(s.slot, s.displayName);
        const discovered: LocalCountertopPartBounds[] = [];
        for (const board of evaluatedParametric.boards) {
            const isCt = resolveParametricBoardIsCountertop(board, {
                moduleProperties,
                instanceOverride: countertopPartsOverride,
                slotTypes: objectSlotTypes,
                materialTypes,
                materialOverrides,
                globalMaterials: globalMaterialsRaw,
                materials,
                slotDisplayName: slotMap.get(board.materialSlot),
            });
            if (!isCt) continue;
            discovered.push({
                partKey: `variant:${variant.id}:${board.id}`,
                slot: board.materialSlot,
                label: board.name,
                localX: board.xM,
                localY: board.yM,
                localZ: board.zM,
                width: board.widthM,
                height: board.heightM,
                depth: board.depthM,
            });
        }
        onVariantCountertopSurfacesRef.current?.(variant.id, discovered);
    }, [
        isParametric,
        isCountertopFixture,
        evaluatedParametric,
        variant.id,
        moduleProperties,
        countertopPartsOverride,
        objectSlotTypes,
        materialTypes,
        materialOverrides,
        globalMaterialsRaw,
        materials,
    ]);

    useEffect(() => {
        return () => {
            onVariantCountertopSurfacesRef.current?.(variant.id, []);
            onVariantSlotsDiscoveredRef.current?.(variant.id, []);
        };
    }, [variant.id]);

    useEffect(() => {
        if (!isParametric || !evaluatedParametric) {
            onVariantSlotsDiscoveredRef.current?.(variant.id, []);
            return;
        }
        onVariantSlotsDiscoveredRef.current?.(variant.id, evaluatedParametric.slots);
    }, [isParametric, evaluatedParametric, variant.id]);

    useEffect(() => {
        if (!isParametric) {
            parametricHostGroup.clear();
            return;
        }
        if (!evaluatedParametric) {
            disposeMeshCsgCache(csgCacheRef.current, true);
            parametricHostGroup.clear();
            groupRef.current = null;
            setSlotMaps(null);
            setSlotMapsReady(false);
            setGroupReady(false);
            return;
        }
        const built = buildParametricSceneGroup(evaluatedParametric);
        const group = built.group;
        disposeMeshCsgCache(csgCacheRef.current, true);
        parametricHostGroup.clear();
        parametricHostGroup.add(group);
        groupRef.current = group;
        meshOriginalsRef.current = new WeakMap();
        group.traverse((child) => {
            if (child instanceof THREE.Mesh && child.material && !Array.isArray(child.material)) {
                meshOriginalsRef.current.set(child, child.material.clone());
            }
        });
        setSlotMaps(buildParametricSlotIndexMaps(evaluatedParametric.slots));
        groupVersionRef.current += 1;
        setSlotMapsReady(true);
        setGroupReady(true);
        setGroupVersion(groupVersionRef.current);
        return () => {
            disposeEdgeOutlines(edgeLinesRef.current);
            edgeLinesRef.current = [];
            disposeMeshCsgCache(csgCacheRef.current, true);
            parametricHostGroup.remove(group);
            built.disposeGeometries();
        };
    }, [isParametric, evaluatedParametric, parametricHostGroup]);

    useEffect(() => {
        if (isParametric || !localUri) return;
        let cancelled = false;
        setSlotMapsReady(false);
        (async () => {
            try {
                const bytes = await readGlbBytes(localUri);
                const maps = buildSlotIndexMaps(extractGlbParts(bytes));
                if (!cancelled) setSlotMaps(maps);
            } catch (err) {
                console.warn('Failed to parse additive variant material slots:', err);
                if (!cancelled) setSlotMaps(null);
            } finally {
                if (!cancelled) setSlotMapsReady(true);
            }
        })();
        return () => {
            cancelled = true;
        };
    }, [isParametric, localUri]);

    useEffect(() => {
        const group = groupRef.current;
        if (!group || !slotMapsReady) return;
        if (hasSlotTypesMap && objectSlotTypes === undefined) return;
        applyVersionRef.current++;
        const currentVersion = applyVersionRef.current;

        const restore = (mesh: THREE.Mesh) => {
            const orig = meshOriginalsRef.current.get(mesh);
            if (orig && mesh.material !== orig) mesh.material = orig;
        };

        if (!slotMaps) {
            group.traverse((child) => {
                if (child instanceof THREE.Mesh) restore(child);
            });
            return;
        }

        const resolvedGlobalIds = globalMaterialsRaw ? resolveGlobalMaterials(globalMaterialsRaw) : {};
        if (!textureLoaderRef.current) textureLoaderRef.current = new THREE.TextureLoader();
        const loader = textureLoaderRef.current;

        group.traverse((child) => {
            if (!(child instanceof THREE.Mesh) || !child.material) return;
            const orig = meshOriginalsRef.current.get(child);
            if (!orig) return;
            const slot = resolveMeshSlot(child, slotMaps);
            if (slot === null) {
                restore(child);
                return;
            }
            const slotName = orig.name || sanitizeNodeName(child.name);
            const { override } = resolveSlotMaterial({
                slot,
                slotName,
                materialOverrides,
                instanceOverrides,
                globalMaterials,
                globalMaterialsRaw,
                resolvedGlobalIds,
                materialDataById,
                objectSlotTypes,
                materialTypes,
                typeToDesignSlot,
            });
            if (!override || !override.fileURL) {
                restore(child);
                return;
            }
            const fileURL = override.fileURL;
            loader.load(
                fileURL,
                (texture) => {
                    if (currentVersion !== applyVersionRef.current) return;
                    texture.wrapS = THREE.RepeatWrapping;
                    texture.wrapT = THREE.RepeatWrapping;
                    texture.colorSpace = THREE.SRGBColorSpace;
                    if (isParametric) {
                        const [repeatU, repeatV] = computeMeterUvTextureRepeat(
                            override,
                            texture.image?.width,
                            texture.image?.height
                        );
                        texture.repeat.set(repeatU, repeatV);
                    } else if (override.scaleU > 0 && override.scaleV > 0 && texture.image?.width && texture.image?.height) {
                        texture.repeat.set(
                            (override.scaleU * dimensions[0]) / texture.image.width,
                            (override.scaleV * dimensions[1]) / texture.image.height
                        );
                    }
                    const newMat = orig.clone() as THREE.MeshStandardMaterial;
                    if (newMat.color instanceof THREE.Color) {
                        newMat.color.set('#ffffff');
                    }
                    newMat.map = texture;
                    newMat.needsUpdate = true;
                    child.material = newMat;
                },
                undefined,
                () => {
                    if (currentVersion !== applyVersionRef.current) return;
                    restore(child);
                }
            );
        });
    }, [isParametric, groupVersion, slotMaps, slotMapsReady, hasSlotTypesMap, materialOverrides, instanceOverrides, globalMaterials, globalMaterialsRaw, materialDataById, objectSlotTypes, materialTypes, typeToDesignSlot, dimensions[0], dimensions[1], dimensions[2]]);

    useEffect(() => {
        const group = groupRef.current;
        if (!group || !groupReady) return;

        const lines = createEdgeOutlines(group);
        edgeLinesRef.current = lines;

        return () => {
            disposeEdgeOutlines(edgeLinesRef.current);
            edgeLinesRef.current = [];
        };
    }, [localUri, groupReady, groupVersion]);

    useEffect(() => {
        const cache = csgCacheRef.current;
        return () => {
            disposeMeshCsgCache(cache, true);
        };
    }, []);

    useEffect(() => {
        if (isCountertopFixture || isDragging || isLoading || !groupReady) return;
        const group = groupRef.current;
        if (!group || !group.parent) return;

        const stats = applyWorldCutoutsToObject(
            group,
            worldCutters,
            csgCacheRef.current,
            `${groupVersionRef.current}`
        );

        if (stats.cutMeshes > 0 || stats.restoredMeshes > 0 || stats.fallbackMeshes > 0) {
            if (edgeLinesRef.current.length > 0) {
                disposeEdgeOutlines(edgeLinesRef.current);
            }
            const nextLines = createEdgeOutlines(group);
            edgeLinesRef.current = nextLines;
            updateEdgeOutlines(nextLines, !!hideObject, !!isSelected);
        }
    }, [
        isCountertopFixture,
        isDragging,
        isLoading,
        groupReady,
        groupVersion,
        worldCutters,
        position,
        rotation,
        origin,
        hideObject,
        isSelected,
    ]);

    useEffect(() => {
        const group = groupRef.current;
        if (!group) return;
        group.traverse((child) => {
            if (child instanceof THREE.Mesh) child.visible = !hideObject;
        });
        updateEdgeOutlines(edgeLinesRef.current, !!hideObject, !!isSelected);
    }, [hideObject, isSelected, groupReady, groupVersion]);

    const [gltfFailed, setGltfFailed] = useState(false);

    useEffect(() => {
        setGltfFailed(false);
    }, [localUri]);

    const variantScale = React.useMemo(
        () => resolveModelUnitScale(variant.variantProperties, undefined),
        [variant.variantProperties]
    );
    const effectiveVariantScale =
        variant.variantProperties && /(?:^|;)\s*(?:unit|model-unit|modelunit)\s*:/i.test(variant.variantProperties)
            ? variantScale
            : (modelScale ?? 0.01);

    if (isLoading || error || !localUri || gltfFailed) return null;

    if (isParametric) {
        return (
            <group {...gltfHandlers}>
                <primitive object={parametricHostGroup} dispose={null} />
            </group>
        );
    }

    return (
        <GltfErrorBoundary key={localUri} onError={() => setGltfFailed(true)}>
            <Suspense fallback={null}>
                <Gltf
                    key={localUri}
                    ref={handleGltfReady}
                    src={localUri}
                    rotation={[0, -Math.PI / 2, 0]}
                    scale={effectiveVariantScale}
                    {...gltfHandlers}
                />
            </Suspense>
        </GltfErrorBoundary>
    );
}

export function measureGlbCountertopBoundsInParent(
    model: THREE.Object3D,
    maps: SlotIndexMaps | null,
    parts: GlbPart[] | null,
    options: {
        moduleProperties?: import('../../../services/api').ObjectProperties;
        instanceOverride?: import('../../../services/countertopSurfaces').CountertopPartOverride;
        slotTypes?: ObjectMaterialType[] | null;
        materialTypes?: MaterialType[] | null;
        materialOverrides?: Record<number, string> | null;
        globalMaterials?: Record<string, string> | null;
        materials?: MaterialMeta[] | null;
    }
): LocalCountertopPartBounds[] {
    const parent = model.parent;
    if (!parent) return [];
    model.updateWorldMatrix(true, true);

    const inverseModel = new THREE.Matrix4().copy(model.matrixWorld).invert();
    const toParent = new THREE.Matrix4().copy(parent.matrixWorld).invert().multiply(model.matrixWorld);
    const childMatrix = new THREE.Matrix4();

    const results: LocalCountertopPartBounds[] = [];
    let meshIdx = 0;

    model.traverse((child) => {
        if (!(child instanceof THREE.Mesh) || !child.geometry) return;
        const slot = maps ? resolveMeshSlot(child, maps) : null;
        const meshName = sanitizeNodeName(child.name || '');
        const parentName = sanitizeNodeName(child.parent?.name || '');
        const matName = (child.material as THREE.Material | null)?.name ?? null;

        const matchingPart = parts?.find(
            (p) =>
                p.identifier === meshName ||
                (p.nodeName && (p.nodeName === meshName || p.nodeName === parentName)) ||
                (slot !== null && p.materialIndex === slot)
        );

        const candidateKeys = [meshName, parentName].filter(Boolean);
        if (matchingPart?.identifier) candidateKeys.push(matchingPart.identifier);
        if (matchingPart?.nodeName) candidateKeys.push(matchingPart.nodeName);
        if (matName) candidateKeys.push(`mat:${matName}`);

        const isCountertop = resolveCountertopSurfaceDecision({
            partKeys: candidateKeys,
            slot,
            moduleProperties: options.moduleProperties,
            instanceOverride: options.instanceOverride,
            slotContext: {
                slotTypes: options.slotTypes,
                materialTypes: options.materialTypes,
                materialOverrides: options.materialOverrides,
                globalMaterials: options.globalMaterials,
                materials: options.materials,
                slotDisplayName: matchingPart?.displayName ?? matName,
            },
        });
        if (!isCountertop) return;

        if (!child.geometry.boundingBox) child.geometry.computeBoundingBox();
        const bounds = child.geometry.boundingBox;
        if (!bounds || bounds.isEmpty()) return;

        childMatrix.multiplyMatrices(inverseModel, child.matrixWorld);
        const boxInParent = bounds.clone().applyMatrix4(childMatrix).applyMatrix4(toParent);
        if (boxInParent.isEmpty()) return;

        const minX = boxInParent.min.x;
        const maxX = boxInParent.max.x;
        const minY = boxInParent.min.y;
        const maxY = boxInParent.max.y;
        const minZ = boxInParent.min.z;
        const maxZ = boxInParent.max.z;

        const w = maxX - minX;
        const h = maxY - minY;
        const d = maxZ - minZ;
        if (!(w > 1e-4 && h > 1e-4 && d > 1e-4)) return;

        meshIdx += 1;
        results.push({
            partKey: matchingPart?.identifier || meshName || `glb_part_${meshIdx}`,
            slot: slot ?? undefined,
            label: matchingPart?.displayName ?? matName ?? meshName,
            localX: minX,
            localY: minY,
            localZ: minZ,
            width: w,
            height: h,
            depth: d,
        });
    });

    return results;
}

function DragCutoutGuide3D({
    origin,
    position,
    rotation,
    dimensions,
    objectProperties,
    snap,
}: {
    origin: [number, number, number];
    position: [number, number, number];
    rotation: number;
    dimensions: [number, number, number];
    objectProperties?: import('../../../services/api').ObjectProperties;
    snap?: CountertopSnapMatch | null;
}) {
    const spec = useMemo(
        () => sanitizeCutoutSpec(objectProperties?.cutout, dimensions) ?? createDefaultCutoutSpec(dimensions),
        [objectProperties?.cutout, dimensions]
    );

    const outlinePoints = useMemo(
        () => createCutoutOutlinePoints(spec.shape, spec.width, spec.depth, spec.cornerRadius ?? 0),
        [spec.shape, spec.width, spec.depth, spec.cornerRadius]
    );

    const fillGeo = useMemo(() => {
        const shape2d = buildCutout2DShape(spec);
        const geo = new THREE.ShapeGeometry(shape2d, 24);
        geo.rotateX(-Math.PI / 2);
        return geo;
    }, [spec]);

    useEffect(() => {
        return () => {
            fillGeo.dispose();
        };
    }, [fillGeo]);

    const cos = Math.cos(rotation || 0);
    const sin = Math.sin(rotation || 0);
    const localCx = dimensions[0] / 2 + (spec.offsetX ?? 0);
    const localCz = dimensions[2] / 2 + (spec.offsetZ ?? 0);
    const worldX = origin[0] + position[0] + localCx * cos + localCz * sin;
    const worldZ = origin[2] + position[2] - localCx * sin + localCz * cos;
    const guideY = origin[1] + (snap ? snap.surfaceTopY : position[1]) + 0.003;

    const isMatched = Boolean(snap && snap.matchedSurfaces.length > 0);
    const isFull = Boolean(snap && snap.totalCoverageRatio >= 0.95);
    const strokeColor = !isMatched ? '#ef4444' : isFull ? '#2563eb' : '#f59e0b';

    return (
        <group position={[worldX, guideY, worldZ]} rotation={[0, rotation || 0, 0]}>
            <mesh geometry={fillGeo} renderOrder={1001}>
                <meshBasicMaterial
                    color={strokeColor}
                    transparent
                    opacity={0.22}
                    depthTest={false}
                    depthWrite={false}
                    side={THREE.DoubleSide}
                />
            </mesh>
            <Line
                points={outlinePoints}
                color={strokeColor}
                lineWidth={2.5}
                depthTest={false}
                renderOrder={1002}
            />
        </group>
    );
}

export function DesignObject3D({
    obj, position, origin, dimensions, modelScale, rotation, onObjectInteraction, onDeselect, isSelected, onObjectEdited, onObjectDeleted, onEditObject, onObjectDuplicate, room3d, magnetEnabled, allObjects, onDragStateChange, onSlotsDiscovered, onCountertopSurfacesDiscovered, interactionDisabled, instanceOverrides, globalMaterials, globalMaterialsRaw, materialDataById, failedMaterialIds, slotTypesByModel, materialTypes, materials, typeToDesignSlot, forcedHidden, activeMeasurementSide, onSelectMeasurement, defaultHandleType
}: {
    obj: DesignObject,
    position: [number, number, number],
    origin: [number, number, number],
    dimensions: [number, number, number],
    modelScale?: number,
    rotation?: number,
    onObjectInteraction: (object: DesignObject) => void,
    onDeselect?: () => void,
    isSelected?: boolean,
    onObjectEdited?: (id: string, updates: { name: string, position: [number, number, number], rotation?: number, hidden?: boolean }) => void,
    onObjectDeleted?: (id: string) => void,
    onEditObject?: (object: DesignObject) => void,
    onObjectDuplicate?: (object: DesignObject) => void,
    room3d: Room3dProps,
    magnetEnabled: boolean,
    allObjects: DesignObject[],
    onDragStateChange?: (isDragging: boolean) => void,
    onSlotsDiscovered?: (id: string, slots: MaterialSlotInfo[]) => void,
    onCountertopSurfacesDiscovered?: (id: string, surfaces: LocalCountertopPartBounds[]) => void,
    interactionDisabled?: boolean,
    instanceOverrides?: Record<number, AppliedMaterial>,
    globalMaterials?: Record<string, AppliedMaterial>,
    globalMaterialsRaw?: GlobalMaterials,
    materialDataById?: Record<string, AppliedMaterial>,
    failedMaterialIds?: Set<string>,
    slotTypesByModel?: Record<string, ObjectMaterialType[]>,
    materialTypes?: MaterialType[],
    materials?: MaterialMeta[],
    typeToDesignSlot?: Record<string, string>,
    forcedHidden?: boolean,
    activeMeasurementSide?: import('../3dViewOverlay/EditMeasurementModal').MeasurementSide,
    onSelectMeasurement?: (side: import('../3dViewOverlay/EditMeasurementModal').MeasurementSide, currentValue: number) => void,
    defaultHandleType?: string | null
}) {
    const activeVariants = React.useMemo(
        () => resolveActiveVariants(obj.variants ?? [], obj.objectProperties?.defaultVariants, obj.selectedVariants, defaultHandleType),
        [obj.variants, obj.objectProperties?.defaultVariants, obj.selectedVariants, defaultHandleType]
    );
    const { primaryModelUrl, additiveMeshes } = React.useMemo(
        () => resolveVariantMeshes(obj.modelUrl, activeVariants),
        [obj.modelUrl, activeVariants]
    );
    const replaceVariant = React.useMemo(
        () => getActiveReplaceVariant(activeVariants),
        [activeVariants]
    );
    const primaryVariantKey = React.useMemo(() => {
        return replaceVariant
            ? `${obj.id}:replace:${replaceVariant.id}:${hashString(primaryModelUrl)}`
            : `${obj.id}:primary:${hashString(primaryModelUrl)}`;
    }, [replaceVariant, obj.id, primaryModelUrl]);
    const { localUri, isLoading, error } = useDownload3dModel(primaryModelUrl, primaryVariantKey);
    const isParametric = React.useMemo(
        () =>
            resolveGeometryType(
                replaceVariant ? replaceVariant.variantProperties : obj.objectProperties,
                primaryModelUrl
            ) === 'parametric',
        [replaceVariant, primaryModelUrl, obj.objectProperties]
    );
    const [parametricDef, setParametricDef] = useState<ParametricModelDefinition | null>(null);
    const [isDesktop, setIsDesktop] = useState(false);

    const [isDragging, setIsDragging] = useState(false);
    const [optionsOpen, setOptionsOpen] = useState(false);
    const [countertopGroundingOffsetY, setCountertopGroundingOffsetY] = useState(0);
    const dragStartPoint = useRef<THREE.Vector3>(new THREE.Vector3());
    const initialPosition = useRef<[number, number, number]>([0, 0, 0]);
    const prevIsSelectedRef = useRef(isSelected);

    const dragIconTexture = useBundledUiTexture(BUNDLED_3D_UI_ASSETS.moveMarker);
    const deleteIconTexture = useBundledUiTexture(BUNDLED_3D_UI_ASSETS.deleteIcon);
    const editIconTexture = useBundledUiTexture(BUNDLED_3D_UI_ASSETS.editIcon);
    const duplicateIconTexture = useBundledUiTexture(BUNDLED_3D_UI_ASSETS.duplicateIcon);
    const eyeIconTexture = useBundledUiTexture(BUNDLED_3D_UI_ASSETS.eyeIcon);
    const menuIconTexture = useBundledUiTexture(BUNDLED_3D_UI_ASSETS.menuIcon);
    const menuPanelTexture = useBundledUiTexture(BUNDLED_3D_UI_ASSETS.menuPanel);
    const fontUri = useBundledThreeFontUri();
    const [gltfFailed, setGltfFailed] = useState(false);

    useEffect(() => {
        setGltfFailed(false);
    }, [localUri]);

    const parametricHostGroup = useMemo(() => new THREE.Group(), []);
    const gltfRef = useRef<THREE.Group | null>(null);
    const edgeLinesRef = useRef<THREE.LineSegments[]>([]);
    const csgCacheRef = useRef<Map<THREE.Mesh, MeshCsgCacheEntry>>(new Map());
    const gltfVersionRef = useRef(0);
    const meshOriginalMaterialsRef = useRef<WeakMap<THREE.Mesh, THREE.Material>>(new WeakMap());
    const originalMaterialsRef = useRef<Map<number, THREE.Material>>(new Map());
    const slotMapsRef = useRef<SlotIndexMaps | null>(null);
    const glbPartsRef = useRef<GlbPart[] | null>(null);
    const overrideVersionRef = useRef(0);
    const textureLoaderRef = useRef<THREE.TextureLoader | null>(null);
    const primarySlotsRef = useRef<MaterialSlotInfo[]>([]);
    const variantSlotsRef = useRef<Record<string, MaterialSlotInfo[]>>({});
    const lastReportedSlotsSigRef = useRef<string>('');
    const lastCountertopSigRef = useRef<string>('');
    const [groupReady, setGroupReady] = useState(false);
    const [slotMapsReady, setSlotMapsReady] = useState(false);
    const [texturesResolved, setTexturesResolved] = useState(false);

    useEffect(() => {
        if (!isParametric || !localUri) {
            setParametricDef(null);
            return;
        }
        let cancelled = false;
        setSlotMapsReady(false);
        setGroupReady(false);
        loadParametricModelFromUri(localUri)
            .then((def) => {
                if (!cancelled) setParametricDef(def);
            })
            .catch((err) => {
                console.warn('Failed to load parametric model:', err);
                if (!cancelled) setGltfFailed(true);
            });
        return () => {
            cancelled = true;
        };
    }, [isParametric, localUri]);

    const evaluatedParametric = React.useMemo(
        () => (isParametric && parametricDef ? evaluateParametricModel(parametricDef, obj.parametricValues) : null),
        [isParametric, parametricDef, obj.parametricValues]
    );

    const [gltfVersion, setGltfVersion] = useState(0);
    const onSlotsDiscoveredRef = useRef(onSlotsDiscovered);
    onSlotsDiscoveredRef.current = onSlotsDiscovered;
    const onCountertopSurfacesDiscoveredRef = useRef(onCountertopSurfacesDiscovered);
    onCountertopSurfacesDiscoveredRef.current = onCountertopSurfacesDiscovered;

    const reportMergedSlots = useCallback(() => {
      const mergedMap = new Map<number, MaterialSlotInfo>();
      for (const s of primarySlotsRef.current) {
        if (!mergedMap.has(s.slot)) mergedMap.set(s.slot, s);
      }
      for (const list of Object.values(variantSlotsRef.current)) {
        for (const s of list) {
          if (!mergedMap.has(s.slot)) mergedMap.set(s.slot, s);
        }
      }
      const merged = Array.from(mergedMap.values()).sort((a, b) => a.slot - b.slot);
      if (merged.length === 0) return;
      const sig = JSON.stringify(merged);
      if (sig === lastReportedSlotsSigRef.current) return;
      lastReportedSlotsSigRef.current = sig;
      onSlotsDiscoveredRef.current?.(obj.id, merged);
    }, [obj.id]);

    const handleVariantSlotsDiscovered = useCallback((variantId: string, slots: MaterialSlotInfo[]) => {
      const prev = variantSlotsRef.current[variantId];
      if (slots.length === 0) {
        if (prev && prev.length > 0) {
          delete variantSlotsRef.current[variantId];
          reportMergedSlots();
        }
        return;
      }
      if (JSON.stringify(prev ?? []) !== JSON.stringify(slots)) {
        variantSlotsRef.current[variantId] = slots;
        reportMergedSlots();
      }
    }, [reportMergedSlots]);

    const handleGltfReady = useCallback((group: THREE.Group | null) => {
      disposeMeshCsgCache(csgCacheRef.current, true);
      gltfRef.current = group;
      if (!group) {
        setGroupReady(false);
        setTexturesResolved(false);
        return;
      }

      group.traverse((child) => {
        if (child instanceof THREE.Mesh && child.material && !Array.isArray(child.material)) {
          const origMat = child.material.clone();
          meshOriginalMaterialsRef.current.set(child, origMat);
          child.material = createWhitePlaceholderMaterial(origMat);
        }
      });

      gltfVersionRef.current += 1;
      setTexturesResolved(false);
      setGroupReady(true);
      setGltfVersion(gltfVersionRef.current);
    }, []);

    useEffect(() => {
      const isCountertopBehaviour = obj.objectProperties?.movingBehaviour === 'countertop';
      if (!isCountertopBehaviour || isParametric || !groupReady || !gltfRef.current) {
        setCountertopGroundingOffsetY(0);
        return;
      }
      const root = gltfRef.current;
      root.updateMatrix();
      root.updateWorldMatrix(true, true);
      const invRootWorld = root.matrixWorld.clone().invert();
      const childToParent = new THREE.Matrix4();
      const totalBox = new THREE.Box3();
      const meshBox = new THREE.Box3();
      root.traverse((child) => {
        if (!(child instanceof THREE.Mesh) || !child.geometry) return;
        if (!child.geometry.boundingBox) child.geometry.computeBoundingBox();
        if (!child.geometry.boundingBox || child.geometry.boundingBox.isEmpty()) return;
        childToParent.multiplyMatrices(invRootWorld, child.matrixWorld);
        childToParent.premultiply(root.matrix);
        meshBox.copy(child.geometry.boundingBox).applyMatrix4(childToParent);
        totalBox.union(meshBox);
      });
      if (!totalBox.isEmpty() && Number.isFinite(totalBox.min.y)) {
        setCountertopGroundingOffsetY(-totalBox.min.y);
      } else {
        setCountertopGroundingOffsetY(0);
      }
    }, [
      obj.objectProperties?.movingBehaviour,
      isParametric,
      groupReady,
      gltfVersion,
      modelScale,
      obj.modelUnitScale,
      obj.modelUnit,
      replaceVariant,
    ]);

    useEffect(() => {
      if (!isParametric) {
        parametricHostGroup.clear();
        return;
      }
      if (!evaluatedParametric) {
        disposeMeshCsgCache(csgCacheRef.current, true);
        parametricHostGroup.clear();
        gltfRef.current = null;
        setGroupReady(false);
        setSlotMapsReady(false);
        setTexturesResolved(false);
        return;
      }

      const built = buildParametricSceneGroup(evaluatedParametric);
      const group = built.group;
      disposeMeshCsgCache(csgCacheRef.current, true);
      parametricHostGroup.clear();
      parametricHostGroup.add(group);
      gltfRef.current = group;
      meshOriginalMaterialsRef.current = new WeakMap();
      const preserved = new Map<number, THREE.Material>();

      group.traverse((child) => {
        if (child instanceof THREE.Mesh && child.material && !Array.isArray(child.material)) {
          const origMat = child.material.clone();
          meshOriginalMaterialsRef.current.set(child, origMat);
          child.material = createWhitePlaceholderMaterial(origMat);
          const slot = typeof child.userData?.materialSlot === 'number' ? child.userData.materialSlot : 0;
          if (!preserved.has(slot)) {
            preserved.set(slot, origMat.clone());
          }
        }
      });

      originalMaterialsRef.current = preserved;
      slotMapsRef.current = buildParametricSlotIndexMaps(evaluatedParametric.slots);
      gltfVersionRef.current += 1;
      setSlotMapsReady(true);
      setTexturesResolved(false);
      setGroupReady(true);
      setGltfVersion(gltfVersionRef.current);

      if (evaluatedParametric.slots.length > 0) {
        primarySlotsRef.current = evaluatedParametric.slots;
        reportMergedSlots();
      }

      return () => {
        disposeEdgeOutlines(edgeLinesRef.current);
        edgeLinesRef.current = [];
        disposeMeshCsgCache(csgCacheRef.current, true);
        parametricHostGroup.remove(group);
        built.disposeGeometries();
      };
    }, [isParametric, evaluatedParametric, obj.id, parametricHostGroup, reportMergedSlots]);

    useEffect(() => {
      const group = gltfRef.current;
      if (!group || !groupReady) return;

      const lines = createEdgeOutlines(group);
      edgeLinesRef.current = lines;

      return () => {
        disposeEdgeOutlines(edgeLinesRef.current);
        edgeLinesRef.current = [];
      };
    }, [groupReady, gltfVersion]);

    const isCountertopFixture = obj.objectProperties?.movingBehaviour === 'countertop';
    const worldCutters = useMemo(
      () => (isCountertopFixture ? [] : extractWorldFixtureCutters(allObjects, origin)),
      [isCountertopFixture, allObjects, origin]
    );

    useEffect(() => {
      const cache = csgCacheRef.current;
      return () => {
        disposeMeshCsgCache(cache, true);
      };
    }, []);

    useEffect(() => {
      if (isCountertopFixture || isDragging || isLoading || !groupReady) return;
      const group = gltfRef.current;
      if (!group || !group.parent) return;

      const stats = applyWorldCutoutsToObject(
        group,
        worldCutters,
        csgCacheRef.current,
        `${gltfVersionRef.current}`
      );

      if (stats.cutMeshes > 0 || stats.restoredMeshes > 0 || stats.fallbackMeshes > 0) {
        if (edgeLinesRef.current.length > 0) {
          disposeEdgeOutlines(edgeLinesRef.current);
        }
        const nextLines = createEdgeOutlines(group);
        edgeLinesRef.current = nextLines;
        updateEdgeOutlines(nextLines, Boolean(obj.hidden || forcedHidden), Boolean(isSelected));
      }
    }, [
      isCountertopFixture,
      isDragging,
      isLoading,
      groupReady,
      gltfVersion,
      texturesResolved,
      worldCutters,
      position,
      rotation,
      origin,
      isSelected,
      obj.hidden,
      forcedHidden,
    ]);

    useEffect(() => {
      if (prevIsSelectedRef.current && !isSelected) {
        setOptionsOpen(false);
      }
      prevIsSelectedRef.current = isSelected;
    }, [isSelected]);

    useEffect(() => {
      const group = gltfRef.current;
      if (!group) return;
      const hide = !!obj.hidden || !!forcedHidden;
      group.traverse((child) => {
        if (child instanceof THREE.Mesh) child.visible = !hide;
      });
      updateEdgeOutlines(edgeLinesRef.current, hide, !!isSelected);
    }, [obj.hidden, groupReady, gltfVersion, forcedHidden, isSelected]);

    useEffect(() => {
      if (isParametric || !localUri) return;
      let cancelled = false;
      setSlotMapsReady(false);
      (async () => {
        try {
          const bytes = await readGlbBytes(localUri);
          const parts = extractGlbParts(bytes);
          const maps = buildSlotIndexMaps(parts);
          if (cancelled) return;
          glbPartsRef.current = parts;
          slotMapsRef.current = maps;
        } catch (err) {
          console.warn('Failed to parse GLB material slots:', err);
          if (cancelled) return;
          glbPartsRef.current = null;
          slotMapsRef.current = null;
        } finally {
          if (!cancelled) setSlotMapsReady(true);
        }
      })();
      return () => {
        cancelled = true;
      };
    }, [isParametric, localUri]);

    useEffect(() => {
      const group = gltfRef.current;
      const maps = slotMapsRef.current;
      if (isParametric || !group || !maps || !slotMapsReady) return;

      const { slots, originalMaterials } = collectSlots(group, maps);
      const preservedMaterials = new Map<number, THREE.Material>(originalMaterials);
      group.traverse((child) => {
        if (child instanceof THREE.Mesh && child.material) {
          const slot = resolveMeshSlot(child, maps);
          const orig = meshOriginalMaterialsRef.current.get(child);
          if (slot !== null && orig && !preservedMaterials.has(slot)) {
            preservedMaterials.set(slot, orig.clone());
          } else if (slot !== null && orig) {
            preservedMaterials.set(slot, orig.clone());
          }
        }
      });
      originalMaterialsRef.current = preservedMaterials;
      if (slots.length > 0) {
        primarySlotsRef.current = slots;
        reportMergedSlots();
      }
    }, [isParametric, groupReady, gltfVersion, slotMapsReady, obj.id, reportMergedSlots]);

    const modelKey = `${obj.modelId}:${obj.version}`;
    const hasSlotTypesMap = Boolean(slotTypesByModel);
    const objectSlotTypes =
      slotTypesByModel && Object.prototype.hasOwnProperty.call(slotTypesByModel, modelKey)
        ? slotTypesByModel[modelKey]
        : undefined;

    const variantCountertopSurfacesRef = useRef<Record<string, LocalCountertopPartBounds[]>>({});
    const [variantSurfacesVersion, setVariantSurfacesVersion] = useState(0);

    const handleVariantCountertopSurfaces = useCallback((variantId: string, surfaces: LocalCountertopPartBounds[]) => {
      const prev = variantCountertopSurfacesRef.current[variantId];
      if (surfaces.length === 0) {
        if (prev && prev.length > 0) {
          delete variantCountertopSurfacesRef.current[variantId];
          setVariantSurfacesVersion((v) => v + 1);
        }
        return;
      }
      if (JSON.stringify(prev ?? []) !== JSON.stringify(surfaces)) {
        variantCountertopSurfacesRef.current[variantId] = surfaces;
        setVariantSurfacesVersion((v) => v + 1);
      }
    }, []);

    useEffect(() => {
      const activeIds = new Set(additiveMeshes.map((v) => v.id));
      let changed = false;
      for (const id of Object.keys(variantCountertopSurfacesRef.current)) {
        if (!activeIds.has(id)) {
          delete variantCountertopSurfacesRef.current[id];
          changed = true;
        }
      }
      if (changed) setVariantSurfacesVersion((v) => v + 1);
      let slotsChanged = false;
      for (const id of Object.keys(variantSlotsRef.current)) {
        if (!activeIds.has(id)) {
          delete variantSlotsRef.current[id];
          slotsChanged = true;
        }
      }
      if (slotsChanged) reportMergedSlots();
    }, [additiveMeshes, reportMergedSlots]);

    useEffect(() => {
      if (!onCountertopSurfacesDiscoveredRef.current) return;
      if (obj.objectProperties?.movingBehaviour === 'countertop') {
        if (lastCountertopSigRef.current !== '[]') {
          lastCountertopSigRef.current = '[]';
          onCountertopSurfacesDiscoveredRef.current(obj.id, []);
        }
        return;
      }

      if (obj.objectProperties?.countertopSurface) {
        const explicitBounds = countertopSurfaceSpecToLocalBounds(
          obj.objectProperties.countertopSurface,
          dimensions
        );
        const discovered = explicitBounds ? [explicitBounds] : [];
        const sig = JSON.stringify(discovered);
        if (sig !== lastCountertopSigRef.current) {
          lastCountertopSigRef.current = sig;
          onCountertopSurfacesDiscoveredRef.current(obj.id, discovered);
        }
        return;
      }

      const activeVariantSurfaces: LocalCountertopPartBounds[] = [];
      for (const variant of additiveMeshes) {
        const list = variantCountertopSurfacesRef.current[variant.id];
        if (list && list.length > 0) activeVariantSurfaces.push(...list);
      }

      if (isParametric) {
        if (!evaluatedParametric) return;
        const slotMap = new Map<number, string>();
        for (const s of evaluatedParametric.slots) slotMap.set(s.slot, s.displayName);
        const discovered: LocalCountertopPartBounds[] = [];
        for (const board of evaluatedParametric.boards) {
          const isCt = resolveParametricBoardIsCountertop(board, {
            moduleProperties: obj.objectProperties,
            instanceOverride: obj.countertopPartsOverride,
            slotTypes: objectSlotTypes,
            materialTypes,
            materialOverrides: obj.materialOverrides,
            globalMaterials: globalMaterialsRaw,
            materials,
            slotDisplayName: slotMap.get(board.materialSlot),
          });
          if (!isCt) continue;
          discovered.push({
            partKey: board.id,
            slot: board.materialSlot,
            label: board.name,
            localX: board.xM,
            localY: board.yM,
            localZ: board.zM,
            width: board.widthM,
            height: board.heightM,
            depth: board.depthM,
          });
        }
        discovered.push(...activeVariantSurfaces);
        const sig = JSON.stringify(discovered);
        if (sig !== lastCountertopSigRef.current) {
          lastCountertopSigRef.current = sig;
          onCountertopSurfacesDiscoveredRef.current(obj.id, discovered);
        }
        return;
      }

      const group = gltfRef.current;
      if (!group || !groupReady || !slotMapsReady) return;
      if (obj.modelId && hasSlotTypesMap && objectSlotTypes === undefined) return;

      const discovered = [
        ...measureGlbCountertopBoundsInParent(
          group,
          slotMapsRef.current,
          glbPartsRef.current,
          {
            moduleProperties: obj.objectProperties,
            instanceOverride: obj.countertopPartsOverride,
            slotTypes: objectSlotTypes,
            materialTypes,
            materialOverrides: obj.materialOverrides,
            globalMaterials: globalMaterialsRaw,
            materials,
          }
        ),
        ...activeVariantSurfaces,
      ];
      const sig = JSON.stringify(discovered);
      if (sig !== lastCountertopSigRef.current) {
        lastCountertopSigRef.current = sig;
        onCountertopSurfacesDiscoveredRef.current(obj.id, discovered);
      }
    }, [
      isParametric,
      evaluatedParametric,
      additiveMeshes,
      variantSurfacesVersion,
      groupReady,
      slotMapsReady,
      gltfVersion,
      modelScale,
      dimensions[0],
      dimensions[1],
      dimensions[2],
      obj.id,
      obj.modelId,
      obj.objectProperties,
      obj.countertopPartsOverride,
      obj.materialOverrides,
      objectSlotTypes,
      slotTypesByModel,
      materialTypes,
      globalMaterialsRaw,
      materials,
    ]);

    useEffect(() => {
      const group = gltfRef.current;
      const maps = slotMapsRef.current;
      if (!group || !localUri || !groupReady) return;

      if (!slotMapsReady || (obj.modelId && hasSlotTypesMap && objectSlotTypes === undefined)) {
        setTexturesResolved(false);
        return;
      }

      if (!maps) {
        group.traverse((child) => {
          if (child instanceof THREE.Mesh) {
            const orig = meshOriginalMaterialsRef.current.get(child);
            if (orig && child.material !== orig) {
              child.material = orig;
            }
          }
        });
        setTexturesResolved(true);
        return;
      }

      overrideVersionRef.current++;
      const currentVersion = overrideVersionRef.current;

      if (!textureLoaderRef.current) textureLoaderRef.current = new THREE.TextureLoader();

      const resolvedGlobalIds = globalMaterialsRaw ? resolveGlobalMaterials(globalMaterialsRaw) : {};
      let pendingCount = 0;
      let waitingForMaterialData = false;

      const resolveOne = () => {
        pendingCount--;
        if (pendingCount <= 0 && !waitingForMaterialData && currentVersion === overrideVersionRef.current) {
          setTexturesResolved(true);
        }
      };

      group.traverse((child) => {
        if (child instanceof THREE.Mesh && child.material) {
          const orig = meshOriginalMaterialsRef.current.get(child) ?? originalMaterialsRef.current.get(resolveMeshSlot(child, maps) ?? -1);
          const baseMat = (orig ?? child.material) as THREE.MeshStandardMaterial;
          const slotName = baseMat.name || sanitizeNodeName(child.name);
          const slot = resolveMeshSlot(child, maps);
          if (slot === null) {
            if (orig && child.material !== orig) {
              child.material = orig;
            }
            return;
          }

          const { targetMaterialId, override } = resolveSlotMaterial({
            slot,
            slotName,
            materialOverrides: obj.materialOverrides,
            instanceOverrides,
            globalMaterials,
            globalMaterialsRaw,
            resolvedGlobalIds,
            materialDataById,
            objectSlotTypes,
            materialTypes,
            typeToDesignSlot,
          });

          if (targetMaterialId && (!override || !override.fileURL)) {
            const hasFailed = Boolean(failedMaterialIds?.has(targetMaterialId));
            if (!hasFailed && !override) {
              waitingForMaterialData = true;
              child.material = createWhitePlaceholderMaterial(baseMat);
              return;
            }
            const slotOrig = originalMaterialsRef.current.get(slot) ?? orig;
            if (slotOrig && child.material !== slotOrig) {
              child.material = slotOrig;
            }
            return;
          }

          if (override && override.fileURL) {
            const placeholderMat = createWhitePlaceholderMaterial(baseMat) as THREE.MeshStandardMaterial;
            child.material = placeholderMat;
            pendingCount++;

            textureLoaderRef.current!.load(
              override.fileURL,
              (texture) => {
                if (currentVersion !== overrideVersionRef.current) return;

                const newMat = baseMat.clone();
                texture.wrapS = THREE.RepeatWrapping;
                texture.wrapT = THREE.RepeatWrapping;
                texture.colorSpace = THREE.SRGBColorSpace;

                if (isParametric) {
                  const [repeatU, repeatV] = computeMeterUvTextureRepeat(
                    override,
                    texture.image?.width,
                    texture.image?.height
                  );
                  texture.repeat.set(repeatU, repeatV);
                } else if (
                  override.scaleU > 0 &&
                  override.scaleV > 0 &&
                  texture.image?.width &&
                  texture.image?.height
                ) {
                  texture.repeat.set(
                    (override.scaleU * dimensions[0]) / texture.image.width,
                    (override.scaleV * dimensions[1]) / texture.image.height
                  );
                }

                if (newMat.color instanceof THREE.Color) {
                  newMat.color.set('#ffffff');
                }
                newMat.map = texture;
                newMat.needsUpdate = true;
                child.material = newMat;
                resolveOne();
              },
              undefined,
              () => {
                if (currentVersion !== overrideVersionRef.current) return;
                if (orig && child.material !== orig) {
                  child.material = orig;
                }
                resolveOne();
              }
            );
          } else {
            const slotOrig = originalMaterialsRef.current.get(slot) ?? orig;
            if (slotOrig && child.material !== slotOrig) {
              child.material = slotOrig;
            }
          }
        }
      });

      if (pendingCount === 0 && !waitingForMaterialData) {
        setTexturesResolved(true);
      } else {
        setTexturesResolved(false);
      }
    }, [isParametric, instanceOverrides, globalMaterials, globalMaterialsRaw, materialDataById, failedMaterialIds, obj.materialOverrides, obj.modelId, localUri, dimensions[0], dimensions[1], dimensions[2], slotMapsReady, groupReady, gltfVersion, objectSlotTypes, hasSlotTypesMap, materialTypes, typeToDesignSlot]);

    const isDraggingRef = useRef(false);
    const onDragStateChangeRef = useRef(onDragStateChange);
    onDragStateChangeRef.current = onDragStateChange;

    const [dragPreview, setDragPreview] = useState<{
        position: [number, number, number];
        rotation: number;
        countertopSnap?: CountertopSnapMatch | null;
    } | null>(null);
    const dragPreviewRef = useRef<{
        position: [number, number, number];
        rotation: number;
        countertopSnap?: CountertopSnapMatch | null;
    } | null>(null);

    const commitDragMove = useCallback(() => {
        if (!isDraggingRef.current) return;
        isDraggingRef.current = false;
        const finalMove = dragPreviewRef.current;
        dragPreviewRef.current = null;
        setDragPreview(null);
        setIsDragging(false);
        globalIsDragging = false;
        onDragStateChangeRef.current?.(false);
        if (finalMove && onObjectEdited) {
            onObjectEdited(obj.id, {
                name: obj.name,
                position: finalMove.position,
                rotation: finalMove.rotation,
            });
        }
    }, [obj.id, obj.name, onObjectEdited]);

    useEffect(() => {
        if (Platform.OS === 'web') {
            if (!/Mobi|Android/i.test(navigator.userAgent)) {
                setIsDesktop(true);
            }

            const handleGlobalMouseUp = () => {
                if (isDraggingRef.current) {
                    commitDragMove();
                }
            };
            window.addEventListener('pointerup', handleGlobalMouseUp);
            window.addEventListener('pointercancel', handleGlobalMouseUp);
            return () => {
                window.removeEventListener('pointerup', handleGlobalMouseUp);
                window.removeEventListener('pointercancel', handleGlobalMouseUp);
            };
        }
    }, [commitDragMove]);

    const longPressTimer = useRef<any>(null);
    const longPressTriggered = useRef(false);
    const pointerDownPosition = useRef<{ x: number, y: number } | null>(null);
    const pointerMovedRef = useRef(false);

    const handleInteraction = React.useCallback((e?: any) => {
        if (e) e.stopPropagation();
        console.log("Object interaction from remote3dModel");
        onObjectInteraction(obj);
    }, [obj, onObjectInteraction]);

    const handleContextMenu = React.useCallback((e: ThreeEvent<MouseEvent>) => {
        if (globalIsDragging) return;
        if (e.nativeEvent?.preventDefault) {
            e.nativeEvent.preventDefault();
        }
        if ((e as any).preventDefault) {
            (e as any).preventDefault();
        }
        e.stopPropagation();
        handleInteraction(e);
        setOptionsOpen(true);
    }, [handleInteraction]);

    const effectivePosition = dragPreview ? dragPreview.position : position;
    const effectiveRotation = dragPreview ? dragPreview.rotation : (rotation || 0);
    const effectiveObj = React.useMemo(
        () => (dragPreview ? { ...obj, position: dragPreview.position, rotation: dragPreview.rotation } : obj),
        [obj, dragPreview]
    );

    const boxPosition: [number, number, number] = [
        origin[0] + effectivePosition[0] + dimensions[0] / 2,
        origin[1] + effectivePosition[1] + dimensions[1] / 2,
        origin[2] + effectivePosition[2] + dimensions[2] / 2
    ];

    const modelPosition: [number, number, number] = [
        origin[0] + effectivePosition[0],
        origin[1] + effectivePosition[1],
        origin[2] + effectivePosition[2]
    ];

    const handlePointerDown = (e: any) => {
        e.stopPropagation();
        pointerMovedRef.current = false;
        pointerDownPosition.current = { x: e.clientX, y: e.clientY };
        if (isDesktop) return;
        longPressTriggered.current = false;
        longPressTimer.current = setTimeout(() => {
            e.stopPropagation();
            longPressTriggered.current = true;
            handleInteraction(e);
            longPressTimer.current = null;
            pointerDownPosition.current = null;
        }, 500);
    };

    const handlePointerUp = (e: any) => {
        e.stopPropagation();
        pointerDownPosition.current = null;
        if (isDesktop) return;
        if (longPressTimer.current) {
            clearTimeout(longPressTimer.current);
            longPressTimer.current = null;
        }
    };

    const handlePointerMove = (e: any) => {
        e.stopPropagation();
        if (!pointerDownPosition.current) return;
        const deltaX = Math.abs(e.clientX - pointerDownPosition.current.x);
        const deltaY = Math.abs(e.clientY - pointerDownPosition.current.y);
        const distance = Math.sqrt(deltaX * deltaX + deltaY * deltaY);
        if (distance > 5) {
            pointerMovedRef.current = true;
        }
        if (isDesktop) return;
        if (longPressTimer.current && distance > 10) {
            clearTimeout(longPressTimer.current);
            longPressTimer.current = null;
            pointerDownPosition.current = null;
        }
    };

    const handlePointerLeave = (e: any) => {
        if (longPressTimer.current) {
            clearTimeout(longPressTimer.current);
            longPressTimer.current = null;
            pointerDownPosition.current = null;
        }
    };

    const handleDragMove = (e: any) => {
        e.stopPropagation();
        if (!onObjectEdited) return;

        const delta = e.point.clone().sub(dragStartPoint.current);
        const mouseX = e.point.x - origin[0];
        const mouseZ = e.point.z - origin[2];

        const ctx: MoveContext = {
            objectId: obj.id,
            origin,
            initialPosition: [...initialPosition.current],
            objectRotation: effectiveRotation,
            objectDimensions: dimensions,
            objectProperties: obj.objectProperties,
            room3d,
            magnetEnabled,
            allObjects,
            slotTypesByModel,
            materialTypes,
            globalMaterials: globalMaterialsRaw,
            materials,
        };

        const result = computeDragMove(ctx, delta.x, delta.z, mouseX, mouseZ);

        if (result.resetDragPoint) {
            dragStartPoint.current.copy(e.point);
            initialPosition.current = [result.newX, result.newY, result.newZ];
        }

        const nextMove = {
            position: [result.newX, result.newY, result.newZ] as [number, number, number],
            rotation: result.newRot,
            countertopSnap: result.countertopSnap,
        };
        dragPreviewRef.current = nextMove;
        setDragPreview(nextMove);
    };

    const handleEditRowClick = (e: any) => {
        e.stopPropagation();
        setOptionsOpen(false);
        if (onEditObject) onEditObject(obj);
    };

    const handleDuplicateRowClick = (e: any) => {
        e.stopPropagation();
        setOptionsOpen(false);
        if (onObjectDuplicate) onObjectDuplicate(obj);
    };

    const handleHideRowClick = (e: any) => {
        e.stopPropagation();
        setOptionsOpen(false);
        if (onObjectEdited) onObjectEdited(obj.id, {
            name: obj.name,
            position: obj.position,
            hidden: !obj.hidden,
        });
    };

    const handleDeleteRowClick = (e: any) => {
        e.stopPropagation();
        setOptionsOpen(false);
        if (Platform.OS === 'web') {
            if (window.confirm('Are you sure you want to delete this object?')) {
                if (onObjectDeleted) onObjectDeleted(obj.id);
            }
        } else {
            Alert.alert('Delete Object', 'Are you sure you want to delete this object?', [
                { text: 'Cancel', style: 'cancel' },
                { text: 'Delete', style: 'destructive', onPress: () => {
                    if (onObjectDeleted) onObjectDeleted(obj.id);
                }},
            ]);
        }
    };

    const menuRows = [
        { y: -0.75, label: 'Edit', color: '#111827', icon: editIconTexture, onPress: handleEditRowClick },
        { y: -0.25, label: 'Duplicate', color: '#111827', icon: duplicateIconTexture, onPress: handleDuplicateRowClick },
        { y: 0.25, label: obj.hidden ? 'Show' : 'Hide', color: '#111827', icon: eyeIconTexture, onPress: handleHideRowClick },
        { y: 0.75, label: 'Delete', color: '#dc2626', icon: deleteIconTexture, onPress: handleDeleteRowClick },
    ];

    const handleCardPress = (e: any) => {
        e.stopPropagation();
        const local = e.object.worldToLocal(e.point.clone());
        const hit = menuRows.find((row) => Math.abs(local.y - row.y) <= 0.24);
        if (hit) hit.onPress(e);
    };

    const hideObject = !!obj.hidden || !!forcedHidden;

    const gltfHandlers = {
      onContextMenu: handleContextMenu,
      onClick: (e: any) => {
        if (globalIsDragging) return;
        e.stopPropagation();
        if (pointerMovedRef.current) {
          pointerMovedRef.current = false;
          return;
        }
        if (longPressTriggered.current) {
          longPressTriggered.current = false;
          return;
        }
        if (isSelected) {
          if (optionsOpen) {
            setOptionsOpen(false);
          }
        } else {
          onDeselect?.();
        }
      },
      onDoubleClick: (e: any) => {
        if (globalIsDragging) return;
        e.stopPropagation();
        if (isDesktop) handleInteraction(e);
      },
      onPointerDown: (e: any) => {
        if (globalIsDragging) return;
        handlePointerDown(e);
      },
      onPointerUp: (e: any) => {
        if (globalIsDragging) return;
        handlePointerUp(e);
      },
      onPointerMove: (e: any) => {
        if (globalIsDragging) return;
        handlePointerMove(e);
      },
      onPointerLeave: (e: any) => {
        if (globalIsDragging) return;
        handlePointerLeave(e);
      }
    };

    if (isLoading) {
        return (
            <group>
                <Box key={obj.id} position={boxPosition} args={dimensions} visible={!hideObject} {...gltfHandlers}>
                    <meshStandardMaterial attach="material" color="#ffffff" />
                </Box>
                {!hideObject && <LoadingSpinner3D position={boxPosition} />}
            </group>
        );
    }

    if (error || !localUri || gltfFailed) {
        return (
            <Box key={obj.id} position={boxPosition} args={dimensions} {...gltfHandlers}>
                <meshStandardMaterial attach="material" color="red" />
            </Box>
        );
    }

    const currentAngle = effectiveRotation;
    const movingBehaviour = obj.objectProperties?.movingBehaviour;
    const isFreeMode = movingBehaviour !== 'counter' && movingBehaviour !== 'cupboard';

    const planeOffsetX = (dimensions[0] / 2) * Math.cos(currentAngle) + (dimensions[2] / 2) * Math.sin(currentAngle);
    const planeOffsetZ = -(dimensions[0] / 2) * Math.sin(currentAngle) + (dimensions[2] / 2) * Math.cos(currentAngle);

     const meshRotation: [number, number, number] = isFreeMode
         ? [-Math.PI / 2, 0, 0]
         : [0, currentAngle, 0];
 
     const meshPosition: [number, number, number] = isFreeMode
         ? [
               origin[0] + initialPosition.current[0] + (movingBehaviour === 'countertop' ? planeOffsetX : dimensions[0] / 2),
               origin[1] + (movingBehaviour === 'countertop' ? initialPosition.current[1] : 0),
               origin[2] + initialPosition.current[2] + (movingBehaviour === 'countertop' ? planeOffsetZ : dimensions[2] / 2)
           ]
         : [
               origin[0] + initialPosition.current[0] + planeOffsetX,
               origin[1],
               origin[2] + initialPosition.current[2] + planeOffsetZ
           ];
 


     const uniformGlbScale =
       modelScale ??
       obj.modelUnitScale ??
       resolveModelUnitScale(
         replaceVariant && /(?:^|;)\s*(?:unit|model-unit|modelunit)\s*:/i.test(replaceVariant.variantProperties)
           ? replaceVariant.variantProperties
           : obj.objectProperties,
         obj.modelUnit
       );
     const isTextureLoading = !groupReady || !slotMapsReady || !texturesResolved;
     const glbAdditives = additiveMeshes.filter((v) => !isVariantParametric(v));
     const parametricAdditives = additiveMeshes.filter((v) => isVariantParametric(v));
 
     return (
         <group>
             <group position={modelPosition} rotation={[0, effectiveRotation, 0]}>
                 {isParametric ? (
                     <>
                         <group {...gltfHandlers}>
                             <primitive object={parametricHostGroup} dispose={null} />
                         </group>
                         {additiveMeshes.map((variant) => (
                             <AdditiveVariantMesh
                                 key={variant.id}
                                 variant={variant}
                                 modelScale={uniformGlbScale}
                                 gltfHandlers={gltfHandlers}
                                 hideObject={hideObject}
                                 isSelected={isSelected}
                                 dimensions={dimensions}
                                 parametricValues={obj.parametricValues}
                                 materialOverrides={obj.materialOverrides}
                                 instanceOverrides={instanceOverrides}
                                 globalMaterials={globalMaterials}
                                 globalMaterialsRaw={globalMaterialsRaw}
                                 materialDataById={materialDataById}
                                 objectSlotTypes={objectSlotTypes}
                                 hasSlotTypesMap={Boolean(obj.modelId && hasSlotTypesMap)}
                                 typeToDesignSlot={typeToDesignSlot}
                                 worldCutters={worldCutters}
                                 isCountertopFixture={isCountertopFixture}
                                 isDragging={isDragging}
                                 position={position}
                                 rotation={rotation}
                                 origin={origin}
                                 moduleProperties={obj.objectProperties}
                                 countertopPartsOverride={obj.countertopPartsOverride}
                                 materialTypes={materialTypes}
                                 materials={materials}
                                 onVariantCountertopSurfaces={handleVariantCountertopSurfaces}
                                 onVariantSlotsDiscovered={handleVariantSlotsDiscovered}
                             />
                         ))}
                     </>
                 ) : (
                 <>
                     <group position={[0, countertopGroundingOffsetY, 0]}>
                         <GltfErrorBoundary key={localUri} onError={() => setGltfFailed(true)}>
                             <Suspense fallback={null}>
                                 <Gltf
                                     key={localUri}
                                     ref={handleGltfReady}
                                     src={localUri}
                                     rotation={[0, -Math.PI / 2, 0]}
                                     scale={uniformGlbScale}
                                     {...gltfHandlers}
                                 />
                             </Suspense>
                         </GltfErrorBoundary>
                         {glbAdditives.map((variant) => (
                             <AdditiveVariantMesh
                                 key={variant.id}
                                 variant={variant}
                                 modelScale={uniformGlbScale}
                                 gltfHandlers={gltfHandlers}
                                 hideObject={hideObject}
                                 isSelected={isSelected}
                                 dimensions={dimensions}
                                 parametricValues={obj.parametricValues}
                                 materialOverrides={obj.materialOverrides}
                                 instanceOverrides={instanceOverrides}
                                 globalMaterials={globalMaterials}
                                 globalMaterialsRaw={globalMaterialsRaw}
                                 materialDataById={materialDataById}
                                 objectSlotTypes={objectSlotTypes}
                                 hasSlotTypesMap={Boolean(obj.modelId && hasSlotTypesMap)}
                                 typeToDesignSlot={typeToDesignSlot}
                                 worldCutters={worldCutters}
                                 isCountertopFixture={isCountertopFixture}
                                 isDragging={isDragging}
                                 position={position}
                                 rotation={rotation}
                                 origin={origin}
                                 moduleProperties={obj.objectProperties}
                                 countertopPartsOverride={obj.countertopPartsOverride}
                                 materialTypes={materialTypes}
                                 materials={materials}
                                 onVariantCountertopSurfaces={handleVariantCountertopSurfaces}
                                 onVariantSlotsDiscovered={handleVariantSlotsDiscovered}
                             />
                         ))}
                     </group>
                     {parametricAdditives.map((variant) => (
                         <AdditiveVariantMesh
                             key={variant.id}
                             variant={variant}
                             modelScale={uniformGlbScale}
                             gltfHandlers={gltfHandlers}
                             hideObject={hideObject}
                             isSelected={isSelected}
                             dimensions={dimensions}
                             parametricValues={obj.parametricValues}
                             materialOverrides={obj.materialOverrides}
                             instanceOverrides={instanceOverrides}
                             globalMaterials={globalMaterials}
                             globalMaterialsRaw={globalMaterialsRaw}
                             materialDataById={materialDataById}
                             objectSlotTypes={objectSlotTypes}
                             hasSlotTypesMap={Boolean(obj.modelId && hasSlotTypesMap)}
                             typeToDesignSlot={typeToDesignSlot}
                             worldCutters={worldCutters}
                             isCountertopFixture={isCountertopFixture}
                             isDragging={isDragging}
                             position={position}
                             rotation={rotation}
                             origin={origin}
                             moduleProperties={obj.objectProperties}
                             countertopPartsOverride={obj.countertopPartsOverride}
                             materialTypes={materialTypes}
                             materials={materials}
                             onVariantCountertopSurfaces={handleVariantCountertopSurfaces}
                             onVariantSlotsDiscovered={handleVariantSlotsDiscovered}
                         />
                     ))}
                 </>
                 )}

                 {isTextureLoading && !hideObject && (
                     <LoadingSpinner3D position={[dimensions[0] / 2, dimensions[1] / 2, dimensions[2] / 2]} />
                 )}

                 {(isSelected &&
                     <group>
                         <ScreenSizer
                             position={[dimensions[0] / 2, -0.2, dimensions[2] + 0.2]}
                             scale={0.75 * uiPixelScale}
                             onPointerDown={(e) => {
                                 e.stopPropagation();
                                 if (isDraggingRef.current) return;
                                 const initialSnap =
                                     movingBehaviour === 'countertop'
                                         ? resolveCountertopSnap({
                                               fixtureId: obj.id,
                                               targetPosition: [...position] as [number, number, number],
                                               rotation: rotation || 0,
                                               dimensions,
                                               objectProperties: obj.objectProperties,
                                               surfaces: collectSceneCountertopSurfaces({
                                                   objectId: obj.id,
                                                   allObjects,
                                                   slotTypesByModel,
                                                   materialTypes,
                                                   globalMaterials: globalMaterialsRaw,
                                                   materials,
                                               }),
                                           })
                                         : undefined;
                                 const startMove = {
                                     position: [...position] as [number, number, number],
                                     rotation: rotation || 0,
                                     countertopSnap: initialSnap,
                                 };
                                 isDraggingRef.current = true;
                                 dragPreviewRef.current = startMove;
                                 setDragPreview(startMove);
                                 setIsDragging(true);
                                 globalIsDragging = true;
                                 dragStartPoint.current.copy(e.point);
                                 initialPosition.current = [...position];
                                 if (onDragStateChange) onDragStateChange(true);
                             }}
                         >
                             {dragIconTexture && (
                                 <sprite scale={[1, 1, 1]} renderOrder={1005}>
                                     <spriteMaterial
                                         map={dragIconTexture}
                                         color="white"
                                         depthTest={false}
                                         transparent={true}
                                     />
                                 </sprite>
                             )}
                         </ScreenSizer>
                         {!optionsOpen && menuIconTexture && (
                            <ViewportClampedScreenSizer
                                localAnchor={[dimensions[0] / 2, dimensions[1] + 0.15, dimensions[2] / 2]}
                                baseSizePx={menuButtonSizePx}
                                basePxPerUnit={menuButtonPxPerUnit}
                                onClick={(e) => {
                                    e.stopPropagation();
                                    setOptionsOpen(true);
                                }}
                                onPointerDown={(e) => {
                                    e.stopPropagation();
                                }}
                                onContextMenu={(e: any) => {
                                    if (e.nativeEvent?.preventDefault) e.nativeEvent.preventDefault();
                                    if (e.preventDefault) e.preventDefault();
                                    e.stopPropagation();
                                    setOptionsOpen(true);
                                }}
                            >
                                <sprite scale={[1, 1, 1]} renderOrder={1005}>
                                    <spriteMaterial
                                        map={menuIconTexture}
                                        color="#111827"
                                        depthTest={false}
                                        depthWrite={false}
                                        fog={false}
                                        transparent={true}
                                    />
                                </sprite>
                            </ViewportClampedScreenSizer>
                        )}
                        {optionsOpen && (
                            <ViewportClampedScreenSizer
                                localAnchor={[dimensions[0] / 2, dimensions[1], dimensions[2] / 2]}
                                baseSizePx={menuBaseSizePx}
                                basePxPerUnit={menuBasePxPerUnit}
                                gapPx={menuGapPx}
                                preferAbove
                            >
                                <Billboard>
                                    {menuPanelTexture && (
                                        <sprite
                                            position={[0, 0, 0]}
                                            scale={[menuPanelWidthUnits, menuPanelHeightUnits, 1]}
                                            renderOrder={1010}
                                        >
                                            <spriteMaterial
                                                map={menuPanelTexture}
                                                depthTest={false}
                                                depthWrite={false}
                                                fog={false}
                                                transparent={true}
                                                opacity={1}
                                            />
                                        </sprite>
                                    )}
                                    <mesh
                                        position={[0, 0, 0.05]}
                                        renderOrder={1011}
                                        onClick={handleCardPress}
                                        onPointerDown={(e) => {
                                            e.stopPropagation();
                                        }}
                                        onPointerUp={(e) => {
                                            e.stopPropagation();
                                        }}
                                        onContextMenu={(e: any) => {
                                            if (e.nativeEvent?.preventDefault) e.nativeEvent.preventDefault();
                                            if (e.preventDefault) e.preventDefault();
                                            e.stopPropagation();
                                        }}
                                    >
                                        <planeGeometry args={[menuPanelWidthUnits, menuPanelHeightUnits]} />
                                        <meshBasicMaterial
                                            transparent
                                            opacity={menuPanelTexture ? 0 : 0.92}
                                            color="#ffffff"
                                            depthTest={false}
                                            depthWrite={false}
                                            fog={false}
                                            side={THREE.DoubleSide}
                                        />
                                    </mesh>
                                    {menuRows.map((row) => (
                                        <group key={row.label} position={[-0.55, row.y, 0]}>
                                            {row.icon && (
                                                <sprite
                                                    scale={[0.28, 0.28, 0.28]}
                                                    renderOrder={1012}
                                                >
                                                    <spriteMaterial
                                                        map={row.icon}
                                                        color={row.color}
                                                        depthTest={false}
                                                        depthWrite={false}
                                                        fog={false}
                                                        transparent={true}
                                                    />
                                                </sprite>
                                            )}
                                            {fontUri && (
                                                <Text
                                                    position={[0.32, 0, 0]}
                                                    font={fontUri}
                                                    fontSize={0.2}
                                                    color={row.color}
                                                    anchorX="left"
                                                    anchorY="middle"
                                                    renderOrder={1013}
                                                    material-depthTest={false}
                                                    material-depthWrite={false}
                                                    material-fog={false}
                                                    material-transparent={true}
                                                >
                                                    {row.label}
                                                </Text>
                                            )}
                                        </group>
                                    ))}
                                </Billboard>
                            </ViewportClampedScreenSizer>
                        )}
                        
                        {/* Measurements - show when object is selected */}
                         <ObjectMeasurements3D
                             object={effectiveObj}
                             allObjects={allObjects}
                             room3d={room3d}
                             origin={origin}
                             activeSide={activeMeasurementSide}
                             onSelectMeasurement={onSelectMeasurement}
                             isDragging={isDragging}
                         />
                     </group>
                 )}
            </group>

            {isDragging && movingBehaviour === 'countertop' && !hideObject && (
                <DragCutoutGuide3D
                    origin={origin}
                    position={effectivePosition}
                    rotation={effectiveRotation}
                    dimensions={dimensions}
                    objectProperties={obj.objectProperties}
                    snap={dragPreview?.countertopSnap}
                />
            )}

            {isDragging && onObjectEdited && (
                <mesh
                    rotation={meshRotation}
                    position={meshPosition}
                    visible={false}
                    renderOrder={2000}
                    onPointerMove={handleDragMove}
                    onPointerUp={(e) => {
                        e.stopPropagation();
                        commitDragMove();
                    }}
                >
                    <planeGeometry args={[1000, 1000]} />
                </mesh>
            )}
        </group>
    );
}

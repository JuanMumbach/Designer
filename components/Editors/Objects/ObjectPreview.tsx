import { Billboard, Box, Gltf, Line, ScreenSizer } from '@react-three/drei/native';
import { Canvas, useFrame } from '@react-three/fiber';
import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import * as THREE from 'three';
import PreviewEnvironment from '../PreviewScene';
import { CountertopCutoutSpec, CountertopMountType } from '../../../services/api';
import { sanitizeCutoutSpec } from '../../../services/countertopSurfaces';
import {
  createCutoutGuideVolumeGeometry,
  createCutoutOutlinePoints,
  resolvePreviewCutoutElevation,
} from '../../../services/cutoutGuideGeometry';
import { sanitizeNodeName } from '../../../services/glbParts';
import {
  ThumbnailCaptureApi,
  ThumbnailCaptureHost,
} from '../../../services/thumbnailCapture';
import {
  buildParametricSlotIndexMaps,
  buildSlotIndexMaps,
  collectSlots,
  resolveMeshSlot,
  SlotIndexMaps,
} from '../../../services/materialSlots';
import { extractGlbParts, readGlbBytes } from '../../../services/glbParts';
import { AppliedMaterial } from '@/components/DesignScreen/3dView/DesignObjects';
import { hashString, useDownload3dModel } from '@/components/DesignScreen/3dView/remote3dModel';
import {
  getActiveReplaceVariant,
  isVariantParametric,
  ObjectVariant,
  resolveActiveVariants,
  resolveVariantMeshes,
} from '../../../services/variants';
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

function PreviewAdditiveMesh({
  variant,
  slotTextures,
  dimensions,
  parametricValues,
}: {
  variant: ObjectVariant;
  slotTextures?: Record<number, AppliedMaterial>;
  dimensions?: [number, number, number];
  parametricValues?: Record<string, number>;
}) {
  const isParametric = isVariantParametric(variant);
  const { localUri, isLoading, error } = useDownload3dModel(
    variant.fileURL,
    `preview:${variant.id}:${hashString(variant.fileURL)}`
  );
  const [processedUri, setProcessedUri] = useState<string | null>(null);
  const [parametricDef, setParametricDef] = useState<ParametricModelDefinition | null>(null);
  const objectUrlRef = useRef<string | null>(null);
  const groupRef = useRef<THREE.Group | null>(null);
  const meshOriginalsRef = useRef<WeakMap<THREE.Mesh, THREE.Material>>(new WeakMap());
  const [groupVersion, setGroupVersion] = useState(0);
  const [maps, setMaps] = useState<SlotIndexMaps | null>(null);
  const [mapsReady, setMapsReady] = useState(false);
  const applyVersionRef = useRef(0);

  useEffect(() => {
    if (!localUri) {
      if (objectUrlRef.current) {
        URL.revokeObjectURL(objectUrlRef.current);
        objectUrlRef.current = null;
      }
      setProcessedUri(null);
      return;
    }

    let cancelled = false;
    const prepare = async () => {
      let result = localUri;
      if (Platform.OS === 'web' && localUri.startsWith('file://')) {
        const resp = await fetch(localUri);
        const blob = await resp.blob();
        result = URL.createObjectURL(blob);
      }
      if (!cancelled) {
        if (objectUrlRef.current && objectUrlRef.current !== result) {
          URL.revokeObjectURL(objectUrlRef.current);
        }
        objectUrlRef.current = result.startsWith('blob:') ? result : null;
        setProcessedUri(result);
      }
    };
    prepare();
    return () => {
      cancelled = true;
    };
  }, [localUri]);

  useEffect(() => {
    if (!isParametric || !processedUri) {
      setParametricDef(null);
      return;
    }
    let cancelled = false;
    setMapsReady(false);
    loadParametricModelFromUri(processedUri)
      .then((def) => {
        if (!cancelled) setParametricDef(def);
      })
      .catch((err) => {
        console.warn('Failed to load parametric additive preview:', err);
        if (!cancelled) setParametricDef(null);
      });
    return () => {
      cancelled = true;
    };
  }, [isParametric, processedUri]);

  const evaluatedParametric = useMemo(
    () => (isParametric && parametricDef ? evaluateParametricModel(parametricDef, parametricValues) : null),
    [isParametric, parametricDef, parametricValues]
  );

  const parametricBuilt = useMemo(
    () => (evaluatedParametric ? buildParametricSceneGroup(evaluatedParametric) : null),
    [evaluatedParametric]
  );

  useEffect(() => {
    if (!isParametric) return;
    if (!parametricBuilt || !evaluatedParametric) {
      groupRef.current = null;
      setMaps(null);
      setMapsReady(false);
      return;
    }
    const group = parametricBuilt.group;
    groupRef.current = group;
    meshOriginalsRef.current = new WeakMap();
    group.traverse((child) => {
      if (child instanceof THREE.Mesh && child.material && !Array.isArray(child.material)) {
        meshOriginalsRef.current.set(child, child.material.clone());
      }
    });
    setMaps(buildParametricSlotIndexMaps(evaluatedParametric.slots));
    setMapsReady(true);
    setGroupVersion((v) => v + 1);
    return () => {
      parametricBuilt.disposeGeometries();
    };
  }, [isParametric, parametricBuilt, evaluatedParametric]);

  useEffect(() => {
    if (isParametric || !processedUri) return;
    let cancelled = false;
    setMapsReady(false);
    (async () => {
      try {
        const bytes = await readGlbBytes(processedUri);
        const built = buildSlotIndexMaps(extractGlbParts(bytes));
        if (!cancelled) setMaps(built);
      } catch (err) {
        console.warn('Failed to parse additive preview GLB slots:', err);
        if (!cancelled) setMaps(null);
      } finally {
        if (!cancelled) setMapsReady(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isParametric, processedUri]);

  const handleGltfReady = useCallback((group: THREE.Group | null) => {
    groupRef.current = group;
    if (!group) return;
    group.traverse((child) => {
      if (child instanceof THREE.Mesh && child.material && !Array.isArray(child.material)) {
        if (!meshOriginalsRef.current.has(child)) {
          meshOriginalsRef.current.set(child, child.material.clone());
        }
      }
    });
    setGroupVersion((v) => v + 1);
  }, []);

  useEffect(() => {
    const group = groupRef.current;
    if (!group || !mapsReady) return;
    applyVersionRef.current++;
    const currentVersion = applyVersionRef.current;

    const restore = (mesh: THREE.Mesh) => {
      const orig = meshOriginalsRef.current.get(mesh);
      if (orig && mesh.material !== orig) mesh.material = orig;
    };

    if (!maps || !slotTextures) {
      group.traverse((child) => {
        if (child instanceof THREE.Mesh) restore(child);
      });
      return;
    }

    const loader = new THREE.TextureLoader();
    const dim = dimensions ?? [1, 1, 1];

    group.traverse((child) => {
      if (!(child instanceof THREE.Mesh) || !child.material) return;
      const orig = meshOriginalsRef.current.get(child);
      if (!orig) return;
      const slot = resolveMeshSlot(child, maps);
      if (slot === null) {
        restore(child);
        return;
      }
      const override = slotTextures[slot];
      if (!override || !override.fileURL) {
        restore(child);
        return;
      }
      loader.load(
        override.fileURL,
        (texture) => {
          if (currentVersion !== applyVersionRef.current) return;
          texture.wrapS = THREE.RepeatWrapping;
          texture.wrapT = THREE.RepeatWrapping;
          if (isParametric) {
            texture.colorSpace = THREE.SRGBColorSpace;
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
              (override.scaleU * dim[0]) / texture.image.width,
              (override.scaleV * dim[1]) / texture.image.height
            );
          }
          const newMat = orig.clone() as THREE.MeshStandardMaterial;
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
  }, [isParametric, groupVersion, maps, mapsReady, slotTextures, dimensions]);

  if (isLoading || error || !processedUri) return null;
  if (isParametric) {
    return parametricBuilt ? <primitive object={parametricBuilt.group} dispose={null} /> : null;
  }
  return (
    <Suspense fallback={null}>
      <Gltf src={processedUri} scale={0.01} ref={handleGltfReady} />
    </Suspense>
  );
}

const RED = new THREE.Color('#ff2a2a');
const uiPixelScale = 10;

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

function restoreMaterials(anim: {
  materials: THREE.MeshStandardMaterial[];
} | null, originals: Map<THREE.MeshStandardMaterial, THREE.Color>) {
  if (!anim) return;
  for (const mat of anim.materials) {
    const orig = originals.get(mat);
    if (orig) mat.color.copy(orig);
  }
}

function SlotFlash({
  groupRef,
  maps,
  highlightSlot,
  highlightPartIdentifier,
  resetRef,
}: {
  groupRef: React.RefObject<THREE.Group | null>;
  maps: SlotIndexMaps | null;
  highlightSlot: number | null;
  highlightPartIdentifier?: string | null;
  resetRef?: { current: (() => void) | null };
}) {
  const originalsRef = useRef<Map<THREE.MeshStandardMaterial, THREE.Color>>(new Map());
  const animRef = useRef<{
    start: number;
    materials: THREE.MeshStandardMaterial[];
  } | null>(null);

  useEffect(() => {
    if (!resetRef) return;
    resetRef.current = () => {
      restoreMaterials(animRef.current, originalsRef.current);
      animRef.current = null;
    };
    return () => {
      if (resetRef) resetRef.current = null;
    };
  }, [resetRef]);

  useEffect(() => {
    const hasSlot = highlightSlot !== null && highlightSlot !== undefined;
    const hasPart = Boolean(highlightPartIdentifier && highlightPartIdentifier.trim());
    if (!hasSlot && !hasPart) {
      restoreMaterials(animRef.current, originalsRef.current);
      animRef.current = null;
      return;
    }
    const group = groupRef.current;
    if (!group) return;

    const targetId = hasPart ? sanitizeNodeName(highlightPartIdentifier!.trim()) : '';
    const meshes: THREE.Mesh[] = [];
    group.traverse((child) => {
      if (child instanceof THREE.Mesh && child.material) {
        if (hasPart) {
          const meshName = sanitizeNodeName(child.name || '');
          const parentName = sanitizeNodeName(child.parent?.name || '');
          if (meshName === targetId || parentName === targetId || (targetId && meshName.startsWith(`${targetId}_`))) {
            meshes.push(child);
          }
        } else if (hasSlot && maps && resolveMeshSlot(child, maps) === highlightSlot) {
          meshes.push(child);
        }
      }
    });
    if (meshes.length === 0) return;

    const materials = meshes.map((m) => m.material) as THREE.MeshStandardMaterial[];
    for (const mat of materials) {
      if (!originalsRef.current.has(mat)) {
        originalsRef.current.set(mat, mat.color.clone());
      }
    }
    restoreMaterials(animRef.current, originalsRef.current);
    animRef.current = { start: performance.now(), materials };
  }, [highlightSlot, highlightPartIdentifier, groupRef, maps]);

  useFrame(() => {
    const anim = animRef.current;
    if (!anim) return;

    const pulseDuration = 0.7;
    const pulses = 3;
    const total = pulseDuration * pulses;
    const elapsed = (performance.now() - anim.start) / 1000;

    if (elapsed >= total) {
      restoreMaterials(anim, originalsRef.current);
      animRef.current = null;
      return;
    }

    const t = elapsed / total;
    const wave = Math.sin(t * Math.PI * pulses);
    for (const mat of anim.materials) {
      const orig = originalsRef.current.get(mat);
      if (orig) {
        mat.color.lerpColors(orig, RED, wave);
      }
    }
  });

  return null;
}

export interface CutoutPreviewConfig {
  mountType: CountertopMountType;
  cutout: CountertopCutoutSpec;
  targetDimensions?: [number, number, number];
}

function CutoutGuideVolume3D({
  config,
  modelBounds,
}: {
  config: CutoutPreviewConfig;
  modelBounds: { min: [number, number, number]; max: [number, number, number] } | null;
}) {
  const spec = useMemo(
    () => sanitizeCutoutSpec(config.cutout, config.targetDimensions),
    [config.cutout, config.targetDimensions]
  );

  const placement = useMemo(() => {
    if (!spec) return null;
    const rawSizeX = modelBounds ? Math.max(0.001, modelBounds.max[0] - modelBounds.min[0]) : 1;
    const rawSizeY = modelBounds ? Math.max(0.001, modelBounds.max[1] - modelBounds.min[1]) : 1;
    const rawSizeZ = modelBounds ? Math.max(0.001, modelBounds.max[2] - modelBounds.min[2]) : 1;

    const targetDims = config.targetDimensions;
    const scaleX =
      targetDims && targetDims[0] > 0 && modelBounds ? rawSizeX / targetDims[0] : 1;
    const scaleY =
      targetDims && targetDims[1] > 0 && modelBounds ? rawSizeY / targetDims[1] : 1;
    const scaleZ =
      targetDims && targetDims[2] > 0 && modelBounds ? rawSizeZ / targetDims[2] : 1;

    const scaledSpec: CountertopCutoutSpec = {
      ...spec,
      width: spec.width * scaleX,
      depth: (spec.shape === 'circle' ? spec.width : spec.depth) * scaleZ,
      cornerRadius:
        spec.cornerRadius !== undefined
          ? spec.cornerRadius * Math.min(scaleX, scaleZ)
          : undefined,
    };

    const centerX = modelBounds
      ? (modelBounds.min[0] + modelBounds.max[0]) / 2 + (spec.offsetX ?? 0) * scaleX
      : (spec.offsetX ?? 0);
    const centerZ = modelBounds
      ? (modelBounds.min[2] + modelBounds.max[2]) / 2 - (spec.offsetZ ?? 0) * scaleZ
      : -(spec.offsetZ ?? 0);

    const minY = modelBounds ? modelBounds.min[1] : 0;
    const maxY = modelBounds ? modelBounds.max[1] : 0.2;
    const guideThickness = Math.max(0.015, 0.035 * scaleY);
    const baseY = resolvePreviewCutoutElevation(config.mountType, minY, maxY, guideThickness);

    const volumeGeo = createCutoutGuideVolumeGeometry(scaledSpec, guideThickness);
    const outlinePoints = createCutoutOutlinePoints(
      scaledSpec.shape,
      scaledSpec.width,
      scaledSpec.depth,
      scaledSpec.cornerRadius ?? 0
    );

    const slabMargin = Math.max(scaledSpec.width, scaledSpec.depth) * 0.28 + 0.06;
    const slabW = scaledSpec.width + slabMargin * 2;
    const slabD = scaledSpec.depth + slabMargin * 2;

    return {
      centerX,
      centerZ,
      baseY,
      guideThickness,
      volumeGeo,
      outlinePoints,
      slabW,
      slabD,
    };
  }, [spec, modelBounds, config.targetDimensions, config.mountType]);

  useEffect(() => {
    return () => {
      placement?.volumeGeo.dispose();
    };
  }, [placement]);

  if (!placement) return null;

  return (
    <group position={[placement.centerX, placement.baseY, placement.centerZ]}>
      <mesh position={[0, placement.guideThickness / 2, 0]} renderOrder={940}>
        <boxGeometry args={[placement.slabW, placement.guideThickness, placement.slabD]} />
        <meshStandardMaterial
          color="#94a3b8"
          transparent
          opacity={0.18}
          depthWrite={false}
          side={THREE.DoubleSide}
        />
      </mesh>
      <mesh geometry={placement.volumeGeo} renderOrder={950}>
        <meshStandardMaterial
          color="#2563eb"
          emissive="#1d4ed8"
          emissiveIntensity={0.35}
          transparent
          opacity={0.42}
          depthWrite={false}
          side={THREE.DoubleSide}
        />
      </mesh>
      <Line
        points={placement.outlinePoints}
        position={[0, placement.guideThickness + 0.001, 0]}
        color="#1d4ed8"
        lineWidth={2.5}
        depthTest={false}
      />
      <Line
        points={placement.outlinePoints}
        position={[0, -0.001, 0]}
        color="#2563eb"
        lineWidth={1.5}
        depthTest={false}
      />
    </group>
  );
}

export default function ObjectPreview({
  uri: baseUri,
  highlightSlot,
  highlightPartIdentifier,
  captureApi,
  slotTextures,
  onReadyChange,
  dimensions,
  variants,
  defaultVariants,
  selectedVariants,
  parametricPreview,
  cutoutPreview,
}: {
  uri: string | null;
  highlightSlot?: number | null;
  highlightPartIdentifier?: string | null;
  captureApi?: ThumbnailCaptureApi;
  slotTextures?: Record<number, AppliedMaterial>;
  onReadyChange?: (ready: boolean) => void;
  dimensions?: [number, number, number];
  variants?: ObjectVariant[];
  defaultVariants?: Record<string, string | null>;
  selectedVariants?: Record<string, string | null>;
  parametricPreview?: {
    definition: ParametricModelDefinition;
    values?: Record<string, number>;
  } | null;
  cutoutPreview?: CutoutPreviewConfig | null;
}) {
  const activeVariants = useMemo(() => {
    if (!variants || variants.length === 0) return [];
    if (defaultVariants !== undefined || selectedVariants !== undefined) {
      return resolveActiveVariants(variants, defaultVariants, selectedVariants);
    }
    return variants;
  }, [variants, defaultVariants, selectedVariants]);
  const { primaryModelUrl, additiveMeshes } = useMemo(
    () => resolveVariantMeshes(baseUri ?? '', activeVariants),
    [baseUri, activeVariants]
  );
  const uri = baseUri || primaryModelUrl ? primaryModelUrl : null;
  const activeReplaceVariant = useMemo(
    () => getActiveReplaceVariant(activeVariants),
    [activeVariants]
  );
  const isParametricFromProp = !!parametricPreview && !activeReplaceVariant;
  const isParametricFromUri =
    !isParametricFromProp &&
    !!uri &&
    resolveGeometryType(activeReplaceVariant?.variantProperties, uri) === 'parametric';
  const isParametric = isParametricFromProp || isParametricFromUri;
  const [loadedParametricDef, setLoadedParametricDef] = useState<ParametricModelDefinition | null>(null);
  const [processedUri, setProcessedUri] = useState<string | null>(null);
  const objectUrlRef = useRef<string | null>(null);
  const gltfGroupRef = useRef<THREE.Group | null>(null);
  const captureGroupRef = useRef<THREE.Group | null>(null);
  const [gltfLoaded, setGltfLoaded] = useState(false);
  const [mapsReady, setMapsReady] = useState(false);
  const [maps, setMaps] = useState<SlotIndexMaps | null>(null);
  const [texturesReady, setTexturesReady] = useState(false);
  const [modelCenter, setModelCenter] = useState<[number, number, number]>([0, 0.25, 0]);
  const [modelBounds, setModelBounds] = useState<{
    min: [number, number, number];
    max: [number, number, number];
  } | null>(null);
  const [parametricSceneVersion, setParametricSceneVersion] = useState(0);

  const meshOriginalMaterialsRef = useRef<WeakMap<THREE.Mesh, THREE.Material>>(new WeakMap());
  const originalMaterialsRef = useRef<Map<number, THREE.Material>>(new Map());
  const overrideVersionRef = useRef(0);
  const textureLoaderRef = useRef<THREE.TextureLoader | null>(null);
  const modelDimensionsRef = useRef<[number, number, number]>([1, 1, 1]);
  const flashResetRef = useRef<(() => void) | null>(null);
  const onReadyChangeRef = useRef(onReadyChange);
  onReadyChangeRef.current = onReadyChange;

  useEffect(() => {
    if (!uri) {
      if (objectUrlRef.current) {
        URL.revokeObjectURL(objectUrlRef.current);
        objectUrlRef.current = null;
      }
      setProcessedUri(null);
      return;
    }

    let cancelled = false;

    const prepare = async () => {
      let result = uri;
      if (Platform.OS === 'web' && uri.startsWith('file://')) {
        const resp = await fetch(uri);
        const blob = await resp.blob();
        result = URL.createObjectURL(blob);
      }
      if (!cancelled) {
        if (objectUrlRef.current && objectUrlRef.current !== result) {
          URL.revokeObjectURL(objectUrlRef.current);
        }
        objectUrlRef.current = result.startsWith('blob:') ? result : null;
        setProcessedUri(result);
      }
    };

    prepare();

    return () => {
      cancelled = true;
    };
  }, [uri]);

  useEffect(() => {
    if (!isParametricFromUri || !processedUri) {
      setLoadedParametricDef(null);
      return;
    }
    let cancelled = false;
    loadParametricModelFromUri(processedUri)
      .then((def) => {
        if (!cancelled) setLoadedParametricDef(def);
      })
      .catch((err) => {
        console.warn('Failed to load parametric model preview:', err);
        if (!cancelled) setLoadedParametricDef(null);
      });
    return () => {
      cancelled = true;
    };
  }, [isParametricFromUri, processedUri]);

  const activeParametricDef = parametricPreview?.definition ?? loadedParametricDef;
  const evaluatedParametric = useMemo(
    () => (activeParametricDef ? evaluateParametricModel(activeParametricDef, parametricPreview?.values) : null),
    [activeParametricDef, parametricPreview?.values]
  );

  const parametricBuilt = useMemo(
    () => (evaluatedParametric ? buildParametricSceneGroup(evaluatedParametric) : null),
    [evaluatedParametric]
  );

  useEffect(() => {
    if (!isParametric) return;
    if (!parametricBuilt || !evaluatedParametric) {
      gltfGroupRef.current = null;
      setGltfLoaded(false);
      setMapsReady(false);
      setMaps(null);
      setTexturesReady(false);
      return;
    }

    const group = parametricBuilt.group;
    gltfGroupRef.current = group;
    meshOriginalMaterialsRef.current = new WeakMap();
    const preserved = new Map<number, THREE.Material>();

    group.traverse((child) => {
      if (child instanceof THREE.Mesh && child.material && !Array.isArray(child.material)) {
        const origMat = child.material.clone();
        meshOriginalMaterialsRef.current.set(child, origMat);
        const slot = typeof child.userData?.materialSlot === 'number' ? child.userData.materialSlot : 0;
        if (!preserved.has(slot)) {
          preserved.set(slot, origMat.clone());
        }
      }
    });

    originalMaterialsRef.current = preserved;
    modelDimensionsRef.current = evaluatedParametric.dimensionsMeters;
    setModelCenter([
      evaluatedParametric.dimensionsMeters[0] / 2,
      evaluatedParametric.dimensionsMeters[1] / 2,
      evaluatedParametric.dimensionsMeters[2] / 2,
    ]);
    setMaps(buildParametricSlotIndexMaps(evaluatedParametric.slots));
    setMapsReady(true);
    setGltfLoaded(true);
    setParametricSceneVersion((v) => v + 1);

    return () => {
      parametricBuilt.disposeGeometries();
    };
  }, [isParametric, parametricBuilt, evaluatedParametric]);

  useEffect(() => {
    if (isParametric) return;
    setGltfLoaded(false);
    setMapsReady(false);
    setTexturesReady(false);
    gltfGroupRef.current = null;
    setMaps(null);
    setModelBounds(null);
    originalMaterialsRef.current.clear();
  }, [uri, isParametric]);

  useEffect(() => {
    if (isParametric || !processedUri) return;
    let cancelled = false;
    (async () => {
      try {
        const bytes = await readGlbBytes(processedUri);
        const parts = extractGlbParts(bytes);
        const built = buildSlotIndexMaps(parts);
        if (!cancelled) setMaps(built);
      } catch (err) {
        console.warn('Failed to parse GLB material slots:', err);
        if (!cancelled) setMaps(null);
      } finally {
        if (!cancelled) setMapsReady(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [processedUri, isParametric]);

  const handleGltfReady = useCallback((group: THREE.Group | null) => {
    gltfGroupRef.current = group;
    if (!group) return;

    group.traverse((child) => {
      if (child instanceof THREE.Mesh && child.material && !Array.isArray(child.material)) {
        const origMat = child.material.clone();
        meshOriginalMaterialsRef.current.set(child, origMat);
        child.material = createWhitePlaceholderMaterial(origMat);
      }
    });

    group.updateWorldMatrix(true, true);
    const box = new THREE.Box3().setFromObject(group);
    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    box.getSize(size);
    box.getCenter(center);
    modelDimensionsRef.current = [size.x || 1, size.y || 1, size.z || 1];
    if (!box.isEmpty()) {
      setModelCenter([center.x, center.y, center.z]);
      setModelBounds({
        min: [box.min.x, box.min.y, box.min.z],
        max: [box.max.x, box.max.y, box.max.z],
      });
    } else {
      setModelBounds(null);
    }

    setGltfLoaded(true);
  }, []);

  useEffect(() => {
    if (isParametric) return;
    const group = gltfGroupRef.current;
    if (!group || !maps || !gltfLoaded || !mapsReady) return;

    const { originalMaterials } = collectSlots(group, maps);
    const preservedMaterials = new Map<number, THREE.Material>(originalMaterials);
    group.traverse((child) => {
      if (child instanceof THREE.Mesh && child.material) {
        const slot = resolveMeshSlot(child, maps);
        const orig = meshOriginalMaterialsRef.current.get(child);
        if (slot !== null && orig) {
          preservedMaterials.set(slot, orig.clone());
        }
      }
    });
    originalMaterialsRef.current = preservedMaterials;
  }, [isParametric, gltfLoaded, mapsReady, maps, processedUri]);

  useEffect(() => {
    const group = gltfGroupRef.current;
    if (!group || !gltfLoaded || !mapsReady) return;

    if (!maps) {
      group.traverse((child) => {
        if (child instanceof THREE.Mesh) {
          const orig = meshOriginalMaterialsRef.current.get(child);
          if (orig && child.material !== orig) {
            child.material = orig;
          }
        }
      });
      setTexturesReady(true);
      return;
    }

    overrideVersionRef.current++;
    const currentVersion = overrideVersionRef.current;

    if (!textureLoaderRef.current) {
      textureLoaderRef.current = new THREE.TextureLoader();
    }

    const overrides = new Map<number, AppliedMaterial>();
    if (slotTextures) {
      for (const slotKey of Object.keys(slotTextures)) {
        const slot = Number(slotKey);
        const override = slotTextures[slot];
        if (override && override.fileURL) overrides.set(slot, override);
      }
    }

    let pendingCount = 0;
    setTexturesReady(false);

    const resolveLoad = () => {
      pendingCount--;
      if (pendingCount <= 0 && currentVersion === overrideVersionRef.current) {
        setTexturesReady(true);
      }
    };

    group.traverse((child) => {
      if (!(child instanceof THREE.Mesh) || !child.material) return;
      const orig = meshOriginalMaterialsRef.current.get(child);
      const slot = resolveMeshSlot(child, maps);
      if (slot === null) {
        if (orig && child.material !== orig) {
          child.material = orig;
        }
        return;
      }

      const override = overrides.get(slot);
      const origMat = originalMaterialsRef.current.get(slot) ?? orig;
      const baseMat = (origMat ?? child.material) as THREE.MeshStandardMaterial;

      if (override) {
        child.material = createWhitePlaceholderMaterial(baseMat);
        pendingCount++;
        textureLoaderRef.current!.load(
          override.fileURL,
          (texture) => {
            if (currentVersion !== overrideVersionRef.current) return;
            const newMat = baseMat.clone();
            texture.wrapS = THREE.RepeatWrapping;
            texture.wrapT = THREE.RepeatWrapping;
            if (isParametric) {
              texture.colorSpace = THREE.SRGBColorSpace;
              const [repeatU, repeatV] = computeMeterUvTextureRepeat(
                override,
                texture.image?.width,
                texture.image?.height
              );
              texture.repeat.set(repeatU, repeatV);
            } else {
              const dim = dimensions ?? modelDimensionsRef.current;
              if (
                override.scaleU > 0 &&
                override.scaleV > 0 &&
                texture.image?.width &&
                texture.image?.height
              ) {
                texture.repeat.set(
                  (override.scaleU * dim[0]) / texture.image.width,
                  (override.scaleV * dim[1]) / texture.image.height
                );
              }
            }
            newMat.map = texture;
            newMat.needsUpdate = true;
            child.material = newMat;
            resolveLoad();
          },
          undefined,
          () => {
            if (currentVersion !== overrideVersionRef.current) return;
            if (origMat && child.material !== origMat) {
              child.material = origMat;
            }
            resolveLoad();
          }
        );
      } else {
        if (origMat && child.material !== origMat) {
          child.material = origMat;
        }
      }
    });

    if (pendingCount === 0) setTexturesReady(true);
  }, [isParametric, parametricSceneVersion, gltfLoaded, mapsReady, maps, processedUri, slotTextures, dimensions]);

  const captureReady = gltfLoaded && mapsReady && texturesReady;
  const canCapture = useCallback(() => captureReady, [captureReady]);

  useEffect(() => {
    onReadyChangeRef.current?.(captureReady);
  }, [captureReady]);

  const beforeCapture = useCallback((camera: THREE.Camera) => {
    flashResetRef.current?.();
    const group = captureGroupRef.current ?? gltfGroupRef.current;
    const persp = camera as THREE.PerspectiveCamera;
    if (!group || !persp) return;

    group.updateWorldMatrix(true, true);
    const box = new THREE.Box3().setFromObject(group);
    if (box.isEmpty()) return;

    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const fitSpan = Math.max(size.x, size.y, size.z, 0.001);
    const halfFov = THREE.MathUtils.degToRad(persp.fov * 0.5);
    const distance = fitSpan / (0.7 * 2 * Math.tan(halfFov)) * 1.05;

    const direction = new THREE.Vector3(1, 1, 1).normalize();
    persp.position.copy(center).add(direction.multiplyScalar(distance));
    persp.up.set(0, 1, 0);
    persp.near = Math.max(distance / 100, 0.001);
    persp.far = distance * 100;
    persp.lookAt(center);
    persp.updateProjectionMatrix();
  }, []);

  const highlightMaps = (maps && gltfLoaded) ? maps : null;
  const hasModelSource = isParametric ? !!parametricBuilt : !!processedUri;

  return (
    <View style={styles.container}>
      <Canvas
        camera={{ position: [1.4, 1.4, 1.4], fov: 40 }}
        style={{ background: '#e5e7eb' }}
        gl={{
          alpha: true,
          antialias: true,
          preserveDrawingBuffer: Platform.OS === 'web',
        }}
      >
        <PreviewEnvironment positiveZAxis={isParametric}>
          <group ref={captureGroupRef}>
            {isParametric ? (
              parametricBuilt && (
                <primitive object={parametricBuilt.group} dispose={null} />
              )
            ) : (
              processedUri && (
                <Suspense
                  fallback={
                    <group>
                      <Box args={[0.5, 0.5, 0.5]}>
                        <meshStandardMaterial color="#ffffff" />
                      </Box>
                      <LoadingSpinner3D position={[0, 0, 0]} />
                    </group>
                  }
                >
                  <Gltf
                    src={processedUri}
                    scale={0.01}
                    ref={handleGltfReady}
                  />
                </Suspense>
              )
            )}
            {hasModelSource && additiveMeshes.map((variant) => (
              <PreviewAdditiveMesh
                key={`${variant.id}:${variant.fileURL}`}
                variant={variant}
                slotTextures={slotTextures}
                dimensions={dimensions ?? modelDimensionsRef.current}
                parametricValues={parametricPreview?.values}
              />
            ))}
          </group>
          {hasModelSource && !captureReady && (
            <LoadingSpinner3D position={modelCenter} />
          )}
          <SlotFlash
            groupRef={gltfGroupRef}
            maps={highlightMaps}
            highlightSlot={highlightSlot ?? null}
            highlightPartIdentifier={highlightPartIdentifier ?? null}
            resetRef={flashResetRef}
          />
          {cutoutPreview && !isParametric && (
            <CutoutGuideVolume3D config={cutoutPreview} modelBounds={modelBounds} />
          )}
          {captureApi && (
            <ThumbnailCaptureHost
              captureApi={captureApi}
              modelRef={captureGroupRef}
              canCapture={canCapture}
              beforeCapture={beforeCapture}
            />
          )}
        </PreviewEnvironment>
      </Canvas>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    minHeight: 300,
    borderRadius: 12,
    overflow: 'hidden',
  },
});
import React, { Suspense, useEffect, useMemo } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { useGLTF } from '@react-three/drei/native';
import { Canvas, useThree } from '@react-three/fiber';
import { encode as encodePng } from 'fast-png';
import * as THREE from 'three';
import type { ModuleElevation } from '../../../services/measurements';
import { WallView } from '../../../services/measurements';
import { hashString, useDownload3dModel } from '../3dView/remote3dModel';
import {
  getActiveReplaceVariant,
  isVariantParametric,
  ObjectVariant,
  resolveActiveVariants,
  resolveVariantMeshes,
} from '../../../services/variants';
import { evaluateParametricModel, ParametricModelDefinition, resolveGeometryType } from '../../../services/parametricModel';
import { loadParametricModelFromUri } from '../../../services/parametricLoader';
import { buildParametricSceneGroup } from '../../../services/parametricGeometry';
import { createElevationModel, createParametricElevationModel } from './elevationModel';
import { createElevationCamera } from './elevationCamera';
import { extractWorldFixtureCutters, WorldFixtureCutter } from '../../../services/csgCutout';

export interface ElevationCaptureResult {
  width: number;
  height: number;
  dataUrl?: string;
  pixels?: Uint8Array;
}

export interface ElevationCaptureApi {
  captureElevation: (targetWidth: number, targetHeight: number) => Promise<ElevationCaptureResult | null>;
}

interface ModelBoundaryProps {
  children: React.ReactNode;
  onError: () => void;
}

class ModelBoundary extends React.Component<ModelBoundaryProps, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch() { this.props.onError(); }
  render() { return this.state.failed ? null : this.props.children; }
}

function LoadedModel({ uri, additiveUris, parametricAdditiveUris, module, wall, onReady, worldCutters }: {
  uri: string; additiveUris: string[]; parametricAdditiveUris: string[]; module: ModuleElevation; wall: WallView; onReady: () => void; worldCutters: WorldFixtureCutter[];
}) {
  const gltfs = useGLTF([uri, ...additiveUris]);
  const [parametricDefs, setParametricDefs] = React.useState<ParametricModelDefinition[]>([]);

  useEffect(() => {
    if (parametricAdditiveUris.length === 0) {
      setParametricDefs([]);
      return;
    }
    let active = true;
    Promise.all(
      parametricAdditiveUris.map((u) => loadParametricModelFromUri(u).catch(() => null))
    ).then((defs) => {
      if (active) setParametricDefs(defs.filter((d): d is ParametricModelDefinition => !!d));
    });
    return () => { active = false; };
  }, [parametricAdditiveUris]);

  const model = useMemo(() => {
    const builtExtras = parametricDefs.map((def) =>
      buildParametricSceneGroup(evaluateParametricModel(def, module.object.parametricValues))
    );
    const elevation = createElevationModel(
      gltfs[0].scene,
      module.object,
      wall,
      gltfs.slice(1).map((g) => g.scene),
      builtExtras.map((b) => b.group),
      worldCutters
    );
    return {
      scene: elevation.scene,
      dispose: () => {
        elevation.dispose();
        builtExtras.forEach((b) => b.disposeGeometries());
      },
    };
  }, [gltfs, module.object, wall, parametricDefs, worldCutters]);

  useEffect(() => {
    onReady();
    return model.dispose;
  }, [model, onReady]);
  return <primitive object={model.scene} dispose={null} />;
}

function LoadedParametricExtras({ additiveUris, onExtrasReady }: {
  additiveUris: string[];
  onExtrasReady: (scenes: THREE.Group[]) => void;
}) {
  const gltfs = useGLTF(additiveUris);
  useEffect(() => {
    onExtrasReady(gltfs.map((g) => g.scene));
  }, [gltfs, onExtrasReady]);
  return null;
}

function LoadedParametricModel({ uri, additiveUris, parametricAdditiveUris, module, wall, onReady, onError, worldCutters }: {
  uri: string;
  additiveUris: string[];
  parametricAdditiveUris: string[];
  module: ModuleElevation;
  wall: WallView;
  onReady: () => void;
  onError: () => void;
  worldCutters: WorldFixtureCutter[];
}) {
  const [definition, setDefinition] = React.useState<ParametricModelDefinition | null>(null);
  const [parametricDefs, setParametricDefs] = React.useState<ParametricModelDefinition[]>([]);
  const [extras, setExtras] = React.useState<THREE.Group[]>([]);

  useEffect(() => {
    let active = true;
    loadParametricModelFromUri(uri)
      .then((def) => {
        if (active) setDefinition(def);
      })
      .catch(() => {
        if (active) onError();
      });
    return () => {
      active = false;
    };
  }, [uri, onError]);

  useEffect(() => {
    if (parametricAdditiveUris.length === 0) {
      setParametricDefs([]);
      return;
    }
    let active = true;
    Promise.all(
      parametricAdditiveUris.map((u) => loadParametricModelFromUri(u).catch(() => null))
    ).then((defs) => {
      if (active) setParametricDefs(defs.filter((d): d is ParametricModelDefinition => !!d));
    });
    return () => { active = false; };
  }, [parametricAdditiveUris]);

  const built = useMemo(() => {
    if (!definition) return null;
    const evaluated = evaluateParametricModel(definition, module.object.parametricValues);
    const sceneGroup = buildParametricSceneGroup(evaluated);
    const builtExtras = parametricDefs.map((def) =>
      buildParametricSceneGroup(evaluateParametricModel(def, module.object.parametricValues))
    );
    const elevation = createParametricElevationModel(
      sceneGroup.group,
      module.object,
      wall,
      extras,
      builtExtras.map((b) => b.group),
      worldCutters
    );
    return {
      scene: elevation.scene,
      dispose: () => {
        elevation.dispose();
        sceneGroup.disposeGeometries();
        builtExtras.forEach((b) => b.disposeGeometries());
      },
    };
  }, [definition, parametricDefs, module.object, wall, extras, worldCutters]);

  useEffect(() => {
    if (!built) return;
    onReady();
    return built.dispose;
  }, [built, onReady]);

  return (
    <>
      {additiveUris.length > 0 && (
        <Suspense fallback={null}>
          <LoadedParametricExtras additiveUris={additiveUris} onExtrasReady={setExtras} />
        </Suspense>
      )}
      {built && <primitive object={built.scene} dispose={null} />}
    </>
  );
}

function AdditiveDownload({ variant, onResolved }: {
  variant: ObjectVariant; onResolved: (id: string, uri: string | null) => void;
}) {
  const { localUri, isLoading, error } = useDownload3dModel(variant.fileURL, `${variant.id}:${hashString(variant.fileURL)}`);
  useEffect(() => {
    if (isLoading) return;
    onResolved(variant.id, error ? null : localUri);
  }, [variant.id, localUri, isLoading, error, onResolved]);
  return null;
}

function ElevationModel({ module, wall, scale, originX, originY, drawingHeight, onStatus, defaultHandleType, worldCutters }: {
  module: ModuleElevation; wall: WallView; scale: number; originX: number; originY: number; drawingHeight: number;
  onStatus: (id: string, status: 'ready' | 'unavailable') => void;
  defaultHandleType?: string | null;
  worldCutters: WorldFixtureCutter[];
}) {
  const { object } = module;
  const activeVariants = useMemo(
    () => resolveActiveVariants(object.variants ?? [], object.objectProperties?.defaultVariants, object.selectedVariants, defaultHandleType),
    [object.variants, object.objectProperties?.defaultVariants, object.selectedVariants, defaultHandleType]
  );
  const { primaryModelUrl, additiveMeshes } = useMemo(
    () => resolveVariantMeshes(object.modelUrl, activeVariants),
    [object.modelUrl, activeVariants]
  );
  const replaceVariant = useMemo(
    () => getActiveReplaceVariant(activeVariants),
    [activeVariants]
  );
  const isParametric = useMemo(
    () =>
      resolveGeometryType(
        replaceVariant ? replaceVariant.variantProperties : object.objectProperties,
        primaryModelUrl
      ) === 'parametric',
    [replaceVariant, primaryModelUrl, object.objectProperties]
  );
  const { localUri, isLoading, error } = useDownload3dModel(primaryModelUrl, `${object.id}:${hashString(primaryModelUrl)}`);
  const [additiveUris, setAdditiveUris] = React.useState<Record<string, string | null>>({});
  const handleAdditiveResolved = React.useCallback((id: string, uri: string | null) => {
    setAdditiveUris(prev => (prev[id] === uri && id in prev ? prev : { ...prev, [id]: uri }));
  }, []);
  const additivesReady = additiveMeshes.every(v => v.id in additiveUris);
  const resolvedGlbAdditiveUris = useMemo(
    () =>
      additiveMeshes
        .filter((v) => !isVariantParametric(v))
        .map((v) => additiveUris[v.id])
        .filter((u): u is string => !!u),
    [additiveMeshes, additiveUris]
  );
  const resolvedParametricAdditiveUris = useMemo(
    () =>
      additiveMeshes
        .filter((v) => isVariantParametric(v))
        .map((v) => additiveUris[v.id])
        .filter((u): u is string => !!u),
    [additiveMeshes, additiveUris]
  );
  const variantKey = [primaryModelUrl, ...additiveMeshes.map(v => v.fileURL), JSON.stringify(object.parametricValues ?? {})].join('|');
  const statusKey = `${object.id}:${object.modelUrl}`;
  const onError = React.useCallback(() => onStatus(statusKey, 'unavailable'), [statusKey, onStatus]);
  const onReady = React.useCallback(() => onStatus(statusKey, 'ready'), [statusKey, onStatus]);
  useEffect(() => {
    if (error || (!isLoading && !localUri)) onError();
  }, [error, isLoading, localUri, onError]);
  const downloads = additiveMeshes.map(v => <AdditiveDownload key={v.id} variant={v} onResolved={handleAdditiveResolved} />);
  if (!localUri || isLoading || error || !additivesReady) return <>{downloads}</>;
  const centerX = object.position[0] + object.dimensions[0] / 2 * Math.cos(object.rotation) + object.dimensions[2] / 2 * Math.sin(object.rotation);
  const centerZ = object.position[2] - object.dimensions[0] / 2 * Math.sin(object.rotation) + object.dimensions[2] / 2 * Math.cos(object.rotation);
  const depth = wall === WallView.Front ? centerZ : wall === WallView.Left ? centerX : -centerX;
  return <>
    {downloads}
    <group position={[
      originX + (module.left + module.width / 2) * scale,
      drawingHeight - originY + (module.bottom + module.height / 2) * scale,
      depth * scale,
    ]} scale={scale}>
      <ModelBoundary key={variantKey} onError={onError}>
        {isParametric ? (
          <LoadedParametricModel
            uri={localUri}
            additiveUris={resolvedGlbAdditiveUris}
            parametricAdditiveUris={resolvedParametricAdditiveUris}
            module={module}
            wall={wall}
            onReady={onReady}
            onError={onError}
            worldCutters={worldCutters}
          />
        ) : (
          <Suspense fallback={null}>
            <LoadedModel
              uri={localUri}
              additiveUris={resolvedGlbAdditiveUris}
              parametricAdditiveUris={resolvedParametricAdditiveUris}
              module={module}
              wall={wall}
              onReady={onReady}
              worldCutters={worldCutters}
            />
          </Suspense>
        )}
      </ModelBoundary>
    </group>
  </>;
}

function ElevationCaptureController({
  captureRef,
}: {
  captureRef?: React.MutableRefObject<ElevationCaptureApi | null>;
}) {
  const { gl, scene, camera } = useThree();

  useEffect(() => {
    if (!captureRef) return;

    captureRef.current = {
      captureElevation: async (targetWidth: number, targetHeight: number) => {
        const outW = Math.max(64, Math.min(4096, Math.round(targetWidth)));
        const outH = Math.max(64, Math.min(4096, Math.round(targetHeight)));

        const prevSize = new THREE.Vector2();
        gl.getSize(prevSize);
        const prevPixelRatio = gl.getPixelRatio();

        try {
          gl.setPixelRatio(1);
          gl.setSize(outW, outH, false);
          gl.render(scene, camera);

          if (Platform.OS === 'web') {
            const canvas = gl.domElement as HTMLCanvasElement | undefined;
            if (canvas && typeof canvas.toDataURL === 'function') {
              const dataUrl = canvas.toDataURL('image/png');
              return { width: outW, height: outH, dataUrl };
            }
          }

          const glContext = gl.getContext();
          const drawW = glContext.drawingBufferWidth || outW;
          const drawH = glContext.drawingBufferHeight || outH;
          const rawPixels = new Uint8Array(drawW * drawH * 4);
          glContext.readPixels(0, 0, drawW, drawH, glContext.RGBA, glContext.UNSIGNED_BYTE, rawPixels);

          const flipped = new Uint8Array(drawW * drawH * 4);
          const rowSize = drawW * 4;
          for (let y = 0; y < drawH; y++) {
            const srcOffset = y * rowSize;
            const dstOffset = (drawH - 1 - y) * rowSize;
            flipped.set(rawPixels.subarray(srcOffset, srcOffset + rowSize), dstOffset);
          }

          return { width: drawW, height: drawH, pixels: flipped };
        } catch (err) {
          console.warn('Elevation capture failed:', err);
          return null;
        } finally {
          gl.setPixelRatio(prevPixelRatio);
          if (prevSize.x > 0 && prevSize.y > 0) {
            gl.setSize(prevSize.x, prevSize.y, false);
          }
          gl.render(scene, camera);
        }
      },
    };

    return () => {
      captureRef.current = null;
    };
  }, [captureRef, gl, scene, camera]);

  return null;
}

export function encodeRgbaToPngBytes(width: number, height: number, data: Uint8Array): Uint8Array {
  const encoded = encodePng({
    width,
    height,
    data,
    channels: 4,
    depth: 8,
  });
  return encoded instanceof Uint8Array ? encoded : new Uint8Array(encoded);
}

export default function MeasurementModels({ modules, wall, scale, originX, originY, width, height, onStatus, captureRef, defaultHandleType }: {
  modules: ModuleElevation[]; wall: WallView; scale: number; originX: number; originY: number; width: number; height: number;
  onStatus: (id: string, status: 'ready' | 'unavailable') => void;
  captureRef?: React.MutableRefObject<ElevationCaptureApi | null>;
  defaultHandleType?: string | null;
}) {
  const camera = useMemo(() => createElevationCamera(width, height), [width, height]);
  const worldCutters = useMemo(
    () => extractWorldFixtureCutters(modules.map(m => m.object)),
    [modules]
  );
  const onError = React.useCallback(() => {
    modules.forEach(module => onStatus(`${module.object.id}:${module.object.modelUrl}`, 'unavailable'));
  }, [modules, onStatus]);
  return <View pointerEvents="none" style={StyleSheet.absoluteFill}>
    <ModelBoundary onError={onError}>
    <Canvas orthographic frameloop="demand" dpr={1} camera={camera}
      gl={{ antialias: true, alpha: true, preserveDrawingBuffer: true }} style={styles.canvas}>
      <ElevationCaptureController captureRef={captureRef} />
      {modules.map(module => <ElevationModel key={`${module.object.id}:${module.object.modelUrl}`} module={module} wall={wall}
        scale={scale} originX={originX} originY={originY} drawingHeight={height} onStatus={onStatus} defaultHandleType={defaultHandleType} worldCutters={worldCutters} />)}
    </Canvas>
    </ModelBoundary>
  </View>;
}

const styles = StyleSheet.create({ canvas: { width: '100%', height: '100%' } });

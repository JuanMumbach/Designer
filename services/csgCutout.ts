import * as THREE from 'three';
import { Brush, Evaluator, SUBTRACTION } from 'three-bvh-csg';
import type { CountertopCutoutShape, CountertopCutoutSpec, CountertopMountType, ObjectProperties } from './api';
import { createDefaultCutoutSpec, sanitizeCutoutSpec } from './countertopSurfaces';
import { buildCutout2DShape } from './cutoutGuideGeometry';

export const COPLANAR_EPSILON = 0.0005;
export const DEFAULT_CUTOUT_HEIGHT_M = 0.12;

export interface FixtureCutoutSource {
  id: string;
  position: [number, number, number];
  rotation?: number;
  dimensions: [number, number, number];
  hidden?: boolean;
  objectProperties?: ObjectProperties | null;
}

export interface WorldFixtureCutter {
  fixtureId: string;
  spec: CountertopCutoutSpec;
  mountType: CountertopMountType;
  height: number;
  centerX: number;
  centerY: number;
  centerZ: number;
  bottomY: number;
  topY: number;
  rotation: number;
  worldBox: THREE.Box3;
  signature: string;
}

function roundSig(value: number): string {
  const rounded = Math.round(value * 10000) / 10000;
  return Object.is(rounded, -0) ? '0' : String(rounded);
}

export function buildFixtureWorldCutter(
  fixture: FixtureCutoutSource,
  origin: [number, number, number] = [0, 0, 0]
): WorldFixtureCutter | null {
  if (fixture.hidden) return null;
  if (fixture.objectProperties?.movingBehaviour !== 'countertop') return null;

  const spec =
    sanitizeCutoutSpec(fixture.objectProperties?.cutout, fixture.dimensions) ??
    createDefaultCutoutSpec(fixture.dimensions);

  const width = Math.max(0.01, spec.width);
  const depth = Math.max(0.01, spec.shape === 'circle' ? spec.width : spec.depth);
  const height =
    typeof spec.height === 'number' && Number.isFinite(spec.height) && spec.height > 0
      ? Math.max(0.005, spec.height)
      : DEFAULT_CUTOUT_HEIGHT_M;

  const mountType: CountertopMountType = fixture.objectProperties?.mountType ?? 'top-mount';
  const rotation = fixture.rotation || 0;
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);

  const localCenterX = fixture.dimensions[0] / 2 + (spec.offsetX ?? 0);
  const localCenterZ = fixture.dimensions[2] / 2 + (spec.offsetZ ?? 0);

  const centerX = origin[0] + fixture.position[0] + localCenterX * cos + localCenterZ * sin;
  const centerZ = origin[2] + fixture.position[2] - localCenterX * sin + localCenterZ * cos;

  const offsetY = spec.offsetY ?? 0;
  let bottomY: number;
  let topY: number;
  if (mountType === 'under-mount') {
    bottomY = origin[1] + fixture.position[1] + fixture.dimensions[1] - offsetY;
    topY = bottomY + height;
  } else {
    topY = origin[1] + fixture.position[1] - offsetY;
    bottomY = topY - height;
  }
  const centerY = (bottomY + topY) * 0.5;

  const halfW = width * 0.5 + COPLANAR_EPSILON;
  const halfD = depth * 0.5 + COPLANAR_EPSILON;
  const extX = spec.shape === 'circle' ? halfW : Math.abs(cos) * halfW + Math.abs(sin) * halfD;
  const extZ = spec.shape === 'circle' ? halfW : Math.abs(sin) * halfW + Math.abs(cos) * halfD;

  const worldBox = new THREE.Box3(
    new THREE.Vector3(centerX - extX, bottomY - COPLANAR_EPSILON, centerZ - extZ),
    new THREE.Vector3(centerX + extX, topY + COPLANAR_EPSILON, centerZ + extZ)
  );

  const signature = [
    fixture.id,
    spec.shape,
    roundSig(width),
    roundSig(depth),
    roundSig(height),
    roundSig(spec.cornerRadius ?? 0),
    mountType,
    roundSig(centerX),
    roundSig(centerY),
    roundSig(centerZ),
    roundSig(rotation),
  ].join('|');

  return {
    fixtureId: fixture.id,
    spec: {
      ...spec,
      width,
      depth,
      height,
    },
    mountType,
    height,
    centerX,
    centerY,
    centerZ,
    bottomY,
    topY,
    rotation,
    worldBox,
    signature,
  };
}

export function extractWorldFixtureCutters(
  objects: FixtureCutoutSource[],
  origin: [number, number, number] = [0, 0, 0]
): WorldFixtureCutter[] {
  const cutters: WorldFixtureCutter[] = [];
  for (const obj of objects) {
    const cutter = buildFixtureWorldCutter(obj, origin);
    if (cutter) cutters.push(cutter);
  }
  return cutters;
}

export function applyBoxProjectionUVs(geometry: THREE.BufferGeometry): void {
  const pos = geometry.getAttribute('position');
  if (!pos) return;
  if (!geometry.getAttribute('normal')) {
    geometry.computeVertexNormals();
  }
  const norm = geometry.getAttribute('normal');
  const uvs = new Float32Array(pos.count * 2);

  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const nx = norm ? Math.abs(norm.getX(i)) : 0;
    const ny = norm ? Math.abs(norm.getY(i)) : 1;
    const nz = norm ? Math.abs(norm.getZ(i)) : 0;

    if (ny >= nx && ny >= nz) {
      uvs[i * 2] = x;
      uvs[i * 2 + 1] = z;
    } else if (nx >= ny && nx >= nz) {
      uvs[i * 2] = z;
      uvs[i * 2 + 1] = y;
    } else {
      uvs[i * 2] = x;
      uvs[i * 2 + 1] = y;
    }
  }

  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
}

export function normalizeGeometryForCsg(source: THREE.BufferGeometry): THREE.BufferGeometry {
  const working = source.index ? source.toNonIndexed() : source.clone();

  const posAttr = working.getAttribute('position');
  if (!posAttr || posAttr.count < 3) {
    working.dispose();
    throw new Error('Geometry has insufficient vertices for CSG');
  }

  const posArray = new Float32Array(posAttr.count * 3);
  for (let i = 0; i < posAttr.count; i++) {
    const x = posAttr.getX(i);
    const y = posAttr.getY(i);
    const z = posAttr.getZ(i);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      working.dispose();
      throw new Error('Geometry contains non-finite vertex coordinates');
    }
    posArray[i * 3] = x;
    posArray[i * 3 + 1] = y;
    posArray[i * 3 + 2] = z;
  }

  const normalized = new THREE.BufferGeometry();
  normalized.setAttribute('position', new THREE.BufferAttribute(posArray, 3));

  const normAttr = working.getAttribute('normal');
  if (normAttr && normAttr.count === posAttr.count) {
    const normArray = new Float32Array(posAttr.count * 3);
    for (let i = 0; i < posAttr.count; i++) {
      const nx = normAttr.getX(i);
      const ny = normAttr.getY(i);
      const nz = normAttr.getZ(i);
      if (Number.isFinite(nx) && Number.isFinite(ny) && Number.isFinite(nz)) {
        normArray[i * 3] = nx;
        normArray[i * 3 + 1] = ny;
        normArray[i * 3 + 2] = nz;
      } else {
        normArray[i * 3] = 0;
        normArray[i * 3 + 1] = 1;
        normArray[i * 3 + 2] = 0;
      }
    }
    normalized.setAttribute('normal', new THREE.BufferAttribute(normArray, 3));
  } else {
    normalized.computeVertexNormals();
  }

  const uvAttr = working.getAttribute('uv');
  if (uvAttr && uvAttr.count === posAttr.count) {
    const uvArray = new Float32Array(posAttr.count * 2);
    for (let i = 0; i < posAttr.count; i++) {
      const u = uvAttr.getX(i);
      const v = uvAttr.getY(i);
      uvArray[i * 2] = Number.isFinite(u) ? u : 0;
      uvArray[i * 2 + 1] = Number.isFinite(v) ? v : 0;
    }
    normalized.setAttribute('uv', new THREE.BufferAttribute(uvArray, 2));
  } else {
    applyBoxProjectionUVs(normalized);
  }

  working.dispose();
  normalized.computeBoundingBox();
  normalized.computeBoundingSphere();
  return normalized;
}

export function createCutterGeometry(cutter: WorldFixtureCutter): THREE.BufferGeometry {
  const paddedHeight = cutter.height + COPLANAR_EPSILON * 2;
  const spec: CountertopCutoutSpec = {
    ...cutter.spec,
    width: cutter.spec.width + COPLANAR_EPSILON * 2,
    depth: (cutter.spec.shape === 'circle' ? cutter.spec.width : cutter.spec.depth) + COPLANAR_EPSILON * 2,
  };

  let raw: THREE.BufferGeometry;
  if (spec.shape === 'rect') {
    raw = new THREE.BoxGeometry(spec.width, paddedHeight, spec.depth);
  } else if (spec.shape === 'circle') {
    const radius = spec.width * 0.5;
    raw = new THREE.CylinderGeometry(radius, radius, paddedHeight, 32);
  } else {
    const shape2d = buildCutout2DShape(spec);
    const extrude = new THREE.ExtrudeGeometry(shape2d, {
      depth: paddedHeight,
      bevelEnabled: false,
      curveSegments: 24,
    });
    extrude.rotateX(-Math.PI / 2);
    extrude.translate(0, -paddedHeight * 0.5, 0);
    raw = extrude;
  }

  applyBoxProjectionUVs(raw);
  const normalized = normalizeGeometryForCsg(raw);
  raw.dispose();
  return normalized;
}

export function computeMeshWorldBox(
  mesh: THREE.Mesh,
  baseGeometry: THREE.BufferGeometry
): THREE.Box3 | null {
  if (!baseGeometry.boundingBox) {
    baseGeometry.computeBoundingBox();
  }
  if (!baseGeometry.boundingBox || baseGeometry.boundingBox.isEmpty()) {
    return null;
  }
  return baseGeometry.boundingBox.clone().applyMatrix4(mesh.matrixWorld);
}

export function filterIntersectingCutters(
  meshWorldBox: THREE.Box3,
  cutters: WorldFixtureCutter[]
): WorldFixtureCutter[] {
  if (cutters.length === 0 || meshWorldBox.isEmpty()) return [];
  const intersecting: WorldFixtureCutter[] = [];
  for (const cutter of cutters) {
    if (meshWorldBox.intersectsBox(cutter.worldBox)) {
      intersecting.push(cutter);
    }
  }
  return intersecting;
}

export function computeMeshCutoutSignature(
  meshWorldMatrix: THREE.Matrix4,
  baseGeometryKey: string,
  intersectingCutters: WorldFixtureCutter[]
): string {
  if (intersectingCutters.length === 0) {
    return `uncut|${baseGeometryKey}`;
  }
  const elements = meshWorldMatrix.elements.map((v) => roundSig(v)).join(',');
  const cutterSigs = intersectingCutters
    .map((c) => c.signature)
    .sort()
    .join(';');
  return `cut|${baseGeometryKey}|${elements}|${cutterSigs}`;
}

export interface MeshCsgCacheEntry {
  baseGeometry: THREE.BufferGeometry;
  baseGeometryKey: string;
  lastSignature: string;
  activeCsgGeometry: THREE.BufferGeometry | null;
}

export interface CutoutApplyStats {
  totalMeshes: number;
  intersectingMeshes: number;
  cutMeshes: number;
  skippedUnchanged: number;
  fallbackMeshes: number;
  restoredMeshes: number;
}

const sharedEvaluator = new Evaluator();
sharedEvaluator.useGroups = false;

export function subtractCuttersFromMeshGeometry(
  baseGeometry: THREE.BufferGeometry,
  meshWorldMatrix: THREE.Matrix4,
  targetMaterial: THREE.Material | THREE.Material[],
  cutters: WorldFixtureCutter[]
): THREE.BufferGeometry | null {
  if (cutters.length === 0) return null;

  const invMeshWorld = meshWorldMatrix.clone().invert();
  const resolvedMat = Array.isArray(targetMaterial) ? targetMaterial[0] : targetMaterial;

  let currentGeometry = normalizeGeometryForCsg(baseGeometry);
  let currentBrush = new Brush(currentGeometry, resolvedMat);
  currentBrush.updateMatrixWorld(true);

  const cutterWorldMatrix = new THREE.Matrix4();
  const cutterLocalMatrix = new THREE.Matrix4();
  const quat = new THREE.Quaternion();
  const pos = new THREE.Vector3();
  const scale = new THREE.Vector3(1, 1, 1);
  const yAxis = new THREE.Vector3(0, 1, 0);

  try {
    for (const cutter of cutters) {
      const cutterGeo = createCutterGeometry(cutter);
      try {
        pos.set(cutter.centerX, cutter.centerY, cutter.centerZ);
        quat.setFromAxisAngle(yAxis, cutter.rotation);
        cutterWorldMatrix.compose(pos, quat, scale);
        cutterLocalMatrix.multiplyMatrices(invMeshWorld, cutterWorldMatrix);

        const cutterBrush = new Brush(cutterGeo, resolvedMat);
        cutterBrush.applyMatrix4(cutterLocalMatrix);
        cutterBrush.updateMatrixWorld(true);

        const resultBrush = sharedEvaluator.evaluate(currentBrush, cutterBrush, SUBTRACTION);
        const nextGeo = resultBrush.geometry;
        if (!nextGeo || !nextGeo.getAttribute('position') || nextGeo.getAttribute('position').count === 0) {
          nextGeo?.dispose();
          continue;
        }
        nextGeo.computeBoundingBox();
        nextGeo.computeBoundingSphere();

        currentGeometry.dispose();
        currentGeometry = nextGeo;
        currentBrush = new Brush(currentGeometry, resolvedMat);
        currentBrush.updateMatrixWorld(true);
      } finally {
        cutterGeo.dispose();
      }
    }
    return currentGeometry;
  } catch (err) {
    currentGeometry.dispose();
    throw err;
  }
}

export function applyWorldCutoutsToObject(
  root: THREE.Object3D,
  cutters: WorldFixtureCutter[],
  cache: Map<THREE.Mesh, MeshCsgCacheEntry>,
  baseGeometryVersion = 'v0'
): CutoutApplyStats {
  const stats: CutoutApplyStats = {
    totalMeshes: 0,
    intersectingMeshes: 0,
    cutMeshes: 0,
    skippedUnchanged: 0,
    fallbackMeshes: 0,
    restoredMeshes: 0,
  };

  root.updateWorldMatrix(true, true);

  const meshes: THREE.Mesh[] = [];
  root.traverse((child) => {
    if (child instanceof THREE.Mesh && child.geometry) {
      meshes.push(child);
    }
  });

  for (const mesh of meshes) {
    stats.totalMeshes += 1;

    let entry = cache.get(mesh);
    if (!entry) {
      entry = {
        baseGeometry: mesh.geometry,
        baseGeometryKey: `${mesh.geometry.uuid}:${baseGeometryVersion}`,
        lastSignature: `uncut|${mesh.geometry.uuid}:${baseGeometryVersion}`,
        activeCsgGeometry: null,
      };
      cache.set(mesh, entry);
    } else if (mesh.geometry !== entry.baseGeometry && mesh.geometry !== entry.activeCsgGeometry) {
      if (entry.activeCsgGeometry) {
        entry.activeCsgGeometry.dispose();
        entry.activeCsgGeometry = null;
      }
      entry.baseGeometry = mesh.geometry;
      entry.baseGeometryKey = `${mesh.geometry.uuid}:${baseGeometryVersion}`;
      entry.lastSignature = `uncut|${entry.baseGeometryKey}`;
    }

    const meshWorldBox = computeMeshWorldBox(mesh, entry.baseGeometry);
    const intersecting = meshWorldBox ? filterIntersectingCutters(meshWorldBox, cutters) : [];
    const signature = computeMeshCutoutSignature(mesh.matrixWorld, entry.baseGeometryKey, intersecting);

    if (signature === entry.lastSignature) {
      stats.skippedUnchanged += 1;
      continue;
    }

    if (intersecting.length === 0) {
      if (entry.activeCsgGeometry) {
        mesh.geometry = entry.baseGeometry;
        entry.activeCsgGeometry.dispose();
        entry.activeCsgGeometry = null;
        stats.restoredMeshes += 1;
      }
      entry.lastSignature = signature;
      continue;
    }

    stats.intersectingMeshes += 1;
    try {
      const cutGeo = subtractCuttersFromMeshGeometry(
        entry.baseGeometry,
        mesh.matrixWorld,
        mesh.material,
        intersecting
      );
      if (cutGeo) {
        const previousCsg = entry.activeCsgGeometry;
        mesh.geometry = cutGeo;
        entry.activeCsgGeometry = cutGeo;
        if (previousCsg) {
          previousCsg.dispose();
        }
        entry.lastSignature = signature;
        stats.cutMeshes += 1;
      } else {
        if (entry.activeCsgGeometry) {
          mesh.geometry = entry.baseGeometry;
          entry.activeCsgGeometry.dispose();
          entry.activeCsgGeometry = null;
          stats.restoredMeshes += 1;
        }
        entry.lastSignature = signature;
      }
    } catch (err) {
      console.warn(`CSG cutout fallback for mesh "${mesh.name || mesh.uuid}":`, err);
      if (entry.activeCsgGeometry) {
        mesh.geometry = entry.baseGeometry;
        entry.activeCsgGeometry.dispose();
        entry.activeCsgGeometry = null;
      } else {
        mesh.geometry = entry.baseGeometry;
      }
      entry.lastSignature = signature;
      stats.fallbackMeshes += 1;
    }
  }

  return stats;
}

export function disposeMeshCsgCache(cache: Map<THREE.Mesh, MeshCsgCacheEntry>, restoreBase = false): void {
  for (const [mesh, entry] of cache.entries()) {
    if (entry.activeCsgGeometry) {
      if (restoreBase && mesh.geometry === entry.activeCsgGeometry) {
        mesh.geometry = entry.baseGeometry;
      }
      entry.activeCsgGeometry.dispose();
      entry.activeCsgGeometry = null;
    }
  }
  cache.clear();
}

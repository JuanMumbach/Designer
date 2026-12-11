import * as THREE from 'three';
import type { DesignObject } from '../3dView/DesignObjects';
import { WallView } from '../../../services/measurements';
import {
  applyWorldCutoutsToObject,
  disposeMeshCsgCache,
  MeshCsgCacheEntry,
  WorldFixtureCutter,
} from '../../../services/csgCutout';

export function getElevationRotation(rotation: number, wall: WallView): number {
  return rotation + (wall === WallView.Left ? -Math.PI / 2 : wall === WallView.Right ? Math.PI / 2 : 0);
}

export function createElevationModel(
  source: THREE.Group,
  object: DesignObject,
  wall: WallView,
  extras: THREE.Group[] = [],
  parametricExtras: THREE.Group[] = [],
  worldCutters: WorldFixtureCutter[] = []
) {
  const primary = source.clone(true);
  const model = new THREE.Group();
  model.add(primary);
  model.rotation.y -= Math.PI / 2;
  model.updateMatrixWorld(true);
  const bounds = new THREE.Box3().setFromObject(model);
  const size = bounds.getSize(new THREE.Vector3());
  const center = bounds.getCenter(new THREE.Vector3());
  extras.forEach(extra => model.add(extra.clone(true)));
  const geometries: THREE.EdgesGeometry[] = [];
  const csgCache = new Map<THREE.Mesh, MeshCsgCacheEntry>();
  const faceMaterial = new THREE.MeshBasicMaterial({
    color: '#ffffff', side: THREE.DoubleSide, toneMapped: false, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
  });
  const edgeMaterial = new THREE.LineBasicMaterial({ color: '#000000', depthTest: true });
  const styleGroupMeshes = (target: THREE.Object3D) => {
    const meshes: THREE.Mesh[] = [];
    target.traverse(child => {
      if (child instanceof THREE.Mesh) meshes.push(child);
    });
    meshes.forEach(mesh => {
      mesh.material = faceMaterial;
      const edges = new THREE.EdgesGeometry(mesh.geometry, 25);
      geometries.push(edges);
      const lines = new THREE.LineSegments(edges, edgeMaterial);
      lines.renderOrder = 1;
      lines.raycast = () => {};
      mesh.add(lines);
    });
  };
  const centered = new THREE.Group();
  centered.add(model);
  model.position.sub(center);
  const fitted = new THREE.Group();
  fitted.scale.set(object.dimensions[0] / (size.x || 1), object.dimensions[1] / (size.y || 1), object.dimensions[2] / (size.z || 1));
  fitted.add(centered);
  const elevationContent = new THREE.Group();
  elevationContent.add(fitted);
  for (const paramExtra of parametricExtras) {
    const extraClone = paramExtra.clone(true);
    extraClone.position.set(
      -object.dimensions[0] / 2,
      -object.dimensions[1] / 2,
      -object.dimensions[2] / 2
    );
    elevationContent.add(extraClone);
  }
  if (worldCutters.length > 0 && object.objectProperties?.movingBehaviour !== 'countertop') {
    const worldWrapper = new THREE.Group();
    worldWrapper.position.set(object.position[0], object.position[1], object.position[2]);
    worldWrapper.rotation.set(0, object.rotation || 0, 0);
    elevationContent.position.set(object.dimensions[0] / 2, object.dimensions[1] / 2, object.dimensions[2] / 2);
    worldWrapper.add(elevationContent);
    applyWorldCutoutsToObject(worldWrapper, worldCutters, csgCache);
    worldWrapper.remove(elevationContent);
    elevationContent.position.set(0, 0, 0);
  }
  styleGroupMeshes(elevationContent);
  const elevation = new THREE.Group();
  elevation.rotation.y = getElevationRotation(object.rotation, wall);
  elevation.add(elevationContent);
  return {
    scene: elevation,
    dispose: () => {
      geometries.forEach(geometry => geometry.dispose());
      if (csgCache.size > 0) {
        disposeMeshCsgCache(csgCache);
      }
      faceMaterial.dispose();
      edgeMaterial.dispose();
    },
  };
}

export function createParametricElevationModel(
  source: THREE.Group,
  object: DesignObject,
  wall: WallView,
  extras: THREE.Group[] = [],
  parametricExtras: THREE.Group[] = [],
  worldCutters: WorldFixtureCutter[] = []
) {
  const model = new THREE.Group();
  const primary = source.clone(true);
  primary.position.set(
    -object.dimensions[0] / 2,
    -object.dimensions[1] / 2,
    -object.dimensions[2] / 2
  );
  model.add(primary);

  for (const extra of extras) {
    const extraClone = extra.clone(true);
    extraClone.rotation.y -= Math.PI / 2;
    extraClone.position.set(
      -object.dimensions[0] / 2,
      -object.dimensions[1] / 2,
      -object.dimensions[2] / 2
    );
    model.add(extraClone);
  }

  for (const paramExtra of parametricExtras) {
    const extraClone = paramExtra.clone(true);
    extraClone.position.set(
      -object.dimensions[0] / 2,
      -object.dimensions[1] / 2,
      -object.dimensions[2] / 2
    );
    model.add(extraClone);
  }

  const csgCache = new Map<THREE.Mesh, MeshCsgCacheEntry>();
  if (worldCutters.length > 0 && object.objectProperties?.movingBehaviour !== 'countertop') {
    const worldWrapper = new THREE.Group();
    worldWrapper.position.set(object.position[0], object.position[1], object.position[2]);
    worldWrapper.rotation.set(0, object.rotation || 0, 0);
    model.position.set(object.dimensions[0] / 2, object.dimensions[1] / 2, object.dimensions[2] / 2);
    worldWrapper.add(model);
    applyWorldCutoutsToObject(worldWrapper, worldCutters, csgCache);
    worldWrapper.remove(model);
    model.position.set(0, 0, 0);
  }

  const geometries: THREE.EdgesGeometry[] = [];
  const faceMaterial = new THREE.MeshBasicMaterial({
    color: '#ffffff',
    side: THREE.DoubleSide,
    toneMapped: false,
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1,
  });
  const edgeMaterial = new THREE.LineBasicMaterial({ color: '#000000', depthTest: true });
  const meshes: THREE.Mesh[] = [];
  model.traverse((child) => {
    if (child instanceof THREE.Mesh) meshes.push(child);
  });
  meshes.forEach((mesh) => {
    mesh.material = faceMaterial;
    const edges = new THREE.EdgesGeometry(mesh.geometry, 25);
    geometries.push(edges);
    const lines = new THREE.LineSegments(edges, edgeMaterial);
    lines.renderOrder = 1;
    lines.raycast = () => {};
    mesh.add(lines);
  });

  const elevation = new THREE.Group();
  elevation.rotation.y = getElevationRotation(object.rotation, wall);
  elevation.add(model);

  return {
    scene: elevation,
    dispose: () => {
      geometries.forEach((geometry) => geometry.dispose());
      if (csgCache.size > 0) {
        disposeMeshCsgCache(csgCache);
      }
      faceMaterial.dispose();
      edgeMaterial.dispose();
    },
  };
}

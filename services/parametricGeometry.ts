import * as THREE from 'three';
import { sanitizeNodeName } from './glbParts';
import type { EvaluatedParametricModel, GrainOrientation } from './parametricModel';

export function resolveEffectiveGrain(
  widthM: number,
  heightM: number,
  depthM: number,
  grain: GrainOrientation = 'auto'
): Exclude<GrainOrientation, 'auto'> {
  if (grain !== 'auto') return grain;
  if (heightM > widthM && heightM >= depthM) return 'vertical';
  if (depthM > widthM && depthM > heightM) return 'depth';
  return 'horizontal';
}

export function createParametricBoardGeometry(
  widthM: number,
  heightM: number,
  depthM: number,
  grain: GrainOrientation = 'auto'
): THREE.BoxGeometry {
  const geometry = new THREE.BoxGeometry(widthM, heightM, depthM);
  const uvAttr = geometry.getAttribute('uv');
  if (!uvAttr) return geometry;

  const effectiveGrain = resolveEffectiveGrain(widthM, heightM, depthM, grain);

  const faceConfigs: [number, number, boolean][] = [
    [depthM, heightM, effectiveGrain === 'vertical'],
    [depthM, heightM, effectiveGrain === 'vertical'],
    [widthM, depthM, effectiveGrain === 'depth'],
    [widthM, depthM, effectiveGrain === 'depth'],
    [widthM, heightM, effectiveGrain === 'vertical'],
    [widthM, heightM, effectiveGrain === 'vertical'],
  ];

  for (let face = 0; face < 6; face++) {
    const [uSpan, vSpan, swapAxes] = faceConfigs[face];
    const startVertex = face * 4;
    for (let offset = 0; offset < 4; offset++) {
      const idx = startVertex + offset;
      if (idx >= uvAttr.count) break;
      const u0 = uvAttr.getX(idx);
      const v0 = uvAttr.getY(idx);
      if (swapAxes) {
        uvAttr.setXY(idx, v0 * vSpan, u0 * uSpan);
      } else {
        uvAttr.setXY(idx, u0 * uSpan, v0 * vSpan);
      }
    }
  }

  uvAttr.needsUpdate = true;
  geometry.computeBoundingBox();
  return geometry;
}

export function computeMeterUvTextureRepeat(
  override: { scaleU: number; scaleV: number },
  imageWidth?: number,
  imageHeight?: number
): [number, number] {
  const imgW = imageWidth && imageWidth > 0 ? imageWidth : 1024;
  const imgH = imageHeight && imageHeight > 0 ? imageHeight : 1024;
  const scaleU = override.scaleU > 0 ? override.scaleU : imgW;
  const scaleV = override.scaleV > 0 ? override.scaleV : imgH;
  return [
    Math.max(0.001, scaleU / imgW),
    Math.max(0.001, scaleV / imgH),
  ];
}

export function buildParametricSceneGroup(evaluated: EvaluatedParametricModel): {
  group: THREE.Group;
  disposeGeometries: () => void;
} {
  const group = new THREE.Group();
  const slotNameMap = new Map<number, string>();
  for (const s of evaluated.slots) {
    slotNameMap.set(s.slot, s.displayName);
  }

  const slotMaterialTemplates = new Map<number, THREE.MeshStandardMaterial>();
  const getBaseMaterial = (slot: number): THREE.MeshStandardMaterial => {
    let template = slotMaterialTemplates.get(slot);
    if (!template) {
      template = new THREE.MeshStandardMaterial({
        color: '#e5e7eb',
        roughness: 0.75,
        metalness: 0.05,
        name: slotNameMap.get(slot) || `Slot ${slot}`,
      });
      slotMaterialTemplates.set(slot, template);
    }
    return template;
  };

  const geometries: THREE.BufferGeometry[] = [];
  for (const board of evaluated.boards) {
    const geometry = createParametricBoardGeometry(
      board.widthM,
      board.heightM,
      board.depthM,
      board.grain
    );
    geometries.push(geometry);

    const material = getBaseMaterial(board.materialSlot).clone();
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(
      board.xM + board.widthM / 2,
      board.yM + board.heightM / 2,
      board.zM + board.depthM / 2
    );
    mesh.name = sanitizeNodeName(board.name || board.id);
    mesh.userData = {
      materialSlot: board.materialSlot,
      boardId: board.id,
      sourceBoardId: board.sourceId,
      ...(typeof board.isCountertop === 'boolean' ? { isCountertop: board.isCountertop } : {}),
    };
    group.add(mesh);
  }

  return {
    group,
    disposeGeometries: () => {
      for (const geo of geometries) {
        geo.dispose();
      }
      for (const mat of slotMaterialTemplates.values()) {
        mat.dispose();
      }
    },
  };
}

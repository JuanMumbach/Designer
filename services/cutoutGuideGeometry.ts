import * as THREE from 'three';
import type { CountertopCutoutShape, CountertopCutoutSpec, CountertopMountType } from './api';
import { sanitizeCutoutSpec } from './countertopSurfaces';

export function buildCutout2DShape(spec: CountertopCutoutSpec): THREE.Shape {
  const shape = new THREE.Shape();
  const w = Math.max(0.01, spec.width);
  const d = Math.max(0.01, spec.shape === 'circle' ? spec.width : spec.depth);
  const hw = w / 2;
  const hd = d / 2;

  if (spec.shape === 'circle') {
    shape.absarc(0, 0, hw, 0, Math.PI * 2, false);
    return shape;
  }

  const r =
    spec.shape === 'roundedRect' && spec.cornerRadius
      ? Math.min(Math.max(0, spec.cornerRadius), hw, hd)
      : 0;

  if (r <= 1e-5) {
    shape.moveTo(-hw, -hd);
    shape.lineTo(hw, -hd);
    shape.lineTo(hw, hd);
    shape.lineTo(-hw, hd);
    shape.closePath();
    return shape;
  }

  shape.moveTo(-hw + r, -hd);
  shape.lineTo(hw - r, -hd);
  shape.quadraticCurveTo(hw, -hd, hw, -hd + r);
  shape.lineTo(hw, hd - r);
  shape.quadraticCurveTo(hw, hd, hw - r, hd);
  shape.lineTo(-hw + r, hd);
  shape.quadraticCurveTo(-hw, hd, -hw, hd - r);
  shape.lineTo(-hw, -hd + r);
  shape.quadraticCurveTo(-hw, -hd, -hw + r, -hd);
  shape.closePath();
  return shape;
}

export function createCutoutOutlinePoints(
  shapeType: CountertopCutoutShape,
  width: number,
  depth: number,
  cornerRadius = 0,
  segments = 32
): [number, number, number][] {
  const spec = sanitizeCutoutSpec({
    shape: shapeType,
    width,
    depth,
    cornerRadius,
  }) ?? { shape: 'rect', width: 0.5, depth: 0.4 };

  const shape2d = buildCutout2DShape(spec);
  const pts2d = shape2d.getPoints(segments);
  const pts3d: [number, number, number][] = pts2d.map((p) => [p.x, 0, -p.y]);
  if (pts3d.length > 0) {
    const first = pts3d[0];
    const last = pts3d[pts3d.length - 1];
    if (Math.hypot(first[0] - last[0], first[2] - last[2]) > 1e-5) {
      pts3d.push([first[0], first[1], first[2]]);
    }
  }
  return pts3d;
}

export function createCutoutGuideVolumeGeometry(
  spec: CountertopCutoutSpec,
  thickness = 0.04
): THREE.ExtrudeGeometry {
  const shape2d = buildCutout2DShape(spec);
  const geo = new THREE.ExtrudeGeometry(shape2d, {
    depth: Math.max(0.005, thickness),
    bevelEnabled: false,
    curveSegments: 24,
  });
  geo.rotateX(-Math.PI / 2);
  return geo;
}

export interface PreviewFrameCutout {
  spec: CountertopCutoutSpec;
  offsetX: number;
  offsetZ: number;
}

export function mapDesignCutoutToPreviewFrame(
  spec: CountertopCutoutSpec
): PreviewFrameCutout {
  const designWidth = spec.width;
  const designDepth = spec.shape === 'circle' ? spec.width : spec.depth;
  const designOffsetX = spec.offsetX ?? 0;
  const designOffsetZ = spec.offsetZ ?? 0;

  return {
    spec: {
      ...spec,
      width: designDepth,
      depth: designWidth,
      offsetX: designOffsetZ,
      offsetZ: -designOffsetX,
    },
    offsetX: designOffsetZ,
    offsetZ: -designOffsetX,
  };
}

export function resolvePreviewCutoutElevation(
  mountType: CountertopMountType | undefined,
  modelMinY: number,
  modelMaxY: number,
  guideThickness = 0.04,
  offsetY = 0
): number {
  if (mountType === 'under-mount') {
    return modelMaxY - offsetY;
  }
  return modelMinY - guideThickness - offsetY;
}

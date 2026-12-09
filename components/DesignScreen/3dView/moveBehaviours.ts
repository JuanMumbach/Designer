import { Room3dProps } from './Room3d';
import { MaterialMeta, MaterialType, ObjectMaterialType, ObjectProperties } from '../../../services/api';
import {
  CountertopCandidateObject,
  CountertopSnapMatch,
  discoverObjectCountertopSurfaces,
  resolveCountertopSnap,
  WorldCountertopSurface,
} from '../../../services/countertopSurfaces';

export interface MoveContextObject extends CountertopCandidateObject {
  modelId?: string;
  version?: number;
}

export interface MoveContext {
  objectId: string;
  origin: [number, number, number];
  initialPosition: [number, number, number];
  objectRotation: number;
  objectDimensions: [number, number, number];
  objectProperties?: ObjectProperties;
  room3d: Room3dProps;
  magnetEnabled: boolean;
  allObjects: MoveContextObject[];
  countertopSurfaces?: WorldCountertopSurface[];
  slotTypesByModel?: Record<string, ObjectMaterialType[]>;
  materialTypes?: MaterialType[];
  globalMaterials?: Record<string, string>;
  materials?: MaterialMeta[];
}

export interface MoveResult {
  newX: number;
  newY: number;
  newZ: number;
  newRot: number;
  resetDragPoint: boolean;
  countertopSnap?: CountertopSnapMatch | null;
}

export function freeMove(ctx: MoveContext, targetX: number, targetZ: number): MoveResult {
  const newX = Math.max(0, Math.min(ctx.room3d.width - ctx.objectDimensions[0], targetX));
  const newZ = Math.max(0, Math.min(ctx.room3d.depth - ctx.objectDimensions[2], targetZ));
  return {
    newX,
    newY: ctx.initialPosition[1],
    newZ,
    newRot: ctx.objectRotation || 0,
    resetDragPoint: false,
  };
}

export function wallSnapMove(
  ctx: MoveContext,
  targetX: number,
  targetZ: number,
  mouseX: number,
  mouseZ: number
): MoveResult {
  const MARGIN = 1;
  const EPSILON = 0.1;
  let angle = ctx.objectRotation || 0;
  let halfWidth = ctx.objectDimensions[0] / 2;

  let newX = ctx.initialPosition[0];
  let newZ = ctx.initialPosition[2];
  let newRot = ctx.objectRotation || 0;
  let resetDragPoint = false;

  if (Math.abs(angle) < EPSILON) {
    if (ctx.room3d.leftWall && targetX < -MARGIN) {
      newRot = Math.PI / 2;
      newX = 0;
      newZ = Math.max(ctx.objectDimensions[0], Math.min(ctx.room3d.depth, mouseZ + halfWidth));
      resetDragPoint = true;
    } else if (ctx.room3d.rightWall && targetX > ctx.room3d.width - ctx.objectDimensions[0] + MARGIN) {
      newRot = -Math.PI / 2;
      newX = ctx.room3d.width;
      newZ = Math.max(0, Math.min(ctx.room3d.depth - ctx.objectDimensions[0], mouseZ - halfWidth));
      resetDragPoint = true;
    } else {
      newX = Math.max(0, Math.min(ctx.room3d.width - ctx.objectDimensions[0], targetX));
      newZ = 0;
    }
  } else if (Math.abs(angle - Math.PI / 2) < EPSILON) {
    if (targetZ < ctx.objectDimensions[0] - MARGIN) {
      newRot = 0;
      newX = 0;
      newZ = 0;
      resetDragPoint = true;
    } else {
      newZ = Math.max(ctx.objectDimensions[0], Math.min(ctx.room3d.depth, targetZ));
      newX = 0;
    }
  } else if (Math.abs(angle + Math.PI / 2) < EPSILON) {
    if (targetZ < -MARGIN) {
      newRot = 0;
      newX = ctx.room3d.width - ctx.objectDimensions[0];
      newZ = 0;
      resetDragPoint = true;
    } else {
      newZ = Math.max(0, Math.min(ctx.room3d.depth - ctx.objectDimensions[0], targetZ));
      newX = ctx.room3d.width;
    }
  }

  if (ctx.magnetEnabled && ctx.allObjects.length > 1) {
    const MAGNET_THRESHOLD = 0.10;
    const currentAngle = newRot;
    const EPSILON_MAG = 0.1;

    const movingBehaviour = ctx.objectProperties?.movingBehaviour;
    const candidates = ctx.allObjects.filter(other => {
      if (other.id === ctx.objectId) return false;
      if (other.objectProperties?.movingBehaviour !== movingBehaviour) return false;
      const otherAngle = other.rotation || 0;
      return Math.abs(otherAngle - currentAngle) < EPSILON_MAG;
    });

    if (candidates.length > 0) {
      if (Math.abs(currentAngle) < EPSILON_MAG) {
        const draggedLeft = newX;
        const draggedRight = newX + ctx.objectDimensions[0];
        let bestSnap: number | null = null;
        let bestDist = MAGNET_THRESHOLD;
        for (const other of candidates) {
          const otherLeft = other.position[0];
          const otherRight = other.position[0] + other.dimensions[0];
          let dist = Math.abs(draggedRight - otherLeft);
          if (dist < bestDist) { bestDist = dist; bestSnap = otherLeft - ctx.objectDimensions[0]; }
          dist = Math.abs(draggedLeft - otherRight);
          if (dist < bestDist) { bestDist = dist; bestSnap = otherRight; }
        }
        if (bestSnap !== null) newX = Math.max(0, Math.min(ctx.room3d.width - ctx.objectDimensions[0], bestSnap));
      } else if (Math.abs(currentAngle - Math.PI / 2) < EPSILON_MAG) {
        const draggedFront = newZ;
        const draggedBack = newZ - ctx.objectDimensions[0];
        let bestSnap: number | null = null;
        let bestDist = MAGNET_THRESHOLD;
        for (const other of candidates) {
          const otherFront = other.position[2];
          const otherBack = other.position[2] - other.dimensions[0];
          let dist = Math.abs(draggedBack - otherFront);
          if (dist < bestDist) { bestDist = dist; bestSnap = otherFront + ctx.objectDimensions[0]; }
          dist = Math.abs(draggedFront - otherBack);
          if (dist < bestDist) { bestDist = dist; bestSnap = otherBack; }
        }
        if (bestSnap !== null) newZ = Math.max(ctx.objectDimensions[0], Math.min(ctx.room3d.depth, bestSnap));
      } else if (Math.abs(currentAngle + Math.PI / 2) < EPSILON_MAG) {
        const draggedFront = newZ;
        const draggedBack = newZ + ctx.objectDimensions[0];
        let bestSnap: number | null = null;
        let bestDist = MAGNET_THRESHOLD;
        for (const other of candidates) {
          const otherFront = other.position[2];
          const otherBack = other.position[2] + other.dimensions[0];
          let dist = Math.abs(draggedBack - otherFront);
          if (dist < bestDist) { bestDist = dist; bestSnap = otherFront - ctx.objectDimensions[0]; }
          dist = Math.abs(draggedFront - otherBack);
          if (dist < bestDist) { bestDist = dist; bestSnap = otherBack; }
        }
        if (bestSnap !== null) newZ = Math.max(0, Math.min(ctx.room3d.depth - ctx.objectDimensions[0], bestSnap));
      }
    }
  }

  let newY = ctx.initialPosition[1];

  return {
    newX,
    newY,
    newZ,
    newRot,
    resetDragPoint,
  };
}

export function cupboardMove(
  ctx: MoveContext,
  targetX: number,
  targetZ: number,
  mouseX: number,
  mouseZ: number
): MoveResult {
  const result = wallSnapMove(ctx, targetX, targetZ, mouseX, mouseZ);
  result.newY = ctx.objectProperties?.height ?? ctx.initialPosition[1];
  return result;
}

export function collectSceneCountertopSurfaces(ctx: {
  objectId?: string;
  allObjects: MoveContextObject[];
  countertopSurfaces?: WorldCountertopSurface[];
  slotTypesByModel?: Record<string, ObjectMaterialType[]>;
  materialTypes?: MaterialType[];
  globalMaterials?: Record<string, string>;
  materials?: MaterialMeta[];
}): WorldCountertopSurface[] {
  if (ctx.countertopSurfaces) {
    return ctx.objectId
      ? ctx.countertopSurfaces.filter((s) => s.parentObjectId !== ctx.objectId)
      : ctx.countertopSurfaces;
  }
  const surfaces: WorldCountertopSurface[] = [];
  for (const other of ctx.allObjects) {
    if (ctx.objectId && other.id === ctx.objectId) continue;
    const modelKey =
      other.modelId && typeof other.version === 'number'
        ? `${other.modelId}:${other.version}`
        : undefined;
    surfaces.push(
      ...discoverObjectCountertopSurfaces(other, {
        slotTypesByModel: ctx.slotTypesByModel,
        materialTypes: ctx.materialTypes,
        globalMaterials: ctx.globalMaterials,
        materials: ctx.materials,
        modelKey,
      })
    );
  }
  return surfaces;
}

function clampRotatedPositionToRoom(
  x: number,
  z: number,
  rotation: number,
  dimensions: [number, number, number],
  room3d: Room3dProps
): [number, number] {
  const cos = Math.cos(rotation || 0);
  const sin = Math.sin(rotation || 0);
  const corners = [
    [0, 0],
    [dimensions[0], 0],
    [0, dimensions[2]],
    [dimensions[0], dimensions[2]],
  ];
  let minOffsetX = Infinity;
  let maxOffsetX = -Infinity;
  let minOffsetZ = Infinity;
  let maxOffsetZ = -Infinity;
  for (const [lx, lz] of corners) {
    const wx = lx * cos + lz * sin;
    const wz = -lx * sin + lz * cos;
    if (wx < minOffsetX) minOffsetX = wx;
    if (wx > maxOffsetX) maxOffsetX = wx;
    if (wz < minOffsetZ) minOffsetZ = wz;
    if (wz > maxOffsetZ) maxOffsetZ = wz;
  }
  const minX = -minOffsetX;
  const maxX = Math.max(minX, room3d.width - maxOffsetX);
  const minZ = -minOffsetZ;
  const maxZ = Math.max(minZ, room3d.depth - maxOffsetZ);
  return [
    Math.max(minX, Math.min(maxX, x)),
    Math.max(minZ, Math.min(maxZ, z)),
  ];
}

export function countertopMove(
  ctx: MoveContext,
  targetX: number,
  targetZ: number
): MoveResult {
  const currentRot = ctx.objectRotation || 0;
  const cos = Math.cos(currentRot);
  const sin = Math.sin(currentRot);
  const deltaX = targetX - ctx.initialPosition[0];
  const deltaZ = targetZ - ctx.initialPosition[2];
  const localDeltaX = deltaX * cos - deltaZ * sin;
  const constrainedTargetX = ctx.initialPosition[0] + localDeltaX * cos;
  const constrainedTargetZ = ctx.initialPosition[2] - localDeltaX * sin;

  const [clampedX, clampedZ] = clampRotatedPositionToRoom(
    constrainedTargetX,
    constrainedTargetZ,
    currentRot,
    ctx.objectDimensions,
    ctx.room3d
  );

  const surfaces = collectSceneCountertopSurfaces(ctx);
  let snap = resolveCountertopSnap({
    fixtureId: ctx.objectId,
    targetPosition: [clampedX, ctx.initialPosition[1], clampedZ],
    rotation: currentRot,
    dimensions: ctx.objectDimensions,
    objectProperties: ctx.objectProperties,
    surfaces,
  });

  let finalX = clampedX;
  let finalZ = clampedZ;
  let finalRot = currentRot;

  if (snap && snap.matchedSurfaces.length > 0) {
    const primarySurface = snap.matchedSurfaces[0];
    const surfRot = primarySurface.rotation || 0;
    if (Math.abs(surfRot - currentRot) > 0.05) {
      const prevCos = Math.cos(currentRot);
      const prevSin = Math.sin(currentRot);
      const localCenterX = ctx.objectDimensions[0] / 2;
      const localCenterZ = ctx.objectDimensions[2] / 2;
      const worldCenterX = clampedX + localCenterX * prevCos + localCenterZ * prevSin;
      const worldCenterZ = clampedZ - localCenterX * prevSin + localCenterZ * prevCos;

      const nextCos = Math.cos(surfRot);
      const nextSin = Math.sin(surfRot);
      const rotatedOriginX = worldCenterX - (localCenterX * nextCos + localCenterZ * nextSin);
      const rotatedOriginZ = worldCenterZ - (-localCenterX * nextSin + localCenterZ * nextCos);
      const [reclampedX, reclampedZ] = clampRotatedPositionToRoom(
        rotatedOriginX,
        rotatedOriginZ,
        surfRot,
        ctx.objectDimensions,
        ctx.room3d
      );
      const rotatedSnap = resolveCountertopSnap({
        fixtureId: ctx.objectId,
        targetPosition: [reclampedX, ctx.initialPosition[1], reclampedZ],
        rotation: surfRot,
        dimensions: ctx.objectDimensions,
        objectProperties: ctx.objectProperties,
        surfaces,
      });
      if (rotatedSnap) {
        finalX = reclampedX;
        finalZ = reclampedZ;
        finalRot = surfRot;
        snap = rotatedSnap;
      }
    }
  }

  return {
    newX: finalX,
    newY: snap ? snap.snappedY : ctx.initialPosition[1],
    newZ: finalZ,
    newRot: finalRot,
    resetDragPoint: false,
    countertopSnap: snap,
  };
}

export function computeDragMove(
  ctx: MoveContext,
  deltaX: number,
  deltaZ: number,
  mouseX: number,
  mouseZ: number
): MoveResult {
  const targetX = ctx.initialPosition[0] + deltaX;
  const targetZ = ctx.initialPosition[2] + deltaZ;
  const behaviour = ctx.objectProperties?.movingBehaviour;

  if (behaviour === 'counter') return wallSnapMove(ctx, targetX, targetZ, mouseX, mouseZ);
  if (behaviour === 'cupboard') return cupboardMove(ctx, targetX, targetZ, mouseX, mouseZ);
  if (behaviour === 'countertop') return countertopMove(ctx, targetX, targetZ);
  return freeMove(ctx, targetX, targetZ);
}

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

interface WallTransitionResult {
  newX: number;
  newZ: number;
  newRot: number;
  resetDragPoint: boolean;
}

function resolveWallTransition(
  ctx: MoveContext,
  targetX: number,
  targetZ: number,
  mouseX: number,
  mouseZ: number,
  wallInset: number = 0
): WallTransitionResult {
  const MARGIN = 1;
  const EPSILON = 0.1;
  const angle = ctx.objectRotation || 0;
  const halfWidth = ctx.objectDimensions[0] / 2;
  const inset = Math.max(0, wallInset);

  let newX = ctx.initialPosition[0];
  let newZ = ctx.initialPosition[2];
  let newRot = angle;
  let resetDragPoint = false;

  if (Math.abs(angle) < EPSILON) {
    if (ctx.room3d.leftWall && targetX < -MARGIN) {
      newRot = Math.PI / 2;
      newX = inset;
      newZ = Math.max(ctx.objectDimensions[0], Math.min(ctx.room3d.depth, mouseZ + halfWidth));
      resetDragPoint = true;
    } else if (ctx.room3d.rightWall && targetX > ctx.room3d.width - ctx.objectDimensions[0] + MARGIN) {
      newRot = -Math.PI / 2;
      newX = ctx.room3d.width - inset;
      newZ = Math.max(0, Math.min(ctx.room3d.depth - ctx.objectDimensions[0], mouseZ - halfWidth));
      resetDragPoint = true;
    } else {
      newX = Math.max(0, Math.min(ctx.room3d.width - ctx.objectDimensions[0], targetX));
      newZ = inset;
    }
  } else if (Math.abs(angle - Math.PI / 2) < EPSILON) {
    if (targetZ < ctx.objectDimensions[0] - MARGIN) {
      newRot = 0;
      newX = 0;
      newZ = inset;
      resetDragPoint = true;
    } else {
      newZ = Math.max(ctx.objectDimensions[0], Math.min(ctx.room3d.depth, targetZ));
      newX = inset;
    }
  } else if (Math.abs(angle + Math.PI / 2) < EPSILON) {
    if (targetZ < -MARGIN) {
      newRot = 0;
      newX = ctx.room3d.width - ctx.objectDimensions[0];
      newZ = inset;
      resetDragPoint = true;
    } else {
      newZ = Math.max(0, Math.min(ctx.room3d.depth - ctx.objectDimensions[0], targetZ));
      newX = ctx.room3d.width - inset;
    }
  }

  return { newX, newZ, newRot, resetDragPoint };
}

export function wallSnapMove(
  ctx: MoveContext,
  targetX: number,
  targetZ: number,
  mouseX: number,
  mouseZ: number
): MoveResult {
  let { newX, newZ, newRot, resetDragPoint } = resolveWallTransition(
    ctx,
    targetX,
    targetZ,
    mouseX,
    mouseZ,
    0
  );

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

function getCurrentWallInset(ctx: MoveContext, angle: number): number {
  const EPSILON = 0.1;
  if (Math.abs(angle) < EPSILON) {
    return Math.max(0, ctx.initialPosition[2]);
  }
  if (Math.abs(angle - Math.PI / 2) < EPSILON) {
    return Math.max(0, ctx.initialPosition[0]);
  }
  if (Math.abs(angle + Math.PI / 2) < EPSILON) {
    return Math.max(0, ctx.room3d.width - ctx.initialPosition[0]);
  }
  return 0;
}

export function countertopMove(
  ctx: MoveContext,
  targetX: number,
  targetZ: number,
  mouseX: number,
  mouseZ: number
): MoveResult {
  const EPSILON = 0.1;
  const currentRot = ctx.objectRotation || 0;
  const surfaces = collectSceneCountertopSurfaces(ctx);

  const hoveredOtherSurface = surfaces.find(
    (s) =>
      Math.abs((s.rotation || 0) - currentRot) > 0.05 &&
      mouseX >= s.minX &&
      mouseX <= s.maxX &&
      mouseZ >= s.minZ &&
      mouseZ <= s.maxZ
  );

  if (hoveredOtherSurface) {
    const surfRot = hoveredOtherSurface.rotation || 0;
    const sCos = Math.cos(surfRot);
    const sSin = Math.sin(surfRot);
    const alongX =
      (mouseX - hoveredOtherSurface.centerX) * sCos -
      (mouseZ - hoveredOtherSurface.centerZ) * sSin;
    const worldCenterX = hoveredOtherSurface.centerX + alongX * sCos;
    const worldCenterZ = hoveredOtherSurface.centerZ - alongX * sSin;
    const localCenterX =
      ctx.objectDimensions[0] / 2 + (ctx.objectProperties?.cutout?.offsetX ?? 0);
    const localCenterZ =
      ctx.objectDimensions[2] / 2 + (ctx.objectProperties?.cutout?.offsetZ ?? 0);
    const originX = worldCenterX - (localCenterX * sCos + localCenterZ * sSin);
    const originZ = worldCenterZ - (-localCenterX * sSin + localCenterZ * sCos);
    const [clampedX, clampedZ] = clampRotatedPositionToRoom(
      originX,
      originZ,
      surfRot,
      ctx.objectDimensions,
      ctx.room3d
    );
    const snap = resolveCountertopSnap({
      fixtureId: ctx.objectId,
      targetPosition: [clampedX, ctx.initialPosition[1], clampedZ],
      rotation: surfRot,
      dimensions: ctx.objectDimensions,
      objectProperties: ctx.objectProperties,
      surfaces,
    });
    return {
      newX: clampedX,
      newY: snap ? snap.snappedY : ctx.initialPosition[1],
      newZ: clampedZ,
      newRot: surfRot,
      resetDragPoint: true,
      countertopSnap: snap,
    };
  }

  const isWallAligned =
    Math.abs(currentRot) < EPSILON ||
    Math.abs(currentRot - Math.PI / 2) < EPSILON ||
    Math.abs(currentRot + Math.PI / 2) < EPSILON;

  let candidateX: number;
  let candidateZ: number;
  let candidateRot = currentRot;
  let resetDragPoint = false;

  if (isWallAligned) {
    const wallInset = getCurrentWallInset(ctx, currentRot);
    const wallResult = resolveWallTransition(
      ctx,
      targetX,
      targetZ,
      mouseX,
      mouseZ,
      wallInset
    );
    candidateX = wallResult.newX;
    candidateZ = wallResult.newZ;
    candidateRot = wallResult.newRot;
    resetDragPoint = wallResult.resetDragPoint;
  } else {
    const cos = Math.cos(currentRot);
    const sin = Math.sin(currentRot);
    const deltaX = targetX - ctx.initialPosition[0];
    const deltaZ = targetZ - ctx.initialPosition[2];
    const localDeltaX = deltaX * cos - deltaZ * sin;
    candidateX = ctx.initialPosition[0] + localDeltaX * cos;
    candidateZ = ctx.initialPosition[2] - localDeltaX * sin;
  }

  const [clampedX, clampedZ] = clampRotatedPositionToRoom(
    candidateX,
    candidateZ,
    candidateRot,
    ctx.objectDimensions,
    ctx.room3d
  );

  let snap = resolveCountertopSnap({
    fixtureId: ctx.objectId,
    targetPosition: [clampedX, ctx.initialPosition[1], clampedZ],
    rotation: candidateRot,
    dimensions: ctx.objectDimensions,
    objectProperties: ctx.objectProperties,
    surfaces,
  });

  let finalX = clampedX;
  let finalZ = clampedZ;
  let finalRot = candidateRot;

  if (snap && snap.matchedSurfaces.length > 0) {
    const primarySurface = snap.matchedSurfaces[0];
    const surfRot = primarySurface.rotation || 0;
    if (Math.abs(surfRot - candidateRot) > 0.05) {
      const prevCos = Math.cos(candidateRot);
      const prevSin = Math.sin(candidateRot);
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
        resetDragPoint = true;
      }
    }
  }

  if (Math.abs(finalRot - currentRot) > 0.05) {
    resetDragPoint = true;
  }

  return {
    newX: finalX,
    newY: snap ? snap.snappedY : ctx.initialPosition[1],
    newZ: finalZ,
    newRot: finalRot,
    resetDragPoint,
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
  if (behaviour === 'countertop') return countertopMove(ctx, targetX, targetZ, mouseX, mouseZ);
  return freeMove(ctx, targetX, targetZ);
}

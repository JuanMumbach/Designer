import { Billboard, Line, Text } from '@react-three/drei/native';
import React, { useEffect, useState } from 'react';
import { Platform } from 'react-native';
import * as THREE from 'three';
import { COLORS } from '@/constants/theme';
import { DesignObject } from './DesignObjects';
import { Room3dProps } from './Room3d';
import { MeasurementSide } from '../3dViewOverlay/EditMeasurementModal';
import { useBundledThreeFontUri } from '../../../services/threeFont';

export interface ObjectDistances {
  leftDistance: number | null;
  rightDistance: number | null;
  floorDistance: number | null;
  backDistance: number | null;
  leftReferenceEdge: number | null;
  rightReferenceEdge: number | null;
}

const EPSILON = 0.1;

function hasVerticalOverlap(objA: DesignObject, objB: DesignObject): boolean {
  const bottomA = objA.position[1];
  const topA = bottomA + objA.dimensions[1];
  const bottomB = objB.position[1];
  const topB = bottomB + objB.dimensions[1];
  return Math.min(topA, topB) - Math.max(bottomA, bottomB) > 0.001;
}

function isSameHorizontalRow(object: DesignObject, candidate: DesignObject): boolean {
  const objBehaviour = object.objectProperties?.movingBehaviour;
  const candBehaviour = candidate.objectProperties?.movingBehaviour;
  if (objBehaviour && candBehaviour && objBehaviour === candBehaviour) {
    if (objBehaviour === 'counter' || objBehaviour === 'cupboard') {
      return true;
    }
  }
  return hasVerticalOverlap(object, candidate);
}

export function calculateObjectMeasurements(
  object: DesignObject,
  allObjects: DesignObject[],
  room3d: Room3dProps
): ObjectDistances {
  const { position, dimensions, rotation = 0 } = object;
  const [objX, objY, objZ] = position;
  const [objWidth] = dimensions;

  const isBackWall = Math.abs(rotation) < EPSILON;
  const isLeftWall = Math.abs(rotation - Math.PI / 2) < EPSILON;
  const isRightWall = Math.abs(rotation + Math.PI / 2) < EPSILON;

  let leftDistance: number | null = null;
  let rightDistance: number | null = null;
  let leftReferenceEdge: number | null = null;
  let rightReferenceEdge: number | null = null;

  if (isBackWall) {
    const sameRow = allObjects
      .filter(
        o =>
          o.id !== object.id &&
          !o.hidden &&
          Math.abs((o.rotation || 0) - rotation) < EPSILON &&
          Math.abs(o.position[2] - objZ) < EPSILON &&
          isSameHorizontalRow(object, o)
      )
      .sort((a, b) => a.position[0] - b.position[0]);

    const objLeft = objX;
    const objRight = objX + objWidth;

    const leftCandidates = sameRow
      .filter(o => o.position[0] + o.dimensions[0] <= objLeft + 0.001)
      .sort((a, b) => (a.position[0] + a.dimensions[0]) - (b.position[0] + b.dimensions[0]));
    if (leftCandidates.length > 0) {
      const nearestLeft = leftCandidates[leftCandidates.length - 1];
      leftReferenceEdge = nearestLeft.position[0] + nearestLeft.dimensions[0];
      leftDistance = Math.max(0, objLeft - leftReferenceEdge);
    } else if (room3d.leftWall || sameRow.length === 0 || objLeft >= 0) {
      leftReferenceEdge = 0;
      leftDistance = Math.max(0, objLeft);
    }

    const rightCandidates = sameRow
      .filter(o => o.position[0] >= objRight - 0.001)
      .sort((a, b) => a.position[0] - b.position[0]);
    if (rightCandidates.length > 0) {
      const nearestRight = rightCandidates[0];
      rightReferenceEdge = nearestRight.position[0];
      rightDistance = Math.max(0, rightReferenceEdge - objRight);
    } else if (room3d.rightWall || sameRow.length === 0 || objRight <= room3d.width) {
      rightReferenceEdge = room3d.width;
      rightDistance = Math.max(0, room3d.width - objRight);
    }
  } else if (isLeftWall) {
    const sameRow = allObjects
      .filter(
        o =>
          o.id !== object.id &&
          !o.hidden &&
          Math.abs((o.rotation || 0) - rotation) < EPSILON &&
          Math.abs(o.position[0] - objX) < EPSILON &&
          isSameHorizontalRow(object, o)
      )
      .sort((a, b) => a.position[2] - b.position[2]);

    const objFront = objZ;
    const objBack = objZ - objWidth;

    const frontCandidates = sameRow
      .filter(o => o.position[2] - o.dimensions[0] >= objFront - 0.001)
      .sort((a, b) => (a.position[2] - a.dimensions[0]) - (b.position[2] - b.dimensions[0]));
    if (frontCandidates.length > 0) {
      const nearestFront = frontCandidates[0];
      leftReferenceEdge = nearestFront.position[2] - nearestFront.dimensions[0];
      leftDistance = Math.max(0, leftReferenceEdge - objFront);
    } else {
      leftReferenceEdge = room3d.depth;
      leftDistance = Math.max(0, room3d.depth - objFront);
    }

    const backCandidates = sameRow
      .filter(o => o.position[2] <= objBack + 0.001)
      .sort((a, b) => a.position[2] - b.position[2]);
    if (backCandidates.length > 0) {
      const nearestBack = backCandidates[backCandidates.length - 1];
      rightReferenceEdge = nearestBack.position[2];
      rightDistance = Math.max(0, objBack - rightReferenceEdge);
    } else {
      rightReferenceEdge = 0;
      rightDistance = Math.max(0, objBack);
    }
  } else if (isRightWall) {
    const sameRow = allObjects
      .filter(
        o =>
          o.id !== object.id &&
          !o.hidden &&
          Math.abs((o.rotation || 0) - rotation) < EPSILON &&
          Math.abs(o.position[0] - objX) < EPSILON &&
          isSameHorizontalRow(object, o)
      )
      .sort((a, b) => a.position[2] - b.position[2]);

    const objFront = objZ + objWidth;
    const objBack = objZ;

    const backCandidates = sameRow
      .filter(o => o.position[2] + o.dimensions[0] <= objBack + 0.001)
      .sort((a, b) => (a.position[2] + a.dimensions[0]) - (b.position[2] + b.dimensions[0]));
    if (backCandidates.length > 0) {
      const nearestBack = backCandidates[backCandidates.length - 1];
      leftReferenceEdge = nearestBack.position[2] + nearestBack.dimensions[0];
      leftDistance = Math.max(0, objBack - leftReferenceEdge);
    } else {
      leftReferenceEdge = 0;
      leftDistance = Math.max(0, objBack);
    }

    const frontCandidates = sameRow
      .filter(o => o.position[2] >= objFront - 0.001)
      .sort((a, b) => a.position[2] - b.position[2]);
    if (frontCandidates.length > 0) {
      const nearestFront = frontCandidates[0];
      rightReferenceEdge = nearestFront.position[2];
      rightDistance = Math.max(0, rightReferenceEdge - objFront);
    } else {
      rightReferenceEdge = room3d.depth;
      rightDistance = Math.max(0, room3d.depth - objFront);
    }
  } else {
    leftReferenceEdge = 0;
    leftDistance = Math.max(0, objX);
    rightReferenceEdge = room3d.width;
    rightDistance = Math.max(0, room3d.width - (objX + objWidth));
  }

  let floorDistance: number | null = null;
  if (objY > 0.01) {
    floorDistance = objY;
  }

  let backDistance: number | null = null;
  if (object.objectProperties?.movingBehaviour === 'countertop') {
    if (isBackWall) {
      backDistance = Math.max(0, objZ);
    } else if (isLeftWall) {
      backDistance = Math.max(0, objX);
    } else if (isRightWall) {
      backDistance = Math.max(0, room3d.width - objX);
    } else {
      backDistance = Math.max(0, objZ);
    }
  }

  return {
    leftDistance,
    rightDistance,
    floorDistance,
    backDistance,
    leftReferenceEdge,
    rightReferenceEdge,
  };
}

export function computeNewPositionFromMeasurement(
  object: DesignObject,
  allObjects: DesignObject[],
  room3d: Room3dProps,
  side: MeasurementSide,
  newDistance: number
): [number, number, number] {
  const clampedDistance = Math.max(0, newDistance);
  const { position, dimensions, rotation = 0 } = object;
  const [objX, objY, objZ] = position;
  const [objWidth, objHeight, objDepth] = dimensions;

  if (side === 'floor') {
    const maxY = Math.max(0, room3d.height - objHeight);
    return [objX, Math.min(maxY, clampedDistance), objZ];
  }

  const isBackWall = Math.abs(rotation) < EPSILON;
  const isLeftWall = Math.abs(rotation - Math.PI / 2) < EPSILON;
  const isRightWall = Math.abs(rotation + Math.PI / 2) < EPSILON;

  if (side === 'back') {
    if (isLeftWall) {
      const maxX = Math.max(0, room3d.width - objDepth);
      return [Math.min(maxX, clampedDistance), objY, objZ];
    }
    if (isRightWall) {
      const maxX = Math.max(0, room3d.width - objDepth);
      return [room3d.width - Math.min(maxX, clampedDistance), objY, objZ];
    }
    const maxZ = Math.max(0, room3d.depth - objDepth);
    return [objX, objY, Math.min(maxZ, clampedDistance)];
  }

  const distances = calculateObjectMeasurements(object, allObjects, room3d);

  if (isBackWall) {
    let targetX = objX;
    if (side === 'left' && distances.leftReferenceEdge !== null) {
      targetX = distances.leftReferenceEdge + clampedDistance;
    } else if (side === 'right' && distances.rightReferenceEdge !== null) {
      targetX = distances.rightReferenceEdge - clampedDistance - objWidth;
    }
    const clampedX = Math.max(0, Math.min(room3d.width - objWidth, targetX));
    return [clampedX, objY, objZ];
  }

  if (isLeftWall) {
    let targetZ = objZ;
    if (side === 'left' && distances.leftReferenceEdge !== null) {
      targetZ = distances.leftReferenceEdge - clampedDistance;
    } else if (side === 'right' && distances.rightReferenceEdge !== null) {
      targetZ = distances.rightReferenceEdge + clampedDistance + objWidth;
    }
    const clampedZ = Math.max(objWidth, Math.min(room3d.depth, targetZ));
    return [objX, objY, clampedZ];
  }

  if (isRightWall) {
    let targetZ = objZ;
    if (side === 'left' && distances.leftReferenceEdge !== null) {
      targetZ = distances.leftReferenceEdge + clampedDistance;
    } else if (side === 'right' && distances.rightReferenceEdge !== null) {
      targetZ = distances.rightReferenceEdge - clampedDistance - objWidth;
    }
    const clampedZ = Math.max(0, Math.min(room3d.depth - objWidth, targetZ));
    return [objX, objY, clampedZ];
  }

  let targetX = objX;
  if (side === 'left' && distances.leftReferenceEdge !== null) {
    targetX = distances.leftReferenceEdge + clampedDistance;
  } else if (side === 'right' && distances.rightReferenceEdge !== null) {
    targetX = distances.rightReferenceEdge - clampedDistance - objWidth;
  }
  const clampedX = Math.max(0, Math.min(room3d.width - objWidth, targetX));
  return [clampedX, objY, objZ];
}

function InteractiveMeasurementBadge({
  position,
  value,
  isActive,
  isDragging,
  onSelect,
}: {
  position: [number, number, number];
  value: number;
  isActive?: boolean;
  isDragging?: boolean;
  onSelect?: () => void;
}) {
  const [hovered, setHovered] = useState(false);
  const fontUri = useBundledThreeFontUri();

  const setCursor = (cursor: string) => {
    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      document.body.style.cursor = cursor;
    }
  };

  useEffect(() => {
    if (isDragging && hovered) {
      setHovered(false);
      setCursor('auto');
    }
  }, [isDragging, hovered]);

  const handleTrigger = (e: any) => {
    if (isDragging) return;
    e.stopPropagation();
    onSelect?.();
  };

  const label = value.toFixed(2);
  const fontSize = 0.22;
  const boxWidth = Math.max(0.42, label.length * 0.115 + 0.04);
  const boxHeight = fontSize + 0.04;

  const textColor = isActive || (!isDragging && hovered) ? COLORS.primary : '#111827';

  return (
    <Billboard position={position}>
      <group>
        <mesh
          position={[0, 0, 0.005]}
          renderOrder={998}
          onClick={isDragging ? undefined : handleTrigger}
          onPointerDown={
            isDragging
              ? undefined
              : (e) => {
                  e.stopPropagation();
                }
          }
          onPointerUp={
            isDragging
              ? undefined
              : (e) => {
                  e.stopPropagation();
                }
          }
          onPointerOver={
            isDragging
              ? undefined
              : (e) => {
                  e.stopPropagation();
                  setHovered(true);
                  setCursor('pointer');
                }
          }
          onPointerOut={
            isDragging
              ? undefined
              : (e) => {
                  e.stopPropagation();
                  setHovered(false);
                  setCursor('auto');
                }
          }
        >
          <planeGeometry args={[boxWidth, boxHeight]} />
          <meshBasicMaterial
            color="#ffffff"
            depthTest={false}
            depthWrite={false}
            side={THREE.DoubleSide}
          />
        </mesh>

        {fontUri && (
          <Text
            position={[0, 0, 0.01]}
            font={fontUri}
            fontSize={fontSize}
            color={textColor}
            anchorX="center"
            anchorY="middle"
            material-depthTest={false}
            material-depthWrite={false}
            material-transparent={true}
            renderOrder={999}
            onClick={isDragging ? undefined : handleTrigger}
            onPointerDown={
              isDragging
                ? undefined
                : (e) => {
                    e.stopPropagation();
                  }
            }
            onPointerUp={
              isDragging
                ? undefined
                : (e) => {
                    e.stopPropagation();
                  }
            }
          >
            {label}
          </Text>
        )}
      </group>
    </Billboard>
  );
}

interface ObjectMeasurements3DProps {
  object: DesignObject;
  allObjects: DesignObject[];
  room3d: Room3dProps;
  origin: [number, number, number];
  activeSide?: MeasurementSide;
  onSelectMeasurement?: (side: MeasurementSide, currentValue: number) => void;
  isDragging?: boolean;
}

export default function ObjectMeasurements3D({
  object,
  allObjects,
  room3d,
  activeSide,
  onSelectMeasurement,
  isDragging,
}: ObjectMeasurements3DProps) {
  const { position, dimensions } = object;
  const [, objY] = position;
  const [objWidth, objHeight] = dimensions;

  const { leftDistance, rightDistance, floorDistance, backDistance } = calculateObjectMeasurements(
    object,
    allObjects,
    room3d
  );

  const measurementHeight = 0.2;
  const textOffsetY = 0.16;
  const textOffsetX = 0.28;
  const localLineY = objHeight / 2;
  const localObjLeft = 0;
  const localObjRight = objWidth;
  const localObjCenterX = objWidth / 2;
  const localObjBottomY = 0;
  const localFloorY = -objY;
  const localZ = 0;

  const measurementElements: React.ReactNode[] = [];

  const MIN_VISIBLE_DISTANCE = 0.005;

  if (leftDistance !== null && leftDistance >= MIN_VISIBLE_DISTANCE) {
    const startX = localObjLeft;
    const endX = localObjLeft - leftDistance;
    const lineColor = activeSide === 'left' ? COLORS.primary : 'black';

    measurementElements.push(
      <Line
        key="left-main"
        points={[
          [startX, localLineY, localZ],
          [endX, localLineY, localZ],
        ]}
        lineWidth={2}
        color={lineColor}
        depthTest={false}
      />,
      <Line
        key="left-tick-up"
        points={[
          [endX, localLineY + measurementHeight / 2, localZ],
          [endX, localLineY - measurementHeight / 2, localZ],
        ]}
        lineWidth={1}
        color={lineColor}
        depthTest={false}
      />,
      <Line
        key="left-tick-down"
        points={[
          [startX, localLineY + measurementHeight / 2, localZ],
          [startX, localLineY - measurementHeight / 2, localZ],
        ]}
        lineWidth={1}
        color={lineColor}
        depthTest={false}
      />,
      <InteractiveMeasurementBadge
        key="left-label"
        position={[(startX + endX) / 2, localLineY + textOffsetY, localZ]}
        value={leftDistance}
        isActive={activeSide === 'left'}
        isDragging={isDragging}
        onSelect={() => onSelectMeasurement?.('left', leftDistance)}
      />
    );
  }

  if (rightDistance !== null && rightDistance >= MIN_VISIBLE_DISTANCE) {
    const startX = localObjRight;
    const endX = localObjRight + rightDistance;
    const lineColor = activeSide === 'right' ? COLORS.primary : 'black';

    measurementElements.push(
      <Line
        key="right-main"
        points={[
          [startX, localLineY, localZ],
          [endX, localLineY, localZ],
        ]}
        lineWidth={2}
        color={lineColor}
        depthTest={false}
      />,
      <Line
        key="right-tick-up"
        points={[
          [endX, localLineY + measurementHeight / 2, localZ],
          [endX, localLineY - measurementHeight / 2, localZ],
        ]}
        lineWidth={1}
        color={lineColor}
        depthTest={false}
      />,
      <Line
        key="right-tick-down"
        points={[
          [startX, localLineY + measurementHeight / 2, localZ],
          [startX, localLineY - measurementHeight / 2, localZ],
        ]}
        lineWidth={1}
        color={lineColor}
        depthTest={false}
      />,
      <InteractiveMeasurementBadge
        key="right-label"
        position={[(startX + endX) / 2, localLineY + textOffsetY, localZ]}
        value={rightDistance}
        isActive={activeSide === 'right'}
        isDragging={isDragging}
        onSelect={() => onSelectMeasurement?.('right', rightDistance)}
      />
    );
  }

  if (floorDistance !== null && floorDistance >= MIN_VISIBLE_DISTANCE) {
    const lineColor = activeSide === 'floor' ? COLORS.primary : 'black';

    measurementElements.push(
      <Line
        key="floor-main"
        points={[
          [localObjCenterX, localObjBottomY, localZ],
          [localObjCenterX, localFloorY, localZ],
        ]}
        lineWidth={2}
        color={lineColor}
        depthTest={false}
      />,
      <Line
        key="floor-tick-left"
        points={[
          [localObjCenterX - 0.1, localObjBottomY, localZ],
          [localObjCenterX + 0.1, localObjBottomY, localZ],
        ]}
        lineWidth={1}
        color={lineColor}
        depthTest={false}
      />,
      <Line
        key="floor-tick-right"
        points={[
          [localObjCenterX - 0.1, localFloorY, localZ],
          [localObjCenterX + 0.1, localFloorY, localZ],
        ]}
        lineWidth={1}
        color={lineColor}
        depthTest={false}
      />,
      <InteractiveMeasurementBadge
        key="floor-label"
        position={[localObjCenterX + textOffsetX, (localObjBottomY + localFloorY) / 2, localZ]}
        value={floorDistance}
        isActive={activeSide === 'floor'}
        isDragging={isDragging}
        onSelect={() => onSelectMeasurement?.('floor', floorDistance)}
      />
    );
  }

  if (backDistance !== null) {
    const lineColor = activeSide === 'back' ? COLORS.primary : 'black';
    const localTopY = objHeight;

    if (backDistance >= MIN_VISIBLE_DISTANCE) {
      measurementElements.push(
        <Line
          key="back-main"
          points={[
            [localObjCenterX, localTopY, 0],
            [localObjCenterX, localTopY, -backDistance],
          ]}
          lineWidth={2}
          color={lineColor}
          depthTest={false}
        />,
        <Line
          key="back-tick-near"
          points={[
            [localObjCenterX - 0.1, localTopY, 0],
            [localObjCenterX + 0.1, localTopY, 0],
          ]}
          lineWidth={1}
          color={lineColor}
          depthTest={false}
        />,
        <Line
          key="back-tick-far"
          points={[
            [localObjCenterX - 0.1, localTopY, -backDistance],
            [localObjCenterX + 0.1, localTopY, -backDistance],
          ]}
          lineWidth={1}
          color={lineColor}
          depthTest={false}
        />,
        <InteractiveMeasurementBadge
          key="back-label"
          position={[localObjCenterX, localTopY + textOffsetY, -backDistance / 2]}
          value={backDistance}
          isActive={activeSide === 'back'}
          isDragging={isDragging}
          onSelect={() => onSelectMeasurement?.('back', backDistance)}
        />
      );
    } else {
      measurementElements.push(
        <InteractiveMeasurementBadge
          key="back-label"
          position={[localObjCenterX, localTopY + textOffsetY, 0]}
          value={backDistance}
          isActive={activeSide === 'back'}
          isDragging={isDragging}
          onSelect={() => onSelectMeasurement?.('back', backDistance)}
        />
      );
    }
  }

  return <>{measurementElements}</>;
}

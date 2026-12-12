import type {
  CounterBacksplashConfig,
  DesignObject,
  GlobalMaterials,
  MaterialOverrides,
} from '../../components/DesignScreen/3dView/DesignObjects';
import type { Room3dProps } from '../../components/DesignScreen/3dView/Room3d';
import { radiansToDegrees } from './schema';

export interface CompactProjectInstance {
  id: string;
  name: string;
  modelId: string;
  version: number;
  position: [number, number, number];
  rotationDeg: number;
  dimensions: [number, number, number];
  materialOverrides?: MaterialOverrides;
  selectedVariants?: Record<string, string | null>;
  parametricValues?: Record<string, number>;
  hidden?: boolean;
  backsplash?: CounterBacksplashConfig;
}

export interface CompactProjectContext {
  contextType: 'project';
  schemaVersion: 1;
  projectId: string | null;
  projectName: string;
  room: Room3dProps;
  globalMaterials: GlobalMaterials;
  defaultHandleType: string | null;
  instances: CompactProjectInstance[];
}

function roundNum(value: number): number {
  return Math.round(value * 10000) / 10000;
}

function roundVec3(vec: [number, number, number]): [number, number, number] {
  return [roundNum(vec[0]), roundNum(vec[1]), roundNum(vec[2])];
}

export function buildCompactProjectContext(input: {
  projectId?: string | null;
  projectName?: string;
  room: Room3dProps;
  objects: DesignObject[];
  globalMaterials: GlobalMaterials;
  defaultHandleType: string | null;
}): CompactProjectContext {
  return {
    contextType: 'project',
    schemaVersion: 1,
    projectId: input.projectId ?? null,
    projectName: input.projectName ?? '',
    room: {
      width: roundNum(input.room.width),
      height: roundNum(input.room.height),
      depth: roundNum(input.room.depth),
      leftWall: input.room.leftWall,
      rightWall: input.room.rightWall,
      walls: {
        back: input.room.walls?.back ? { ...input.room.walls.back } : {},
        left: input.room.walls?.left ? { ...input.room.walls.left } : {},
        right: input.room.walls?.right ? { ...input.room.walls.right } : {},
      },
    },
    globalMaterials: { ...input.globalMaterials },
    defaultHandleType: input.defaultHandleType,
    instances: input.objects.map((obj) => ({
      id: obj.id,
      name: obj.name,
      modelId: obj.modelId,
      version: obj.version,
      position: roundVec3(obj.position),
      rotationDeg: radiansToDegrees(obj.rotation),
      dimensions: roundVec3(obj.dimensions),
      ...(obj.materialOverrides && Object.keys(obj.materialOverrides).length > 0
        ? { materialOverrides: { ...obj.materialOverrides } }
        : {}),
      ...(obj.selectedVariants && Object.keys(obj.selectedVariants).length > 0
        ? { selectedVariants: { ...obj.selectedVariants } }
        : {}),
      ...(obj.parametricValues && Object.keys(obj.parametricValues).length > 0
        ? { parametricValues: { ...obj.parametricValues } }
        : {}),
      ...(obj.hidden ? { hidden: true } : {}),
      ...(obj.backsplash ? { backsplash: { ...obj.backsplash } } : {}),
    })),
  };
}

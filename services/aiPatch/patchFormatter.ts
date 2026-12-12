import type { DesignObject, ObjectTemplate } from '../../components/DesignScreen/3dView/DesignObjects';
import type { AiProjectPatchEnvelope, ProjectPatchAction } from './schema';

export interface PatchFormatContext {
  objects: DesignObject[];
  objectTemplates: ObjectTemplate[];
  materialNameById?: ReadonlyMap<string, string>;
}

function formatVec3(vec: [number, number, number]): string {
  return `(${vec.map((n) => Math.round(n * 100) / 100).join(', ')})`;
}

export function formatProjectPatchAction(
  action: ProjectPatchAction,
  context: PatchFormatContext
): string {
  switch (action.type) {
    case 'update_room': {
      const parts: string[] = [];
      const p = action.patch;
      if (p.width !== undefined) parts.push(`width=${p.width}m`);
      if (p.height !== undefined) parts.push(`height=${p.height}m`);
      if (p.depth !== undefined) parts.push(`depth=${p.depth}m`);
      if (p.leftWall !== undefined) parts.push(`leftWall=${p.leftWall}`);
      if (p.rightWall !== undefined) parts.push(`rightWall=${p.rightWall}`);
      if (p.walls) parts.push(`walls(${Object.keys(p.walls).join(', ')})`);
      return `Update room: ${parts.join(', ') || 'no changes'}`;
    }

    case 'add_instance': {
      const tpl = context.objectTemplates.find((t) => t.id === action.modelId);
      const label = action.name ?? tpl?.name ?? action.modelId;
      const rot = action.rotationDeg !== undefined ? `, rot ${action.rotationDeg}°` : '';
      return `Add "${label}" at ${formatVec3(action.position)}${rot}`;
    }

    case 'update_instance': {
      const obj = context.objects.find((o) => o.id === action.instanceId);
      const label = obj?.name ?? action.instanceId;
      const changes: string[] = [];
      const p = action.patch;
      if (p.name !== undefined) changes.push(`rename -> "${p.name}"`);
      if (p.position !== undefined) changes.push(`pos ${formatVec3(p.position)}`);
      if (p.rotationDeg !== undefined) changes.push(`rot ${p.rotationDeg}°`);
      if (p.parametricValues) {
        const kv = Object.entries(p.parametricValues)
          .map(([k, v]) => `${k}=${v}`)
          .join(', ');
        changes.push(`params(${kv})`);
      }
      if (p.materialOverrides) {
        changes.push(`materials(${Object.keys(p.materialOverrides).length} slot(s))`);
      }
      if (p.selectedVariants) {
        changes.push(`variants(${Object.keys(p.selectedVariants).join(', ')})`);
      }
      if (p.hidden !== undefined) changes.push(p.hidden ? 'hide' : 'show');
      return `Update "${label}": ${changes.join(', ') || 'no changes'}`;
    }

    case 'delete_instance': {
      const obj = context.objects.find((o) => o.id === action.instanceId);
      return `Delete "${obj?.name ?? action.instanceId}"`;
    }

    case 'set_global_materials': {
      const items = Object.entries(action.materials).map(([slot, matId]) => {
        if (matId === null) return `${slot}=clear`;
        const name = context.materialNameById?.get(matId) ?? matId;
        return `${slot}=${name}`;
      });
      return `Set global materials: ${items.join(', ')}`;
    }

    case 'set_default_handle_type': {
      return `Set default handle type: ${action.handleType ?? 'none'}`;
    }
  }
}

export function formatProjectPatchSummary(
  patch: AiProjectPatchEnvelope,
  context: PatchFormatContext
): string[] {
  return patch.actions.map((action) => formatProjectPatchAction(action, context));
}

export type ModelUnit = 'mm' | 'cm' | 'm';

export const DEFAULT_LEGACY_MODEL_UNIT: ModelUnit = 'cm';

export const MODEL_UNIT_SCALE_MAP: Record<ModelUnit, number> = {
  mm: 0.001,
  cm: 0.01,
  m: 1,
};

export function normalizeModelUnit(raw: unknown): ModelUnit | undefined {
  if (typeof raw !== 'string') return undefined;
  const norm = raw.trim().toLowerCase();
  if (norm === 'mm' || norm === 'millimeter' || norm === 'millimeters' || norm === 'milimetro' || norm === 'milimetros') {
    return 'mm';
  }
  if (norm === 'cm' || norm === 'centimeter' || norm === 'centimeters' || norm === 'centimetro' || norm === 'centimetros') {
    return 'cm';
  }
  if (norm === 'm' || norm === 'meter' || norm === 'meters' || norm === 'metro' || norm === 'metros') {
    return 'm';
  }
  return undefined;
}

export function getModelUnitScale(unit?: ModelUnit | null): number {
  const resolved = unit && unit in MODEL_UNIT_SCALE_MAP ? unit : DEFAULT_LEGACY_MODEL_UNIT;
  return MODEL_UNIT_SCALE_MAP[resolved];
}

export function parseModelUnitSegment(raw: unknown): ModelUnit | undefined {
  if (!raw) return undefined;

  if (typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    return normalizeModelUnit(obj.unit ?? obj.modelUnit ?? obj['model-unit']);
  }

  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;

  const direct = normalizeModelUnit(trimmed);
  if (direct) return direct;

  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const parsedJson = JSON.parse(trimmed) as unknown;
      if (parsedJson && typeof parsedJson === 'object') {
        return parseModelUnitSegment(parsedJson);
      }
    } catch {
      return undefined;
    }
  }

  for (const segment of trimmed.split(';')) {
    const seg = segment.trim();
    if (!seg) continue;
    const colonIndex = seg.indexOf(':');
    if (colonIndex === -1) continue;
    const key = seg.slice(0, colonIndex).trim().toLowerCase();
    const val = seg.slice(colonIndex + 1).trim();
    if (key === 'unit' || key === 'model-unit' || key === 'modelunit') {
      const parsed = normalizeModelUnit(val);
      if (parsed) return parsed;
    }
  }

  return undefined;
}

export function serializeModelUnitSegment(unit: ModelUnit | undefined | null): string {
  const normalized = normalizeModelUnit(unit);
  return normalized ? `unit:${normalized}` : '';
}

export function resolveModelUnit(rawProps?: unknown, explicitUnit?: ModelUnit | null): ModelUnit {
  const fromExplicit = normalizeModelUnit(explicitUnit);
  if (fromExplicit) return fromExplicit;
  const fromProps = parseModelUnitSegment(rawProps);
  if (fromProps) return fromProps;
  return DEFAULT_LEGACY_MODEL_UNIT;
}

export function resolveModelUnitScale(rawProps?: unknown, explicitUnit?: ModelUnit | null): number {
  return getModelUnitScale(resolveModelUnit(rawProps, explicitUnit));
}

export function suggestModelUnitFromMaxExtent(maxExtent: number): ModelUnit {
  if (!Number.isFinite(maxExtent) || maxExtent <= 0) {
    return DEFAULT_LEGACY_MODEL_UNIT;
  }
  if (maxExtent > 100) return 'mm';
  if (maxExtent > 5) return 'cm';
  return 'm';
}

export function suggestModelUnitFromBoundingSize(
  size: [number, number, number] | { x: number; y: number; z: number }
): ModelUnit {
  const extents = Array.isArray(size)
    ? [Math.abs(size[0]), Math.abs(size[1]), Math.abs(size[2])]
    : [Math.abs(size.x), Math.abs(size.y), Math.abs(size.z)];
  const finite = extents.filter((v) => Number.isFinite(v) && v > 0);
  if (finite.length === 0) return DEFAULT_LEGACY_MODEL_UNIT;
  return suggestModelUnitFromMaxExtent(Math.max(...finite));
}

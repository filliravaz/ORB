// Parsing for /map-assets/overlays/<system>.json. Pure, with defensive validation: any missing or
// malformed part simply falls back to the built-in defaults.

export interface BeltOverlay {
  id: string;
  name: string;
  parentBodyId: string;
  innerRadiusM: number;
  outerRadiusM: number;
  heightM: number;
  density: number;
}

export interface SystemOverlay {
  /** bodyId -> sidereal day length in hours. */
  dayHours: Record<string, number>;
  belts: BeltOverlay[];
}

/** Used when the overlay file is absent or has no entry for a body. Keys are normalized names. */
export const FALLBACK_DAY_HOURS: Readonly<Record<string, number>> = {
  hurston: 2.48,
  microtech: 4.12,
};

export function normalizeBodyKey(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function finiteNumber(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

export function parseSystemOverlay(raw: unknown): SystemOverlay {
  const out: SystemOverlay = { dayHours: {}, belts: [] };
  if (!raw || typeof raw !== 'object') return out;
  const obj = raw as Record<string, unknown>;

  const rotation = obj.rotation;
  if (rotation && typeof rotation === 'object') {
    for (const [bodyId, entry] of Object.entries(rotation as Record<string, unknown>)) {
      const hours = finiteNumber((entry as { dayHours?: unknown } | null)?.dayHours);
      if (hours !== null && hours > 0) out.dayHours[bodyId] = hours;
    }
  }

  if (Array.isArray(obj.belts)) {
    for (const item of obj.belts as unknown[]) {
      if (!item || typeof item !== 'object') continue;
      const b = item as Record<string, unknown>;
      const inner = finiteNumber(b.innerRadiusM);
      const outer = finiteNumber(b.outerRadiusM);
      if (typeof b.id !== 'string' || inner === null || outer === null || outer <= inner) continue;
      out.belts.push({
        id: b.id,
        name: typeof b.name === 'string' && b.name ? b.name : b.id,
        parentBodyId: typeof b.parentBodyId === 'string' ? b.parentBodyId : '',
        innerRadiusM: inner,
        outerRadiusM: outer,
        heightM: Math.max(0, finiteNumber(b.heightM) ?? 0),
        density: Math.max(0, finiteNumber(b.density) ?? 1),
      });
    }
  }
  return out;
}

/**
 * Day length for a body: overlay value first (by id), then the fallback table by normalized id/name.
 * Returns null when the body does not rotate by data we know about.
 */
export function resolveDayHours(
  overlay: SystemOverlay | null,
  bodyId: string,
  bodyName: string,
): number | null {
  const fromOverlay = overlay?.dayHours[bodyId];
  if (fromOverlay !== undefined) return fromOverlay;
  return (
    FALLBACK_DAY_HOURS[normalizeBodyKey(bodyId)] ??
    FALLBACK_DAY_HOURS[normalizeBodyKey(bodyName)] ??
    null
  );
}

// Pure player-marker helpers shared by the star map and the tactical view. No three.js imports.

export type MarkerKind = 'ship' | 'foot';

export interface Vec3Like {
  x: number;
  y: number;
  z: number;
}

export interface ShipClassEntry {
  file: string;
  lengthM: number;
}

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

/** Ship model when seated in a known ship class; otherwise an on-foot / EVA arrow. */
export function markerKindFor(
  locomotion: string | null | undefined,
  shipClass: string | null | undefined,
): MarkerKind {
  const loco = (locomotion ?? '').trim().toUpperCase();
  const cls = (shipClass ?? '').trim();
  return loco === 'SEATED' && cls.length > 0 ? 'ship' : 'foot';
}

/** Key used to look up a ship class in the index (lower-cased, trimmed). */
export function shipClassKey(shipClass: string): string {
  return shipClass.trim().toLowerCase();
}

/** Telemetry sends (0,0,0) until full 3D coordinates exist; such positions are only approximate. */
export function isZeroCoords(coords: Vec3Like | null | undefined): boolean {
  return !coords || (coords.x === 0 && coords.y === 0 && coords.z === 0);
}

/** Deterministic sunflower offset: index 0 sits on the anchor, later indices spiral outwards. */
export function spreadOffset(index: number, spacingMeters: number): { x: number; y: number } {
  if (!(index > 0) || !(spacingMeters > 0)) return { x: 0, y: 0 };
  const r = spacingMeters * Math.sqrt(index);
  const a = index * GOLDEN_ANGLE;
  return { x: r * Math.cos(a), y: r * Math.sin(a) };
}

/**
 * Gives every approximate player a stable spread index within its anchor group. Ids are sorted so
 * the assignment does not change between frames.
 */
export function assignSpreadIndices(
  entries: ReadonlyArray<{ id: string; anchorKey: string }>,
): Map<string, number> {
  const sorted = [...entries].sort((a, b) =>
    a.anchorKey === b.anchorKey
      ? a.id < b.id ? -1 : a.id > b.id ? 1 : 0
      : a.anchorKey < b.anchorKey ? -1 : 1,
  );
  const counters = new Map<string, number>();
  const out = new Map<string, number>();
  for (const e of sorted) {
    const n = counters.get(e.anchorKey) ?? 0;
    out.set(e.id, n);
    counters.set(e.anchorKey, n + 1);
  }
  return out;
}

/**
 * Forward direction at a surface point for a heading (degrees, 0 = north, positive towards east).
 * `up` is the local surface normal, `pole` the body spin axis. Writes a unit vector into `out`.
 */
export function surfaceForward(
  up: Vec3Like,
  pole: Vec3Like,
  headingDeg: number,
  out: Vec3Like,
): Vec3Like {
  const ul = Math.hypot(up.x, up.y, up.z) || 1;
  const ux = up.x / ul;
  const uy = up.y / ul;
  const uz = up.z / ul;
  const pl = Math.hypot(pole.x, pole.y, pole.z) || 1;
  const px = pole.x / pl;
  const py = pole.y / pl;
  const pz = pole.z / pl;
  // North: pole projected onto the tangent plane (falls back to X at the poles)
  const pd = px * ux + py * uy + pz * uz;
  let nx = px - pd * ux;
  let ny = py - pd * uy;
  let nz = pz - pd * uz;
  let nl = Math.hypot(nx, ny, nz);
  if (nl < 1e-6) {
    nx = 1 - ux * ux;
    ny = -ux * uy;
    nz = -ux * uz;
    nl = Math.hypot(nx, ny, nz) || 1;
  }
  nx /= nl;
  ny /= nl;
  nz /= nl;
  // East: north x up (right-handed; +Z pole at +X gives +Y east)
  const ex = ny * uz - nz * uy;
  const ey = nz * ux - nx * uz;
  const ez = nx * uy - ny * ux;
  const h = (headingDeg * Math.PI) / 180;
  const c = Math.cos(h);
  const s = Math.sin(h);
  const fx = c * nx + s * ex;
  const fy = c * ny + s * ey;
  const fz = c * nz + s * ez;
  const fl = Math.hypot(fx, fy, fz) || 1;
  out.x = fx / fl;
  out.y = fy / fl;
  out.z = fz / fl;
  return out;
}

/** Parses `/map-assets/ships/index.json`; invalid entries are dropped. */
export function parseShipIndex(raw: unknown): Map<string, ShipClassEntry> {
  const out = new Map<string, ShipClassEntry>();
  const classes = (raw as { classes?: unknown } | null)?.classes;
  if (!classes || typeof classes !== 'object') return out;
  for (const [key, value] of Object.entries(classes as Record<string, unknown>)) {
    const v = value as { file?: unknown; lengthM?: unknown } | null;
    if (!v || typeof v.file !== 'string' || !v.file) continue;
    const length = Number(v.lengthM);
    if (!(length > 0)) continue;
    // The index names files from map-assets; the model cache is already inside `ships/`.
    out.set(key.trim().toLowerCase(), { file: v.file.replace(/^ships\//, ''), lengthM: length });
  }
  return out;
}

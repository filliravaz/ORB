/**
 * Pure data model for tactical overlays (lifts and safety zones).
 *
 * Coordinates are in the same frame as module positions in
 * `pois/<id>/manifest.json` (Three.js Y-up, meters, POI-local).
 *
 * No three.js import here: containment math stays plain so it can be tested
 * under `node --experimental-strip-types`.
 */

export type ZoneKind = 'armistice' | 'kill' | 'restricted';
export type ZoneShape = 'sphere' | 'box';
export type Vec3 = { x: number; y: number; z: number };
/** Unit quaternion, [x, y, z, w]. */
export type Quat = { x: number; y: number; z: number; w: number };

export interface ZoneSpec {
  poiId: string;
  kind: ZoneKind;
  shape: ZoneShape;
  center: Vec3;
  /** Sphere radius in meters (sphere shape only). */
  radius: number;
  /** Box half extents in meters (box shape only). */
  halfExtents: Vec3;
  /** Box orientation; identity when absent. */
  quat: Quat | null;
  /** Source tag from the export ("trespass", "restricted-area", "despawn", "greenzone", ...). */
  source: string;
  /** True when the exporter could not pin the volume exactly. */
  approx: boolean;
}

export interface LiftSpec {
  poiId: string;
  position: Vec3;
  /** Stop positions, possibly empty. */
  stops: Vec3[];
}

export interface TacticalOverlayData {
  lifts: LiftSpec[];
  zones: ZoneSpec[];
}

export const EMPTY_OVERLAY_DATA: TacticalOverlayData = { lifts: [], zones: [] };

const ZONE_KINDS: readonly ZoneKind[] = ['armistice', 'kill', 'restricted'];

function finite(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n);
}

/** Accepts `{x,y,z}` or `[x,y,z]`; returns null when malformed. */
export function parseVec3(raw: unknown): Vec3 | null {
  if (Array.isArray(raw)) {
    if (raw.length >= 3 && finite(raw[0]) && finite(raw[1]) && finite(raw[2])) {
      return { x: raw[0], y: raw[1], z: raw[2] };
    }
    return null;
  }
  if (raw && typeof raw === 'object') {
    const o = raw as Record<string, unknown>;
    if (finite(o.x) && finite(o.y) && finite(o.z)) {
      return { x: o.x, y: o.y, z: o.z };
    }
  }
  return null;
}

/**
 * Parses `rotation` as a quaternion `[x,y,z,w]` (4 values) or Euler XYZ
 * radians `[x,y,z]` (3 values). Returns null for identity / unknown input.
 */
export function parseQuat(raw: unknown): Quat | null {
  if (!Array.isArray(raw)) return null;
  if (raw.length === 4 && raw.every(finite)) {
    const [x, y, z, w] = raw as number[];
    const len = Math.hypot(x, y, z, w);
    if (len < 1e-9) return null;
    return { x: x / len, y: y / len, z: z / len, w: w / len };
  }
  if (raw.length === 3 && raw.every(finite)) {
    // Euler XYZ (three.js default order) to quaternion
    const [ax, ay, az] = raw as number[];
    const c1 = Math.cos(ax / 2);
    const c2 = Math.cos(ay / 2);
    const c3 = Math.cos(az / 2);
    const s1 = Math.sin(ax / 2);
    const s2 = Math.sin(ay / 2);
    const s3 = Math.sin(az / 2);
    return {
      x: s1 * c2 * c3 + c1 * s2 * s3,
      y: c1 * s2 * c3 - s1 * c2 * s3,
      z: c1 * c2 * s3 + s1 * s2 * c3,
      w: c1 * c2 * c3 - s1 * s2 * s3,
    };
  }
  return null;
}

/** Tolerant parser: anything malformed or missing is dropped, never thrown. */
export function parseOverlayData(json: unknown): TacticalOverlayData {
  if (!json || typeof json !== 'object') return EMPTY_OVERLAY_DATA;
  const root = json as Record<string, unknown>;

  const lifts: LiftSpec[] = [];
  if (Array.isArray(root.lifts)) {
    for (const item of root.lifts) {
      if (!item || typeof item !== 'object') continue;
      const o = item as Record<string, unknown>;
      const position = parseVec3(o);
      if (typeof o.poiId !== 'string' || !position) continue;
      const stops: Vec3[] = [];
      if (Array.isArray(o.stops)) {
        for (const s of o.stops) {
          const v = parseVec3(s);
          if (v) stops.push(v);
        }
      }
      lifts.push({ poiId: o.poiId, position, stops });
    }
  }

  const zones: ZoneSpec[] = [];
  if (Array.isArray(root.zones)) {
    for (const item of root.zones) {
      if (!item || typeof item !== 'object') continue;
      const o = item as Record<string, unknown>;
      const center = parseVec3(o);
      if (typeof o.poiId !== 'string' || !center) continue;
      if (!ZONE_KINDS.includes(o.kind as ZoneKind)) continue;
      if (o.shape === 'sphere') {
        if (!finite(o.radius) || o.radius <= 0) continue;
        zones.push({
          poiId: o.poiId,
          kind: o.kind as ZoneKind,
          shape: 'sphere',
          center,
          radius: o.radius,
          halfExtents: { x: 0, y: 0, z: 0 },
          quat: null,
          source: typeof o.source === 'string' ? o.source : '',
          approx: o.approx === true,
        });
      } else if (o.shape === 'box') {
        const he = parseVec3(o.halfExtents);
        if (!he || he.x <= 0 || he.y <= 0 || he.z <= 0) continue;
        zones.push({
          poiId: o.poiId,
          kind: o.kind as ZoneKind,
          shape: 'box',
          center,
          radius: 0,
          halfExtents: he,
          quat: parseQuat(o.rotation),
          source: typeof o.source === 'string' ? o.source : '',
          approx: o.approx === true,
        });
      }
    }
  }

  return { lifts, zones };
}

/** Restricted zones tagged as trespass areas: shown as outlines under their own toggle. */
export function isTrespassZone(zone: ZoneSpec): boolean {
  return zone.kind === 'restricted' && zone.source === 'trespass';
}

/** Restricts overlay data to one POI. Returns a new object. */
export function filterOverlayForPoi(
  data: TacticalOverlayData,
  poiId: string | null,
): TacticalOverlayData {
  if (!poiId) return EMPTY_OVERLAY_DATA;
  return {
    lifts: data.lifts.filter((l) => l.poiId === poiId),
    zones: data.zones.filter((z) => z.poiId === poiId),
  };
}

/** Rotates `v` by the inverse of unit quaternion `q` (world -> local). */
function rotateInverse(v: Vec3, q: Quat): Vec3 {
  // Forward rotation is v + 2w(q×v) + 2q×(q×v); the inverse flips the sign of the first term.
  const cx = q.y * v.z - q.z * v.y;
  const cy = q.z * v.x - q.x * v.z;
  const cz = q.x * v.y - q.y * v.x;
  const ccx = q.y * cz - q.z * cy;
  const ccy = q.z * cx - q.x * cz;
  const ccz = q.x * cy - q.y * cx;
  return {
    x: v.x - 2 * q.w * cx + 2 * ccx,
    y: v.y - 2 * q.w * cy + 2 * ccy,
    z: v.z - 2 * q.w * cz + 2 * ccz,
  };
}

/**
 * Pure containment test. Sphere: distance <= radius. Box: point lies within
 * the (optionally rotated) half-extents around `center`. Boundary counts as inside.
 */
export function zoneContainsPoint(zone: ZoneSpec, point: Vec3): boolean {
  const dx = point.x - zone.center.x;
  const dy = point.y - zone.center.y;
  const dz = point.z - zone.center.z;
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(dz)) {
    return false;
  }
  if (zone.shape === 'sphere') {
    return dx * dx + dy * dy + dz * dz <= zone.radius * zone.radius;
  }
  const local = zone.quat
    ? rotateInverse({ x: dx, y: dy, z: dz }, zone.quat)
    : { x: dx, y: dy, z: dz };
  const h = zone.halfExtents;
  return (
    Math.abs(local.x) <= h.x && Math.abs(local.y) <= h.y && Math.abs(local.z) <= h.z
  );
}

/**
 * Appends the 12 edges of a box zone to `out` as flat xyz line-segment pairs
 * (72 numbers), in world space.
 */
export function appendBoxEdges(zone: ZoneSpec, out: number[]): void {
  const h = zone.halfExtents;
  const c = zone.center;
  const corners: Vec3[] = [];
  for (let i = 0; i < 8; i++) {
    const local = {
      x: (i & 1 ? 1 : -1) * h.x,
      y: (i & 2 ? 1 : -1) * h.y,
      z: (i & 4 ? 1 : -1) * h.z,
    };
    const r = zone.quat ? rotateForward(local, zone.quat) : local;
    corners.push({ x: c.x + r.x, y: c.y + r.y, z: c.z + r.z });
  }
  for (let i = 0; i < 8; i++) {
    for (let bit = 1; bit <= 4; bit <<= 1) {
      if (i & bit) continue;
      const a = corners[i];
      const b = corners[i | bit];
      out.push(a.x, a.y, a.z, b.x, b.y, b.z);
    }
  }
}

/**
 * Appends three great-circle rings of a sphere zone to `out` as flat xyz
 * line-segment pairs (`segments` * 3 rings * 2 points * 3 values).
 */
export function appendSphereRings(zone: ZoneSpec, segments: number, out: number[]): void {
  const r = zone.radius;
  const c = zone.center;
  for (let i = 0; i < segments; i++) {
    const a0 = (i / segments) * Math.PI * 2;
    const a1 = ((i + 1) / segments) * Math.PI * 2;
    const c0 = Math.cos(a0) * r;
    const s0 = Math.sin(a0) * r;
    const c1 = Math.cos(a1) * r;
    const s1 = Math.sin(a1) * r;
    // XZ (equator), XY, YZ
    out.push(c.x + c0, c.y, c.z + s0, c.x + c1, c.y, c.z + s1);
    out.push(c.x + c0, c.y + s0, c.z, c.x + c1, c.y + s1, c.z);
    out.push(c.x, c.y + c0, c.z + s0, c.x, c.y + c1, c.z + s1);
  }
}

/** Rotates `v` by unit quaternion `q` (local -> world). */
function rotateForward(v: Vec3, q: Quat): Vec3 {
  const tx = 2 * (q.y * v.z - q.z * v.y);
  const ty = 2 * (q.z * v.x - q.x * v.z);
  const tz = 2 * (q.x * v.y - q.y * v.x);
  return {
    x: v.x + q.w * tx + (q.y * tz - q.z * ty),
    y: v.y + q.w * ty + (q.z * tx - q.x * tz),
    z: v.z + q.w * tz + (q.x * ty - q.y * tx),
  };
}

/** Ids of kill zones that contain at least one of the given points, keyed by point id. */
export function killZoneOccupants(
  zones: readonly ZoneSpec[],
  points: ReadonlyArray<{ id: string; position: Vec3 }>,
): string[] {
  const killZones = zones.filter((z) => z.kind === 'kill');
  if (killZones.length === 0) return [];
  const ids: string[] = [];
  for (const p of points) {
    if (killZones.some((z) => zoneContainsPoint(z, p.position))) ids.push(p.id);
  }
  return ids;
}

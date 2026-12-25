import type { CatalogPoiEntry, PoiSummaryData } from '../../types/assets.ts';
import type { TerrainModRect } from '../terrain/terrainWorker.ts';
import type { Float64Vec3 } from './ReferenceFrameResolver.ts';

export const DEFAULT_POI_STREAM_RADIUS_METERS = 60_000;
export const MAX_DETAILED_POI_RENDER_RADIUS_METERS = 80_000;
export const DEFAULT_FALLBACK_POI_FLY_DISTANCE_METERS = 4_000_000;
export const DEFAULT_DETAILED_POI_FLY_DISTANCE_METERS = 1_500;
export const DEFAULT_DETAILED_LANDING_ZONE_FLY_DISTANCE_METERS = 25_000;

/**
 * Normalizes a POI id or display name for resilient matching across
 * universe JSON and `catalog.json`.
 */
export function normalizePoiKey(value: string | undefined): string {
  if (!value) return '';
  return value
    .trim()
    .toLowerCase()
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ');
}

interface CatalogIndex {
  byId: Map<string, CatalogPoiEntry>;
  /** null: several entries share the name, so it identifies none of them. */
  byName: Map<string, CatalogPoiEntry | null>;
}

const catalogIndexes = new WeakMap<ReadonlyArray<CatalogPoiEntry>, CatalogIndex>();

function catalogIndexOf(catalogPois: ReadonlyArray<CatalogPoiEntry>): CatalogIndex {
  let index = catalogIndexes.get(catalogPois);
  if (!index) {
    index = { byId: new Map(), byName: new Map() };
    for (const entry of catalogPois) {
      if (!entry.hasDetailedModel) continue;
      const id = entry.id.trim().toLowerCase();
      if (!index.byId.has(id)) index.byId.set(id, entry);
      const name = normalizePoiKey(entry.name);
      if (name) index.byName.set(name, index.byName.has(name) ? null : entry);
    }
    catalogIndexes.set(catalogPois, index);
  }
  return index;
}

/** What a POI is matched by. The place is optional: an unknown one rules nothing out. */
export type CatalogPoiQuery = Pick<PoiSummaryData, 'id' | 'name'> &
  Partial<Pick<PoiSummaryData, 'systemId' | 'parentBodyId'>>;

/** Whether both ids are known and name different places. */
function differs(a: string | null | undefined, b: string | null | undefined): boolean {
  return !!a && !!b && a.trim().toLowerCase() !== b.trim().toLowerCase();
}

/**
 * Matches a SimpleView POI against `catalog.pois` entries that have
 * `hasDetailedModel === true`. Exact id match takes priority over normalized name,
 * and a name only counts in the same system and on the same body, as far as both are known.
 * The array is indexed on first use: do not change it afterwards.
 */
export function matchCatalogPoi(
  poi: CatalogPoiQuery,
  catalogPois: ReadonlyArray<CatalogPoiEntry> | undefined,
): CatalogPoiEntry | null {
  if (!catalogPois || catalogPois.length === 0) return null;
  const { byId, byName } = catalogIndexOf(catalogPois);
  const exact = byId.get(poi.id.trim().toLowerCase());
  if (exact) return exact;
  const named = byName.get(normalizePoiKey(poi.name));
  if (!named || differs(named.systemId, poi.systemId) || differs(named.parentBodyId, poi.parentBodyId)) {
    return null;
  }
  return named;
}

export interface SurfacePlacementResult {
  radialDir: Float64Vec3;
  surfacePos: Float64Vec3;
  distanceFromCenterMeters: number;
}

/**
 * Computes a grounded world-space placement and outward surface normal
 * for a POI relative to its parent celestial body.
 */
export function computeSurfacePlacement(
  poiWorldPos: Float64Vec3,
  parentBodyPos: Float64Vec3,
  parentBodyRadiusMeters: number,
  groundOffsetMeters = 0,
): SurfacePlacementResult {
  const dx = poiWorldPos.x - parentBodyPos.x;
  const dy = poiWorldPos.y - parentBodyPos.y;
  const dz = poiWorldPos.z - parentBodyPos.z;
  const dist = Math.hypot(dx, dy, dz);

  if (dist < 1e-3) {
    const r = Math.max(0, parentBodyRadiusMeters) + groundOffsetMeters;
    return {
      radialDir: { x: 0, y: 1, z: 0 },
      surfacePos: {
        x: parentBodyPos.x,
        y: parentBodyPos.y + r,
        z: parentBodyPos.z,
      },
      distanceFromCenterMeters: r,
    };
  }

  const nx = dx / dist;
  const ny = dy / dist;
  const nz = dz / dist;
  const targetRadius = Math.max(dist, Math.max(0, parentBodyRadiusMeters)) + groundOffsetMeters;

  return {
    radialDir: { x: nx, y: ny, z: nz },
    surfacePos: {
      x: parentBodyPos.x + nx * targetRadius,
      y: parentBodyPos.y + ny * targetRadius,
      z: parentBodyPos.z + nz * targetRadius,
    },
    distanceFromCenterMeters: targetRadius,
  };
}

/**
 * Determines whether a detailed 3D POI model should be streamed at the current camera distance.
 * Detailed models are never streamed beyond `maxSelectedRadiusMeters` (even when selected)
 * so orbiting outside a planet costs zero background GLB loads and zero draw calls.
 */
export function shouldStreamDetailedPoi(
  distanceMeters: number,
  isSelected: boolean,
  streamRadiusMeters = DEFAULT_POI_STREAM_RADIUS_METERS,
  maxSelectedRadiusMeters = MAX_DETAILED_POI_RENDER_RADIUS_METERS,
): boolean {
  if (!Number.isFinite(distanceMeters)) return false;
  if (distanceMeters > maxSelectedRadiusMeters) return false;
  if (isSelected) return true;
  return distanceMeters <= streamRadiusMeters;
}

/**
 * Computes an appropriate camera flight distance in meters for a POI.
 * Detailed models zoom smoothly to ~3.5x bounding sphere radius so buildings are visible.
 */
export function computePoiFlyDistanceMeters(
  hasDetailedModel: boolean,
  boundingRadiusMeters?: number | null,
  category?: string,
): number {
  if (!hasDetailedModel) {
    return DEFAULT_FALLBACK_POI_FLY_DISTANCE_METERS;
  }
  if (
    typeof boundingRadiusMeters === 'number' &&
    Number.isFinite(boundingRadiusMeters) &&
    boundingRadiusMeters > 0
  ) {
    return Math.min(Math.max(boundingRadiusMeters * 3.5, 250), 25_000);
  }
  if ((category ?? '').trim().toLowerCase() === 'landingzone') {
    return DEFAULT_DETAILED_LANDING_ZONE_FLY_DISTANCE_METERS;
  }
  return DEFAULT_DETAILED_POI_FLY_DISTANCE_METERS;
}

/**
 * Checks whether a manifest-level `rotationQuat` `[x, y, z, w]` is actually in
 * Three.js Y-up planet-body space (its rotated `+Y` axis agrees with the outward
 * surface normal). Prevents raw SC Z-up quaternions from flipping facilities underground.
 */
export function shouldUseManifestRotationQuat(
  manifestQuat: readonly [number, number, number, number] | undefined,
  radialDir: Float64Vec3,
): boolean {
  if (!manifestQuat || manifestQuat.length !== 4) return false;
  const [x, y, z, w] = manifestQuat;
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) || !Number.isFinite(w)) {
    return false;
  }
  const len = Math.hypot(x, y, z, w);
  if (len < 1e-6) return false;
  const nx = x / len;
  const ny = y / len;
  const nz = z / len;
  const nw = w / len;
  // Rotate (0, 1, 0) by normalized quaternion (nx, ny, nz, nw)
  const upX = 2 * (nx * ny - nw * nz);
  const upY = 1 - 2 * (nx * nx + nz * nz);
  const upZ = 2 * (ny * nz + nw * nx);
  const dot = upX * radialDir.x + upY * radialDir.y + upZ * radialDir.z;
  return dot > 0.75;
}

/**
 * Computes the vertical shift (meters along local `+Y`) needed to seat a module's
 * bounding-box bottom flush onto the sampled terrain height under its center.
 */
export function computeModuleGroundShiftMeters(
  modulePivotDistMeters: number,
  bodyRadiusMeters: number,
  terrainHeightMeters: number,
  pivotAboveBottomMeters: number,
): number {
  const desiredPivotDist = bodyRadiusMeters + terrainHeightMeters + pivotAboveBottomMeters;
  return desiredPivotDist - modulePivotDistMeters;
}

/** Mods that are in only one of the two lists: the ground changes around these. */
export function changedTerrainMods(prev: TerrainModRect[], next: TerrainModRect[]): TerrainModRect[] {
  const key = (m: TerrainModRect) => [...m.center, m.radius, m.targetHeight, m.falloff].join();
  const before = new Set(prev.map(key));
  const after = new Set(next.map(key));
  return [...prev.filter((m) => !after.has(key(m))), ...next.filter((m) => !before.has(key(m)))];
}

/** Whether a mod can reach a tile, given the tile's bounding sphere in body-fixed metres. */
export function terrainModTouchesTile(
  mod: TerrainModRect,
  bodyRadiusMeters: number,
  tileCenter: { x: number; y: number; z: number },
  tileRadiusMeters: number,
): boolean {
  // Mods are measured on the body sphere, so compare there and ignore how high the tile is.
  const s = bodyRadiusMeters / (Math.hypot(tileCenter.x, tileCenter.y, tileCenter.z) || 1);
  const gap = Math.hypot(
    tileCenter.x * s - mod.center[0],
    tileCenter.y * s - mod.center[1],
    tileCenter.z * s - mod.center[2],
  );
  return gap <= mod.radius + tileRadiusMeters * Math.max(1, s) * 1.02;
}

export interface PoiFlatteningBasin {
  innerRadius: number;
  apron: number;
  totalRadius: number;
  falloff: number;
}

/**
 * Computes the terrain flattening basin radii for a grounded POI.
 * Returns `null` when real Star Citizen eco terrain tiles are loaded (`hasEcoTiles`)
 * so no synthetic circular seam is stamped over real heightmaps. When eco data is
 * unavailable, landing zones stay clamped to their downtown core (`11.5 km` inner,
 * `4 km` apron) and auto-footprint expansion applies only to small `outpost` sites.
 */
export function computePoiFlatteningBasin(
  category: string | undefined,
  manifestBoundingRadiusMeters?: number | null,
  loadedFootprintMeters?: number | null,
  hasEcoTiles = false,
): PoiFlatteningBasin | null {
  if (hasEcoTiles) return null;

  const norm = (category ?? '').trim().toLowerCase();
  let innerRadius: number;
  let apron: number;

  if (norm === 'landingzone') {
    innerRadius = 11_500;
    apron = 4_000;
  } else if (norm === 'outpost') {
    const clearance = 1_000;
    const manifestInner =
      typeof manifestBoundingRadiusMeters === 'number' &&
      Number.isFinite(manifestBoundingRadiusMeters) &&
      manifestBoundingRadiusMeters > 0
        ? manifestBoundingRadiusMeters + clearance
        : 0;
    const footprintInner =
      typeof loadedFootprintMeters === 'number' &&
      Number.isFinite(loadedFootprintMeters) &&
      loadedFootprintMeters > 0
        ? loadedFootprintMeters + clearance
        : 0;
    innerRadius = Math.max(600, manifestInner, footprintInner);
    apron = Math.max(2_500, innerRadius * 0.6);
  } else {
    const clearance = 1_000;
    const manifestInner =
      typeof manifestBoundingRadiusMeters === 'number' &&
      Number.isFinite(manifestBoundingRadiusMeters) &&
      manifestBoundingRadiusMeters > 0
        ? manifestBoundingRadiusMeters + clearance
        : 0;
    innerRadius = Math.max(1_500, manifestInner);
    apron = Math.max(2_500, innerRadius * 0.6);
  }

  const totalRadius = innerRadius + apron;
  const falloff = Math.min(0.95, Math.max(0.05, apron / totalRadius));
  return { innerRadius, apron, totalRadius, falloff };
}

/**
 * Resolves a path from `terrain/index.json` or a body terrain metadata JSON
 * relative to `${baseUrl}/terrain/`, without double-prefixing `terrain/terrain/`.
 */
export function resolveTerrainAssetUrl(baseUrl: string, rawPath: string): string {
  const base = baseUrl.replace(/\/+$/, '');
  const trimmed = rawPath.trim().replace(/^\/+/, '');
  if (trimmed.startsWith('terrain/')) {
    return `${base}/${trimmed}`;
  }
  return `${base}/terrain/${trimmed}`;
}

/**
 * Level ground under a small place: an outpost, or a `poi` such as a cave or bunker. The game flattens terrain to the container origin
 * there and our heightmaps do not, which leaves buildings floating or buried.
 * Null for cities and stations, and for places too big to be one flat pad.
 */
export function outpostPad(
  modules: ReadonlyArray<{ position: readonly number[]; category?: string }> | undefined,
): { radius: number; apron: number } | null {
  if (!modules?.length || modules.some((m) => !/^(outpost|poi|bunker)$/i.test(m.category ?? ''))) {
    return null;
  }
  const reach = Math.max(...modules.map((m) => Math.hypot(m.position[0], m.position[2])));
  return reach > 600 ? null : { radius: reach + 80, apron: 150 };
}

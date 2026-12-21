export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export const SURFACE_POI_PROXIMITY_FACTOR = 3.5;
export const SURFACE_POI_HEMISPHERE_DOT = 0.1;

const MAJOR_POI_CATEGORIES = new Set([
  'station',
  'commarray',
  'landingzone',
  'jumppoint',
]);

export function isSurfacePoiCategory(category: string | undefined): boolean {
  return !MAJOR_POI_CATEGORIES.has((category ?? '').trim().toLowerCase());
}

export function isSurfacePoi(
  category: string | undefined,
  parentBodyKind: string | undefined,
): boolean {
  if (parentBodyKind !== 'planet' && parentBodyKind !== 'moon') return false;
  return isSurfacePoiCategory(category);
}

export function shouldShowSurfacePoi(
  poiWorldPos: Vec3,
  bodyWorldPos: Vec3,
  bodyRadiusMeters: number,
  cameraWorldPos: Vec3,
  proximityFactor = SURFACE_POI_PROXIMITY_FACTOR,
  minHemisphereDot = SURFACE_POI_HEMISPHERE_DOT,
): boolean {
  const cx = cameraWorldPos.x - bodyWorldPos.x;
  const cy = cameraWorldPos.y - bodyWorldPos.y;
  const cz = cameraWorldPos.z - bodyWorldPos.z;
  const camDistSq = cx * cx + cy * cy + cz * cz;
  const maxDist = Math.max(1, bodyRadiusMeters) * proximityFactor;
  if (camDistSq > maxDist * maxDist) return false;

  const px = poiWorldPos.x - bodyWorldPos.x;
  const py = poiWorldPos.y - bodyWorldPos.y;
  const pz = poiWorldPos.z - bodyWorldPos.z;
  const pLen = Math.hypot(px, py, pz);
  const cLen = Math.sqrt(camDistSq);
  if (pLen < 1e-6 || cLen < 1e-6) return true;

  const dot = (px * cx + py * cy + pz * cz) / (pLen * cLen);
  return dot > minHemisphereDot;
}

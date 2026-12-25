import type { CelestialBodyData, PoiSummaryData } from '../../types/assets.ts';
import { poiFrameOf } from '../shared/poiTaxonomy.ts';
import { isSpinningBodyKind } from './bodyFrame.ts';

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export const SURFACE_POI_PROXIMITY_FACTOR = 3.5;
export const SURFACE_POI_HEMISPHERE_DOT = 0.1;

/** Minor POIs show once the camera is within this many radii of their body (or of the POI itself). */
export const BODY_REVEAL_RADII = 40;
/** Same rule for POIs of the star or of deep space, as a fraction of the system radius. */
export const DEEP_SPACE_REVEAL_FRACTION = 0.05;

/**
 * True when the POI is fixed to its planet's or moon's ground and turns with it. A POI inside
 * another one says nothing about the ground, so it is judged by altitude.
 */
export function isGroundedPoi(
  poi: Pick<PoiSummaryData, 'frameType' | 'position'>,
  parent: Pick<CelestialBodyData, 'kind' | 'radiusMeters' | 'position'> | null | undefined,
): boolean {
  if (!parent || !isSpinningBodyKind(parent.kind)) return false;
  const frame = poiFrameOf(poi, parent);
  return (frame === 'interior' ? poiFrameOf({ position: poi.position }, parent) : frame) === 'surface';
}

export interface PoiDisclosureInput {
  /** POI_TYPE_INFO.major: worth showing at system zoom. */
  major: boolean;
  selected: boolean;
  /** null without an active filter, otherwise whether the filter contains the POI. */
  inFilter: boolean | null;
  parentSelected: boolean;
  /** Radius of the parent planet or moon; 0 for POIs of the star or of deep space. */
  bodyRadiusMeters: number;
  bodyDistanceMeters: number;
  poiDistanceMeters: number;
  systemRadiusMeters: number;
}

/** Progressive disclosure: which POIs are worth showing from here, before any occlusion test. */
export function isPoiDisclosed(p: PoiDisclosureInput): boolean {
  if (p.selected) return true;
  if (p.inFilter !== null) return p.inFilter;
  if (p.major || p.parentSelected) return true;
  if (!(p.bodyRadiusMeters > 0)) {
    return p.poiDistanceMeters < p.systemRadiusMeters * DEEP_SPACE_REVEAL_FRACTION;
  }
  // The POI's own distance matters for those parked far away from their body.
  const reach = p.bodyRadiusMeters * BODY_REVEAL_RADII;
  return p.bodyDistanceMeters < reach || p.poiDistanceMeters < reach;
}

/**
 * Returns true when a POI's bounding sphere would project to fewer than `minPixelRadius` pixels.
 * `pixelScale` is `viewportHeightPx / (2 * tan(fovRad / 2))`; `radiusMeters` and `distanceMeters`
 * must share units. Independent of world scale, so it can be evaluated before scene transforms.
 */
export function isPoiTooSmallOnScreen(
  radiusMeters: number,
  distanceMeters: number,
  pixelScale: number,
  minPixelRadius: number,
): boolean {
  if (!(radiusMeters > 0)) return true;
  const dist = Math.max(1e-3, distanceMeters);
  return (radiusMeters * pixelScale) / dist < minPixelRadius;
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
  const pLen = Math.sqrt(px * px + py * py + pz * pz);
  const cLen = Math.sqrt(camDistSq);
  if (pLen < 1e-6 || cLen < 1e-6) return true;

  const dot = (px * cx + py * cy + pz * cz) / (pLen * cLen);
  return dot > minHemisphereDot;
}

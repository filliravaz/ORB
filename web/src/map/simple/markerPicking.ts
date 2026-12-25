import type { Matrix4 } from 'three';

/** A drawn marker. `view` is relative to the camera, in scene units. */
export interface PickableMarker {
  view: { x: number; y: number; z: number };
  /** Length of `view`. */
  viewDist: number;
}

/** Sphere relative to the camera, in scene units. */
export interface OccluderSphere {
  x: number;
  y: number;
  z: number;
  radius: number;
}

/** True when the sphere stands between the camera (at the origin) and the point. */
export function isBehindSphere(p: PickableMarker['view'], s: OccluderSphere): boolean {
  const c = s.x * s.x + s.y * s.y + s.z * s.z - s.radius * s.radius;
  if (c <= 0) return false; // camera inside
  const a = p.x * p.x + p.y * p.y + p.z * p.z;
  const b = p.x * s.x + p.y * s.y + p.z * s.z;
  const disc = b * b - a * c;
  if (b <= 0 || disc <= 0) return false;
  return (b - Math.sqrt(disc)) / a < 1;
}

/**
 * Marker nearest to a screen point (pixels from the top left), within a pixel tolerance.
 * `viewProjection` expects camera-relative positions. Occluders are only tested for candidates.
 */
export function pickNearestMarker<T extends PickableMarker>(
  markers: readonly T[],
  viewProjection: Matrix4,
  width: number,
  height: number,
  px: number,
  py: number,
  tolerancePx: number,
  occluders: readonly OccluderSphere[],
): T | null {
  const e = viewProjection.elements;
  let best: T | null = null;
  let bestSq = tolerancePx * tolerancePx;
  for (const marker of markers) {
    const { x, y, z } = marker.view;
    const w = e[3] * x + e[7] * y + e[11] * z + e[15];
    if (w <= 0) continue;
    const sx = (((e[0] * x + e[4] * y + e[8] * z + e[12]) / w) * 0.5 + 0.5) * width - px;
    const sy = (0.5 - ((e[1] * x + e[5] * y + e[9] * z + e[13]) / w) * 0.5) * height - py;
    const distSq = sx * sx + sy * sy;
    if (distSq > bestSq || (best && distSq === bestSq && marker.viewDist >= best.viewDist)) continue;
    if (occluders.some((s) => isBehindSphere(marker.view, s))) continue;
    best = marker;
    bestSq = distSq;
  }
  return best;
}

import type * as THREE from 'three';

/** A manifest may raise the triangle cap, up to 8x; it is fetched JSON, so anything but a finite number is ignored. */
export function poiTriangleCap(budget: number, requested: unknown): number {
  return Number.isFinite(requested) ? Math.min(Math.max(budget, requested as number), budget * 8) : budget;
}

/** Triangles one streamed batch draws, counting every instance. */
export function countDrawnTriangles(root: THREE.Object3D): number {
  let triangles = 0;
  root.traverse((obj) => {
    const mesh = obj as THREE.InstancedMesh;
    if (!mesh.isMesh) return;
    const corners = mesh.geometry.getIndex()?.count ?? mesh.geometry.getAttribute('position')?.count ?? 0;
    triangles += Math.floor(corners / 3) * (mesh.isInstancedMesh ? mesh.count : 1);
  });
  return triangles;
}

export interface PoiResidencyCandidate {
  id: string;
  /** False for a POI kept only as a cache: out of drawing range, next to be dropped. */
  wanted: boolean;
  selected: boolean;
  loaded: boolean;
  distanceMeters: number;
  /** When it was last wanted. */
  lastWantedMs: number;
  /** Triangles it draws, or drew the last time it was loaded; 0 when never loaded. */
  triangles: number;
}

/**
 * Ids that may stay loaded (or start loading) under the caps shared by all POIs: the selected one,
 * then the nearest, then cached ones from most to least recently wanted.
 */
export function planPoiResidency(
  candidates: readonly PoiResidencyCandidate[],
  maxTriangles: number,
  maxPois: number,
): Set<string> {
  // A loaded POI counts as a little nearer, so two at equal distance do not keep swapping.
  const distance = (c: PoiResidencyCandidate) => (c.selected ? -1 : c.distanceMeters * (c.loaded ? 0.8 : 1));
  const ranked = [...candidates].sort((a, b) => {
    if (a.wanted !== b.wanted) return a.wanted ? -1 : 1;
    return a.wanted ? distance(a) - distance(b) : b.lastWantedMs - a.lastWantedMs;
  });
  const keep = new Set<string>();
  let used = 0;
  for (const c of ranked) {
    if (keep.size >= maxPois) break;
    // The first always stays: a POI on its own is already capped while it streams
    if (keep.size > 0 && used + c.triangles > maxTriangles) continue;
    used += c.triangles;
    keep.add(c.id);
  }
  return keep;
}

/** Download rank of a POI: near before far, and in front of the camera before beside or behind it. */
export function poiDownloadOrder(
  offset: { x: number; y: number; z: number },
  viewDir?: { x: number; y: number; z: number },
): number {
  const distance = Math.hypot(offset.x, offset.y, offset.z);
  if (!viewDir) return distance;
  // distance * (2 - cos): 1x straight ahead, 2x beside, 3x behind
  return 2 * distance - (offset.x * viewDir.x + offset.y * viewDir.y + offset.z * viewDir.z);
}

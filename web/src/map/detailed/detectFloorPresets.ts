import * as THREE from 'three';
import type { FloorPreset } from './HeightSliceController';

export interface FloorDetectionOptions {
  /** Histogram bucket height in meters (default: 0.5). */
  binSize?: number;
  /** Minimum upward normal Y component to count as a floor surface (default: 0.85). */
  minNormalY?: number;
  /** Minimum vertical separation between distinct detected floors in meters (default: 2.5). */
  minFloorSeparation?: number;
  /** Offset above detected floor elevation where the horizontal clip plane cuts (default: 2.4). */
  cutOffsetMeters?: number;
  /** Maximum number of floor presets to return excluding "All" (default: 6). */
  maxFloors?: number;
  /** Upper bound on triangles sampled across all meshes, keeping detection cheap on huge POIs (default: 1.5M). */
  maxTotalTriangles?: number;
}

interface FloorPeak {
  elevation: number;
  weight: number;
}

const INTERIOR_CATEGORIES = new Set([
  'interior',
  'underground',
  'sublevel',
  'bunker',
]);

function isUnderInteriorNode(obj: THREE.Object3D): boolean {
  let curr: THREE.Object3D | null = obj;
  while (curr) {
    const cat = String(curr.userData?.__orbModuleCategory ?? '').toLowerCase();
    if (INTERIOR_CATEGORIES.has(cat)) return true;
    curr = curr.parent;
  }
  return false;
}

function isTerrainMesh(obj: THREE.Object3D): boolean {
  let curr: THREE.Object3D | null = obj;
  while (curr) {
    if (curr.userData?.__orbTerrainMesh === true) return true;
    curr = curr.parent;
  }
  return false;
}

/**
 * Detects horizontal floor/deck elevations from upward-facing triangles in a
 * loaded POI Three.js group and returns `FloorPreset`s ready for
 * `HeightSliceController.configureBounds`.
 *
 * When any module is tagged as interior (`category: "interior"` /
 * `"underground"` / `"sublevel"` / `"bunker"`), detection runs **only** on
 * those interior meshes so exterior hulls, pylons, roofs, and terrain cannot
 * skew the floor histogram.
 *
 * Returns `undefined` when no meaningful horizontal surfaces are found so the
 * caller can fall back to bounding-box percentage presets.
 */
export function detectFloorPresets(
  root: THREE.Object3D,
  bounds?: { minY: number; maxY: number },
  options?: FloorDetectionOptions,
): FloorPreset[] | undefined {
  const binSize = options?.binSize ?? 0.5;
  const minNormalY = options?.minNormalY ?? 0.85;
  const minFloorSeparation = options?.minFloorSeparation ?? 2.5;
  const cutOffsetMeters = options?.cutOffsetMeters ?? 2.4;
  const maxFloors = options?.maxFloors ?? 6;
  const maxTotalTriangles = options?.maxTotalTriangles ?? 1_500_000;

  root.updateMatrixWorld(true);

  // Prefer interior-only meshes (matching how loot-verse.com/map isolates
  // indoor decks from station exteriors and planet terrain).
  const interiorMeshes: THREE.Mesh[] = [];
  const structuralMeshes: THREE.Mesh[] = [];

  root.traverse((obj) => {
    if (!(obj as THREE.Mesh).isMesh) return;
    if (isTerrainMesh(obj)) return;
    const mesh = obj as THREE.Mesh;
    structuralMeshes.push(mesh);
    if (isUnderInteriorNode(mesh)) {
      interiorMeshes.push(mesh);
    }
  });

  const targetMeshes =
    interiorMeshes.length > 0 ? interiorMeshes : structuralMeshes;
  if (targetMeshes.length === 0) {
    return undefined;
  }

  const histogram = new Map<number, number>();
  let totalFloorArea = 0;

  const v0 = new THREE.Vector3();
  const v1 = new THREE.Vector3();
  const v2 = new THREE.Vector3();
  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();
  const cross = new THREE.Vector3();

  // Safety cap for extremely dense meshes so loading stays responsive
  const MAX_TRIANGLES_PER_MESH = 120_000;

  let totalTriangles = 0;
  for (const mesh of targetMeshes) {
    const pos = mesh.geometry?.getAttribute('position');
    if (!pos || pos.count < 3) continue;
    const index = mesh.geometry.getIndex();
    totalTriangles += Math.floor((index ? index.count : pos.count) / 3);
  }
  // Sample uniformly across the whole POI when its total triangle count exceeds the global cap
  const globalStride =
    totalTriangles > maxTotalTriangles ? Math.ceil(totalTriangles / maxTotalTriangles) : 1;

  for (const mesh of targetMeshes) {
    const geom = mesh.geometry;
    const pos = geom?.getAttribute('position');
    if (!pos || pos.count < 3) continue;

    const index = geom.getIndex();
    const triCount = Math.floor((index ? index.count : pos.count) / 3);
    if (triCount <= 0) continue;

    const stride = Math.max(
      globalStride,
      triCount > MAX_TRIANGLES_PER_MESH ? Math.ceil(triCount / MAX_TRIANGLES_PER_MESH) : 1,
    );
    const mat = mesh.matrixWorld;

    for (let t = 0; t < triCount; t += stride) {
      const i0 = index ? index.getX(t * 3) : t * 3;
      const i1 = index ? index.getX(t * 3 + 1) : t * 3 + 1;
      const i2 = index ? index.getX(t * 3 + 2) : t * 3 + 2;

      v0.fromBufferAttribute(pos, i0).applyMatrix4(mat);
      v1.fromBufferAttribute(pos, i1).applyMatrix4(mat);
      v2.fromBufferAttribute(pos, i2).applyMatrix4(mat);

      e1.subVectors(v1, v0);
      e2.subVectors(v2, v0);
      cross.crossVectors(e1, e2);

      const doubleArea = cross.length();
      if (doubleArea < 1e-4) continue;

      const ny = cross.y / doubleArea;
      // Only upward-facing nearly-horizontal surfaces (actual floors/decks)
      if (ny < minNormalY) continue;

      const area = doubleArea * 0.5 * stride;
      const cy = (v0.y + v1.y + v2.y) / 3;
      const bin = Math.round(cy / binSize);

      histogram.set(bin, (histogram.get(bin) ?? 0) + area);
      totalFloorArea += area;
    }
  }

  if (histogram.size === 0 || totalFloorArea <= 0) {
    return undefined;
  }

  // Smooth histogram lightly with [0.25, 0.5, 0.25] kernel to merge near-coplanar trim
  const smoothed = new Map<number, number>();
  for (const [bin, area] of histogram.entries()) {
    smoothed.set(bin - 1, (smoothed.get(bin - 1) ?? 0) + area * 0.25);
    smoothed.set(bin, (smoothed.get(bin) ?? 0) + area * 0.5);
    smoothed.set(bin + 1, (smoothed.get(bin + 1) ?? 0) + area * 0.25);
  }

  let maxWeight = 0;
  for (const weight of smoothed.values()) {
    if (weight > maxWeight) maxWeight = weight;
  }
  if (maxWeight <= 0) return undefined;

  // Greedy non-maximum suppression by descending smoothed floor area
  const sortedBins = Array.from(smoothed.entries())
    .filter(([, weight]) => weight >= maxWeight * 0.12)
    .sort((a, b) => b[1] - a[1]);

  const peaks: FloorPeak[] = [];
  for (const [bin, weight] of sortedBins) {
    const elevation = bin * binSize;
    const tooClose = peaks.some(
      (p) => Math.abs(p.elevation - elevation) < minFloorSeparation,
    );
    if (tooClose) continue;

    // Refine peak elevation using weighted average of raw bins within ±1 bin
    let wSum = 0;
    let ySum = 0;
    for (let d = -1; d <= 1; d++) {
      const w = histogram.get(bin + d) ?? 0;
      if (w > 0) {
        wSum += w;
        ySum += w * (bin + d) * binSize;
      }
    }
    const refinedElevation = wSum > 0 ? ySum / wSum : elevation;

    peaks.push({ elevation: refinedElevation, weight });
    if (peaks.length >= maxFloors) break;
  }

  if (peaks.length === 0) return undefined;

  // Order peaks from bottom (lowest Y) to top (highest Y) for floor numbering,
  // then reverse so the UI displays top-to-bottom like existing presets.
  peaks.sort((a, b) => a.elevation - b.elevation);

  const safeMaxY =
    bounds && Number.isFinite(bounds.maxY) ? bounds.maxY : Infinity;
  const safeMinY =
    bounds && Number.isFinite(bounds.minY) ? bounds.minY : -Infinity;

  const floorPresets: FloorPreset[] = peaks.map((peak, idx) => {
    const floorNumber = idx + 1;
    const rawCut = peak.elevation + cutOffsetMeters;
    const cutY = Number(
      Math.max(safeMinY, Math.min(safeMaxY, rawCut)).toFixed(1),
    );
    return {
      id: `floor-${floorNumber}`,
      label: `Floor ${floorNumber} (${peak.elevation.toFixed(0)}m)`,
      elevation: cutY,
    };
  });

  floorPresets.reverse();

  return [{ id: 'all', label: 'All', elevation: null }, ...floorPresets];
}

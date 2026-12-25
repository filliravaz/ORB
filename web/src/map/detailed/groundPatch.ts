// Ground patch under a POI, built in the POI's local frame with the star map's height rules.
// Pure math (runs in a worker and in tests).

import { octEncode, type Vec3Tuple } from '../terrain/cubeSphere.ts';
import {
  lutTerrainColor,
  sampleModifiedTerrainHeightAtDir,
  type TerrainEcoParams,
  type TerrainEcoTileInput,
  type TerrainHeightmapInput,
  type TerrainLutInput,
  type TerrainRandomOffsetInput,
  type TerrainSplatInput,
} from '../terrain/terrainWorker.ts';
import { shouldUseManifestRotationQuat } from '../simple/groundedPoiHelpers.ts';

export interface GroundBody {
  radius: number;
  heightmap: TerrainHeightmapInput;
  splat: TerrainSplatInput | null;
  randomOffset: TerrainRandomOffsetInput | null;
  ecoTiles: ReadonlyArray<TerrainEcoTileInput | null> | null;
  ecoParams: TerrainEcoParams | null;
  luts: TerrainLutInput | null;
  frozenOcean: boolean;
}

export interface GroundPoi {
  origin: { x: number; y: number; z: number };
  rotationQuat?: readonly [number, number, number, number];
  /** Flattened to the POI datum inside `radius`, blending back to terrain over `apron`. */
  pad?: { radius: number; apron: number } | null;
  /** Local [x, z] of structures far from the origin, which need fine ground too. */
  focus?: ReadonlyArray<readonly [number, number]>;
}

type Quat = [number, number, number, number];

/** Same orientation rule as the star map: manifest quaternion if it points up, else +Y onto the normal. */
export function poiFrameQuat(poi: GroundPoi): Quat {
  const { x, y, z } = poi.origin;
  const len = Math.hypot(x, y, z) || 1;
  const up = { x: x / len, y: y / len, z: z / len };
  const q = poi.rotationQuat;
  if (q && shouldUseManifestRotationQuat(q, up)) {
    const n = Math.hypot(...q);
    return [q[0] / n, q[1] / n, q[2] / n, q[3] / n];
  }
  // Shortest arc from (0,1,0) to `up` (Three.js setFromUnitVectors)
  let out: Quat = [up.z, 0, -up.x, up.y + 1];
  if (up.y + 1 < 1e-8) out = [1, 0, 0, 0];
  const n = Math.hypot(...out);
  return [out[0] / n, out[1] / n, out[2] / n, out[3] / n];
}

export function rotateByQuat(q: Quat, x: number, y: number, z: number): Vec3Tuple {
  const [qx, qy, qz, qw] = q;
  const tx = 2 * (qy * z - qz * y);
  const ty = 2 * (qz * x - qx * z);
  const tz = 2 * (qx * y - qy * x);
  return [
    x + qw * tx + qy * tz - qz * ty,
    y + qw * ty + qz * tx - qx * tz,
    z + qw * tz + qx * ty - qy * tx,
  ];
}

export interface GroundPatch {
  positions: Float32Array;
  normals: Uint8Array;
  colors: Uint8Array;
  indices: Uint32Array;
  /** Flat water surface on the same grid; absent when no vertex is below the ocean level. */
  water: Float32Array | null;
  /** Body centre expressed in the POI frame, negated (`planetPos = local + tileOrigin`). */
  tileOrigin: Vec3Tuple;
  /** Altitude of the POI frame's origin above the body radius, in metres. */
  originAltitude: number;
  /** Lowest and highest altitude of the whole body, in metres. */
  heightRange: [number, number];
  /** Ground height (local Y, metres) under the POI origin. */
  groundY: number;
}

export const GROUND_SEGMENTS = 384;

/**
 * Grid coordinates along one axis. Alone, spacing is cubic: fine at the origin, coarse at
 * the rim. With `focus`, spacing is also fine around those coordinates.
 */
export function groundAxis(halfSize: number, segments: number, focus: readonly number[] = []): number[] {
  if (focus.length === 0) {
    return Array.from({ length: segments + 1 }, (_, i) => {
      const t = (i / segments) * 2 - 1;
      return halfSize * (0.15 * t + 0.85 * t * t * t);
    });
  }
  const centres = [0, ...focus].sort((a, b) => a - b);
  let nearest = 0;
  const steps = segments * 16;
  const dx = (2 * halfSize) / steps;
  const sum = [0];
  for (let s = 0; s < steps; s += 1) {
    const x = -halfSize + (s + 0.5) * dx;
    // x only grows, so the closest centre only ever moves forward through the sorted list.
    while (nearest < centres.length - 1 && Math.abs(x - centres[nearest + 1]) <= Math.abs(x - centres[nearest])) {
      nearest += 1;
    }
    const near = Math.abs(x - centres[nearest]);
    sum.push(sum[s] + dx / Math.min(12 + 0.08 * near, 400));
  }
  let s = 0;
  return Array.from({ length: segments + 1 }, (_, i) => {
    const want = (i / segments) * sum[steps];
    while (s < steps - 1 && sum[s + 1] < want) s += 1;
    return -halfSize + (s + (want - sum[s]) / (sum[s + 1] - sum[s])) * dx;
  });
}

export function buildGroundPatch(
  body: GroundBody,
  poi: GroundPoi,
  halfSizeMeters: number,
  oceanLevel: number | null = null,
  segments = GROUND_SEGMENTS,
): GroundPatch {
  const R = body.radius;
  const quat = poiFrameQuat(poi);
  const inv: Quat = [-quat[0], -quat[1], -quat[2], quat[3]];
  const o = poi.origin;
  const originLen = Math.hypot(o.x, o.y, o.z);
  const up: Vec3Tuple = [o.x / originLen, o.y / originLen, o.z / originLen];
  const heightAt = (dir: Vec3Tuple): number => {
    const h = sampleModifiedTerrainHeightAtDir(
      body.heightmap, dir, R, false, undefined,
      body.splat, body.randomOffset, body.ecoTiles, body.ecoParams,
    );
    return body.frozenOcean && h < 0 ? 0 : h;
  };
  // Structures keep the game's own altitude; without eco tiles the star map seats them on the sample.
  const placedRadius = body.ecoTiles?.some(Boolean) ? originLen : R + heightAt(up);
  const center: Vec3Tuple = [up[0] * placedRadius, up[1] * placedRadius, up[2] * placedRadius];

  const side = segments + 1;
  const count = side * side;
  const positions = new Float32Array(count * 3);
  const water = oceanLevel === null ? null : new Float32Array(count * 3);
  const heights = new Float64Array(count);
  const lats = new Float32Array(count);
  let submerged = false;

  const xs = groundAxis(halfSizeMeters, segments, poi.focus?.map((f) => f[0]));
  const zs = groundAxis(halfSizeMeters, segments, poi.focus?.map((f) => f[1]));
  const toLocal = (dir: Vec3Tuple, radius: number): Vec3Tuple =>
    rotateByQuat(inv, dir[0] * radius - center[0], dir[1] * radius - center[1], dir[2] * radius - center[2]);

  for (let j = 0; j < side; j += 1) {
    for (let i = 0; i < side; i += 1) {
      const k = j * side + i;
      const p = rotateByQuat(quat, xs[i], 0, zs[j]);
      const x = center[0] + p[0];
      const y = center[1] + p[1];
      const z = center[2] + p[2];
      const len = Math.hypot(x, y, z);
      const dir: Vec3Tuple = [x / len, y / len, z / len];
      let h = heightAt(dir);
      if (poi.pad) {
        const t = Math.min(1, Math.max(0, (Math.hypot(xs[i], zs[j]) - poi.pad.radius) / poi.pad.apron));
        h += (placedRadius - R - h) * (1 - t * t * (3 - 2 * t));
      }
      heights[k] = h;
      lats[k] = Math.abs(dir[1]);
      positions.set(toLocal(dir, R + h), k * 3);
      if (water && oceanLevel !== null) {
        if (h < oceanLevel) submerged = true;
        water.set(toLocal(dir, R + oceanLevel), k * 3);
      }
    }
  }

  const tileOrigin = rotateByQuat(inv, center[0], center[1], center[2]);
  const normals = new Uint8Array(count * 2);
  const colors = new Uint8Array(count * 4).fill(255);
  const luts = body.luts?.nearColorGloss && body.luts.bedrockColorGloss ? body.luts : null;
  for (let j = 0; j < side; j += 1) {
    for (let i = 0; i < side; i += 1) {
      const k = j * side + i;
      const l = (j * side + Math.max(0, i - 1)) * 3;
      const r = (j * side + Math.min(segments, i + 1)) * 3;
      const d = (Math.max(0, j - 1) * side + i) * 3;
      const u = (Math.min(segments, j + 1) * side + i) * 3;
      const ax = positions[u] - positions[d];
      const ay = positions[u + 1] - positions[d + 1];
      const az = positions[u + 2] - positions[d + 2];
      const bx = positions[r] - positions[l];
      const by = positions[r + 1] - positions[l + 1];
      const bz = positions[r + 2] - positions[l + 2];
      let nx = ay * bz - az * by;
      let ny = az * bx - ax * bz;
      let nz = ax * by - ay * bx;
      const n = Math.hypot(nx, ny, nz) || 1;
      nx /= n;
      ny /= n;
      nz /= n;
      normals.set(octEncode(nx, ny, nz), k * 2);
      if (luts) {
        const rx = positions[k * 3] + tileOrigin[0];
        const ry = positions[k * 3 + 1] + tileOrigin[1];
        const rz = positions[k * 3 + 2] + tileOrigin[2];
        const upDot = (nx * rx + ny * ry + nz * rz) / Math.hypot(rx, ry, rz);
        colors.set(
          lutTerrainColor(heights[k], lats[k], upDot, luts, body.ecoParams, body.frozenOcean),
          k * 4,
        );
      }
    }
  }

  const indices = new Uint32Array(segments * segments * 6);
  let w = 0;
  for (let j = 0; j < segments; j += 1) {
    for (let i = 0; i < segments; i += 1) {
      const a = j * side + i;
      const b = a + 1;
      const c = a + side;
      // Counter-clockwise seen from +Y, so the ground is invisible from underneath
      indices.set([a, c, b, b, c, c + 1], w);
      w += 6;
    }
  }

  return {
    positions,
    normals,
    colors,
    indices,
    water: submerged ? water : null,
    tileOrigin,
    originAltitude: placedRadius - R,
    heightRange: [
      body.heightmap.heightBias ?? 0,
      (body.heightmap.heightBias ?? 0) + body.heightmap.heightScale,
    ],
    groundY: toLocal(up, poi.pad ? placedRadius : R + heightAt(up))[1],
  };
}


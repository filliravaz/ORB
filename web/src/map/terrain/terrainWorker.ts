import {
  cubeFaceUvToUnitDir,
  dirToHemiUv,
  dirToSphericalUv,
  encodeSignedRadialDelta,
  getTileOrigin,
  getTileUvBounds,
  octEncode,
  packMorphUint32,
  quantizePos16,
  TILE_SEGMENTS,
  type CubeFace,
  type Vec3Tuple,
} from './cubeSphere.ts';

export interface TerrainHeightmapInput {
  data: Uint16Array | Float32Array;
  width: number;
  height: number;
  heightScale: number;
  heightBias?: number;
}

export interface TerrainSplatInput {
  data: Uint8Array;
  width: number;
  height: number;
  /** Byte stride per pixel (1 for raw eco index, 4 for Star Citizen RGBA8 `.ale` splatMap). Default: 1. */
  stride?: number;
  /** Channel offset within each pixel (Star Citizen uses channel 2, `val >> 4`). Default: 0. */
  channelOffset?: number;
}

export interface TerrainRandomOffsetInput {
  data: Uint8Array;
  width: number;
  height: number;
  /** 1 for R8 (1D offset), 2 for RG8 (2D offset). */
  channels: 1 | 2;
}

export interface TerrainEcoTileInput {
  data: Uint16Array;
  width: number;
  height: number;
}

export interface TerrainEcoParams {
  scaleH: number;
  scaleG: number;
  fractalScale: number;
  negOff: number;
  offsets2d: boolean;
  bedrockSlopeCutoff: number;
}

export interface TerrainLutInput {
  /** 128×128 RGBA8 near color/gloss LUT from `.ale`. */
  nearColorGloss?: Uint8Array;
  /** 128×128 RGBA8 bedrock color/gloss LUT from `.ale`. */
  bedrockColorGloss?: Uint8Array;
  size?: number;
}

export interface TerrainModRect {
  /** Center position in planet-local meters. */
  center: Vec3Tuple;
  /** Half-extent radius in meters on the tangent plane. */
  radius: number;
  /** Target elevation delta in meters relative to planet radius. */
  targetHeight: number;
  /** Blend falloff fraction `[0..1]` inside `radius`. Default: 0.35. */
  falloff?: number;
}

export interface TerrainTileRequest {
  id: string;
  face: CubeFace;
  level: number;
  i: number;
  j: number;
  radius: number;
  /** Cells per tile edge (`N`). Defaults to `TILE_SEGMENTS` (256 -> 257 verts, 259 ring). */
  segments?: number;
  heightmap?: TerrainHeightmapInput;
  splat?: TerrainSplatInput;
  hemi?: boolean;
  mods?: TerrainModRect[];
  /** Spatial grid cell size in meters for `mods`. Default: 2000. */
  modCellSizeMeters?: number;
  /** Emit optional RGBA vertex colors derived from elevation, slope, & real SC LUTs. Default: false. */
  includeColors?: boolean;
  lowColor?: Vec3Tuple;
  highColor?: Vec3Tuple;
  ecoParams?: TerrainEcoParams;
  randomOffset?: TerrainRandomOffsetInput;
  ecoTiles?: ReadonlyArray<TerrainEcoTileInput | null>;
  luts?: TerrainLutInput;
  /** Brighten flat low-lying basin floors into icy white-blue (e.g. microTech frozen lakes). */
  frozenOcean?: boolean;
}

export interface TerrainInitBodyMessage {
  t: 'initBody';
  bodyId: string;
  heightmap: Uint16Array | Float32Array;
  width: number;
  height: number;
  radius: number;
  minHeight: number;
  maxHeight: number;
  hemi: boolean;
  /** Optional flattening/modification rects cached with the body across all LOD tiles. */
  mods?: TerrainModRect[];
  /** Spatial grid cell size in meters for `mods`. Default: 2000. */
  modCellSizeMeters?: number;
  /** Real Star Citizen splat map (`globalSplatXY`/`splatMap`) from `.ale`. */
  splat?: TerrainSplatInput;
  /** Real Star Citizen random offset map (`randomOffsetXY`/`randomOffset`) from `.ale`. */
  randomOffset?: TerrainRandomOffsetInput;
  /** Real Star Citizen `tSphere` ecosystem height/blending parameters from `.ale`. */
  ecoParams?: TerrainEcoParams;
  /** Real Star Citizen ecosystem heightmap tiles (`*_displ.r16`). */
  ecoTiles?: ReadonlyArray<TerrainEcoTileInput | null>;
  /** Real Star Citizen `nearColorGlossLUT` & `bedrockColorGlossLUT` from `.ale`. */
  luts?: TerrainLutInput;
  /** Brighten flat low-lying basin floors into icy white-blue (e.g. microTech frozen lakes). */
  frozenOcean?: boolean;
}

export interface TerrainSetModsMessage {
  t: 'setMods';
  mods: TerrainModRect[];
}

export type TerrainWorkerMessage = TerrainInitBodyMessage | TerrainSetModsMessage | TerrainTileRequest;

export interface TerrainTileResult {
  id: string;
  face: CubeFace;
  level: number;
  i: number;
  j: number;
  segments: number;
  vertsPerSide: number;
  origin: Vec3Tuple;
  boxMin: Vec3Tuple;
  boxSize: Vec3Tuple;
  hMin: number;
  hMax: number;
  morphScale: number;
  posQ: Uint16Array;
  octNrm: Uint8Array;
  morph: Uint32Array;
  colors?: Uint8Array;
}

interface ModGrid {
  cellSize: number;
  cells: Map<string, TerrainModRect[]>;
  oversized: TerrainModRect[];
}

/** Grid per mod list, so POI sampling and tile building blend overlapping mods in the same order. */
const modGridCache = new WeakMap<TerrainModRect[], ModGrid | null>();

function modGridFor(mods: TerrainModRect[]): ModGrid | null {
  let grid = modGridCache.get(mods);
  if (grid === undefined) {
    grid = buildModGrid(mods, 2000);
    modGridCache.set(mods, grid);
  }
  return grid;
}

function buildModGrid(mods: TerrainModRect[] | undefined, cellSize: number): ModGrid | null {
  if (!mods || mods.length === 0) return null;
  const cells = new Map<string, TerrainModRect[]>();
  const oversized: TerrainModRect[] = [];
  const inv = 1 / Math.max(1, cellSize);

  for (const mod of mods) {
    const minX = Math.floor((mod.center[0] - mod.radius) * inv);
    const maxX = Math.floor((mod.center[0] + mod.radius) * inv);
    const minY = Math.floor((mod.center[1] - mod.radius) * inv);
    const maxY = Math.floor((mod.center[1] + mod.radius) * inv);
    const minZ = Math.floor((mod.center[2] - mod.radius) * inv);
    const maxZ = Math.floor((mod.center[2] + mod.radius) * inv);

    // Avoid blowing up the cell map for very large modifiers; check them directly as a fallback
    const count = (maxX - minX + 1) * (maxY - minY + 1) * (maxZ - minZ + 1);
    if (count > 512) {
      oversized.push(mod);
      continue;
    }

    for (let gx = minX; gx <= maxX; gx += 1) {
      for (let gy = minY; gy <= maxY; gy += 1) {
        for (let gz = minZ; gz <= maxZ; gz += 1) {
          const key = `${gx},${gy},${gz}`;
          let bucket = cells.get(key);
          if (!bucket) {
            bucket = [];
            cells.set(key, bucket);
          }
          bucket.push(mod);
        }
      }
    }
  }

  return cells.size > 0 || oversized.length > 0 ? { cellSize, cells, oversized } : null;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0 || 1)));
  return t * t * (3 - 2 * t);
}

function catmullRom(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return (
    0.5 *
    (2 * p1 +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3)
  );
}

/**
 * Bicubic Catmull-Rom heightmap sampler (wraps horizontally in `u`, clamps vertically in `v`).
 * Eliminates flat-faceted pyramid slopes and diagonal bilinear creases on coarse grids.
 */
export function sampleBicubicHeightmap(hm: TerrainHeightmapInput, u: number, v: number): number {
  const w = hm.width;
  const h = hm.height;
  if (w < 1 || h < 1) return 0;

  // Wrap horizontally (longitude), clamp vertically (latitude) — corner-aligned `u*w, v*h`
  // to match Star Citizen's `ground_gen.js` global heightmap sampling.
  const fu = (((u % 1) + 1) % 1) * w;
  const fv = Math.min(h - 1, Math.max(0, v * h));

  const x1 = Math.floor(fu) % w;
  const tx = fu - Math.floor(fu);
  const x0 = (x1 - 1 + w) % w;
  const x2 = (x1 + 1) % w;
  const x3 = (x1 + 2) % w;

  const y1 = Math.floor(fv);
  const ty = fv - y1;
  const y0 = Math.max(0, y1 - 1);
  const y2 = Math.min(h - 1, y1 + 1);
  const y3 = Math.min(h - 1, y1 + 2);

  const isU16 = hm.data instanceof Uint16Array;
  const norm = isU16 ? 1 / 65535 : 1;

  const r0Off = y0 * w;
  const r1Off = y1 * w;
  const r2Off = y2 * w;
  const r3Off = y3 * w;

  const c0 = catmullRom(
    hm.data[r0Off + x0] * norm,
    hm.data[r0Off + x1] * norm,
    hm.data[r0Off + x2] * norm,
    hm.data[r0Off + x3] * norm,
    tx,
  );
  const c1 = catmullRom(
    hm.data[r1Off + x0] * norm,
    hm.data[r1Off + x1] * norm,
    hm.data[r1Off + x2] * norm,
    hm.data[r1Off + x3] * norm,
    tx,
  );
  const c2 = catmullRom(
    hm.data[r2Off + x0] * norm,
    hm.data[r2Off + x1] * norm,
    hm.data[r2Off + x2] * norm,
    hm.data[r2Off + x3] * norm,
    tx,
  );
  const c3 = catmullRom(
    hm.data[r3Off + x0] * norm,
    hm.data[r3Off + x1] * norm,
    hm.data[r3Off + x2] * norm,
    hm.data[r3Off + x3] * norm,
    tx,
  );

  const val = Math.min(1, Math.max(0, catmullRom(c0, c1, c2, c3, ty)));
  return val * hm.heightScale + (hm.heightBias ?? 0);
}

/**
 * Samples a heightmap in meters along a unit direction vector using the same
 * projection (`spherical` or `hemi`) and bicubic Catmull-Rom filter as `generateTerrainTile`.
 */
export function sampleHeightmapAtDir(
  hm: TerrainHeightmapInput,
  dir: Vec3Tuple,
  hemi = false,
): number {
  const uv = hemi
    ? dirToHemiUv(dir[0], dir[1], dir[2])
    : dirToSphericalUv(dir[0], dir[1], dir[2]);
  return sampleBicubicHeightmap(hm, uv[0], uv[1]);
}

function quintic(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

const ECO_HEIGHT_RANGE_METERS = 2000;

/**
 * Corner-aligned bilinear sampler for a square tileable ecosystem displacement map
 * (`uint16` LE in `[0, 65535]`). Matches Star Citizen / `ground_gen.js` `bilin()`.
 * Returns normalized height in `[0, 1]`.
 */
function sampleEcoTileBilinear(tile: TerrainEcoTileInput, x: number, y: number): number {
  const w = tile.width;
  const h = tile.height;
  if (w < 1 || h < 1) return 0;
  const x0f = Math.floor(x);
  const y0f = Math.floor(y);
  const fx = x - x0f;
  const fy = y - y0f;
  const x0 = ((x0f % w) + w) % w;
  const y0 = ((y0f % h) + h) % h;
  const x1 = (x0 + 1) % w;
  const y1 = (y0 + 1) % h;
  const r0 = y0 * w;
  const r1 = y1 * w;
  const a = tile.data[r0 + x0] * (1 - fx) + tile.data[r0 + x1] * fx;
  const b = tile.data[r1 + x0] * (1 - fx) + tile.data[r1 + x1] * fx;
  return (a * (1 - fy) + b * fy) / 65535;
}

function readSplatEcoIndex(splat: TerrainSplatInput, x: number, y: number): number {
  const w = splat.width;
  const h = splat.height;
  const cx = ((x % w) + w) % w;
  const cy = Math.min(h - 1, Math.max(0, y));
  const stride = splat.stride ?? 1;
  const ch = splat.channelOffset ?? 0;
  const raw = splat.data[(cy * w + cx) * stride + ch];
  return stride === 4 ? raw >> 4 : raw;
}

function readRandomOffset2D(
  ro: TerrainRandomOffsetInput | null,
  x: number,
  y: number,
  offsets2d: boolean,
): [number, number] {
  if (!ro || ro.width < 1 || ro.height < 1) return [0, 0];
  const cx = ((x % ro.width) + ro.width) % ro.width;
  const cy = Math.min(ro.height - 1, Math.max(0, y));
  const base = (cy * ro.width + cx) * ro.channels;
  const b = ro.data[base];
  if (offsets2d) {
    if (ro.channels === 2) {
      return [b * 0.00390625, ro.data[base + 1] * 0.00390625];
    }
    return [(b & 15) * 0.0625, (b >> 4) * 0.0625];
  }
  const off = b * 0.00390625;
  return [off, off];
}

/**
 * Evaluates Star Citizen's Planet Tech v4 4-cell quintic-blended ecosystem height offset
 * from real extracted `splatMap`, `randomOffset`, and little-endian `*_displ.r16` tiles.
 * Matches the verified `ground_gen.js` (`exe 5.0 sub_142AD9210`) formula:
 * - `tile = splat.height / fractalScale`
 * - `equatorial = local(u * 2 * tile, v * tile)`
 * - `polar = local(sx * tile * kk, sy * tile * kk)` with `blend = saturate(scZ^2 * 10 - 1.5)`
 * - `loc = sum(w_c * (bilin(eco) - 0.5) * 2000)` returned as `loc * scaleG`
 */
export function sampleEcoHeight(
  dir: Vec3Tuple,
  u: number,
  v: number,
  splat: TerrainSplatInput | null,
  ro: TerrainRandomOffsetInput | null,
  ecoTiles: ReadonlyArray<TerrainEcoTileInput | null> | null,
  params: TerrainEcoParams | null,
): number {
  if (!splat || !ecoTiles || ecoTiles.length === 0 || !params) return 0;

  const w = splat.width;
  const h = splat.height;
  const px = Math.abs(u * w);
  const py = Math.abs(v * h);
  const ix = Math.trunc(px);
  const iy = Math.trunc(py);
  const wx = quintic(px - ix);
  const wy = quintic(py - iy);
  const x0 = ((ix % w) + w) % w;
  const x1 = (x0 + 1) % w;
  const y0 = Math.min(Math.max(iy, 0), h - 1);
  const y1 = Math.min(y0 + 1, h - 1);

  const xs = [x0, x1, x0, x1];
  const ys = [y0, y0, y1, y1];
  const ws = [
    (1 - wx) * (1 - wy),
    wx * (1 - wy),
    (1 - wx) * wy,
    wx * wy,
  ];

  const eI = [0, 0, 0, 0];
  const oX = [0, 0, 0, 0];
  const oY = [0, 0, 0, 0];
  for (let c = 0; c < 4; c += 1) {
    eI[c] = readSplatEcoIndex(splat, xs[c], ys[c]);
    const [ox, oy] = readRandomOffset2D(ro, xs[c], ys[c], params.offsets2d);
    oX[c] = ox;
    oY[c] = oy;
  }

  const tile = h / Math.max(1e-6, params.fractalScale);
  const evalLocal = (ux: number, uy: number): number => {
    let acc = 0;
    for (let c = 0; c < 4; c += 1) {
      const cw = ws[c];
      if (cw <= 1e-6) continue;
      const eco = ecoTiles[eI[c]];
      if (!eco) continue;
      const val = sampleEcoTileBilinear(eco, (ux + oX[c]) * eco.width, (uy + oY[c]) * eco.height);
      acc += (val - 0.5) * ECO_HEIGHT_RANGE_METERS * cw;
    }
    return acc;
  };

  // Convert Three.js Y-up unit direction to Star Citizen Z-up (scX = x, scY = -z, scZ = y)
  const scX = dir[0];
  const scY = -dir[2];
  const scZ = dir[1];
  const blend = Math.min(1, Math.max(0, scZ * scZ * 10 - 1.5));
  const kk = params.offsets2d ? 1.11 : 1.0;

  let loc = 0;
  if (blend < 1) {
    loc += evalLocal(u * 2 * tile, v * tile) * (1 - blend);
  }
  if (blend > 0) {
    const denom = 1 + Math.abs(scZ);
    const sx = (scX / denom) * 0.5 + 0.5;
    const sy = (scY / denom) * 0.5 + 0.5;
    loc += evalLocal(sx * tile * kk, sy * tile * kk) * blend;
  }

  return loc * params.scaleG;
}

function sampleSplatByte(splat: TerrainSplatInput | undefined, u: number, v: number): number {
  if (!splat || splat.width < 1 || splat.height < 1) return 0;
  const fu = (((u % 1) + 1) % 1) * splat.width;
  const fv = Math.min(splat.height - 1, Math.max(0, v * (splat.height - 1)));
  const x = Math.floor(fu) % splat.width;
  const y = Math.floor(fv);
  const stride = splat.stride ?? 1;
  const ch = splat.channelOffset ?? 0;
  return splat.data[(y * splat.width + x) * stride + ch] / 255;
}

function sampleLutRgba(
  lut: Uint8Array,
  size: number,
  u: number,
  v: number,
  out: [number, number, number],
): void {
  const x = Math.min(size - 1, Math.max(0, Math.round(u * (size - 1))));
  const y = Math.min(size - 1, Math.max(0, Math.round(v * (size - 1))));
  const off = (y * size + x) * 4;
  out[0] = lut[off];
  out[1] = lut[off + 1];
  out[2] = lut[off + 2];
}

/** RGB (0..255) from the `.ale` near/bedrock LUTs for one terrain vertex. */
export function lutTerrainColor(
  heightMeters: number,
  latAbs: number,
  upDot: number,
  luts: TerrainLutInput,
  eco: TerrainEcoParams | null | undefined,
  frozenOcean: boolean,
): [number, number, number] {
  const lutSize = luts.size ?? 128;
  const scaleH = eco?.scaleH ?? 4000;
  const elevNorm = Math.min(1, Math.max(0, (heightMeters + (eco?.negOff ?? 0) * scaleH) / Math.max(1, scaleH)));
  const tempU = Math.min(1, Math.max(0, 1 - latAbs * 0.7 - elevNorm * 0.3));
  const humV = Math.min(1, Math.max(0, 1 - elevNorm * 0.65));
  const nearRgb: [number, number, number] = [0, 0, 0];
  const bedRgb: [number, number, number] = [0, 0, 0];
  sampleLutRgba(luts.nearColorGloss as Uint8Array, lutSize, tempU, humV, nearRgb);
  sampleLutRgba(luts.bedrockColorGloss as Uint8Array, lutSize, tempU, humV, bedRgb);
  const slope = 1 - Math.min(1, Math.max(0, upDot));
  const cutoff = eco?.bedrockSlopeCutoff ?? 0.293;
  const rockMix = smoothstep(cutoff * 0.6, cutoff * 1.4, slope);
  const rgb: [number, number, number] = [
    nearRgb[0] + (bedRgb[0] - nearRgb[0]) * rockMix,
    nearRgb[1] + (bedRgb[1] - nearRgb[1]) * rockMix,
    nearRgb[2] + (bedRgb[2] - nearRgb[2]) * rockMix,
  ];
  if (frozenOcean) {
    const iceMix =
      (1 - smoothstep(0.26, 0.31, elevNorm)) * (1 - smoothstep(cutoff * 0.2, cutoff * 0.85, slope));
    if (iceMix > 0) {
      rgb[0] += (208 - rgb[0]) * iceMix;
      rgb[1] += (226 - rgb[1]) * iceMix;
      rgb[2] += (244 - rgb[2]) * iceMix;
    }
  }
  return rgb;
}

function modBlendWeight(
  px: number,
  py: number,
  pz: number,
  mod: TerrainModRect,
): number {
  const dx = px - mod.center[0];
  const dy = py - mod.center[1];
  const dz = pz - mod.center[2];
  const dist = Math.hypot(dx, dy, dz);
  if (dist >= mod.radius) return 0;

  const falloff = Math.min(0.99, Math.max(0.01, mod.falloff ?? 0.35));
  const inner = mod.radius * (1 - falloff);
  return 1 - smoothstep(inner, mod.radius, dist);
}

function applyModsWithWeight(
  baseHeight: number,
  px: number,
  py: number,
  pz: number,
  modGrid: ModGrid | null,
): { height: number; weight: number } {
  if (!modGrid) return { height: baseHeight, weight: 0 };
  const inv = 1 / modGrid.cellSize;
  const key = `${Math.floor(px * inv)},${Math.floor(py * inv)},${Math.floor(pz * inv)}`;
  const bucket = modGrid.cells.get(key);

  let h = baseHeight;
  let maxW = 0;
  if (bucket) {
    for (let m = 0; m < bucket.length; m += 1) {
      const mod = bucket[m];
      const w = modBlendWeight(px, py, pz, mod);
      if (w > 0) {
        h += (mod.targetHeight - h) * w;
        if (w > maxW) maxW = w;
      }
    }
  }
  for (let m = 0; m < modGrid.oversized.length; m += 1) {
    const mod = modGrid.oversized[m];
    const w = modBlendWeight(px, py, pz, mod);
    if (w > 0) {
      h += (mod.targetHeight - h) * w;
      if (w > maxW) maxW = w;
    }
  }
  return { height: h, weight: maxW };
}

/**
 * Evaluates the exact terrain height (bicubic global heightmap + real SC ecosystem
 * blending + flattening `mods` basins) at a unit direction vector. Used by both
 * `generateTerrainTile` and POI grounding so buildings sit flush to the exact meter.
 */
export function sampleModifiedTerrainHeightAtDir(
  hm: TerrainHeightmapInput,
  dir: Vec3Tuple,
  radius: number,
  hemi = false,
  mods?: TerrainModRect[],
  splat?: TerrainSplatInput | null,
  randomOffset?: TerrainRandomOffsetInput | null,
  ecoTiles?: ReadonlyArray<TerrainEcoTileInput | null> | null,
  ecoParams?: TerrainEcoParams | null,
): number {
  const uv = hemi
    ? dirToHemiUv(dir[0], dir[1], dir[2])
    : dirToSphericalUv(dir[0], dir[1], dir[2]);
  let h = sampleBicubicHeightmap(hm, uv[0], uv[1]);
  const ecoH = sampleEcoHeight(
    dir,
    uv[0],
    uv[1],
    splat ?? null,
    randomOffset ?? null,
    ecoTiles ?? null,
    ecoParams ?? null,
  );
  h += ecoH;

  const px = dir[0] * radius;
  const py = dir[1] * radius;
  const pz = dir[2] * radius;
  return mods?.length ? applyModsWithWeight(h, px, py, pz, modGridFor(mods)).height : h;
}

let cachedBodyId: string | null = null;
let cachedBodyHeightmap: TerrainHeightmapInput | null = null;
let cachedBodyHemi = false;
let cachedBodyModGrid: ModGrid | null = null;
let cachedBodySplat: TerrainSplatInput | null = null;
let cachedBodyRandomOffset: TerrainRandomOffsetInput | null = null;
let cachedBodyEcoParams: TerrainEcoParams | null = null;
let cachedBodyEcoTiles: ReadonlyArray<TerrainEcoTileInput | null> | null = null;
let cachedBodyLuts: TerrainLutInput | null = null;
let cachedBodyFrozenOcean = false;

/**
 * Stores a full-resolution body heightmap, real SC ecosystem maps/LUTs, and optional
 * flattening `mods` inside the worker so subsequent tile requests share them cleanly.
 */
export function initWorkerBody(msg: TerrainInitBodyMessage | null): void {
  if (!msg) {
    cachedBodyId = null;
    cachedBodyHeightmap = null;
    cachedBodyHemi = false;
    cachedBodyModGrid = null;
    cachedBodySplat = null;
    cachedBodyRandomOffset = null;
    cachedBodyEcoParams = null;
    cachedBodyEcoTiles = null;
    cachedBodyLuts = null;
    cachedBodyFrozenOcean = false;
    return;
  }
  const span = Math.max(100, msg.maxHeight - msg.minHeight);
  cachedBodyId = msg.bodyId;
  cachedBodyHemi = Boolean(msg.hemi);
  cachedBodyHeightmap = {
    data: msg.heightmap,
    width: msg.width,
    height: msg.height,
    heightScale: span,
    heightBias: msg.minHeight,
  };
  cachedBodyModGrid = buildModGrid(msg.mods, msg.modCellSizeMeters ?? 2000);
  cachedBodySplat = msg.splat ?? null;
  cachedBodyRandomOffset = msg.randomOffset ?? null;
  cachedBodyEcoParams = msg.ecoParams ?? null;
  cachedBodyEcoTiles = msg.ecoTiles ?? null;
  cachedBodyLuts = msg.luts ?? null;
  cachedBodyFrozenOcean = Boolean(msg.frozenOcean);
}

/** Replaces the flattening mods and keeps the rest of the cached body. */
export function setWorkerMods(mods: TerrainModRect[]): void {
  cachedBodyModGrid = buildModGrid(mods, 2000);
}

export function getCachedWorkerBodyId(): string | null {
  return cachedBodyId;
}

/**
 * Generates an origin-relative quantized cube-sphere terrain tile using a 1-vertex outer border
 * ring (`NR = N + 3`) so edge normals match cleanly across tile seams.
 * Pure function — never calls `fetch()`.
 */
export function generateTerrainTile(req: TerrainTileRequest): TerrainTileResult {
  const activeHeightmap = req.heightmap ?? cachedBodyHeightmap ?? undefined;
  const activeHemi = req.hemi ?? cachedBodyHemi;
  const N = req.segments ?? TILE_SEGMENTS;
  const N1 = N + 1;
  const NR = N + 3;
  const ringCount = NR * NR;
  const vertCount = N1 * N1;

  const bounds = getTileUvBounds(req.level, req.i, req.j);
  const du = (bounds.u1 - bounds.u0) / N;
  const dv = (bounds.v1 - bounds.v0) / N;

  const origin = getTileOrigin(req.face, req.level, req.i, req.j, req.radius);
  const ox = origin[0];
  const oy = origin[1];
  const oz = origin[2];

  const modGrid = req.mods
    ? buildModGrid(req.mods, req.modCellSizeMeters ?? 2000)
    : cachedBodyModGrid;
  const activeSplat = req.splat ?? cachedBodySplat;
  const activeRandomOffset = req.randomOffset ?? cachedBodyRandomOffset;
  const activeEcoParams = req.ecoParams ?? cachedBodyEcoParams;
  const activeEcoTiles = req.ecoTiles ?? cachedBodyEcoTiles;
  const activeLuts = req.luts ?? cachedBodyLuts;
  const activeFrozenOcean = req.frozenOcean ?? cachedBodyFrozenOcean;

  // Float64 buffers for the expanded ring grid (prevents jitter on 1,000 km radii)
  const ringPosX = new Float64Array(ringCount);
  const ringPosY = new Float64Array(ringCount);
  const ringPosZ = new Float64Array(ringCount);
  const ringH = new Float64Array(ringCount);
  const ringSplat = req.includeColors ? new Float32Array(ringCount) : null;
  const ringLat = req.includeColors ? new Float32Array(ringCount) : null;
  const dir: Vec3Tuple = [0, 0, 0];

  for (let ry = 0; ry < NR; ry += 1) {
    const v = bounds.v0 + (ry - 1) * dv;
    const rowOff = ry * NR;
    for (let rx = 0; rx < NR; rx += 1) {
      const u = bounds.u0 + (rx - 1) * du;
      cubeFaceUvToUnitDir(req.face, u, v, dir);

      const uv = activeHemi
        ? dirToHemiUv(dir[0], dir[1], dir[2])
        : dirToSphericalUv(dir[0], dir[1], dir[2]);

      let h = activeHeightmap ? sampleBicubicHeightmap(activeHeightmap, uv[0], uv[1]) : 0;
      if (activeSplat && activeEcoTiles && activeEcoParams) {
        h += sampleEcoHeight(
          dir,
          uv[0],
          uv[1],
          activeSplat,
          activeRandomOffset,
          activeEcoTiles,
          activeEcoParams,
        );
      }
      const sx = dir[0] * req.radius;
      const sy = dir[1] * req.radius;
      const sz = dir[2] * req.radius;

      const modded = applyModsWithWeight(h, sx, sy, sz, modGrid);
      h = modded.height;
      if (activeFrozenOcean && h < 0) {
        h = 0;
      }

      const r = req.radius + h;
      const idx = rowOff + rx;
      ringH[idx] = h;
      ringPosX[idx] = dir[0] * r - ox;
      ringPosY[idx] = dir[1] * r - oy;
      ringPosZ[idx] = dir[2] * r - oz;
      if (ringSplat && ringLat) {
        ringSplat[idx] = sampleSplatByte(activeSplat ?? undefined, uv[0], uv[1]);
        ringLat[idx] = Math.abs(dir[1]);
      }
    }
  }

  // Compute local bounding box & height range over the N1 x N1 interior vertices
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  let hMin = Infinity;
  let hMax = -Infinity;

  for (let y = 0; y < N1; y += 1) {
    const rRow = (y + 1) * NR;
    for (let x = 0; x < N1; x += 1) {
      const ri = rRow + (x + 1);
      const px = ringPosX[ri];
      const py = ringPosY[ri];
      const pz = ringPosZ[ri];
      const h = ringH[ri];

      if (px < minX) minX = px;
      if (py < minY) minY = py;
      if (pz < minZ) minZ = pz;
      if (px > maxX) maxX = px;
      if (py > maxY) maxY = py;
      if (pz > maxZ) maxZ = pz;
      if (h < hMin) hMin = h;
      if (h > hMax) hMax = h;
    }
  }

  const boxMin: Vec3Tuple = [minX, minY, minZ];
  const boxSize: Vec3Tuple = [
    Math.max(1e-6, maxX - minX),
    Math.max(1e-6, maxY - minY),
    Math.max(1e-6, maxZ - minZ),
  ];

  // Central-difference normals on the N1 x N1 grid using the 1-vertex border ring
  const nrmX = new Float32Array(vertCount);
  const nrmY = new Float32Array(vertCount);
  const nrmZ = new Float32Array(vertCount);

  for (let y = 0; y < N1; y += 1) {
    const ry = y + 1;
    const rowOff = ry * NR;
    const vOff = y * N1;
    for (let x = 0; x < N1; x += 1) {
      const rx = x + 1;
      const ri = rowOff + rx;

      const dux = ringPosX[ri + 1] - ringPosX[ri - 1];
      const duy = ringPosY[ri + 1] - ringPosY[ri - 1];
      const duz = ringPosZ[ri + 1] - ringPosZ[ri - 1];

      const dvx = ringPosX[ri + NR] - ringPosX[ri - NR];
      const dvy = ringPosY[ri + NR] - ringPosY[ri - NR];
      const dvz = ringPosZ[ri + NR] - ringPosZ[ri - NR];

      // Outward normal = (du x dv) aligned with radial direction
      let nx = duy * dvz - duz * dvy;
      let ny = duz * dvx - dux * dvz;
      let nz = dux * dvy - duy * dvx;

      const px = ringPosX[ri] + ox;
      const py = ringPosY[ri] + oy;
      const pz = ringPosZ[ri] + oz;
      if (nx * px + ny * py + nz * pz < 0) {
        nx = -nx;
        ny = -ny;
        nz = -nz;
      }

      const len = Math.hypot(nx, ny, nz);
      const vi = vOff + x;
      if (len > 1e-12) {
        const inv = 1 / len;
        nrmX[vi] = nx * inv;
        nrmY[vi] = ny * inv;
        nrmZ[vi] = nz * inv;
      } else {
        const rLen = Math.hypot(px, py, pz) || 1;
        nrmX[vi] = px / rLen;
        nrmY[vi] = py / rLen;
        nrmZ[vi] = pz / rLen;
      }
    }
  }

  // First pass: compute parent-grid radial deltas to size morphScale tightly
  const radialDeltas = new Float32Array(vertCount);
  let maxAbsDelta = 0;

  for (let y = 0; y < N1; y += 1) {
    const yEven = (y & 1) === 0;
    const y0 = yEven ? y : y - 1;
    const y1 = yEven ? y : y + 1;
    const vOff = y * N1;
    for (let x = 0; x < N1; x += 1) {
      const xEven = (x & 1) === 0;
      const x0 = xEven ? x : x - 1;
      const x1 = xEven ? x : x + 1;

      const ri = (y + 1) * NR + (x + 1);
      let parentH = ringH[ri];
      if (!xEven || !yEven) {
        const h00 = ringH[(y0 + 1) * NR + (x0 + 1)];
        const h10 = ringH[(y0 + 1) * NR + (x1 + 1)];
        const h01 = ringH[(y1 + 1) * NR + (x0 + 1)];
        const h11 = ringH[(y1 + 1) * NR + (x1 + 1)];
        parentH = 0.25 * (h00 + h10 + h01 + h11);
      }

      const delta = parentH - ringH[ri];
      radialDeltas[vOff + x] = delta;
      const absD = Math.abs(delta);
      if (absD > maxAbsDelta) maxAbsDelta = absD;
    }
  }

  const morphScale = Math.max(1e-4, maxAbsDelta);

  const posQ = new Uint16Array(vertCount * 3);
  const octNrm = new Uint8Array(vertCount * 2);
  const morph = new Uint32Array(vertCount);
  const colors = req.includeColors ? new Uint8Array(vertCount * 4) : undefined;
  const lowColor = req.lowColor ?? [0.36, 0.42, 0.48];
  const highColor = req.highColor ?? [0.82, 0.85, 0.88];
  const hRange = Math.max(1e-4, hMax - hMin);

  for (let y = 0; y < N1; y += 1) {
    const yEven = (y & 1) === 0;
    const y0 = yEven ? y : y - 1;
    const y1 = yEven ? y : y + 1;
    const vOff = y * N1;
    for (let x = 0; x < N1; x += 1) {
      const xEven = (x & 1) === 0;
      const x0 = xEven ? x : x - 1;
      const x1 = xEven ? x : x + 1;
      const vi = vOff + x;
      const ri = (y + 1) * NR + (x + 1);

      const [qx, qy, qz] = quantizePos16(
        ringPosX[ri],
        ringPosY[ri],
        ringPosZ[ri],
        boxMin,
        boxSize,
      );
      posQ[vi * 3] = qx;
      posQ[vi * 3 + 1] = qy;
      posQ[vi * 3 + 2] = qz;

      const [oxN, oyN] = octEncode(nrmX[vi], nrmY[vi], nrmZ[vi]);
      octNrm[vi * 2] = oxN;
      octNrm[vi * 2 + 1] = oyN;

      let pnx = nrmX[vi];
      let pny = nrmY[vi];
      let pnz = nrmZ[vi];
      if (!xEven || !yEven) {
        const i00 = y0 * N1 + x0;
        const i10 = y0 * N1 + x1;
        const i01 = y1 * N1 + x0;
        const i11 = y1 * N1 + x1;
        pnx = nrmX[i00] + nrmX[i10] + nrmX[i01] + nrmX[i11];
        pny = nrmY[i00] + nrmY[i10] + nrmY[i01] + nrmY[i11];
        pnz = nrmZ[i00] + nrmZ[i10] + nrmZ[i01] + nrmZ[i11];
        const pLen = Math.hypot(pnx, pny, pnz) || 1;
        pnx /= pLen;
        pny /= pLen;
        pnz /= pLen;
      }

      const [pOctX, pOctY] = octEncode(pnx, pny, pnz);
      const deltaQ16 = encodeSignedRadialDelta(radialDeltas[vi], morphScale);
      morph[vi] = packMorphUint32(deltaQ16, pOctX, pOctY);

      if (colors && ringSplat && ringLat) {
        const nearLut = activeLuts?.nearColorGloss;
        const bedLut = activeLuts?.bedrockColorGloss;
        if (nearLut && bedLut) {
          const wx = ringPosX[ri] + ox;
          const wy = ringPosY[ri] + oy;
          const wz = ringPosZ[ri] + oz;
          const wLen = Math.hypot(wx, wy, wz) || 1;
          const upDot = (nrmX[vi] * wx + nrmY[vi] * wy + nrmZ[vi] * wz) / wLen;
          const [rCol, gCol, bCol] = lutTerrainColor(
            ringH[ri], ringLat[ri], upDot, activeLuts, activeEcoParams, activeFrozenOcean,
          );
          colors[vi * 4] = Math.round(rCol);
          colors[vi * 4 + 1] = Math.round(gCol);
          colors[vi * 4 + 2] = Math.round(bCol);
          colors[vi * 4 + 3] = 255;
        } else {
          // Normalize against body-global height bounds so adjacent tiles never shift shades on flat lakes
          const globalMin = activeHeightmap ? (activeHeightmap.heightBias ?? 0) : hMin;
          const globalRange = activeHeightmap ? Math.max(1e-4, activeHeightmap.heightScale) : hRange;
          const t = Math.min(1, Math.max(0, (ringH[ri] - globalMin) / globalRange));
          const s = ringSplat[ri];
          const mixT = Math.min(1, Math.max(0, t * 0.75 + s * 0.25));
          colors[vi * 4] = Math.round((lowColor[0] + (highColor[0] - lowColor[0]) * mixT) * 255);
          colors[vi * 4 + 1] = Math.round((lowColor[1] + (highColor[1] - lowColor[1]) * mixT) * 255);
          colors[vi * 4 + 2] = Math.round((lowColor[2] + (highColor[2] - lowColor[2]) * mixT) * 255);
          colors[vi * 4 + 3] = 255;
        }
      }
    }
  }

  return {
    id: req.id,
    face: req.face,
    level: req.level,
    i: req.i,
    j: req.j,
    segments: N,
    vertsPerSide: N1,
    origin,
    boxMin,
    boxSize,
    hMin,
    hMax,
    morphScale,
    posQ,
    octNrm,
    morph,
    ...(colors ? { colors } : {}),
  };
}

// Wire Web Worker message handler only when running inside a dedicated Worker scope
interface MinimalWorkerScope {
  addEventListener: (
    type: 'message',
    listener: (event: MessageEvent<TerrainWorkerMessage>) => void,
  ) => void;
  postMessage: (message: TerrainTileResult, transfer: Transferable[]) => void;
}

const isWorkerContext =
  typeof self !== 'undefined' &&
  typeof window === 'undefined' &&
  typeof (self as unknown as { postMessage?: unknown }).postMessage === 'function';

if (isWorkerContext) {
  const scope = self as unknown as MinimalWorkerScope;
  scope.addEventListener('message', (event) => {
    const msg = event.data;
    if (msg && typeof msg === 'object' && 't' in msg && msg.t === 'initBody') {
      initWorkerBody(msg);
      return;
    }
    if (msg && typeof msg === 'object' && 't' in msg && msg.t === 'setMods') {
      setWorkerMods(msg.mods);
      return;
    }
    // Other workers import this module for its math; their messages are not tile requests
    if (!msg || !('face' in msg)) return;
    const result = generateTerrainTile(msg as TerrainTileRequest);
    const transfer: Transferable[] = [
      result.posQ.buffer,
      result.octNrm.buffer,
      result.morph.buffer,
    ];
    if (result.colors) {
      transfer.push(result.colors.buffer);
    }
    scope.postMessage(result, transfer);
  });
}

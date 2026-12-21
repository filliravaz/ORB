export type CubeFace = 0 | 1 | 2 | 3 | 4 | 5;

export type Vec3Tuple = [number, number, number];

export interface TileKey {
  face: CubeFace;
  level: number;
  i: number;
  j: number;
}

export interface TileUvBounds {
  u0: number;
  v0: number;
  u1: number;
  v1: number;
  uMid: number;
  vMid: number;
}

export interface CubeFaceBasis {
  right: Vec3Tuple;
  up: Vec3Tuple;
  forward: Vec3Tuple;
}

export const CUBE_FACE_COUNT = 6;
export const TILE_SEGMENTS = 256;
export const TILE_VERTS = TILE_SEGMENTS + 1; // 257
export const TILE_RING_VERTS = TILE_VERTS + 2; // 259 (1-vertex border ring on each side)

/**
 * Right-handed orthonormal basis per cube face (`right x up = forward`).
 * Faces: 0=+X, 1=-X, 2=+Y, 3=-Y, 4=+Z, 5=-Z.
 */
export const CUBE_FACE_BASES: readonly CubeFaceBasis[] = [
  { right: [0, 0, -1], up: [0, 1, 0], forward: [1, 0, 0] }, // +X
  { right: [0, 0, 1], up: [0, 1, 0], forward: [-1, 0, 0] }, // -X
  { right: [1, 0, 0], up: [0, 0, -1], forward: [0, 1, 0] }, // +Y
  { right: [1, 0, 0], up: [0, 0, 1], forward: [0, -1, 0] }, // -Y
  { right: [1, 0, 0], up: [0, 1, 0], forward: [0, 0, 1] }, // +Z
  { right: [-1, 0, 0], up: [0, 1, 0], forward: [0, 0, -1] }, // -Z
];

const QUARTER_PI = Math.PI * 0.25;
const INV_TWO_PI = 1 / (Math.PI * 2);
const INV_PI = 1 / Math.PI;

export function tileKeyId(key: TileKey): string {
  return `${key.face}:${key.level}:${key.i}:${key.j}`;
}

export function parseTileKey(id: string): TileKey {
  const parts = id.split(':');
  if (parts.length !== 4) {
    throw new Error(`Invalid tile key id: ${id}`);
  }
  const face = Number(parts[0]) as CubeFace;
  const level = Number(parts[1]);
  const i = Number(parts[2]);
  const j = Number(parts[3]);
  if (
    !Number.isInteger(face) || face < 0 || face > 5 ||
    !Number.isInteger(level) || level < 0 ||
    !Number.isInteger(i) || i < 0 ||
    !Number.isInteger(j) || j < 0
  ) {
    throw new Error(`Invalid tile key values: ${id}`);
  }
  return { face, level, i, j };
}

export function getTileUvBounds(level: number, i: number, j: number): TileUvBounds {
  const span = 1 / (1 << level);
  const u0 = i * span;
  const v0 = j * span;
  const u1 = u0 + span;
  const v1 = v0 + span;
  return {
    u0,
    v0,
    u1,
    v1,
    uMid: (u0 + u1) * 0.5,
    vMid: (v0 + v1) * 0.5,
  };
}

/**
 * Equal-angle cube-sphere projection from face UV in `[0, 1]` to a unit direction vector.
 * Uses `tan((2*u - 1) * pi/4)` so adjacent cube faces meet seamlessly at `±1`.
 */
export function cubeFaceUvToUnitDir(
  face: CubeFace,
  u: number,
  v: number,
  out: Vec3Tuple = [0, 0, 0],
): Vec3Tuple {
  const basis = CUBE_FACE_BASES[face];
  const s = Math.tan((u * 2 - 1) * QUARTER_PI);
  const t = Math.tan((v * 2 - 1) * QUARTER_PI);

  const x = basis.forward[0] + s * basis.right[0] + t * basis.up[0];
  const y = basis.forward[1] + s * basis.right[1] + t * basis.up[1];
  const z = basis.forward[2] + s * basis.right[2] + t * basis.up[2];
  const invLen = 1 / Math.hypot(x, y, z);

  out[0] = x * invLen;
  out[1] = y * invLen;
  out[2] = z * invLen;
  return out;
}

export function getTileCenterDir(
  face: CubeFace,
  level: number,
  i: number,
  j: number,
  out: Vec3Tuple = [0, 0, 0],
): Vec3Tuple {
  const { uMid, vMid } = getTileUvBounds(level, i, j);
  return cubeFaceUvToUnitDir(face, uMid, vMid, out);
}

/**
 * Float64 tile center position on a sphere of `radius` meters.
 * All vertex positions emitted to GPU are subtracted by this origin to eliminate float32 jitter.
 */
export function getTileOrigin(
  face: CubeFace,
  level: number,
  i: number,
  j: number,
  radius: number,
  out: Vec3Tuple = [0, 0, 0],
): Vec3Tuple {
  getTileCenterDir(face, level, i, j, out);
  out[0] *= radius;
  out[1] *= radius;
  out[2] *= radius;
  return out;
}

/**
 * Converts a Three.js Y-up unit direction (`scX = x, scY = -z, scZ = y`) to
 * Star Citizen's equirectangular spherical UV in `[0, 1]` (row 0 = North Pole).
 *
 * Verified against 1,367 real `stanton4.ale` surface points (`r = 0.9757`,
 * New Babbage within ~1.2 m on `stanton4_elev.dds` with `negOff = 0.25`).
 */
export function dirToSphericalUv(x: number, y: number, z: number): [number, number] {
  const clampedY = y < -1 ? -1 : y > 1 ? 1 : y;
  let u = Math.atan2(-z, x) * INV_TWO_PI;
  if (u >= 1) u -= 1;
  if (u < 0) u += 1;
  const v = Math.min(1, Math.max(0, 0.5 - Math.asin(clampedY) * INV_PI));
  return [u, v];
}

/**
 * Stereographic hemisphere UV in `[0, 1]` (used for ArcCorp-style `hemi` heightmaps).
 * Projects both hemispheres onto `[0, 1] x [0, 1]` around the Y pole.
 */
export function dirToHemiUv(x: number, y: number, z: number): [number, number] {
  const denom = 1 + Math.abs(y);
  const px = x / denom;
  const pz = z / denom;
  const u = Math.min(1, Math.max(0, px * 0.5 + 0.5));
  const v = Math.min(1, Math.max(0, pz * 0.5 + 0.5));
  return [u, v];
}

/**
 * Encodes a unit normal into a pair of `uint8` octahedral coordinates in `[0, 255]`.
 */
export function octEncode(nx: number, ny: number, nz: number): [number, number] {
  const l1 = Math.abs(nx) + Math.abs(ny) + Math.abs(nz) || 1;
  let ox = nx / l1;
  let oy = ny / l1;
  if (nz < 0) {
    const tmpX = (1 - Math.abs(oy)) * (ox >= 0 ? 1 : -1);
    const tmpY = (1 - Math.abs(ox)) * (oy >= 0 ? 1 : -1);
    ox = tmpX;
    oy = tmpY;
  }
  const qx = Math.min(255, Math.max(0, Math.round((ox * 0.5 + 0.5) * 255)));
  const qy = Math.min(255, Math.max(0, Math.round((oy * 0.5 + 0.5) * 255)));
  return [qx, qy];
}

/**
 * Decodes a `uint8` octahedral coordinate pair `[0, 255]` back into a unit normal.
 */
export function octDecode(qx: number, qy: number): Vec3Tuple {
  let x = (qx / 255) * 2 - 1;
  let y = (qy / 255) * 2 - 1;
  const z = 1 - Math.abs(x) - Math.abs(y);
  if (z < 0) {
    const origX = x;
    x = (1 - Math.abs(y)) * (origX >= 0 ? 1 : -1);
    y = (1 - Math.abs(origX)) * (y >= 0 ? 1 : -1);
  }
  const invLen = 1 / (Math.hypot(x, y, z) || 1);
  return [x * invLen, y * invLen, z * invLen];
}

export function quantizePos16(
  x: number,
  y: number,
  z: number,
  boxMin: Vec3Tuple,
  boxSize: Vec3Tuple,
): [number, number, number] {
  const sx = boxSize[0] > 0 ? 1 / boxSize[0] : 0;
  const sy = boxSize[1] > 0 ? 1 / boxSize[1] : 0;
  const sz = boxSize[2] > 0 ? 1 / boxSize[2] : 0;

  const qx = Math.min(65535, Math.max(0, Math.round((x - boxMin[0]) * sx * 65535)));
  const qy = Math.min(65535, Math.max(0, Math.round((y - boxMin[1]) * sy * 65535)));
  const qz = Math.min(65535, Math.max(0, Math.round((z - boxMin[2]) * sz * 65535)));
  return [qx, qy, qz];
}

export function dequantizePos16(
  qx: number,
  qy: number,
  qz: number,
  boxMin: Vec3Tuple,
  boxSize: Vec3Tuple,
): Vec3Tuple {
  return [
    boxMin[0] + (qx / 65535) * boxSize[0],
    boxMin[1] + (qy / 65535) * boxSize[1],
    boxMin[2] + (qz / 65535) * boxSize[2],
  ];
}

export function encodeSignedRadialDelta(delta: number, morphScale: number): number {
  if (morphScale <= 0) return 32768;
  const norm = Math.min(1, Math.max(-1, delta / morphScale));
  return Math.min(65535, Math.max(0, Math.round((norm * 0.5 + 0.5) * 65535)));
}

export function decodeSignedRadialDelta(q16: number, morphScale: number): number {
  return ((q16 / 65535) * 2 - 1) * morphScale;
}

/**
 * Packs morph data into one `uint32`:
 * - bits  0..15: 16-bit radial delta to parent ground (`uint16`)
 * - bits 16..23: parent octahedral normal X (`uint8`)
 * - bits 24..31: parent octahedral normal Y (`uint8`)
 */
export function packMorphUint32(
  radialDeltaQ16: number,
  parentOctX: number,
  parentOctY: number,
): number {
  const d = radialDeltaQ16 & 0xffff;
  const px = parentOctX & 0xff;
  const py = parentOctY & 0xff;
  return (d | (px << 16) | (py << 24)) >>> 0;
}

export function unpackMorphUint32(packed: number): {
  deltaQ16: number;
  parentOctX: number;
  parentOctY: number;
} {
  return {
    deltaQ16: packed & 0xffff,
    parentOctX: (packed >>> 16) & 0xff,
    parentOctY: (packed >>> 24) & 0xff,
  };
}

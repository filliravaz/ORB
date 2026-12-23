// Body-fixed frame helpers for the star map. Surface things (terrain, grounded structures, surface
// POIs, player markers) are defined in a body's spin frame. The spin is a rotation about the scene
// +Y axis (the game's Z spin axis in the builder's Y-up frame), with the same sign convention as
// rotateAroundY in bodyRotation.ts, by the same angle CelestialLayer.getBodySpinAngle returns.
// Pure math, no three.js imports.

export interface FrameVec3 {
  x: number;
  y: number;
  z: number;
}

/** A point held fixed in a spinning body's frame: `center + RotY(spin) * local`. */
export interface BodyFixedRef {
  bodyId: string;
  center: FrameVec3;
  local: FrameVec3;
}

/** Only planets and moons spin in the star map; stations, belts and the star stay in place. */
export function isSpinningBodyKind(kind: string | undefined): boolean {
  return kind === 'planet' || kind === 'moon';
}

/**
 * Writes `center + RotY(angle) * (p - center)` into `out` (world from body frame).
 * The subtraction happens in double precision before the rotation.
 */
export function bodyFrameToWorld(
  p: FrameVec3,
  center: FrameVec3,
  angle: number,
  out: FrameVec3,
): FrameVec3 {
  const dx = p.x - center.x;
  const dy = p.y - center.y;
  const dz = p.z - center.z;
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  out.x = center.x + dx * c + dz * s;
  out.y = center.y + dy;
  out.z = center.z - dx * s + dz * c;
  return out;
}

/** Writes the inverse transform: `center + RotY(-angle) * (p - center)` (body frame from world). */
export function worldToBodyFrame(
  p: FrameVec3,
  center: FrameVec3,
  angle: number,
  out: FrameVec3,
): FrameVec3 {
  return bodyFrameToWorld(p, center, -angle, out);
}

/** Writes the world position of a body-fixed reference at the given spin angle. */
export function bodyFixedToWorld(ref: BodyFixedRef, angle: number, out: FrameVec3): FrameVec3 {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const lx = ref.local.x;
  const lz = ref.local.z;
  out.x = ref.center.x + lx * c + lz * s;
  out.y = ref.center.y + ref.local.y;
  out.z = ref.center.z - lx * s + lz * c;
  return out;
}

/** Rotates a direction (no translation) about +Y by `angle` (same convention as rotateAroundY). */
export function rotateDirY(v: FrameVec3, angle: number, out: FrameVec3): FrameVec3 {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const x = v.x * c + v.z * s;
  const z = -v.x * s + v.z * c;
  out.x = x;
  out.y = v.y;
  out.z = z;
  return out;
}

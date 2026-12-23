// Pure body-rotation math for the star map. No three.js imports so it can be unit-tested directly.
//
// Mirrors the game's planetary rotation: the angle is derived from a tick counter (100 ns units)
// that is measured from a fixed origin, so every client agrees on the same orientation at the same
// real-world instant. The rate is computed with float32 rounding at each step, as the game does.

const f32 = Math.fround;
const TWO_PI_F32 = 6.2831854820251465;
const PI_F32 = 3.1415927410125732;

/** Ticks (100 ns units) from 1970 to 2950-01-01 scaled by 1/6, as in the game's clock. */
const TICK_BASE = (BigInt(Date.UTC(2950, 0, 1)) * 10000n) / 6n;
const TICK_EPOCH_MS = Date.UTC(2020, 0, 1);

/** Ticks per second (1 tick = 100 ns). */
export const TICKS_PER_SECOND = 1e7;

/** Game tick counter for a real Unix timestamp in milliseconds. */
export function gameTicksAt(nowMs: number): bigint {
  return TICK_BASE + BigInt(Math.trunc((nowMs - TICK_EPOCH_MS) * 10000));
}

/**
 * Angular rate in radians per second for a body of the given radius (metres) and sidereal day length
 * (hours). Every intermediate is rounded to float32, matching the game's arithmetic.
 */
export function computeRotationRate(radiusMeters: number, dayHours: number): number {
  const r = f32(radiusMeters);
  const a = f32(r * TWO_PI_F32);
  // (r * 2pi / 24 / 60 / 60)
  const num = f32(f32(f32(f32(a / 24) / 60) / 60));
  // (r * 2pi / 360)
  const den = f32(a / 360);
  const factor = f32(f32(f32(f32(num / den) * PI_F32) / 180));
  return f32(f32(24 / dayHours) * factor);
}

/** Period of the rotation in game ticks. */
export function rotationPeriodTicks(radiusMeters: number, dayHours: number): bigint {
  const rate = computeRotationRate(radiusMeters, dayHours);
  return BigInt(Math.trunc((2 * Math.PI / rate) * TICKS_PER_SECOND));
}

/**
 * Spin angle (radians, in [0, 2pi)) about the body's own axis (game +Z, counter-clockwise)
 * at real time `nowMs`. Returns 0 for invalid input.
 */
export function bodyRotationAngle(radiusMeters: number, dayHours: number, nowMs: number): number {
  if (!(radiusMeters > 0) || !(dayHours > 0) || !Number.isFinite(nowMs)) return 0;
  const rate = computeRotationRate(radiusMeters, dayHours);
  if (!(rate > 0) || !Number.isFinite(rate)) return 0;
  const period = rotationPeriodTicks(radiusMeters, dayHours);
  if (period <= 0n) return 0;
  const phase = gameTicksAt(nowMs) % period;
  return Number(phase) / TICKS_PER_SECOND * rate;
}

/** Rotates a game-space offset about the game Z axis (counter-clockwise for positive angle). */
export function rotateAroundZ(
  v: { x: number; y: number; z: number },
  angle: number,
): { x: number; y: number; z: number } {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return { x: v.x * c - v.y * s, y: v.x * s + v.y * c, z: v.z };
}

/**
 * Rotates a Y-up offset about +Y (the game's Z spin axis in the builder's frame) by `angle`.
 * Longitude lon = atan2(-z, x) increases by `angle`, matching the spin used for bodies.
 */
export function rotateAroundY(
  v: { x: number; y: number; z: number },
  angle: number,
): { x: number; y: number; z: number } {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return { x: v.x * c + v.z * s, y: v.y, z: -v.x * s + v.z * c };
}

/** The same angle in (-π, π]: the short way round between two wrapped headings. */
export function wrapAngle(radians: number): number {
  return Math.atan2(Math.sin(radians), Math.cos(radians));
}

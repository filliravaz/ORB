// Solar time and day/night for the star map. Pure math, no three.js, so it can be unit-tested.
//
// Frame: the star map uses the builder's Three.js Y-up frame (SC Z-up -> {x, y: z, z: -y}).
// The game's spin axis (SC +Z) is therefore +Y here. Longitude is measured counter-clockwise
// about +Y: lon = atan2(-z, x). The star sits at the origin of the universe JSON.
//
// Calibration: rotation phase = 2pi * frac(realSecondsSince2020 / dayLength) + correction + 90 deg,
// where `correction` is the per-body rotationCorrection. The table below is numeric calibration
// data only (no code taken) from the VerseTime project's bodies table, which is derived from
// Star Citizen game files. See solarTime.test.ts for the cross-check against our previous model.

/** Per-body rotation correction in degrees, keyed by body name (game-file calibration). */
export const ROTATION_CORRECTION_DEG: Readonly<Record<string, number>> = {
  "ArcCorp": 88.718,
  "Crusader": 152.311,
  "Hurston": 27.481,
  "microTech": 131.621,
  "Aberdeen": 198.981,
  "Arial": 293.738,
  "Calliope": 114.335,
  "Cellin": 300.531,
  "Clio": 285.42,
  "Daymar": 27.482,
  "Euterpe": 72.554,
  "Ita": 143.818,
  "Lyria": 85.383,
  "Magda": 117.217,
  "Wala": 294.841,
  "Yela": 271.832,
};

const DEG = Math.PI / 180;
/** Real-time epoch for the rotation phase (2020-01-01T00:00:00Z). */
export const ROTATION_EPOCH_MS = Date.UTC(2020, 0, 1);

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export function wrap360(deg: number): number {
  return ((deg % 360) + 360) % 360;
}

export function wrap180(deg: number): number {
  return ((((deg + 180) % 360) + 360) % 360) - 180;
}

/** Spin angle in degrees (0..360) about +Y at real time nowMs for a body with the given day length. */
export function spinAngleDeg(dayHours: number, correctionDeg: number, nowMs: number): number {
  const dayMs = dayHours * 3600 * 1000;
  const elapsed = (nowMs - ROTATION_EPOCH_MS) / dayMs;
  const frac = elapsed - Math.floor(elapsed);
  return wrap360(frac * 360 + correctionDeg + 90);
}

/** Longitude (degrees, -180..180] of a body-relative offset, counter-clockwise about +Y. */
export function longitudeDeg(offset: Vec3): number {
  return (Math.atan2(-offset.z, offset.x) / DEG);
}

/** Latitude (degrees) of a body-relative offset; +Y is north. */
export function latitudeDeg(offset: Vec3): number {
  const r = Math.hypot(offset.x, offset.y, offset.z);
  return r > 0 ? Math.asin(offset.y / r) / DEG : 0;
}

/** Declination (degrees) of the star seen from the body (star offset from body centre). */
export function declinationDeg(starOffset: Vec3): number {
  const r = Math.hypot(starOffset.x, starOffset.y, starOffset.z);
  return r > 0 ? Math.asin(starOffset.y / r) / DEG : 0;
}

export interface SurfaceSolarInput {
  /** Surface point relative to the body centre (metres, Y-up). */
  offset: Vec3;
  /** Star position relative to the body centre (metres, Y-up). */
  starOffset: Vec3;
  dayHours: number;
  correctionDeg: number;
  nowMs: number;
}

export type PolarState = 'day' | 'night' | null;

export interface SurfaceSolarState {
  /** Local solar time in hours [0, 24). Noon = sub-solar meridian. */
  localHours: number;
  /** Sun above the horizon (geometric, no refraction). */
  isDay: boolean;
  /** Polar day/night when the sun never sets or never rises; otherwise null. */
  polar: PolarState;
  /** Real seconds until the next sunrise / sunset, or null in polar conditions. */
  sunriseInSec: number | null;
  sunsetInSec: number | null;
}

/** Local solar time, day/night state and real-time countdowns for a surface point. */
export function surfaceSolarState(input: SurfaceSolarInput): SurfaceSolarState {
  const { offset, starOffset, dayHours, correctionDeg, nowMs } = input;
  const lon = longitudeDeg(offset);
  const lat = latitudeDeg(offset);
  const dec = declinationDeg(starOffset);
  const starAz = longitudeDeg(starOffset);
  const subSolar = wrap360(starAz - spinAngleDeg(dayHours, correctionDeg, nowMs));
  const h = wrap180(lon - subSolar); // hour angle, +ve = afternoon
  const localHours = (((12 + h / 15) % 24) + 24) % 24;

  const latR = lat * DEG;
  const decR = dec * DEG;
  const sinAlt = Math.sin(latR) * Math.sin(decR) + Math.cos(latR) * Math.cos(decR) * Math.cos(h * DEG);
  const isDay = sinAlt > 0;

  const x = -Math.tan(latR) * Math.tan(decR);
  if (!Number.isFinite(x) || Math.abs(x) >= 1) {
    const polar: PolarState = x <= -1 ? 'day' : 'night';
    return { localHours, isDay, polar, sunriseInSec: null, sunsetInSec: null };
  }
  const halfArc = Math.acos(x) / DEG; // half day arc, degrees of hour angle
  const rateDegPerSec = 360 / (dayHours * 3600);
  // hour angle grows at rateDegPerSec: sunrise at -halfArc, sunset at +halfArc
  const sunriseInSec = wrap360(-halfArc - h) / rateDegPerSec;
  const sunsetInSec = wrap360(halfArc - h) / rateDegPerSec;
  return { localHours, isDay, polar: null, sunriseInSec, sunsetInSec };
}

/** Body data the solar readout needs, registered by the map when it loads a system. */
export interface SolarBodyInfo {
  name: string;
  position: Vec3;
  radiusMeters: number;
  dayHours: number;
  correctionDeg: number;
  /** Sun position in the same frame as `position` (metres). */
  sunPosition: Vec3;
}

/**
 * Sun position relative to the system origin, in the universe JSON frame (metres, Y-up).
 * Stanton: loot-verse reference world.json `sun.p` = (136048077.8, 1294426628.1, 2923345792.9)
 * in game Z-up, converted with the builder's rule {x, y: z, z: -y}. The sun sits about 3.2 Gm
 * from the system centre and 2.92 Gm above the orbital plane. Orbits keep using the origin.
 * Pyro and Nyx record their sun at the origin in the same file.
 */
const SUN_POSITION_M: Readonly<Record<string, Vec3>> = {
  stanton: { x: 136048077.8, y: 2923345792.9, z: -1294426628.1 },
};

export function sunPositionForSystem(systemId: string): Vec3 {
  return SUN_POSITION_M[systemId] ?? { x: 0, y: 0, z: 0 };
}

const solarBodies = new Map<string, SolarBodyInfo>();

export function registerSolarBody(id: string, info: SolarBodyInfo): void {
  solarBodies.set(id, info);
}

export function clearSolarBodies(): void {
  solarBodies.clear();
}

export function getSolarBody(id: string): SolarBodyInfo | undefined {
  return solarBodies.get(id);
}

/** Correction for a body name, or 0 when the body is not in the calibration table. */
export function correctionForName(name: string): number | undefined {
  return Object.prototype.hasOwnProperty.call(ROTATION_CORRECTION_DEG, name)
    ? ROTATION_CORRECTION_DEG[name]
    : undefined;
}

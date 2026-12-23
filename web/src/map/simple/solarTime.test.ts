import assert from 'node:assert/strict';
import test from 'node:test';
import { bodyRotationAngle, rotateAroundY } from './bodyRotation.ts';
import {
  correctionForName,
  declinationDeg,
  latitudeDeg,
  longitudeDeg,
  ROTATION_CORRECTION_DEG,
  spinAngleDeg,
  sunPositionForSystem,
  surfaceSolarState,
  wrap180,
  type Vec3,
} from './solarTime.ts';

const NOW_2026 = Date.UTC(2026, 11, 23, 12, 0, 0);
const NOW_2020 = Date.UTC(2020, 0, 1, 0, 0, 0);
const DAY_HOURS = { Daymar: 2.48, Cellin: 4.45, microTech: 4.12, Hurston: 2.48 } as const;

/** Reference spin angles (deg) computed from the calibration numbers at the given instants. */
const REFERENCE: Array<[string, number, number, number]> = [
  // [body, nowMs, expected spin deg, ...]
  ['Daymar', NOW_2026, 82.643, 0],
  ['Cellin', NOW_2026, 289.407, 0],
  ['microTech', NOW_2026, 88.805, 0],
  ['Hurston', NOW_2026, 82.642, 0],
  ['Daymar', NOW_2020, 117.482, 0],
  ['Cellin', NOW_2020, 30.531, 0],
  ['microTech', NOW_2020, 221.621, 0],
];

test('spin angle matches the calibrated reference values', () => {
  for (const [body, now, expected] of REFERENCE) {
    const dayHours = DAY_HOURS[body as keyof typeof DAY_HOURS];
    const corr = ROTATION_CORRECTION_DEG[body];
    const got = spinAngleDeg(dayHours, corr, now);
    assert.ok(Math.abs(got - expected) < 0.01, `${body} @ ${now}: got ${got}, expected ${expected}`);
  }
});

test('spin advances by exactly 360 degrees per body day', () => {
  const dayMs = 2.48 * 3600 * 1000;
  const a = spinAngleDeg(2.48, 27.481, NOW_2026);
  const b = spinAngleDeg(2.48, 27.481, NOW_2026 + dayMs);
  assert.ok(Math.abs(wrap180(a - b)) < 1e-6);
});

test('calibrated spin agrees with the previous clock model for Stanton planets (<0.5 deg)', () => {
  const hurstonDiff = Math.abs(
    wrap180(spinAngleDeg(2.48, 27.481, NOW_2026) - (bodyRotationAngle(1_000_000, 2.48, NOW_2026) * 180) / Math.PI),
  );
  assert.ok(hurstonDiff < 0.5, `Hurston diff ${hurstonDiff}`);
});

test('microTech differs from the previous clock model by about 9 degrees (documented)', () => {
  const diff = wrap180(
    spinAngleDeg(4.12, ROTATION_CORRECTION_DEG.microTech, NOW_2026) -
      (bodyRotationAngle(1_000_000, 4.12, NOW_2026) * 180) / Math.PI,
  );
  assert.ok(Math.abs(diff) > 5 && Math.abs(diff) < 12, `microTech diff ${diff}`);
});

test('longitude and latitude conventions', () => {
  assert.ok(Math.abs(longitudeDeg({ x: 1, y: 0, z: 0 })) < 1e-9);
  assert.ok(Math.abs(longitudeDeg({ x: 0, y: 0, z: -1 }) - 90) < 1e-9); // -z is east
  assert.ok(Math.abs(latitudeDeg({ x: 0, y: 1, z: 0 }) - 90) < 1e-9); // +Y is north
});

test('sub-solar point is local noon', () => {
  const starOffset: Vec3 = { x: -1e9, y: 0, z: 0 }; // star lies along -X from the body
  const dayHours = 2.48;
  const corr = 27.481;
  const now = NOW_2026;
  // Star azimuth is 180 deg; sub-solar longitude = 180 - spin.
  const subSolar = 180 - spinAngleDeg(dayHours, corr, now);
  const rad = (subSolar * Math.PI) / 180;
  const offset: Vec3 = { x: Math.cos(rad), y: 0, z: -Math.sin(rad) };
  const s = surfaceSolarState({ offset, starOffset, dayHours, correctionDeg: corr, nowMs: now });
  assert.ok(Math.abs(s.localHours - 12) < 1e-6 || Math.abs(s.localHours - 12) > 24 - 1e-6, `${s.localHours}`);
  assert.equal(s.isDay, true);
});

test('sunrise and sunset countdowns land on 06:00 and 18:00 local time (equatorial sun)', () => {
  const dayHours = 2.48;
  const corr = 27.481;
  const offset: Vec3 = { x: 1, y: 0, z: 0 };
  const starOffset: Vec3 = { x: -1e9, y: 0, z: 0 };
  for (const now of [NOW_2026, NOW_2020, NOW_2026 + 3_333_000]) {
    const s = surfaceSolarState({ offset, starOffset, dayHours, correctionDeg: corr, nowMs: now });
    assert.equal(s.polar, null);
    const atRise = surfaceSolarState({ offset, starOffset, dayHours, correctionDeg: corr, nowMs: now + s.sunriseInSec! * 1000 });
    const atSet = surfaceSolarState({ offset, starOffset, dayHours, correctionDeg: corr, nowMs: now + s.sunsetInSec! * 1000 });
    assert.ok(Math.abs(atRise.localHours - 6) < 1e-3, `sunrise at ${atRise.localHours}`);
    assert.ok(Math.abs(atSet.localHours - 18) < 1e-3, `sunset at ${atSet.localHours}`);
    assert.ok(s.sunriseInSec! >= 0 && s.sunriseInSec! <= (dayHours * 3600) / 1);
  }
});

test('one local hour takes dayHours*3600/24 real seconds', () => {
  const dayHours = 2.48;
  const offset: Vec3 = { x: 1, y: 0, z: 0 };
  const starOffset: Vec3 = { x: -1e9, y: 0, z: 0 };
  const s = surfaceSolarState({ offset, starOffset, dayHours, correctionDeg: 0, nowMs: NOW_2026 });
  const back = surfaceSolarState({ offset, starOffset, dayHours, correctionDeg: 0, nowMs: NOW_2026 + 3600 * 1000 });
  // Advancing one real hour moves local time by 3600 / (dayHours*3600/24) hours.
  const delta = ((back.localHours - s.localHours + 36) % 24) - 12;
  assert.ok(Math.abs(Math.abs(delta) - 3600 / (dayHours * 3600 / 24)) < 0.05, `delta ${delta}`);
  assert.ok(s.sunriseInSec !== null);
});

test('polar day and polar night at high declination', () => {
  const starOffset: Vec3 = { x: Math.cos(30 * Math.PI / 180) * 1e9, y: Math.sin(30 * Math.PI / 180) * 1e9, z: 0 };
  const north: Vec3 = { x: Math.cos(80 * Math.PI / 180), y: Math.sin(80 * Math.PI / 180), z: 0 };
  const south: Vec3 = { x: Math.cos(-80 * Math.PI / 180), y: Math.sin(-80 * Math.PI / 180), z: 0 };
  const a = surfaceSolarState({ offset: north, starOffset, dayHours: 24, correctionDeg: 0, nowMs: NOW_2026 });
  const b = surfaceSolarState({ offset: south, starOffset, dayHours: 24, correctionDeg: 0, nowMs: NOW_2026 });
  assert.equal(a.polar, 'day');
  assert.equal(a.sunriseInSec, null);
  assert.equal(b.polar, 'night');
  assert.equal(b.sunsetInSec, null);
});

test('correctionForName returns table values and undefined for unknown bodies', () => {
  assert.equal(correctionForName('Daymar'), ROTATION_CORRECTION_DEG.Daymar);
  assert.equal(correctionForName('Nonexistent'), undefined);
});

// --- Axis and sun position ---------------------------------------------------------------

const HURSTON_POS = { x: 12850457093, y: 0, z: 0 }; // universe JSON frame (Y-up)
const STANTON_SUN = sunPositionForSystem('stanton');

test('Stanton sun sits 3.20 Gm from centre and 2.92 Gm above the orbital plane (game Z)', () => {
  const dist = Math.hypot(STANTON_SUN.x, STANTON_SUN.y, STANTON_SUN.z);
  assert.ok(Math.abs(dist / 1e9 - 3.2) < 0.01, `dist ${dist}`);
  assert.ok(Math.abs(STANTON_SUN.y / 1e9 - 2.92) < 0.01, `height ${STANTON_SUN.y}`);
});

test('Hurston sees the Stanton sun about 12.9 deg north of its equator (declination)', () => {
  const starOffset = {
    x: STANTON_SUN.x - HURSTON_POS.x,
    y: STANTON_SUN.y - HURSTON_POS.y,
    z: STANTON_SUN.z - HURSTON_POS.z,
  };
  const dec = declinationDeg(starOffset);
  assert.ok(Math.abs(dec - 12.9) < 0.2, `dec ${dec}`);
});

test('Pyro and Nyx keep the sun at the system origin', () => {
  assert.deepEqual(sunPositionForSystem('pyro'), { x: 0, y: 0, z: 0 });
  assert.deepEqual(sunPositionForSystem('nyx'), { x: 0, y: 0, z: 0 });
});

test('Lorville: game (x,y,z) maps to Y-up (x, z, -y); latitude 34.9 N, longitude -113.6', () => {
  // VerseTime / loot-verse: Lorville offset from Hurston centre, game Z-up, metres.
  const game = { x: -328989, y: -752435, z: 572120 };
  const jsonOffset = { x: game.x, y: game.z, z: -game.y }; // builder rule {x, y: z, z: -y}
  assert.ok(Math.abs(latitudeDeg(jsonOffset) - 34.9) < 0.1, `lat ${latitudeDeg(jsonOffset)}`);
  assert.ok(Math.abs(longitudeDeg(jsonOffset) - -113.6) < 0.1, `lon ${longitudeDeg(jsonOffset)}`);
});

test('spinning about the pole keeps every surface point at the same latitude', () => {
  const p = { x: -328989, y: 572120, z: 752435 };
  for (const deg of [0, 45, 123, 300]) {
    const q = rotateAroundY(p, (deg * Math.PI) / 180);
    assert.ok(Math.abs(q.y - p.y) < 1e-6);
    assert.ok(Math.abs(latitudeDeg(q) - latitudeDeg(p)) < 1e-9);
  }
});

test('rotateAroundY advances longitude by the spin angle', () => {
  const p = { x: Math.cos(0.3), y: 0, z: -Math.sin(0.3) }; // lon 0.3 rad
  const q = rotateAroundY(p, 0.5);
  assert.ok(Math.abs(longitudeDeg(q) - (longitudeDeg(p) + 0.5 * 180 / Math.PI)) < 1e-9);
});

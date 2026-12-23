import assert from 'node:assert/strict';
import test from 'node:test';
import {
  bodyRotationAngle,
  computeRotationRate,
  gameTicksAt,
  rotateAroundZ,
  rotationPeriodTicks,
  TICKS_PER_SECOND,
  wrapAngle,
} from './bodyRotation.ts';

const HURSTON_RADIUS_M = 4_000_000;

test('rate matches 2pi / (dayHours * 3600) within float32 tolerance', () => {
  for (const dayHours of [2.48, 4.12, 24]) {
    const rate = computeRotationRate(HURSTON_RADIUS_M, dayHours);
    const exact = (2 * Math.PI) / (dayHours * 3600);
    assert.ok(Math.abs(rate - exact) / exact < 1e-5, `dayHours=${dayHours}`);
  }
});

test('period in ticks is close to dayHours in 100ns units', () => {
  const period = Number(rotationPeriodTicks(HURSTON_RADIUS_M, 2.48));
  const expected = 2.48 * 3600 * TICKS_PER_SECOND;
  assert.ok(Math.abs(period - expected) / expected < 1e-5);
});

test('angle is always within [0, 2pi)', () => {
  for (let i = 0; i < 50; i++) {
    const a = bodyRotationAngle(HURSTON_RADIUS_M, 2.48, 1_700_000_000_000 + i * 123_457);
    assert.ok(a >= 0 && a < 2 * Math.PI, `angle=${a}`);
  }
});

test('angle repeats after one sidereal day', () => {
  const now = 1_790_000_000_000;
  const dayMs = 2.48 * 3600 * 1000;
  const a0 = bodyRotationAngle(HURSTON_RADIUS_M, 2.48, now);
  const a1 = bodyRotationAngle(HURSTON_RADIUS_M, 2.48, now + dayMs);
  const diff = Math.abs(a0 - a1) % (2 * Math.PI);
  assert.ok(Math.min(diff, 2 * Math.PI - diff) < 1e-3);
});

test('angle advances counter-clockwise with time (small positive step)', () => {
  const now = 1_790_000_000_000;
  const a0 = bodyRotationAngle(HURSTON_RADIUS_M, 2.48, now);
  const a1 = bodyRotationAngle(HURSTON_RADIUS_M, 2.48, now + 1000);
  const step = (a1 - a0 + 2 * Math.PI) % (2 * Math.PI);
  const expected = (2 * Math.PI / (2.48 * 3600)) * 1;
  assert.ok(Math.abs(step - expected) < 1e-3, `step=${step}`);
});

test('tick origin: 2020-01-01 maps to base ticks', () => {
  const base = gameTicksAt(Date.UTC(2020, 0, 1));
  const later = gameTicksAt(Date.UTC(2020, 0, 1) + 1);
  assert.equal(later - base, 10000n);
});

test('invalid input yields zero', () => {
  assert.equal(bodyRotationAngle(0, 2.48, 0), 0);
  assert.equal(bodyRotationAngle(HURSTON_RADIUS_M, 0, 0), 0);
  assert.equal(bodyRotationAngle(HURSTON_RADIUS_M, 2.48, Number.NaN), 0);
});

test('rotateAroundZ rotates counter-clockwise and keeps z', () => {
  const r = rotateAroundZ({ x: 1, y: 0, z: 5 }, Math.PI / 2);
  assert.ok(Math.abs(r.x) < 1e-12);
  assert.ok(Math.abs(r.y - 1) < 1e-12);
  assert.equal(r.z, 5);
});

test('wrapAngle takes the short way across a full turn', () => {
  assert.ok(Math.abs(wrapAngle(0.01 - (2 * Math.PI - 0.01)) - 0.02) < 1e-9);
  assert.ok(Math.abs(wrapAngle(-0.02) + 0.02) < 1e-9);
});

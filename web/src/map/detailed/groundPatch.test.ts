import assert from 'node:assert/strict';
import test from 'node:test';
import { buildGroundPatch, groundAxis, poiFrameQuat, rotateByQuat, type GroundBody } from './groundPatch.ts';

const flat: GroundBody = {
  radius: 1_000_000,
  heightmap: { data: new Uint16Array(16), width: 4, height: 4, heightScale: 100 },
  splat: null,
  randomOffset: null,
  ecoTiles: null,
  ecoParams: null,
  luts: null,
  frozenOcean: false,
};

test('frame +Y follows the surface normal when the manifest quaternion does not', () => {
  const up = rotateByQuat(poiFrameQuat({ origin: { x: 3, y: 0, z: 4 }, rotationQuat: [0, 0, 0, 1] }), 0, 1, 0);
  assert.ok(Math.abs(up[0] - 0.6) < 1e-9 && Math.abs(up[2] - 0.8) < 1e-9);
});

test('patch is tangent at the origin and drops with planet curvature', () => {
  const patch = buildGroundPatch(flat, { origin: { x: 1_000_000, y: 0, z: 0 } }, 10_000, null, 2);
  assert.ok(Math.abs(patch.groundY) < 0.01);
  assert.ok(Math.abs(patch.positions[4 * 3 + 1]) < 0.01);
  // Corner is 14.14 km out: drop = d^2 / 2R = 100 m
  assert.ok(Math.abs(patch.positions[1] + 100) < 1);
  assert.equal(patch.water, null);
});

test('ground grid is finer around a distant structure than without it', () => {
  const gapAt = (axis: number[], x: number) => {
    const i = axis.findIndex((v) => v >= x);
    return axis[i] - axis[i - 1];
  };
  const focused = groundAxis(30_000, 384, [-17_000]);
  assert.equal(focused.length, 385);
  assert.ok(focused.every((v, i) => i === 0 || v > focused[i - 1]));
  assert.ok(gapAt(focused, -17_000) < 30);
  assert.ok(gapAt(groundAxis(30_000, 384), -17_000) > 200);
});

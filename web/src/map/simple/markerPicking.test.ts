import assert from 'node:assert/strict';
import test from 'node:test';
import { PerspectiveCamera } from 'three';
import { isBehindSphere, pickNearestMarker } from './markerPicking.ts';

const marker = (id: string, x: number, y: number, z: number) => ({
  id,
  view: { x, y, z },
  viewDist: Math.hypot(x, y, z),
});

test('pickNearestMarker picks by pixels and ignores markers out of reach, behind or occluded', () => {
  const camera = new PerspectiveCamera(90, 1, 0.1, 1000);
  camera.updateMatrixWorld();
  const vp = camera.projectionMatrix.clone().multiply(camera.matrixWorldInverse);
  // 90 degrees over 200 px: at depth 10 one unit is 10 px, the centre is (100, 100).
  const markers = [marker('a', 0, 0, -10), marker('b', 1, 0, -10), marker('behind', 0, 0, 10)];
  const pick = (x: number, y: number, occluders = [] as { x: number; y: number; z: number; radius: number }[]) =>
    pickNearestMarker(markers, vp, 200, 200, x, y, 12, occluders)?.id ?? null;

  assert.equal(pick(102, 100), 'a');
  assert.equal(pick(108, 100), 'b');
  assert.equal(pick(100, 109), 'a');
  assert.equal(pick(100, 130), null);
  assert.equal(pick(102, 100, [{ x: 0, y: 0, z: -5, radius: 0.2 }]), 'b');
  // Same pixel: the closer one wins.
  markers.push(marker('near', 0, 0, -5));
  assert.equal(pick(100, 100), 'near');
});

test('isBehindSphere only counts spheres between camera and point', () => {
  const sphere = { x: 0, y: 0, z: -10, radius: 2 };
  assert.equal(isBehindSphere({ x: 0, y: 0, z: -20 }, sphere), true);
  assert.equal(isBehindSphere({ x: 0, y: 0, z: -7 }, sphere), false);
  assert.equal(isBehindSphere({ x: 10, y: 0, z: -20 }, sphere), false);
  assert.equal(isBehindSphere({ x: 0, y: 0, z: 20 }, sphere), false);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import {
  defaultOrbitOrientation,
  eyeDirectionOf,
  FREE_ORBIT_RAD_PER_PX,
  orbitOrientation,
  screenUpOf,
  withPolarAngle,
} from './freeOrbit.ts';

const STEP_PX = 20;
const MAX_STEP_RAD = STEP_PX * FREE_ORBIT_RAD_PER_PX + 1e-6;

function angleBetween(a: THREE.Vector3, b: THREE.Vector3): number {
  return Math.acos(Math.min(1, Math.max(-1, a.dot(b))));
}

test('default orbit view is upright and looks down from above', () => {
  const q = defaultOrbitOrientation();
  const up = screenUpOf(q);
  const eye = eyeDirectionOf(q);
  assert.ok(up.y > 0.5, 'screen up points toward +Y');
  assert.ok(eye.y > 0, 'eye sits above the target');
  assert.ok(Math.abs(eye.length() - 1) < 1e-9);
});

test('vertical drag can pass over the pole and below the target without jumps', () => {
  const q = defaultOrbitOrientation();
  let prevEye = eyeDirectionOf(q);
  let prevUp = screenUpOf(q);
  let minEyeY = Infinity;
  let maxEyeY = -Infinity;
  // Drag up (dy < 0) to move the eye over the top and then underneath.
  for (let i = 0; i < 200; i += 1) {
    orbitOrientation(q, 0, -STEP_PX, q);
    const eye = eyeDirectionOf(q);
    const up = screenUpOf(q);
    assert.ok(angleBetween(prevEye, eye) <= MAX_STEP_RAD, `eye step ${i} is continuous`);
    assert.ok(angleBetween(prevUp, up) <= MAX_STEP_RAD, `up step ${i} is continuous`);
    assert.ok(Math.abs(eye.length() - 1) < 1e-9, 'orientation stays unit');
    minEyeY = Math.min(minEyeY, eye.y);
    maxEyeY = Math.max(maxEyeY, eye.y);
    prevEye = eye;
    prevUp = up;
  }
  assert.ok(maxEyeY > 0.99, 'reaches the view straight from above');
  assert.ok(minEyeY < -0.99, 'reaches the view straight from below');
});

test('horizontal drag yaws around the camera up axis and preserves pitch', () => {
  const q = defaultOrbitOrientation();
  const upBefore = screenUpOf(q);
  const eyeBefore = eyeDirectionOf(q);
  orbitOrientation(q, 200, 0, q);
  const eyeAfter = eyeDirectionOf(q);
  assert.ok(
    Math.abs(upBefore.dot(eyeBefore) - upBefore.dot(eyeAfter)) < 1e-9,
    'angle to screen-up is unchanged by yaw',
  );
  assert.ok(angleBetween(eyeBefore, eyeAfter) > 0.1, 'azimuth changed');
});

test('withPolarAngle keeps azimuth and restores an upright camera', () => {
  const q = defaultOrbitOrientation();
  orbitOrientation(q, 0, -400, q); // tilt far over the top
  const set = withPolarAngle(q, Math.PI * 0.28);
  const eye = eyeDirectionOf(set);
  assert.ok(Math.abs(Math.acos(eye.y) - Math.PI * 0.28) < 1e-6, 'polar angle applied');
  assert.ok(screenUpOf(set).y > 0, 'camera stays upright');
});

test('reset orientation is upright regardless of prior rolling', () => {
  const q = defaultOrbitOrientation();
  for (let i = 0; i < 50; i += 1) orbitOrientation(q, 13, -17, q);
  const reset = defaultOrbitOrientation();
  assert.ok(screenUpOf(reset).y > 0.5);
  assert.ok(Math.abs(screenUpOf(reset).dot(new THREE.Vector3(0, 1, 0))) > 0.5);
});

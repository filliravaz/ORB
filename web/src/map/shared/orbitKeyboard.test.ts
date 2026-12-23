import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import {
  defaultOrbitOrientation,
  eyeDirectionOf,
  freeMoveDirection,
  freeMoveSpeed,
  rollOrientation,
  screenUpOf,
} from './freeOrbit.ts';
import { OrbitKeyboard, ROLL_RATE_RAD_PER_SEC, type OrbitKeyEvent } from './orbitKeyboard.ts';

function key(code: string, extra: Partial<OrbitKeyEvent> = {}): OrbitKeyEvent {
  return { code, ctrlKey: false, altKey: false, metaKey: false, target: null, ...extra };
}

test('roll keeps the eye position and turns the screen up vector by the angle', () => {
  const q = defaultOrbitOrientation();
  const rolled = rollOrientation(q, 0.5);
  assert.ok(eyeDirectionOf(q).distanceTo(eyeDirectionOf(rolled)) < 1e-9);
  const angle = Math.acos(Math.min(1, screenUpOf(q).dot(screenUpOf(rolled))));
  assert.ok(Math.abs(angle - 0.5) < 1e-9);
});

test('Q and E produce opposite roll, scaled by dt', () => {
  const keys = new OrbitKeyboard();
  keys.handleKeyDown(key('KeyQ'));
  assert.ok(Math.abs(keys.rollAngleFor(0.1) - ROLL_RATE_RAD_PER_SEC * 0.1) < 1e-12);
  keys.handleKeyUp(key('KeyQ'));
  keys.handleKeyDown(key('KeyE'));
  assert.ok(Math.abs(keys.rollAngleFor(0.1) + ROLL_RATE_RAD_PER_SEC * 0.1) < 1e-12);
  keys.handleKeyUp(key('KeyE'));
  assert.equal(keys.rollAngleFor(0.1), 0);
});

test('Q/E still roll while Ctrl or Shift is held, but not with Alt or Meta', () => {
  const keys = new OrbitKeyboard();
  keys.handleKeyDown(key('ShiftLeft'));
  keys.handleKeyDown(key('KeyQ', { ctrlKey: true }));
  assert.ok(keys.rollAngleFor(0.1) > 0);
  keys.handleKeyUp(key('KeyQ'));
  keys.handleKeyDown(key('KeyE', { altKey: true }));
  assert.equal(keys.rollAngleFor(0.1), 0);
});

test('W/S/A/D, Space and Ctrl produce the expected intent; Shift is faster', () => {
  const keys = new OrbitKeyboard();
  keys.handleKeyDown(key('KeyW'));
  keys.handleKeyDown(key('KeyD'));
  let m = keys.moveIntent();
  assert.deepEqual([m.forward, m.strafe, m.vertical, m.fast, m.active], [1, 1, 0, false, true]);
  keys.handleKeyDown(key('Space'));
  keys.handleKeyDown(key('ShiftRight'));
  m = keys.moveIntent();
  assert.equal(m.vertical, 1);
  assert.equal(m.fast, true);
  keys.clear();
  keys.handleKeyDown(key('ControlLeft'));
  assert.equal(keys.moveIntent().vertical, -1);
  keys.clear();
  keys.handleKeyDown(key('KeyC'));
  assert.equal(keys.moveIntent().vertical, -1);
});

test('letter movement ignores Ctrl chords so browser shortcuts do not move the camera', () => {
  const keys = new OrbitKeyboard();
  keys.handleKeyDown(key('KeyS', { ctrlKey: true }));
  assert.equal(keys.moveIntent().active, false);
});

test('text fields, Space defaults and blur', () => {
  const keys = new OrbitKeyboard();
  const input = { tagName: 'INPUT', isContentEditable: false } as unknown as EventTarget;
  keys.handleKeyDown(key('KeyW', { target: input }));
  assert.equal(keys.moveIntent().active, false);

  let prevented = false;
  keys.handleKeyDown(key('Space', { preventDefault: () => { prevented = true; } }));
  assert.equal(prevented, true, 'Space default is suppressed so it does not click a focused button');
  keys.clear();
  assert.equal(keys.moveIntent().active, false, 'blur clears held state');
});

test('movement direction follows the view and is normalized on diagonals', () => {
  const q = defaultOrbitOrientation();
  const fwd = freeMoveDirection(q, { forward: 1, strafe: 0, vertical: 0 });
  const eye = eyeDirectionOf(q);
  assert.ok(fwd.distanceTo(eye.clone().negate()) < 1e-9, 'forward is toward the target');
  const diag = freeMoveDirection(new THREE.Quaternion(), { forward: 1, strafe: 1, vertical: 0 });
  assert.ok(Math.abs(diag.length() - 1) < 1e-9);
  const up = freeMoveDirection(new THREE.Quaternion(), { forward: 0, strafe: 0, vertical: 1 });
  assert.ok(up.distanceTo(new THREE.Vector3(0, 1, 0)) < 1e-9);
});

test('move speed scales with distance and Shift', () => {
  assert.ok(freeMoveSpeed(1000, 1, false) > freeMoveSpeed(10, 1, false));
  assert.equal(freeMoveSpeed(1, 5, false), 5, 'floor keeps movement usable near targets');
  assert.equal(freeMoveSpeed(100, 1, true), freeMoveSpeed(100, 1, false) * 4);
});

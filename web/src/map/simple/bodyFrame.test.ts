import assert from 'node:assert/strict';
import test from 'node:test';
import {
  bodyFixedToWorld,
  bodyFrameToWorld,
  isSpinningBodyKind,
  rotateDirY,
  worldToBodyFrame,
  type BodyFixedRef,
  type FrameVec3,
} from './bodyFrame.ts';
import { rotateAroundY } from './bodyRotation.ts';
import { ReferenceFrameResolver } from './ReferenceFrameResolver.ts';

const CENTER: FrameVec3 = { x: 1e9, y: -2e9, z: 3e6 };
const out = (): FrameVec3 => ({ x: 0, y: 0, z: 0 });
const close = (a: number, b: number, eps = 1e-6) =>
  assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

test('spinning kinds are planets and moons only', () => {
  assert.equal(isSpinningBodyKind('planet'), true);
  assert.equal(isSpinningBodyKind('moon'), true);
  assert.equal(isSpinningBodyKind('station'), false);
  assert.equal(isSpinningBodyKind('asteroidBelt'), false);
  assert.equal(isSpinningBodyKind('star'), false);
});

test('Y rotation matches rotateAroundY exactly (same sign convention)', () => {
  const v = { x: 3, y: 5, z: -2 };
  for (const a of [0.3, 1.9, -2.4]) {
    const ref = rotateAroundY(v, a);
    const mine = rotateDirY(v, a, out());
    close(mine.x, ref.x, 1e-12);
    close(mine.y, ref.y, 1e-12);
    close(mine.z, ref.z, 1e-12);
  }
});

test('spin keeps the Y (pole) component and rotates the equatorial plane', () => {
  const p = { x: CENTER.x + 100, y: CENTER.y + 7, z: CENTER.z };
  const w = bodyFrameToWorld(p, CENTER, Math.PI / 2, out());
  close(w.y - CENTER.y, 7, 1e-6);
  close(Math.hypot(w.x - CENTER.x, w.z - CENTER.z), 100, 1e-4);
});

test('world to body frame is the exact inverse', () => {
  const p = { x: CENTER.x + 4e6, y: CENTER.y - 2.5e6, z: CENTER.z + 1234.5 };
  const angle = 1.234;
  const b = worldToBodyFrame(p, CENTER, angle, out());
  const back = bodyFrameToWorld(b, CENTER, angle, out());
  close(back.x, p.x, 1e-3);
  close(back.y, p.y, 1e-3);
  close(back.z, p.z, 1e-3);
});

test('body-fixed reference follows the spin; zero spin gives centre + local', () => {
  const ref: BodyFixedRef = { bodyId: 'b', center: CENTER, local: { x: 1000, y: 5, z: 0 } };
  const still = bodyFixedToWorld(ref, 0, out());
  assert.equal(still.x, CENTER.x + 1000);
  assert.equal(still.y, CENTER.y + 5);
  const turned = bodyFixedToWorld(ref, Math.PI, out());
  close(turned.x - CENTER.x, -1000, 1e-3);
  close(turned.z - CENTER.z, 0, 1e-3);
  assert.equal(turned.y, CENTER.y + 5);
});

test('two surface points keep their separation under any spin', () => {
  const a: BodyFixedRef = { bodyId: 'b', center: CENTER, local: { x: 300, y: 0, z: 400 } };
  const b: BodyFixedRef = { bodyId: 'b', center: CENTER, local: { x: 0, y: 0, z: 0 } };
  for (const angle of [0, 0.7, 2.9, -1.3]) {
    const wa = bodyFixedToWorld(a, angle, out());
    const wb = bodyFixedToWorld(b, angle, out());
    close(Math.hypot(wa.x - wb.x, wa.y - wb.y, wa.z - wb.z), 500, 1e-3);
  }
});

test('resolver marks surface POI positions as body-fixed with a local offset', () => {
  const resolver = new ReferenceFrameResolver({
    id: 'sys',
    name: 'Sys',
    star: { id: 'sun', name: 'Sun', kind: 'star', position: { x: 0, y: 0, z: 0 }, radiusMeters: 1 },
    bodies: [
      {
        id: 'terra',
        name: 'Terra',
        kind: 'planet',
        parentId: 'sun',
        referenceFrame: 'planet_terra',
        position: { x: 1000, y: 2000, z: 3000 },
        radiusMeters: 500,
      },
      {
        id: 'station',
        name: 'Station',
        kind: 'station',
        parentId: 'sun',
        referenceFrame: 'station_x',
        position: { x: 9000, y: 0, z: 0 },
        radiusMeters: 50,
      },
    ],
    pois: [
      {
        id: 'base',
        name: 'Base',
        category: 'outpost',
        parentBodyId: 'terra',
        referenceFrame: 'base_frame',
        position: { x: 1100, y: 2000, z: 3000 },
      },
      {
        id: 'orbital',
        name: 'Orbital Hab',
        category: 'station',
        parentBodyId: 'terra',
        referenceFrame: 'hab_frame',
        // 700 m from the centre of a 500 m body
        position: { x: 1700, y: 2000, z: 3000 },
      },
    ],
  } as never);

  const pos = (coords: { x: number; y: number; z: number }, referenceFrame: string) =>
    resolver.resolve({
      callsign: 'a',
      coords,
      referenceFrame,
      aimDirection: null,
      altitude: 0,
      radarAltitude: 0,
      speed: 0,
      isLanded: false,
    } as never);

  const surface = pos({ x: 5, y: 6, z: 7 }, 'base_frame');
  assert.ok(surface);
  assert.deepEqual(surface.bodyFixed?.local, { x: 105, y: 6, z: 7 });
  assert.deepEqual(surface.bodyFixed?.center, { x: 1000, y: 2000, z: 3000 });
  assert.equal(surface.bodyFixed?.bodyId, 'terra');
  assert.equal(surface.x, 1105);

  const orbital = pos({ x: 1, y: 0, z: 0 }, 'hab_frame');
  assert.ok(orbital);
  assert.equal(orbital.bodyFixed ?? null, null);

  const planet = pos({ x: 0, y: 0, z: 0 }, 'Terra');
  assert.ok(planet);
  assert.equal(planet.bodyFixed?.bodyId, 'terra');
  assert.deepEqual(planet.bodyFixed?.local, { x: 0, y: 0, z: 0 });
});

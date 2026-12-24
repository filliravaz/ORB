import assert from 'node:assert/strict';
import test from 'node:test';
import { buildGroundPatch, groundAxis, poiFrameQuat, rotateByQuat, type GroundBody } from './groundPatch.ts';
import type { GroundPatchReply, GroundPatchRequest } from './groundPatchWorker.ts';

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

test('worker builds ground under a surface POI but not under one in orbit', async (t) => {
  const radius = 1_000_000;
  const files: Record<string, unknown> = {
    'terrain/index.json': { bodies: { moon: { radius, json: 'terrain/moon.json', bin: 'terrain/moon.bin' } } },
    'terrain/moon.json': {
      scaleH: 100,
      heightmap: { width: 4, height: 4, byteOffset: 0, byteLength: 32 },
      splatMap: { width: 4, height: 4, byteOffset: 32, byteLength: 64 },
    },
    'universe/sys.json': { bodies: [{ id: 'moon', name: 'Moon' }] },
  };
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    const path = url.replace('http://pack/', '');
    return path === 'terrain/moon.bin' ? new Response(new ArrayBuffer(96)) : Response.json(files[path]);
  });
  const scope = {} as {
    onmessage: (e: { data: GroundPatchRequest }) => void;
    postMessage: (reply: GroundPatchReply | null) => void;
  };
  const hadSelf = Object.getOwnPropertyDescriptor(globalThis, 'self');
  Object.defineProperty(globalThis, 'self', { value: scope, configurable: true });
  t.after(() => {
    if (hadSelf) Object.defineProperty(globalThis, 'self', hadSelf);
    else Reflect.deleteProperty(globalThis, 'self');
  });
  await import('./groundPatchWorker.ts');
  const request = (distance: number) =>
    new Promise<GroundPatchReply | null>((resolve) => {
      scope.postMessage = resolve;
      scope.onmessage({
        data: {
          baseUrl: 'http://pack',
          systemId: 'sys',
          bodyId: 'moon',
          poi: { origin: { x: distance, y: 0, z: 0 }, pad: { radius: 100, apron: 100 } },
          halfSizeMeters: 4_000,
        },
      });
    });

  assert.ok((await request(radius))?.patch);
  assert.ok((await request(radius + 5_000))?.patch, 'slightly above the ground');
  // Not assert.equal: printing a whole patch on failure takes minutes
  assert.ok((await request(radius * 10)) === null, 'in orbit');
});

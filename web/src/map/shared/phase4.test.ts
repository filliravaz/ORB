import assert from 'node:assert/strict';
import test from 'node:test';
import { FloatingOriginCamera } from './FloatingOriginCamera.ts';
import {
  getQualityPreset,
  graphicsModeToPresetId,
  QUALITY_PRESETS,
} from './qualityPresets.ts';
import {
  getBoundingSphereRadius,
  PoiStreamManager,
  selectModuleAssetPath,
  selectPoiLodTier,
} from '../detailed/PoiStreamManager.ts';
import { AssetRequestManager } from './AssetRequestManager.ts';

test('FloatingOriginCamera recenters only when distance exceeds threshold', () => {
  const cam = new FloatingOriginCamera([0, 0, 0], [0, 0, 0]);

  cam.setWorldPosition(600, 800, 0); // distance = 1000
  const atThreshold = cam.recenterIfNeeded(1000);
  assert.equal(atThreshold.recentered, false);
  assert.deepEqual(atThreshold.delta, [0, 0, 0]);
  assert.deepEqual(cam.renderOrigin, [0, 0, 0]);

  cam.setWorldPosition(601, 800, 0); // distance > 1000
  const overThreshold = cam.recenterIfNeeded(1000);
  assert.equal(overThreshold.recentered, true);
  assert.deepEqual(overThreshold.delta, [601, 800, 0]);
  assert.deepEqual(cam.renderOrigin, [601, 800, 0]);
});

test('FloatingOriginCamera preserves round-trip accuracy at 1e9 m scale', () => {
  const camPos: [number, number, number] = [1_234_567_890.5, -2_000_000_000.25, 987_654_321.75];
  const cam = new FloatingOriginCamera(camPos);
  const res = cam.recenterIfNeeded(1000);
  assert.equal(res.recentered, true);

  const nearbyWorld: [number, number, number] = [
    camPos[0] + 12.3456,
    camPos[1] - 4.5,
    camPos[2] + 99.125,
  ];
  const out: [number, number, number] = [0, 0, 0];
  const renderPos = cam.toRenderSpace(nearbyWorld, out);
  assert.equal(renderPos, out);
  assert.ok(Math.abs(renderPos[0] - 12.3456) < 1e-6);
  assert.ok(Math.abs(renderPos[1] + 4.5) < 1e-6);
  assert.ok(Math.abs(renderPos[2] - 99.125) < 1e-6);

  const roundTrip = cam.toWorldSpace(renderPos);
  assert.ok(Math.abs(roundTrip[0] - nearbyWorld[0]) < 1e-6);
  assert.ok(Math.abs(roundTrip[1] - nearbyWorld[1]) < 1e-6);
  assert.ok(Math.abs(roundTrip[2] - nearbyWorld[2]) < 1e-6);
});

test('selectPoiLodTier selects tiers by distance/radius and applies bias', () => {
  assert.equal(selectPoiLodTier(50, 10), 'full'); // ratio 5 <= 6
  assert.equal(selectPoiLodTier(60, 10), 'full'); // ratio 6 <= 6
  assert.equal(selectPoiLodTier(61, 10), 'mid'); // ratio 6.1
  assert.equal(selectPoiLodTier(240, 10), 'mid'); // ratio 24
  assert.equal(selectPoiLodTier(241, 10), 'far'); // ratio 24.1

  // Negative bias steps down sooner (bias = -1 -> half thresholds)
  assert.equal(selectPoiLodTier(50, 10, -1), 'mid');
  assert.equal(selectPoiLodTier(130, 10, -1), 'far');

  // Positive bias keeps higher detail further (bias = +1 -> double thresholds)
  assert.equal(selectPoiLodTier(110, 10, 1), 'full');
  assert.equal(selectPoiLodTier(450, 10, 1), 'mid');
});

test('selectPoiLodTier falls back cleanly when requested LOD path is missing', () => {
  assert.equal(
    selectPoiLodTier(100, 10, 0, { full: 'a_full.glb', far: 'a_far.glb' }),
    'full',
  );
  assert.equal(
    selectPoiLodTier(100, 10, 0, { far: 'a_far.glb' }),
    'far',
  );
  assert.equal(
    selectPoiLodTier(500, 10, 0, { mid: 'a_mid.glb', full: 'a_full.glb' }),
    'mid',
  );
  assert.equal(
    selectPoiLodTier(10, 10, 0, { far: 'a_far.glb' }),
    'far',
  );
});

test('getBoundingSphereRadius handles object and tuple bounding spheres', () => {
  assert.equal(getBoundingSphereRadius({ center: [1, 2, 3], radius: 42 }), 42);
  assert.equal(getBoundingSphereRadius([1, 2, 3, 25]), 25);
  assert.equal(getBoundingSphereRadius(undefined, 15), 15);
  assert.equal(getBoundingSphereRadius([0, 0, 0, -5], 15), 15);
});

test('qualityPresets exposes typed presets and maps GraphicsMode cleanly', () => {
  assert.deepEqual(Object.keys(QUALITY_PRESETS).sort(), [
    'balanced',
    'high',
    'holo',
    'low',
  ]);
  assert.equal(getQualityPreset('holo').atmoEnabled, false);
  assert.equal(getQualityPreset('balanced').atmoEnabled, true);
  assert.ok(getQualityPreset('low').maxTerrainLevel < getQualityPreset('balanced').maxTerrainLevel);
  assert.ok(getQualityPreset('balanced').maxTerrainLevel < getQualityPreset('high').maxTerrainLevel);
  assert.ok(getQualityPreset('low').poiLodBias < getQualityPreset('high').poiLodBias);

  assert.equal(graphicsModeToPresetId('holo'), 'holo');
  assert.equal(graphicsModeToPresetId('low-res'), 'low');
  assert.equal(graphicsModeToPresetId('standard'), 'balanced');

  const low = getQualityPreset('low');
  const std = getQualityPreset('balanced');
  assert.equal(low.maxTerrainLevel, 5);
  assert.equal(low.terrainSseThreshold, 110);
  assert.equal(low.maxTerrainTiles, 160);
  assert.equal(low.terrainSegments, 48);
  assert.equal(low.atmoEnabled, false);
  assert.equal(low.poiLodBias, -1);

  assert.equal(std.maxTerrainLevel, 8);
  assert.equal(std.terrainSseThreshold, 52);
  assert.equal(std.maxTerrainTiles, 384);
  assert.equal(std.terrainSegments, 96);
  assert.equal(std.atmoEnabled, true);
  assert.equal(std.poiLodBias, 0);
});

test('selectModuleAssetPath respects lodPaths, bias, and disallowFullLod', () => {
  const mod = {
    assetPath: 'modules/full.glb',
    lodPaths: {
      full: 'modules/full.glb',
      mid: 'modules/mid.glb',
      far: 'modules/far.glb',
    },
  };

  // Standard close range -> full; mid range -> mid; far range -> far
  assert.deepEqual(
    selectModuleAssetPath(mod, { poiLodBias: 0, cameraDistanceMeters: 500 }),
    { assetPath: 'modules/full.glb', tier: 'full' },
  );
  assert.deepEqual(
    selectModuleAssetPath(mod, { poiLodBias: 0, cameraDistanceMeters: 5_000 }),
    { assetPath: 'modules/mid.glb', tier: 'mid' },
  );
  assert.deepEqual(
    selectModuleAssetPath(mod, { poiLodBias: 0, cameraDistanceMeters: 15_000 }),
    { assetPath: 'modules/far.glb', tier: 'far' },
  );

  // Low-res caps full -> mid at close range, and steps to far sooner via negative bias
  assert.deepEqual(
    selectModuleAssetPath(mod, { poiLodBias: -1, cameraDistanceMeters: 0, disallowFullLod: true }),
    { assetPath: 'modules/mid.glb', tier: 'mid' },
  );
  assert.deepEqual(
    selectModuleAssetPath(mod, { poiLodBias: -1, cameraDistanceMeters: 7_000, disallowFullLod: true }),
    { assetPath: 'modules/far.glb', tier: 'far' },
  );

  // If only 'full' exists, disallowFullLod still falls back to 'full'
  assert.deepEqual(
    selectModuleAssetPath(
      { assetPath: 'modules/only.glb', lodPaths: { full: 'modules/only.glb' } },
      { poiLodBias: -1, cameraDistanceMeters: 0, disallowFullLod: true },
    ),
    { assetPath: 'modules/only.glb', tier: 'full' },
  );
});

function createControlledRequestManager() {
  const requests: Array<{
    url: string;
    priority: string | undefined;
    signal: AbortSignal | undefined;
    resolve: (buf: ArrayBuffer) => void;
    reject: (err: unknown) => void;
  }> = [];

  const mock = {
    fetchArrayBuffer(
      url: string,
      options: { priority?: string; signal?: AbortSignal } = {},
    ): Promise<ArrayBuffer> {
      return new Promise<ArrayBuffer>((resolve, reject) => {
        const entry = { url, priority: options.priority, signal: options.signal, resolve, reject };
        requests.push(entry);
        options.signal?.addEventListener('abort', () => {
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        });
      });
    },
  } as unknown as AssetRequestManager;

  return { mock, requests };
}

const sampleModule = {
  id: 'mod-a',
  assetPath: 'pois/p/mod_full.glb',
  position: [0, 0, 0] as [number, number, number],
  boundingSphere: { center: [0, 0, 0] as [number, number, number], radius: 10 },
  lodPaths: {
    full: 'pois/p/mod_full.glb',
    mid: 'pois/p/mod_mid.glb',
    far: 'pois/p/mod_far.glb',
  },
};

test('PoiStreamManager aborts previous in-flight request on same-tier overwrite and stale-tier switch', async () => {
  const { mock, requests } = createControlledRequestManager();
  const stream = new PoiStreamManager(mock);

  // First request at 'mid' tier (distance 100 / radius 10 = 10)
  const p1 = stream.fetchModuleLod(sampleModule, 100, '/map-assets');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, '/map-assets/pois/p/mod_mid.glb');
  assert.equal(requests[0].priority, 'normal');

  // Same-tier overwrite must abort p1
  const p2 = stream.fetchModuleLod(sampleModule, 120, '/map-assets');
  await assert.rejects(p1, { name: 'AbortError' });
  assert.equal(requests[0].signal?.aborted, true);
  assert.equal(requests[1].signal?.aborted, false);

  // Stale-tier switch ('mid' -> 'full') must abort p2
  const p3 = stream.fetchModuleLod(sampleModule, 20, '/map-assets');
  await assert.rejects(p2, { name: 'AbortError' });
  assert.equal(requests[1].signal?.aborted, true);
  assert.equal(requests[2].url, '/map-assets/pois/p/mod_full.glb');
  assert.equal(requests[2].priority, 'high');

  requests[2].resolve(new ArrayBuffer(8));
  const res = await p3;
  assert.equal(res.tier, 'full');
  assert.equal(res.buffer.byteLength, 8);
});

test('PoiStreamManager.cancelModule and dispose abort active requests and clear activeTiers', async () => {
  const { mock, requests } = createControlledRequestManager();
  const stream = new PoiStreamManager(mock);

  const p1 = stream.fetchModuleLod(sampleModule, 300, '/map-assets');
  assert.equal(requests[0].priority, 'low');
  stream.cancelModule('mod-a');
  await assert.rejects(p1, { name: 'AbortError' });
  assert.equal(requests[0].signal?.aborted, true);

  const p2 = stream.fetchModuleLod(sampleModule, 20, '/map-assets');
  stream.dispose();
  await assert.rejects(p2, { name: 'AbortError' });
  assert.equal(requests[1].signal?.aborted, true);
});

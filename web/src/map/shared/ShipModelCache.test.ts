import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { AssetRequestManager } from './AssetRequestManager.ts';
import { MAX_SHIP_MODELS, ShipModelCache, type ShipClassAsset } from './ShipModelCache.ts';

const asset = (): ShipClassAsset => ({ geometry: new THREE.BufferGeometry(), edges: new THREE.BufferGeometry() });

test('ShipModelCache frees the longest unused models over its limit, never ones in use', async () => {
  const cache = new ShipModelCache('/ships', new AssetRequestManager({ fetchFn: async () => new Response(null, { status: 404 }) }));
  const loaded = new Map<string, ShipClassAsset>();
  const disposed: string[] = [];
  Object.assign(cache, {
    loadClass: async (key: string) => {
      const a = asset();
      a.geometry.addEventListener('dispose', () => disposed.push(key));
      loaded.set(key, a);
      return a;
    },
  });
  const now = performance.now();
  // Class 0 was asked for first but is still on screen
  for (let i = 0; i < MAX_SHIP_MODELS; i += 1) {
    cache.getOrRequest(`ship${i}`, now - 60_000 + i);
    await cache.request(`ship${i}`);
  }
  cache.getOrRequest('ship0', now);
  cache.getOrRequest('extra', now);
  await cache.request('extra');
  assert.deepEqual(disposed.map((k) => k.toLowerCase()), ['ship1']);
  assert.ok(cache.peek('ship0'));
  assert.equal(cache.peek('ship1'), undefined, 'can be requested again');
  cache.dispose();
  assert.equal(disposed.length, MAX_SHIP_MODELS + 1);
});

test('ShipModelCache.dispose aborts its downloads', async () => {
  let signal: AbortSignal | null | undefined;
  const requests = new AssetRequestManager({
    fetchFn: (_url, init) => {
      signal = init?.signal;
      return new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
      });
    },
  });
  const cache = new ShipModelCache('/ships', requests);
  const pending = cache.request('ship');
  await new Promise((resolve) => setTimeout(resolve, 0));
  cache.dispose();
  assert.equal(await pending, null);
  assert.equal(signal?.aborted, true);
});

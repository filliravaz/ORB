import assert from 'node:assert/strict';
import test from 'node:test';
import type * as THREE from 'three';
import type { CatalogPoiEntry } from '../../types/assets.ts';
import { generateTerrainTile, type TerrainHeightmapInput } from '../terrain/terrainWorker.ts';
import { GroundedWorldLayer, STARMAP_MAX_TRIANGLES } from './GroundedWorldLayer.ts';

const R = 1_000_000;
const CAMERA = { x: R, y: 0, z: 0 };

/** Minimal GLB: `triangles` copies of one triangle, 0..1 m high. */
function glb(triangles: number): ArrayBuffer {
  const indices = new Uint16Array(triangles * 3).map((_, i) => i % 3);
  const indexBytes = Math.ceil(indices.byteLength / 4) * 4;
  const bin = new Uint8Array(36 + indexBytes);
  bin.set(new Uint8Array(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer));
  bin.set(new Uint8Array(indices.buffer), 36);
  let json = JSON.stringify({
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    buffers: [{ byteLength: bin.byteLength }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 36 },
      { buffer: 0, byteOffset: 36, byteLength: indices.byteLength },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] },
      { bufferView: 1, componentType: 5123, count: indices.length, type: 'SCALAR' },
    ],
  });
  json = json.padEnd(Math.ceil(json.length / 4) * 4, ' ');
  const out = new Uint8Array(28 + json.length + bin.byteLength);
  const view = new DataView(out.buffer);
  [0x46546c67, 2, out.byteLength, json.length, 0x4e4f534a].forEach((v, i) => view.setUint32(i * 4, v, true));
  out.set(new TextEncoder().encode(json), 20);
  view.setUint32(20 + json.length, bin.byteLength, true);
  view.setUint32(24 + json.length, 0x004e4942, true);
  out.set(bin, 28 + json.length);
  return out.buffer;
}

interface FakePoi {
  id: string;
  /** Metres from the camera along +Y. */
  y: number;
  altitude?: number;
  grounded?: boolean;
  modules?: Array<{ id: string; assetPath: string; position: number[]; category?: string }>;
}

/** A layer over fake POIs, with `fetch` answered from their manifests. `respond` overrides one URL. */
function rig(pois: FakePoi[], respond?: (url: string, init?: RequestInit) => Promise<Response> | null, triangles = 1) {
  const model = glb(triangles);
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    const url = String(input);
    const custom = respond?.(url, init);
    if (custom) return custom;
    const poi = pois.find((p) => url.endsWith(`/${p.id}/manifest.json`));
    if (poi) return Response.json({ id: poi.id, boundingRadiusMeters: 5_000, modules: poi.modules ?? [] });
    if (url.endsWith('.glb')) return new Response(model.slice(0));
    return new Response(null, { status: 404 });
  }) as typeof fetch;
  const body = { data: { id: 'moon', kind: 'moon', radiusMeters: R }, worldPos: { x: 0, y: 0, z: 0 } };
  const records = pois.map((p) => ({
    data: { id: p.id, name: p.id, category: 'outpost' },
    worldPos: { x: R + (p.altitude ?? 0), y: p.y, z: 0 },
    parentBody: body,
    grounded: p.grounded ?? false,
  }));
  const celestial = { getAllPois: () => records, getAllBodies: () => [], getBodySpinAngle: () => 0 };
  const layer = new GroundedWorldLayer();
  // Every test gets its own URLs: the request cache is shared by the module
  layer.setAssetBaseUrl(`/t${(rig.count += 1)}`);
  layer.setGraphicsMode('standard');
  layer.setCatalogPois(
    pois.map((p) => ({ id: p.id, name: p.id, systemId: 's', path: `pois/${p.id}/manifest.json`, hasDetailedModel: true }) as CatalogPoiEntry),
  );
  let now = 0;
  const frame = async (camera = CAMERA, visible = true) => {
    now += 16;
    layer.update(camera, 1e-6, now, 1080, 48, celestial as never, null, null, visible);
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  const until = async (done: () => boolean) => {
    for (let i = 0; i < 2_000 && !done(); i += 1) await frame();
    assert.ok(done(), 'timed out');
  };
  const inner = layer as unknown as Internals;
  const complete = (id: string) => inner.managedPois.get(id)?.complete === true;
  return { layer, inner, body, celestial, frame, until, complete, restore: () => { layer.dispose(); globalThis.fetch = original; } };
}
rig.count = 0;

/** The private state these tests set up or look at. */
interface Internals {
  managedPois: Map<string, { complete: boolean; triangles: number; holder: THREE.Group; result: { group: THREE.Group } }>;
  poiLoader: { moduleCache: Map<string, unknown> };
  tiles: Map<string, { mesh: THREE.Mesh }>;
  staleTileIds: Set<string>;
  quadtree: { update(cam: number[], now: number): unknown };
  terrainWorkerEpoch: number;
  handleTileResult(result: unknown): void;
  refreshActiveBodyMods(celestial: unknown): void;
  resetTileTree(): void;
}

function flat(height: number): TerrainHeightmapInput {
  return { data: new Uint16Array(16), width: 4, height: 4, heightScale: 1_000, heightBias: height };
}

function activateTerrain(layer: GroundedWorldLayer, height: number, bodyId = 'moon', radius = R) {
  Object.assign(layer, {
    activeBodyId: bodyId,
    activeBodyRadiusMeters: radius,
    activeHeightmap: flat(height),
    terrainDataReady: true,
  });
}

const radiusOf = (p: { x: number; y: number; z: number } | null) => (p ? Math.hypot(p.x, p.y, p.z) : NaN);

test('a grounded POI sits on the drawn ground, whatever altitude and body radius the universe file gives', async () => {
  const module = { id: 'm', assetPath: 'm.glb', position: [0, 0, 0] };
  const r = rig([{ id: 'a', y: 1_000, altitude: 500, grounded: true, modules: [module, { ...module, id: 'n' }] }]);
  try {
    // The terrain pack's radius is 300 m smaller than the universe file's; the ground is 250 m up
    activateTerrain(r.layer, 250, 'moon', R - 300);
    await r.until(() => r.complete('a'));
    await r.frame();
    assert.ok(Math.abs(radiusOf(r.layer.getPoiGroundWorldPos('a')) - (R - 300 + 250)) < 0.01);
  } finally {
    r.restore();
  }
});

test('a POI over the frozen ocean sits on the ice, not on the sea bed', async () => {
  const module = { id: 'm', assetPath: 'm.glb', position: [0, 0, 0] };
  const r = rig([{ id: 'a', y: 1_000, grounded: true, modules: [module, { ...module, id: 'n' }] }]);
  try {
    r.body.data.id = 'stanton4';
    activateTerrain(r.layer, -200, 'stanton4');
    await r.until(() => r.complete('a'));
    await r.frame();
    assert.ok(Math.abs(radiusOf(r.layer.getPoiGroundWorldPos('a')) - R) < 0.01);
  } finally {
    r.restore();
  }
});

test('modules above ground level keep their height when the POI is seated', async () => {
  const r = rig([
    {
      id: 'a',
      y: 1_000,
      grounded: true,
      modules: [
        { id: 'base', assetPath: 'base.glb', position: [0, 0, 0] },
        { id: 'roof', assetPath: 'roof.glb', position: [0, 20, 0] },
      ],
    },
  ]);
  try {
    activateTerrain(r.layer, 0);
    await r.until(() => r.complete('a'));
    await r.frame();
    const batches = r.inner.managedPois.get('a')!.result.group.children;
    assert.equal(batches.length, 2);
    for (const batch of batches) assert.equal(batch.position.y, 0);
  } finally {
    r.restore();
  }
});

test('an orbiting base is not placed on the ground', async () => {
  const r = rig([{ id: 'a', y: 1_000, altitude: 30_000 }]);
  try {
    activateTerrain(r.layer, 250);
    await r.until(() => r.complete('a'));
    await r.frame();
    assert.ok(Math.abs(radiusOf(r.layer.getPoiGroundWorldPos('a')) - Math.hypot(R + 30_000, 1_000)) < 0.01);
  } finally {
    r.restore();
  }
});

test('levelling the ground under a loaded outpost rebuilds only the tiles around it', async () => {
  const r = rig([{ id: 'a', y: 1_000, grounded: true, modules: [{ id: 'm', assetPath: 'm.glb', position: [0, 0, 0] }] }]);
  try {
    const { inner } = r;
    activateTerrain(r.layer, 0);
    const posted: Array<{ t?: string; id?: string }> = [];
    Object.assign(r.layer, {
      worker: { postMessage: (m: { t?: string }) => posted.push(m), terminate: () => {} },
      activeBodyColors: { near: '#fff', mid: '#fff', far: '#fff', bedrock: '#fff' },
    });
    inner.resetTileTree();
    inner.quadtree.update([R * 2, 0, 0], 0);
    const deliver = (face: number) =>
      inner.handleTileResult({
        ...generateTerrainTile({ id: '', face: face as 0, level: 0, i: 0, j: 0, radius: R, segments: 96 }),
        id: `${inner.terrainWorkerEpoch}#${face}:0:0:0`,
      });
    for (let face = 0; face < 6; face += 1) deliver(face);
    const before = new Map([...inner.tiles].map(([id, tile]) => [id, tile.mesh]));
    assert.equal(before.size, 6);

    await r.until(() => r.complete('a'));
    inner.refreshActiveBodyMods(r.celestial);
    assert.equal(posted.at(-1)?.t, 'setMods');
    // Face 0 looks along +X, where the outpost stands; face 1 is the far side
    assert.ok(inner.staleTileIds.has('0:0:0:0'));
    assert.ok(!inner.staleTileIds.has('1:0:0:0'));
    assert.equal(inner.tiles.get('0:0:0:0')?.mesh, before.get('0:0:0:0'), 'old ground stays until replaced');
    deliver(0);
    assert.notEqual(inner.tiles.get('0:0:0:0')?.mesh, before.get('0:0:0:0'));
    assert.ok(!inner.staleTileIds.has('0:0:0:0'));

    // A tile the quadtree evicted while the worker was building it must not be mounted
    inner.handleTileResult({
      ...generateTerrainTile({ id: '', face: 0, level: 5, i: 1, j: 1, radius: R, segments: 96 }),
      id: `${inner.terrainWorkerEpoch}#0:5:1:1`,
    });
    assert.equal(inner.tiles.size, 6);
  } finally {
    r.restore();
  }
});

test('panning away or hiding POIs aborts what is still downloading', async () => {
  const signals: AbortSignal[] = [];
  const hang = (url: string, init?: RequestInit) => {
    if (!url.endsWith('.glb')) return null;
    signals.push(init!.signal!);
    return new Promise<Response>((_, reject) => {
      init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason));
    });
  };
  const modules = [{ id: 'm', assetPath: 'm.glb', position: [0, 0, 0] }];
  const r = rig([{ id: 'a', y: 1_000, modules }], hang);
  try {
    await r.until(() => signals.length === 1);
    // 100 km away: too far to draw, though still inside the radius where a loaded POI is cached
    await r.frame({ ...CAMERA, y: -99_000 });
    assert.equal(signals[0].aborted, true);
    assert.equal(r.inner.managedPois.size, 0);

    await r.until(() => signals.length === 2);
    await r.frame(CAMERA, false);
    assert.equal(signals[1].aborted, true);
  } finally {
    r.restore();
  }
});

test('one missing model does not take the rest of the POI with it', async () => {
  const r = rig(
    [{ id: 'a', y: 1_000, modules: [{ id: 'x', assetPath: 'gone.glb', position: [0, 0, 0] }, { id: 'm', assetPath: 'm.glb', position: [50, 0, 0] }] }],
    (url) => (url.endsWith('gone.glb') ? Promise.resolve(new Response(null, { status: 404 })) : null),
  );
  try {
    await r.until(() => r.complete('a'));
    assert.equal(r.inner.managedPois.get('a')!.result.group.children.length, 1);
    assert.equal(r.layer.isPoiModelVisible('a'), true);
  } finally {
    r.restore();
  }
});

test('the triangle cap holds across all POIs and the furthest are freed from the GPU', async () => {
  // Ten POIs of 3 M triangles each against a 24 M cap
  const pois = Array.from({ length: 10 }, (_, i) => ({
    id: `p${i}`,
    y: 5_000 * (i + 1),
    modules: Array.from({ length: 1_000 }, (_, k) => ({ id: `${i}-${k}`, assetPath: `p${i}.glb`, position: [k, 0, 0] })),
  }));
  const r = rig(pois, undefined, 3_000);
  try {
    const disposed = new Set<string>();
    const seen = new Map<string, THREE.BufferGeometry>();
    const watch = () => {
      let total = 0;
      for (const [id, rec] of r.inner.managedPois) {
        total += rec.triangles;
        const mesh = rec.result?.group.children[0]?.children[0] as THREE.Mesh | undefined;
        if (mesh && !seen.has(id)) {
          seen.set(id, mesh.geometry);
          mesh.geometry.addEventListener('dispose', () => disposed.add(id));
        }
      }
      return total;
    };
    await r.until(() => {
      watch();
      return seen.size >= 9 || (r.inner.managedPois.size === 8 && [...r.inner.managedPois.keys()].every(r.complete));
    });
    for (let i = 0; i < 50; i += 1) await r.frame();
    assert.equal(watch(), STARMAP_MAX_TRIANGLES);
    assert.deepEqual([...r.inner.managedPois.keys()].sort(), pois.slice(0, 8).map((p) => p.id));
    // Whatever was mounted and then dropped is out of the loader cache and disposed
    for (const id of seen.keys()) if (!r.inner.managedPois.has(id)) assert.ok(disposed.has(id), id);
    assert.equal(r.inner.poiLoader.moduleCache.size, 8);
  } finally {
    r.restore();
  }
});

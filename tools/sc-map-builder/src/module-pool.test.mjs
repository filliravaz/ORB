import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Document, NodeIO } from '@gltf-transform/core';
import { buildPack } from './build-pack.mjs';
import { embedTexturesInGlbs } from './embed-textures.mjs';
import { optimizeModules } from './module-pool.mjs';

async function writeGrid(file, segs) {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const positions = [];
  const indices = [];
  const stride = segs + 1;
  for (let z = 0; z <= segs; z++) {
    for (let x = 0; x <= segs; x++) positions.push(x, Math.sin(x * 0.4) * Math.cos(z * 0.4), z);
  }
  for (let z = 0; z < segs; z++) {
    for (let x = 0; x < segs; x++) {
      const a = z * stride + x;
      indices.push(a, a + stride, a + 1, a + 1, a + stride, a + stride + 1);
    }
  }
  const pos = doc.createAccessor().setType('VEC3').setArray(new Float32Array(positions)).setBuffer(buffer);
  const idx = doc.createAccessor().setType('SCALAR').setArray(new Uint16Array(indices)).setBuffer(buffer);
  const mat = doc.createMaterial('hull');
  const prim = doc.createPrimitive().setAttribute('POSITION', pos).setIndices(idx).setMaterial(mat);
  const node = doc.createNode('n').setMesh(doc.createMesh('grid').addPrimitive(prim));
  doc.createScene('s').addChild(node);
  await new NodeIO().write(file, doc);
  return file;
}

async function withTmp(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'orb-pool-'));
  try {
    await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

const run = (files, out, options) => optimizeModules(files, out, { concurrency: 1, ...options });
const counts = ({ cached, built }) => ({ cached, built });
const exists = (file) => fs.access(file).then(() => true, () => false);

async function readModules(out) {
  const dir = path.join(out, 'modules');
  const names = (await fs.readdir(dir)).sort();
  return Promise.all(names.map(async (n) => [n, await fs.readFile(path.join(dir, n))]));
}

test('cache hits, then misses after input, option and output changes', () =>
  withTmp(async (dir) => {
    const input = await writeGrid(path.join(dir, 'a.glb'), 8);
    const out = path.join(dir, 'out');
    const first = await run([input], out);
    assert.deepEqual(counts(first), { cached: 0, built: 1 });

    const second = await run([input], out);
    assert.deepEqual(counts(second), { cached: 1, built: 0 });
    assert.deepEqual(second.results, [{ ...first.results[0], deduplicated: true }]);

    assert.equal((await run([input], out, { lods: true })).built, 1);
    assert.equal((await run([input], out, { stripProxies: false })).built, 1);

    await fs.rm(second.results[0].outputPath);
    assert.equal((await run([input], out)).built, 1);
    await fs.writeFile(second.results[0].outputPath, 'truncated');
    assert.equal((await run([input], out)).built, 1);
    const repaired = await fs.stat(second.results[0].outputPath);
    assert.equal(repaired.size, first.results[0].optimizedBytes);

    await writeGrid(input, 9);
    assert.equal((await run([input], out)).built, 1);
  }));

test('a changed external buffer of a .gltf is a miss', () =>
  withTmp(async (dir) => {
    const input = await writeGrid(path.join(dir, 'a.gltf'), 8);
    const out = path.join(dir, 'out');
    await run([input], out);
    assert.equal((await run([input], out)).cached, 1);
    const bin = path.join(dir, (await fs.readdir(dir)).find((n) => n.endsWith('.bin')));
    const bytes = await fs.readFile(bin);
    bytes.writeFloatLE(5, 4);
    await fs.writeFile(bin, bytes);
    assert.equal((await run([input], out)).built, 1);
  }));

test('a corrupt cache file is an empty cache', () =>
  withTmp(async (dir) => {
    const input = await writeGrid(path.join(dir, 'a.glb'), 8);
    const out = path.join(dir, 'out');
    await run([input], out);
    for (const junk of ['{not json', 'null', '{"entries":{"x":null}}']) {
      await fs.writeFile(path.join(out, '.build-cache.json'), junk);
      assert.equal((await run([input], out)).built, 1);
    }
    assert.equal((await run([input], out)).cached, 1);
  }));

test('parallel output matches serial: order, bytes and deduplicated flags', () =>
  withTmp(async (dir) => {
    const files = [];
    for (const [i, segs] of [30, 6, 18, 6, 24, 10, 6].entries()) {
      files.push(await writeGrid(path.join(dir, `${i}.glb`), segs));
    }
    const serial = await run(files, path.join(dir, 's'), { lods: true });
    const parallel = await run(files, path.join(dir, 'p'), { lods: true, concurrency: 4 });
    const strip = ({ results }) => results.map(({ outputPath, ...rest }) => rest);
    assert.deepEqual(strip(parallel), strip(serial));
    assert.deepEqual(await readModules(path.join(dir, 'p')), await readModules(path.join(dir, 's')));
  }));

test('a failing file is named, others stay cached, and workers shut down', () =>
  withTmp(async (dir) => {
    const good = await writeGrid(path.join(dir, 'good.glb'), 8);
    const bad = path.join(dir, 'bad.glb');
    await fs.writeFile(bad, 'not a glb');
    for (const concurrency of [1, 2]) {
      const out = path.join(dir, `out${concurrency}`);
      await assert.rejects(run([good, bad], out, { concurrency }), /bad\.glb/);
      assert.equal((await run([good], out)).cached, 1);
    }
  }));

test('dropped LODs stay a hit and come back only when referenced', () =>
  withTmp(async (dir) => {
    const input = await writeGrid(path.join(dir, 'a.glb'), 30);
    const out = path.join(dir, 'out');
    const first = await run([input], out, { lods: true });
    const { full, mid, far } = first.results[0].lodPaths;
    await first.settle(new Set([full]));
    assert.equal(await exists(path.join(out, mid)), false);

    const second = await run([input], out, { lods: true });
    assert.equal(second.cached, 1);
    await second.settle(new Set([full]));
    assert.equal(await exists(path.join(out, mid)), false);

    const third = await run([input], out, { lods: true });
    await third.settle(new Set([full, mid, far]));
    assert.equal(await exists(path.join(out, mid)), true);
    assert.equal(await exists(path.join(out, far)), true);

    // Restored LODs are no longer "dropped": losing one again is a miss.
    await fs.rm(path.join(out, mid));
    assert.equal((await run([input], out, { lods: true })).built, 1);
  }));

test('embed-textures leaves an already textured file untouched', () =>
  withTmp(async (dir) => {
    const file = await writeGrid(path.join(dir, 'a.glb'), 2);
    const io = new NodeIO();
    const doc = await io.read(file);
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'base64',
    );
    await fs.mkdir(path.join(dir, 'tex'));
    await fs.writeFile(path.join(dir, 'tex', 'hull.png'), png);
    doc.getRoot().listMaterials()[0].setExtras({ diffuse_tex: 'hull.tif' });
    await io.write(file, doc);

    const opts = {
      inputs: [file],
      inPlace: true,
      textureDir: path.join(dir, 'tex'),
      cacheDir: path.join(dir, 'cache'),
    };
    const [first] = await embedTexturesInGlbs(opts);
    assert.equal(first.boundSlots, 1);
    const bytes = await fs.readFile(file);
    const past = new Date(2000, 0, 1);
    await fs.utimes(file, past, past);
    const [second] = await embedTexturesInGlbs(opts);
    assert.equal(second.boundSlots, 0);
    assert.equal((await fs.stat(file)).mtimeMs, past.getTime());
    assert.deepEqual(await fs.readFile(file), bytes);
  }));

/** Every file of a pack as [path, contents], without the cache file and the build time. */
async function readPack(out) {
  const entries = await fs.readdir(out, { recursive: true, withFileTypes: true });
  const files = entries
    .filter((e) => e.isFile() && e.name !== '.build-cache.json')
    .map((e) => path.relative(out, path.join(e.parentPath, e.name)))
    .sort();
  return Promise.all(
    files.map(async (rel) => {
      const bytes = await fs.readFile(path.join(out, rel));
      if (rel !== 'catalog.json') return [rel, bytes];
      const { generatedAt, ...catalog } = JSON.parse(bytes);
      return [rel, catalog];
    }),
  );
}

test('buildPack rebuilds only what changed', () =>
  withTmp(async (dir) => {
    const input = path.join(dir, 'staging');
    const out = path.join(dir, 'out');
    const poi = path.join(input, 'pois', 'base');
    await fs.mkdir(path.join(input, 'raw-modules', 'near'), { recursive: true });
    await fs.mkdir(poi, { recursive: true });
    await writeGrid(path.join(input, 'raw-modules', 'hab.glb'), 30);
    await writeGrid(path.join(input, 'raw-modules', 'near', 'hab.glb'), 32);
    await writeGrid(path.join(poi, 'local.glb'), 20); // only reachable through the manifest
    const at = { position: [0, 0, 0] };
    await fs.writeFile(
      path.join(poi, 'manifest.json'),
      JSON.stringify({
        id: 'base',
        name: 'Base',
        systemId: 'stanton',
        origin: { x: 0, y: 0, z: 0 },
        boundingRadiusMeters: 50,
        modules: [
          { id: 'a', assetPath: 'hab.glb', nearPath: 'near/hab.glb', ...at },
          { id: 'b', assetPath: 'local.glb', ...at },
        ],
      }),
    );
    const build = () =>
      buildPack({ inputDir: input, outputDir: out, tiers: 'pois', lods: true, concurrency: 2 });
    const counted = ({ stats }) => [stats.cachedModules, stats.builtModules];

    assert.deepEqual(counted(await build()), [0, 3]);
    const first = await readPack(out);
    assert.deepEqual(counted(await build()), [3, 0]);
    assert.deepEqual(await readPack(out), first);

    await writeGrid(path.join(poi, 'local.glb'), 22);
    assert.deepEqual(counted(await build()), [2, 1]);
  }));

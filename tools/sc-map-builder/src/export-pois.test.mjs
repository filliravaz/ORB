import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Worker } from 'node:worker_threads';
import { climateColor } from './bake-planet-textures.mjs';
import { Document } from '@gltf-transform/core';
import { cleanModel, containerPath, exportCacheDir, layoutRefs, moduleSlug, placePoi, thinInWorkers, viewRadius } from './export-pois.mjs';

const HALF_TURN = '0,0,0,1'; // 180 degrees around the up axis
const node = (attrs, ...children) => ({ attrs, children });

test('a container has one path and one slug however it is spelled', () => {
  assert.equal(containerPath('Data\\ObjectContainers\\A\\Hab.socpak'), 'objectcontainers/a/hab.socpak');
  assert.equal(containerPath('data/objectcontainers/a/hab.socpak'), 'objectcontainers/a/hab.socpak');
  assert.match(moduleSlug('objectcontainers/a/hab_{01}.socpak'), /^hab-01-[0-9a-f]{8}$/);
  assert.notEqual(moduleSlug('objectcontainers/a/hab.socpak'), moduleSlug('objectcontainers/b/hab.socpak'));
});

test('finished models are not reused after a game patch or for another level of detail', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'orb-pois-'));
  try {
    const p4k = path.join(dir, 'Data.p4k');
    await fs.writeFile(p4k, 'old');
    const before = exportCacheDir(dir, p4k, '2');
    assert.equal(exportCacheDir(dir, p4k, '2'), before);
    assert.notEqual(exportCacheDir(dir, p4k, '1'), before);
    await fs.writeFile(p4k, 'patched');
    assert.notEqual(exportCacheDir(dir, p4k, '2'), before);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('a nameless wrapper places its children relative to the POI', () => {
  const refs = layoutRefs(node({ name: '', pos: '900,900,900' },
    node({ pos: '100,0,0', rot: HALF_TURN }, node({ name: 'Data/a/hab.socpak', pos: '10,0,5' })),
    node({ name: 'Data/a/lost.socpak', pos: 'oops' })));
  assert.deepEqual(refs.map((r) => r.name), ['Data/a/hab.socpak']);
  const { x, y, z } = refs[0].position;
  assert.deepEqual([x, y, z].map(Math.round), [90, 5, 0]);
});

test('a container listed twice at one spot is placed once, interiors are left out', async () => {
  const child = { name: 'Data/a/pad.socpak', socpakFilename: 'pad.socpak', position: { x: 5, y: 0, z: 0 }, rotationQuat: [0, 0, 0, 1] };
  const poi = node({ name: 'Data/a/base.socpak' },
    node({ name: 'data/a/PAD.socpak', pos: '5,0,0' }),
    node({ name: 'Data/a/base_interior.socpak', pos: '0,0,0' }));
  const placed = await placePoi(poi, async (name) => (/base\.socpak$/.test(name) ? [child] : []));
  assert.deepEqual(placed.map((p) => p.container), ['a/base.socpak', 'a/pad.socpak']);
});

test('float noise around zero does not place a container twice', async () => {
  const child = { name: 'Data/a/pad.socpak', socpakFilename: 'pad.socpak', position: { x: 5, y: -1e-9, z: 0 }, rotationQuat: [0, 0, 0, 1] };
  const poi = node({ name: 'Data/a/base.socpak' }, node({ name: 'Data/a/pad.socpak', pos: '5,0,0' }));
  const placed = await placePoi(poi, async (name) => (/base\.socpak$/.test(name) ? [child] : []));
  assert.deepEqual(placed.map((p) => p.container), ['a/base.socpak', 'a/pad.socpak']);
});

test('a model that crashes its worker is reported once and the others still run', async () => {
  const code = `const { parentPort } = require('node:worker_threads');
    parentPort.on('message', ({ container }) => {
      if (container === 'crash') throw new Error('boom');
      if (container === 'quit') process.exit(3);
      parentPort.postMessage({ container });
    });`;
  for (const concurrency of [1, 3]) {
    const results = [];
    const jobs = ['a', 'crash', 'b', 'quit', 'c', 'crash'].map((container) => ({ container }));
    await thinInWorkers(jobs, {}, concurrency, (r) => results.push(`${r.container}:${r.error ?? 'ok'}`), () => new Worker(code, { eval: true }));
    assert.deepEqual(results.sort(), ['a:ok', 'b:ok', 'c:ok', 'crash:boom', 'crash:boom', 'quit:worker stopped with code 3']);
  }
});

test('gas clouds and broken placements go, bare rock gets a colour', () => {
  const doc = new Document();
  const add = (name, material, translation = [0, 0, 0]) => {
    const prim = doc.createPrimitive().setMaterial(material && doc.createMaterial(material));
    return doc.createNode(name).setTranslation(translation).setMesh(doc.createMesh(name).addPrimitive(prim));
  };
  const rock = add('round_rough_01', null);
  const gas = add('card', 'gascloud_wind_jp_stanton_01_mtl_gc_wind_01');
  const lost = add('crate', 'metal', [1e31, 0, 0]);
  const huge = add('lamp', 'metal').setScale([1, 1e29, 1]);
  const undefinedSize = add('sign', 'metal').setScale([NaN, NaN, NaN]);
  cleanModel(doc);
  assert.equal(rock.getMesh().listPrimitives()[0].getMaterial().getName(), 'rock');
  assert.equal(gas.getMesh().listPrimitives().length, 0);
  for (const node of [lost, huge, undefinedSize]) assert.equal(node.getMesh(), null);
});

test('viewRadius follows the bulk of a place, not its farthest part', () => {
  assert.equal(viewRadius([{ triangles: 10, radius: 90_000 }, { triangles: 80, radius: 400 }, { triangles: 30, radius: 200 }]), 400);
  assert.equal(viewRadius([]), 0);
});

test('climateColor reads the colour table at the nearest entry', () => {
  const table = Uint8Array.from([1, 2, 3, 0, 4, 5, 6, 0, 7, 8, 9, 0, 10, 11, 12, 0]);
  assert.deepEqual(climateColor(table, 2, 0.9, 0), [4, 5, 6]);
  assert.deepEqual(climateColor(table, 2, 0, 2), [7, 8, 9]);
});

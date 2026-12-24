import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildPack, upgradePack, validatePack } from './build-pack.mjs';
import { validateCatalog, validatePoiIndex } from './schemas.mjs';

const at = (x) => ({ x, y: 0, z: 0 });
const v1System = () => ({
  id: 'alpha',
  name: 'Alpha',
  bodies: [{ id: 'alpha1', name: 'One', kind: 'planet', position: at(0), radiusMeters: 1000 }],
  pois: [
    { id: 'alpha1-emshelter-one', name: 'Shelter', category: 'outpost', systemId: 'alpha', parentBodyId: 'alpha1', position: at(1000) },
    { id: 'asteroidcluster-miningbase-alpha1-small-01', name: 'Rock', category: 'poi', systemId: 'alpha', parentBodyId: 'alpha1', position: at(9000) },
    { id: 'alpha1-mystery', name: 'Mystery', category: 'poi', systemId: 'alpha', parentBodyId: null, position: at(5) },
  ],
});
const v1Catalog = {
  version: '1',
  gameVersion: 'test',
  systems: [{ id: 'alpha', name: 'Alpha', path: 'universe/alpha.json' }],
  pois: [],
};

async function withTempDir(run) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'orb-pack-v2-'));
  try {
    await run(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}
async function writeJson(file, data) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify(data));
}
const readJson = async (file) => JSON.parse(await fs.readFile(file, 'utf8'));

test('buildPack writes a v2 catalog, a compact index and the coverage report', () =>
  withTempDir(async (dir) => {
    const staging = path.join(dir, 'staging');
    const out = path.join(dir, 'out');
    const reportCoverage = path.join(dir, 'coverage.json');
    await writeJson(path.join(staging, 'universe', 'alpha.json'), v1System());
    await writeJson(path.join(staging, 'universe', 'raw-dcb', 'record.json'), { not: 'a system' });
    const { catalog } = await buildPack({ inputDir: staging, outputDir: out, tiers: 'universe', reportCoverage });

    assert.equal(catalog.version, '2');
    assert.equal(catalog.poiIndexPath, 'index.json');
    const index = await readJson(path.join(out, 'index.json'));
    assert.equal(index.count, 3);
    assert.deepEqual(index.poiType, ['outpost', 'asteroidBase', 'other']);
    assert.deepEqual(index.frameType, ['surface', 'orbital', 'orbital']);
    for (const file of ['index.json', 'universe/alpha.json']) {
      assert.equal((await fs.readFile(path.join(out, file), 'utf8')).includes('\n'), false, file);
    }
    const coverage = await readJson(reportCoverage);
    assert.equal(coverage.totalPois, 3);
    assert.deepEqual(coverage.byType.outpost, { total: 1, with3d: 0 });
    assert.deepEqual(coverage.unclassified, ['alpha1-mystery']);
    assert.equal(coverage.without3d, 3);
    assert.deepEqual((await validatePack(out)).errors, []);
  }));

test('buildPack copies the parent body of a place to the catalog', () =>
  withTempDir(async (dir) => {
    const staging = path.join(dir, 'staging');
    const manifest = (id) => ({
      id, name: 'Race course 2', systemId: 'alpha', origin: at(0), boundingRadiusMeters: 10, modules: [],
    });
    await writeJson(path.join(staging, 'pois', 'ground', 'manifest.json'), { ...manifest('ground'), parentBodyId: 'alpha1' });
    await writeJson(path.join(staging, 'pois', 'space', 'manifest.json'), manifest('space'));
    const out = path.join(dir, 'out');
    await buildPack({ inputDir: staging, outputDir: out, tiers: 'pois' });

    const catalog = await readJson(path.join(out, 'catalog.json'));
    const byId = Object.fromEntries(catalog.pois.map((p) => [p.id, p]));
    assert.equal(byId.ground.parentBodyId, 'alpha1');
    assert.equal('parentBodyId' in byId.space, false);
    byId.ground.parentBodyId = '';
    assert.match(validateCatalog(catalog).errors.join(), /parentBodyId: expected non-empty string/);
  }));

test('POIs without coordinates are reported before the build stops', () =>
  withTempDir(async (dir) => {
    const system = v1System();
    delete system.pois[1].position;
    await writeJson(path.join(dir, 'staging', 'universe', 'alpha.json'), system);
    const reportCoverage = path.join(dir, 'coverage.json');
    await assert.rejects(
      buildPack({ inputDir: path.join(dir, 'staging'), outputDir: path.join(dir, 'out'), tiers: 'universe', reportCoverage }),
      /position/,
    );
    assert.deepEqual((await readJson(reportCoverage)).missingCoordinates, [system.pois[1].id]);
  }));

test('upgradePack writes only the changed files and leaves the v1 pack alone', () =>
  withTempDir(async (dir) => {
    const pack = path.join(dir, 'pack');
    const out = path.join(dir, 'out');
    await writeJson(path.join(pack, 'catalog.json'), v1Catalog);
    await writeJson(path.join(pack, 'universe', 'alpha.json'), v1System());
    assert.deepEqual((await validatePack(pack)).errors, []);

    await upgradePack({ packDir: pack, outputDir: out });
    assert.deepEqual((await fs.readdir(out, { recursive: true })).map((f) => f.replace(/\\/g, '/')).sort(), [
      'catalog.json', 'index.json', 'universe', 'universe/alpha.json',
    ]);
    assert.deepEqual(await readJson(path.join(pack, 'catalog.json')), v1Catalog);
    const poi = (await readJson(path.join(out, 'universe', 'alpha.json'))).pois[0];
    assert.deepEqual([poi.category, poi.poiType, poi.frameType], ['outpost', 'outpost', 'surface']);

    await upgradePack({ packDir: pack, outputDir: pack });
    assert.equal((await readJson(path.join(pack, 'catalog.json'))).version, '2');
    assert.deepEqual((await validatePack(pack)).errors, []);
  }));

test('--upgrade refuses to run without --output', () =>
  withTempDir(async (dir) => {
    const script = fileURLToPath(new URL('./build-pack.mjs', import.meta.url));
    const { code, stderr } = await new Promise((resolve) => {
      execFile(process.execPath, [script, '--upgrade', dir], (err, _out, stderr) => resolve({ code: err?.code, stderr }));
    });
    assert.equal(code, 1);
    assert.match(stderr, /--output/);
  }));

test('validatePack notices bad v2 fields and an index that does not match', () =>
  withTempDir(async (dir) => {
    await writeJson(path.join(dir, 'catalog.json'), v1Catalog);
    await writeJson(path.join(dir, 'universe', 'alpha.json'), v1System());
    await upgradePack({ packDir: dir, outputDir: dir });
    const index = await readJson(path.join(dir, 'index.json'));
    await writeJson(path.join(dir, 'index.json'), { ...index, id: ['a', 'b', 'c'] });
    assert.match((await validatePack(dir)).errors.join(), /same POIs/);

    const system = v1System();
    system.pois[0].poiType = 'castle';
    system.pois[0].quantumTarget = 1;
    await writeJson(path.join(dir, 'universe', 'alpha.json'), system);
    const errors = (await validatePack(dir)).errors.join();
    assert.match(errors, /poiType: expected one of/);
    assert.match(errors, /quantumTarget: expected boolean/);
  }));

test('validatePoiIndex checks column lengths and values', () => {
  const index = {
    version: '2', count: 1, id: ['a'], name: ['A'], systemId: ['alpha'], parentBodyId: [null],
    poiType: ['cave'], frameType: ['surface'], quantumTarget: [0],
  };
  assert.deepEqual(validatePoiIndex(index).errors, []);
  assert.equal(validatePoiIndex({ ...index, name: [] }).valid, false);
  assert.equal(validatePoiIndex({ ...index, quantumTarget: [true] }).valid, false);
});

test('rebuilding one system keeps the other systems of the pack', () =>
  withTempDir(async (dir) => {
    const out = path.join(dir, 'out');
    const first = path.join(dir, 'first');
    await writeJson(path.join(first, 'universe', 'alpha.json'), v1System());
    await writeJson(path.join(first, 'universe', 'beta.json'), { ...v1System(), id: 'beta', name: 'Beta', pois: [] });
    await buildPack({ inputDir: first, outputDir: out, tiers: 'universe' });

    const second = path.join(dir, 'second');
    await writeJson(path.join(second, 'universe', 'alpha.json'), { ...v1System(), name: 'Alpha rebuilt' });
    const { catalog } = await buildPack({ inputDir: second, outputDir: out, tiers: 'universe' });

    assert.deepEqual(catalog.systems.map((s) => s.name).sort(), ['Alpha rebuilt', 'Beta']);
    assert.deepEqual((await validatePack(out)).errors, []);
  }));

test('building into an existing pack keeps what the run does not rebuild', () =>
  withTempDir(async (dir) => {
    const out = path.join(dir, 'out');
    const manifest = (id, name = id) => ({
      id, name, systemId: 'alpha', origin: at(0), boundingRadiusMeters: 10, modules: [],
    });
    const first = path.join(dir, 'first');
    await writeJson(path.join(first, 'universe', 'alpha.json'), v1System());
    await writeJson(path.join(first, 'pois', 'a', 'manifest.json'), manifest('alpha1-emshelter-one'));
    await buildPack({ inputDir: first, outputDir: out, tiers: 'universe,pois' });

    const second = path.join(dir, 'second');
    await writeJson(path.join(second, 'pois', 'b', 'manifest.json'), manifest('alpha1-mystery'));
    const { catalog } = await buildPack({ inputDir: second, outputDir: out, tiers: 'pois' });

    assert.deepEqual(catalog.pois.map((p) => p.id).sort(), ['alpha1-emshelter-one', 'alpha1-mystery']);
    assert.deepEqual(catalog.tiers, ['universe', 'pois']);
    const { pois } = await readJson(path.join(out, 'universe', 'alpha.json'));
    assert.deepEqual(pois.map((p) => Boolean(p.manifestPath)), [true, false, true]);
    assert.deepEqual((await validatePack(out)).errors, []);

    await fs.writeFile(path.join(out, 'catalog.json'), '{');
    await assert.rejects(buildPack({ inputDir: second, outputDir: out, tiers: 'pois' }), /Repair or delete it/);
  }));

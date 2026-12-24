import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { EXPECTED_SKIP_REASONS, composeFrame, expandContainerTree, quatMul, quatRotate } from './container-tree.mjs';
import { isExteriorCityModule, parseCityChildRefs } from './export-city.mjs';

const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);
const ref = (name, position = { x: 0, y: 0, z: 0 }, rotationQuat = [0, 0, 0, 1]) => ({
  name,
  socpakFilename: name.split('/').pop(),
  slug: name.split('/').pop().replace(/\.socpak$/, ''),
  position,
  rotationQuat,
});
const Y90 = [0, Math.SQRT1_2, 0, Math.SQRT1_2]; // 90 degrees about +Y

describe('container-tree math', () => {
  it('rotates vectors with the quaternion convention used by the exporter', () => {
    const v = quatRotate(Y90, [1, 0, 0]);
    close(v[0], 0);
    close(v[1], 0);
    close(v[2], -1);
  });

  it('composes parent and child transforms', () => {
    const parent = { position: { x: 10, y: 0, z: 0 }, rotationQuat: Y90 };
    const world = composeFrame(parent, { position: { x: 1, y: 0, z: 0 }, rotationQuat: [0, 0, 0, 1] });
    close(world.position.x, 10);
    close(world.position.y, 0);
    close(world.position.z, -1);
    assert.deepEqual(world.rotationQuat.map((c) => Math.round(c * 1e9) / 1e9), Y90.map((c) => Math.round(c * 1e9) / 1e9));
  });

  it('quatMul of two 90 degree turns is a 180 degree turn', () => {
    const q = quatMul(Y90, Y90);
    close(q[1], 1);
    close(q[3], 0);
  });
});

describe('expandContainerTree', () => {
  const tree = {
    'root-child.socpak': [ref('Data/pad_a/pad.socpak', { x: 5, y: 0, z: 0 })],
    'pad.socpak': [ref('Data/cargo/cargo_pad.socpak', { x: 0, y: 0, z: 2 })],
    'cargo_pad.socpak': [ref('Data/elev/elev_lift.socpak', { x: 0, y: 1, z: 0 })],
    'elev_lift.socpak': [],
  };
  const loadChildRefs = async (name) => tree[name.split('/').pop().toLowerCase()] ?? [];

  it('places grandchildren and great-grandchildren with composed transforms', async () => {
    const r = await expandContainerTree({
      rootRefs: [ref('Data/pad_a/pad.socpak', { x: 5, y: 0, z: 0 })],
      loadChildRefs,
      isExterior: () => true,
    });
    const names = r.placements.map((p) => p.socpakFilename);
    assert.deepEqual(names, ['pad.socpak', 'cargo_pad.socpak', 'elev_lift.socpak']);
    const lift = r.placements[2];
    assert.equal(lift.depth, 3);
    close(lift.position.x, 5);
    close(lift.position.y, 1);
    close(lift.position.z, 2);
    assert.equal(r.sourceRefs, 3);
    assert.equal(r.skipped.length, 0);
  });

  it('accounts for every reference: accepted + skipped = source references', async () => {
    const r = await expandContainerTree({
      rootRefs: [ref('Data/pad_a/pad.socpak'), ref('Data/loot/loot_box.socpak')],
      loadChildRefs,
      isExterior: (name) => isExteriorCityModule(name),
    });
    assert.equal(r.placements.length + r.skipped.length, r.sourceRefs);
    assert.deepEqual(r.skipped.map((s) => s.reason), ['filter']);
    assert.ok(EXPECTED_SKIP_REASONS.has('filter'));
  });

  it('skips an excluded container itself but still places its exterior children', async () => {
    const r = await expandContainerTree({
      rootRefs: [ref('Data/loc/newbab_int.socpak', { x: 10, y: 0, z: 0 })],
      loadChildRefs: async (name) =>
        name.endsWith('newbab_int.socpak') ? [ref('Data/loc/airlock_small.socpak', { x: 0, y: 0, z: 1 })] : [],
      isExterior: (name) => isExteriorCityModule(name),
    });
    assert.deepEqual(r.placements.map((p) => p.socpakFilename), ['airlock_small.socpak']);
    close(r.placements[0].position.x, 10);
    close(r.placements[0].position.z, 1);
    assert.deepEqual(r.skipped.map((s) => [s.socpakFilename, s.reason]), [['newbab_int.socpak', 'filter']]);
    assert.equal(r.placements.length + r.skipped.length, r.sourceRefs);
  });

  it('stops on cycles and reports them', async () => {
    const r = await expandContainerTree({
      rootRefs: [ref('Data/a/a.socpak')],
      loadChildRefs: async () => [ref('Data/a/a.socpak')],
      isExterior: () => true,
    });
    assert.equal(r.placements.length, 1);
    assert.deepEqual(r.skipped.map((s) => s.reason), ['cycle']);
  });

  it('reports containers whose child list cannot be read', async () => {
    const r = await expandContainerTree({
      rootRefs: [ref('Data/a/a.socpak')],
      loadChildRefs: async () => null,
      isExterior: () => true,
    });
    assert.equal(r.placements.length, 1);
    assert.deepEqual(r.warnings, [{ name: 'Data/a/a.socpak', reason: 'xml-unreadable' }]);
  });
});

describe('exterior filter regression: folder names are not content', () => {
  it('keeps landing pads that live in a *_prop_* folder', () => {
    assert.equal(
      isExteriorCityModule('Data/objectcontainers/pu/surfaceop/ht/delta/surfaceop_ht_prop_a/oc_surfaceop_pad_001_a.socpak'),
      true,
    );
  });

  it('still drops prop, interior and loot files by name and interior/loot folders', () => {
    assert.equal(isExteriorCityModule('Data/x/surfaceop_ht_prop_a/bench_props_01.socpak'), false);
    assert.equal(isExteriorCityModule('Data/x/interior/hall.socpak'), false);
    assert.equal(isExteriorCityModule('Data/x/loot/crate.socpak'), false);
  });

  it('parses nested-child refs the same way as root refs', () => {
    const xml = '<ObjectContainer><Child external="1" name="Data/surfaceop_ht_prop_a/oc_surfaceop_pad_001_a.socpak" pos="1,2,3" rot="1,0,0,0"/></ObjectContainer>';
    const refs = parseCityChildRefs(xml);
    assert.equal(refs.length, 1);
    assert.equal(refs[0].socpakFilename, 'oc_surfaceop_pad_001_a.socpak');
  });
});

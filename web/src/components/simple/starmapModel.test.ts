import assert from 'node:assert/strict';
import test from 'node:test';
import { filterStarmapTree, type StarmapTree } from './starmapModel.ts';

const body = (id: string, name: string) => ({ id, name });

test('a kept child keeps its parents and drops siblings', () => {
  const tree = {
    star: body('s', 'Stanton'),
    bodies: [
      {
        body: body('p', 'Crusader'),
        moons: [{ body: body('m', 'Yela'), pois: [body('a', 'GrimHEX'), body('b', 'Outpost')] }],
        pois: [body('c', 'Orison')],
        poiCount: 3,
      },
      { body: body('q', 'Hurston'), moons: [], pois: [], poiCount: 0 },
    ],
    orphanPois: [],
    positionCount: 0,
    bodyTiers: new Map(),
    poiTiers: new Map(),
  } as unknown as StarmapTree;

  const out = filterStarmapTree(tree, new Set(), new Set(['a']));
  assert.equal(out.star, null);
  assert.deepEqual(out.bodies.map((n) => n.body.name), ['Crusader']);
  assert.deepEqual(out.bodies[0].moons[0].pois.map((p) => p.name), ['GrimHEX']);
  assert.deepEqual(out.bodies[0].pois, []);
  assert.equal(out.positionCount, 3);
});

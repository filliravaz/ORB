import assert from 'node:assert/strict';
import test from 'node:test';
import { parseSystemOverlay, resolveDayHours } from './bodyOverlays.ts';

test('parses rotation and belts, dropping malformed entries', () => {
  const o = parseSystemOverlay({
    rotation: { hurston: { dayHours: 2.5 }, bad: { dayHours: -1 }, nan: { dayHours: 'x' } },
    belts: [
      { id: 'b1', name: 'Ring', parentBodyId: 'stantonstar', innerRadiusM: 1e9, outerRadiusM: 2e9, heightM: 5e6, density: 2 },
      { id: 'bad', innerRadiusM: 5, outerRadiusM: 4 },
      'junk',
    ],
  });
  assert.deepEqual(o.dayHours, { hurston: 2.5 });
  assert.equal(o.belts.length, 1);
  assert.equal(o.belts[0].name, 'Ring');
});

test('null or garbage overlay yields empty result', () => {
  assert.deepEqual(parseSystemOverlay(null), { dayHours: {}, belts: [] });
  assert.deepEqual(parseSystemOverlay('nope'), { dayHours: {}, belts: [] });
});

test('day hours: overlay wins, then fallback by id or name', () => {
  const overlay = parseSystemOverlay({ rotation: { hurston: { dayHours: 3 } } });
  assert.equal(resolveDayHours(overlay, 'hurston', 'Hurston'), 3);
  assert.equal(resolveDayHours(null, 'hurston', 'Hurston'), 2.48);
  assert.equal(resolveDayHours(null, 'OOC_microTech', 'microTech'), 4.12);
  assert.equal(resolveDayHours(null, 'microtech', 'microTech'), 4.12);
  assert.equal(resolveDayHours(null, 'crusader', 'Crusader'), null);
});

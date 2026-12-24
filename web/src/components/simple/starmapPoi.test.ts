import assert from 'node:assert/strict';
import test from 'node:test';
import type { PoiSummaryData } from '../../types/assets.ts';
import { countPois, filterPoiIds, groupByType, NO_FILTER, poiFacts } from './starmapPoi.ts';

const poi = (id: string, extra: Partial<PoiSummaryData> = {}): PoiSummaryData => ({
  id,
  name: id,
  category: 'poi',
  systemId: 'stanton',
  position: { x: 0, y: 0, z: 0 },
  ...extra,
});

const pois = [
  poi('a', { poiType: 'outpost', quantumTarget: true, security: 'armistice' }),
  poi('b', { poiType: 'bunker', hasLootAnchors: true }),
  poi('c', { category: 'station' }),
];

test('no filter is null; types OR together and attributes AND with them', () => {
  const none = new Set<string>();
  assert.equal(filterPoiIds(pois, NO_FILTER, none), null);
  const types = new Set(['outpost', 'bunker'] as const);
  assert.deepEqual([...filterPoiIds(pois, { ...NO_FILTER, types }, none)!], ['a', 'b']);
  assert.deepEqual([...filterPoiIds(pois, { ...NO_FILTER, types, loot: true }, none)!], ['b']);
  assert.deepEqual([...filterPoiIds(pois, { ...NO_FILTER, model: true }, new Set(['c']))!], ['c']);
  assert.equal(filterPoiIds(pois, { ...NO_FILTER, security: 'hostile' }, none)!.size, 0);
});

test('counts and groups, with v1 categories mapped', () => {
  const counts = countPois(pois, new Set(['c']));
  assert.equal(counts.types.get('station'), 1);
  assert.deepEqual([counts.quantum, counts.armistice, counts.hostile, counts.loot, counts.model], [1, 1, 0, 1, 1]);
  assert.deepEqual(groupByType(pois).map(([type]) => type), ['station', 'bunker', 'outpost']);
});

test('facts omit absent fields and flag unconfirmed data', () => {
  assert.deepEqual(poiFacts(poi('a'), null, null), { details: [], provenance: [], unconfirmed: false });
  const facts = poiFacts(
    poi('g', { quantumTarget: false, gateState: 'open', gateTargetSystemId: 'pyro', confidence: 'inferred' }),
    'Crusader',
    { version: '2', generatedAt: '2026-12-19T13:10:29Z', systems: [{ id: 'pyro', name: 'Pyro', path: '' }] },
  );
  assert.deepEqual(facts.details, [
    ['Parent body', 'Crusader'],
    ['Quantum target', 'No'],
    ['Gate', 'Open'],
    ['Destination', 'Pyro'],
  ]);
  assert.deepEqual(facts.provenance, [['Pack version', '2'], ['Pack built', '2026-12-19']]);
  assert.equal(facts.unconfirmed, true);
});

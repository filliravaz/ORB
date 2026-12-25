import assert from 'node:assert/strict';
import test from 'node:test';
import { buildSearchIndex, searchIndex } from './starmapSearch.ts';

const index = buildSearchIndex([
  { item: 'sub', name: 'Orbituary' },
  { item: 'ctx', name: 'Shubin SCD-1', typeLabel: 'Outpost', bodyName: 'Daymar', systemName: 'Stanton' },
  { item: 'name', name: 'Tuấri Outpost', bodyName: 'Yela', systemName: 'Stanton' },
]);
const hits = (q: string, limit = 10) => searchIndex(index, q, limit).hits;

test('every word must match, across name, type, body and system', () => {
  assert.deepEqual(hits('outpost daymar stan'), ['ctx']);
  assert.deepEqual(hits('outpost hurston'), []);
  assert.deepEqual(hits('  '), []);
});

test('prefix beats substring, name beats other fields, accents are ignored', () => {
  assert.deepEqual(hits('out'), ['name', 'ctx']);
  assert.deepEqual(hits('tua'), ['name', 'sub']);
});

test('caps results and reports the total; accept drops items', () => {
  const out = searchIndex(index, 'out', 1);
  assert.deepEqual(out, { hits: ['name'], total: 2 });
  assert.deepEqual(searchIndex(index, 'out', 5, (i) => i !== 'name').hits, ['ctx']);
});

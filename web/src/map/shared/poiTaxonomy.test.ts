import assert from 'node:assert/strict';
import test from 'node:test';
import { poiFrameOf, poiTypeOf } from './poiTaxonomy.ts';

test('poiTypeOf prefers poiType, then maps v1 categories, then falls back to other', () => {
  assert.equal(poiTypeOf({ category: 'outpost', poiType: 'cave' }), 'cave');
  assert.equal(poiTypeOf({ category: 'commArray' }), 'commArray');
  assert.equal(poiTypeOf({ category: 'poi' }), 'other');
  assert.equal(poiTypeOf({ category: 'outpost', poiType: 'fromTheFuture' as never }), 'outpost');
});

test('poiFrameOf separates orbiting POIs from grounded ones in v1 packs', () => {
  const moon = { kind: 'moon', radiusMeters: 1000, position: { x: 5000, y: 0, z: 0 } };
  const at = (x: number) => ({ position: { x, y: 0, z: 0 } });
  assert.equal(poiFrameOf(at(6010), moon), 'surface');
  assert.equal(poiFrameOf(at(7200), moon), 'orbital');
  assert.equal(poiFrameOf(at(6010), { ...moon, kind: 'star' }), 'orbital');
  assert.equal(poiFrameOf(at(6010), null), 'orbital');
  assert.equal(poiFrameOf({ ...at(7200), frameType: 'surface' }, moon), 'surface');
});

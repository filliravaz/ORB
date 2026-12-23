import assert from 'node:assert/strict';
import test from 'node:test';
import { poiTriangleCap } from './poiTriangleCap.ts';

test('a manifest may raise the triangle cap, but a malformed budget never removes it', () => {
  assert.equal(poiTriangleCap(100, 250), 250);
  assert.equal(poiTriangleCap(100, 50), 100);
  assert.equal(poiTriangleCap(100, 1e12), 800);
  for (const bad of [undefined, null, 'x', '250', Number.NaN, Infinity]) assert.equal(poiTriangleCap(100, bad), 100);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assignSpreadIndices,
  isZeroCoords,
  markerKindFor,
  parseShipIndex,
  shipClassKey,
  spreadOffset,
  surfaceForward,
} from './playerMarkers.ts';

test('seated in a named ship is a ship marker, everything else is foot', () => {
  assert.equal(markerKindFor('SEATED', 'DRAK_Cutlass_Black'), 'ship');
  assert.equal(markerKindFor('seated', ' DRAK_Cutlass_Black '), 'ship');
  assert.equal(markerKindFor('SEATED', ''), 'foot');
  assert.equal(markerKindFor('ON_FOOT', 'DRAK_Cutlass_Black'), 'foot');
  assert.equal(markerKindFor('EVA', null), 'foot');
  assert.equal(markerKindFor(undefined, undefined), 'foot');
});

test('ship class keys are lower-cased and trimmed', () => {
  assert.equal(shipClassKey('  DRAK_Cutlass_Black '), 'drak_cutlass_black');
});

test('zero coordinates mean approximate placement', () => {
  assert.equal(isZeroCoords({ x: 0, y: 0, z: 0 }), true);
  assert.equal(isZeroCoords(null), true);
  assert.equal(isZeroCoords({ x: 0, y: 1e-9, z: 0 }), false);
});

test('spread offsets are distinct, grow with index and index 0 sits on the anchor', () => {
  assert.deepEqual(spreadOffset(0, 1000), { x: 0, y: 0 });
  const seen = new Set<string>();
  let prevR = 0;
  for (let i = 1; i <= 12; i++) {
    const o = spreadOffset(i, 1000);
    const r = Math.hypot(o.x, o.y);
    assert.ok(r > prevR, `radius grows at ${i}`);
    prevR = r;
    seen.add(`${o.x.toFixed(3)},${o.y.toFixed(3)}`);
  }
  assert.equal(seen.size, 12);
});

test('spread indices are stable and per anchor', () => {
  const a = assignSpreadIndices([
    { id: 'p2', anchorKey: 'kingsway' },
    { id: 'p1', anchorKey: 'kingsway' },
    { id: 'p3', anchorKey: 'lorville' },
  ]);
  assert.equal(a.get('p1'), 0);
  assert.equal(a.get('p2'), 1);
  assert.equal(a.get('p3'), 0);
  const b = assignSpreadIndices([
    { id: 'p3', anchorKey: 'lorville' },
    { id: 'p2', anchorKey: 'kingsway' },
    { id: 'p1', anchorKey: 'kingsway' },
  ]);
  assert.deepEqual([...b.entries()].sort(), [...a.entries()].sort());
});

test('surface forward: unit, tangent, heading 0 is north, 90 is east', () => {
  const pole = { x: 0, y: 0, z: 1 };
  const up = { x: 1, y: 0, z: 0 };
  const out = { x: 0, y: 0, z: 0 };
  const north = surfaceForward(up, pole, 0, out);
  assert.ok(Math.abs(Math.hypot(north.x, north.y, north.z) - 1) < 1e-9);
  assert.ok(Math.abs(north.x) < 1e-9);
  assert.ok(north.z > 0.999);
  const east = surfaceForward(up, pole, 90, { x: 0, y: 0, z: 0 });
  assert.ok(east.y > 0.999, `east=${JSON.stringify(east)}`);
  const tilted = surfaceForward({ x: 0, y: 1, z: 1 }, pole, 37, { x: 0, y: 0, z: 0 });
  const dot = tilted.x * 0 + tilted.y * 1 + tilted.z * 1;
  assert.ok(Math.abs(dot) < 1e-9, 'forward is tangent to the surface');
});

test('surface forward handles the pole itself without NaN', () => {
  const f = surfaceForward({ x: 0, y: 0, z: 1 }, { x: 0, y: 0, z: 1 }, 45, { x: 0, y: 0, z: 0 });
  assert.ok(Number.isFinite(f.x) && Number.isFinite(f.y) && Number.isFinite(f.z));
  assert.ok(Math.abs(Math.hypot(f.x, f.y, f.z) - 1) < 1e-9);
});

test('ship index parsing keeps valid entries and lower-cases keys', () => {
  const idx = parseShipIndex({
    classes: {
      DRAK_Cutlass_Black: { file: 'ships/drak_cutlass_black.glb', lengthM: 27 },
      bad: { file: '', lengthM: 10 },
      nolen: { file: 'x.glb', lengthM: 0 },
    },
  });
  assert.deepEqual([...idx.keys()], ['drak_cutlass_black']);
  assert.equal(idx.get('drak_cutlass_black')?.lengthM, 27);
  assert.equal(idx.get('drak_cutlass_black')?.file, 'drak_cutlass_black.glb');
  assert.equal(parseShipIndex(null).size, 0);
});

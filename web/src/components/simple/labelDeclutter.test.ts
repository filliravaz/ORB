import assert from 'node:assert/strict';
import test from 'node:test';
import { declutter } from './labelDeclutter.ts';

const box = (x: number) => ({ x0: x, y0: 0, x1: x + 10, y1: 10 });

test('overlapping labels: better rank wins, anchors always show', () => {
  const visible = [false, false, false, false, false];
  declutter(
    [box(0), box(5), box(100), box(100), box(105)],
    [false, false, true, true, false],
    [4, 2, 1, 1, 0],
    visible,
  );
  assert.deepEqual(visible, [false, true, true, true, false]);
});

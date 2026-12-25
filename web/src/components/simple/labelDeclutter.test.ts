import assert from 'node:assert/strict';
import test from 'node:test';
import type { ProjectedLabel } from '../../map/simple/FleetStarmapLayer.ts';
import { LabelCandidateGrid, declutter, labelScore, poiLabelScore } from './labelDeclutter.ts';

const box = (x: number) => ({ x0: x, y0: 0, x1: x + 10, y1: 10 });

test('overlapping labels: better score wins, anchors always show', () => {
  const visible = [false, false, false, false, false];
  declutter(
    [box(0), box(5), box(100), box(100), box(105)],
    [false, false, true, true, false],
    [1, 2, 3, 3, 9],
    visible,
  );
  assert.deepEqual(visible, [false, true, true, true, false]);
});

test('the cap drops the lowest scores and does not count anchors', () => {
  const visible = [false, false, false, false];
  declutter([box(0), box(20), box(40), box(60)], [true, false, false, false], [0, 1, 3, 2], visible, 2);
  assert.deepEqual(visible, [true, false, true, true]);
});

test('labels rank selected > hovered > hubs > moons > stations > outposts > rest', () => {
  const label = (over: Partial<ProjectedLabel>): ProjectedLabel => ({
    id: 'x',
    kind: 'poi',
    label: 'x',
    x: 0,
    y: 0,
    color: '',
    selected: false,
    hovered: false,
    shown: false,
    ...over,
  });
  const ordered = [
    labelScore(label({ poiType: 'cave', selected: true }), 'other'),
    labelScore(label({ poiType: 'cave', hovered: true }), 'other'),
    labelScore(label({ kind: 'pilot', hasSos: true }), 'other'),
    labelScore(label({ poiType: 'landingZone' }), 'other'),
    labelScore(label({ poiType: 'commArray', quantumTarget: true }), 'other'),
    labelScore(label({ kind: 'body' }), 'moon'),
    labelScore(label({ poiType: 'station' }), 'other'),
    labelScore(label({ poiType: 'outpost' }), 'other'),
    labelScore(label({ poiType: 'cave' }), 'other'),
  ];
  for (let i = 1; i < ordered.length; i++) assert.ok(ordered[i - 1] > ordered[i], `position ${i}`);
});

test('a label already on screen beats its own tier but not the next one', () => {
  const score = (type: 'cave' | 'eventSite' | 'outpost', shown: boolean) =>
    poiLabelScore(type, false, false, false, shown);
  assert.ok(score('eventSite', true) > score('cave', false));
  assert.ok(score('cave', true) < score('outpost', false));
});

test('LabelCandidateGrid keeps the best item per cell and the best cells overall', () => {
  const grid = new LabelCandidateGrid<string>(2);
  grid.begin(1000, 500, 64);
  grid.add('weak', 10, 10, 1);
  grid.add('strong', 12, 12, 5);
  grid.add('late tie', 14, 14, 5);
  grid.add('far', 900, 400, 3);
  grid.add('dropped', 500, 200, 2);
  assert.deepEqual(grid.best().map((c) => c.item), ['strong', 'far']);

  // The corners of the margin are valid cells, and a new frame starts empty.
  grid.begin(1000, 500, 64);
  grid.add('corner', -64, -64, 1);
  grid.add('opposite', 1064, 564, 1);
  assert.deepEqual(grid.best().map((c) => c.item), ['corner', 'opposite']);
});

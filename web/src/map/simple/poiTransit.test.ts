import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {
  buildPoiTransitGroup,
  isValidPoiTransitData,
  resolvePoiTransitUrl,
  scZUpToThreeYUp,
  TRANSIT_TUBE_RADIUS_METERS,
  type PoiTransitData,
} from './poiTransit.ts';

test('scZUpToThreeYUp maps SC axes (x, y, z) to Three.js (x, z, -y)', () => {
  assert.deepEqual(scZUpToThreeYUp([-1384.57, 16581.42, 78.53]), [-1384.57, 78.53, -16581.42]);
  assert.deepEqual(scZUpToThreeYUp([1567, 1592.5, -38.5]), [1567, -38.5, -1592.5]);
});

test('resolvePoiTransitUrl derives sibling transit.json URL from manifest path', () => {
  assert.equal(
    resolvePoiTransitUrl('/map-assets/', 'pois/new-babbage/manifest.json'),
    '/map-assets/pois/new-babbage/transit.json',
  );
  assert.equal(
    resolvePoiTransitUrl('https://cdn.example.com/assets', '/pois/new-babbage/manifest.json'),
    'https://cdn.example.com/assets/pois/new-babbage/transit.json',
  );
});

test('buildPoiTransitGroup builds disposable tube & stop meshes from valid data', () => {
  const fixture: PoiTransitData = {
    referenceFrame: 'TestCity_LOC',
    lines: [
      {
        name: 'Loop A',
        closed: true,
        points: [
          [0, 10, 0],
          [500, 12, 0],
          [500, 14, 500],
          [0, 11, 500],
        ],
      },
      {
        name: 'Spur B',
        closed: false,
        points: [
          [0, 10, 0],
          [-250, 10, -250],
        ],
      },
    ],
    stops: [
      { name: 'Spaceport', position: [0, 10, 0], radius: 40 },
      { name: 'Commons', position: [500, 14, 500] },
    ],
  };

  assert.equal(isValidPoiTransitData(fixture), true);
  assert.ok(TRANSIT_TUBE_RADIUS_METERS >= 18 && TRANSIT_TUBE_RADIUS_METERS <= 25);

  const group = buildPoiTransitGroup(fixture);
  assert.equal(group.children.length, fixture.lines.length + fixture.stops.length);

  // Ensure all geometries/materials can be cleanly disposed
  for (const child of group.children) {
    const mesh = child as { geometry: { dispose: () => void }; material: { dispose: () => void } };
    mesh.geometry.dispose();
    mesh.material.dispose();
  }
});

test('new-babbage transit.json (when staged locally) is valid and builds disposable meshes', (t) => {
  const url = new URL('../../../public/map-assets/pois/new-babbage/transit.json', import.meta.url);
  if (!fs.existsSync(url)) {
    t.skip('local map-assets not present');
    return;
  }
  const raw = JSON.parse(fs.readFileSync(url, 'utf8'));
  assert.equal(isValidPoiTransitData(raw), true);
  assert.equal(raw.referenceFrame, 'NewBabbage_LOC');
  assert.equal(raw.lines.length, 2);
  assert.equal(raw.stops.length, 4);

  for (const line of raw.lines) {
    assert.equal(line.closed, true);
    assert.ok(line.points.length >= 180);
  }

  // Every station stop should lie close (< 30 m) to both closed metroloop tracks
  for (const stop of raw.stops) {
    for (const line of raw.lines) {
      const minDist = Math.min(
        ...line.points.map((p: [number, number, number]) =>
          Math.hypot(p[0] - stop.position[0], p[1] - stop.position[1], p[2] - stop.position[2]),
        ),
      );
      assert.ok(
        minDist < 30,
        `expected ${stop.name} to be <30m from ${line.name}, got ${minDist.toFixed(1)}m`,
      );
    }
  }

  const group = buildPoiTransitGroup(raw);
  assert.equal(group.children.length, raw.lines.length + raw.stops.length);

  // Ensure all geometries/materials can be cleanly disposed
  for (const child of group.children) {
    const mesh = child as { geometry: { dispose: () => void }; material: { dispose: () => void } };
    mesh.geometry.dispose();
    mesh.material.dispose();
  }
});

test('isValidPoiTransitData rejects malformed payloads', () => {
  assert.equal(isValidPoiTransitData(null), false);
  assert.equal(isValidPoiTransitData({ lines: [], stops: 'bad' }), false);
  assert.equal(
    isValidPoiTransitData({ lines: [{ name: 'only-one', closed: false, points: [[0, 0, 0]] }], stops: [] }),
    false,
  );
  assert.equal(
    isValidPoiTransitData({
      lines: [{ name: 'nan', closed: false, points: [[0, 0, 0], [Number.NaN, 1, 2]] }],
      stops: [],
    }),
    false,
  );
});

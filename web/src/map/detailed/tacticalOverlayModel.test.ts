import assert from 'node:assert/strict';
import test from 'node:test';
import {
  appendBoxEdges,
  appendSphereRings,
  filterOverlayForPoi,
  isTrespassZone,
  killZoneOccupants,
  parseOverlayData,
  parseQuat,
  zoneContainsPoint,
  type ZoneSpec,
} from './tacticalOverlayModel.ts';

const sphere = (overrides: Partial<ZoneSpec> = {}): ZoneSpec => ({
  poiId: 'bunker_a',
  kind: 'kill',
  shape: 'sphere',
  center: { x: 0, y: 0, z: 0 },
  radius: 10,
  halfExtents: { x: 0, y: 0, z: 0 },
  quat: null,
  source: '',
  approx: false,
  ...overrides,
});

const box = (overrides: Partial<ZoneSpec> = {}): ZoneSpec => ({
  poiId: 'bunker_a',
  kind: 'restricted',
  shape: 'box',
  center: { x: 0, y: 0, z: 0 },
  radius: 0,
  halfExtents: { x: 2, y: 1, z: 0.5 },
  quat: null,
  source: '',
  approx: false,
  ...overrides,
});

test('sphere containment includes boundary and excludes outside', () => {
  const z = sphere();
  assert.equal(zoneContainsPoint(z, { x: 0, y: 0, z: 0 }), true);
  assert.equal(zoneContainsPoint(z, { x: 10, y: 0, z: 0 }), true);
  assert.equal(zoneContainsPoint(z, { x: 8, y: 8, z: 0 }), false);
});

test('axis-aligned box containment respects per-axis half extents', () => {
  const z = box();
  assert.equal(zoneContainsPoint(z, { x: 2, y: 1, z: 0.5 }), true);
  assert.equal(zoneContainsPoint(z, { x: 2.01, y: 0, z: 0 }), false);
  assert.equal(zoneContainsPoint(z, { x: 0, y: -1.2, z: 0 }), false);
  assert.equal(zoneContainsPoint(z, { x: 0, y: 0, z: 0.6 }), false);
});

test('rotated box uses the inverse rotation', () => {
  // +90 degrees about Y: local +X maps to world -Z
  const q = parseQuat([0, Math.PI / 2, 0])!;
  const z = box({ quat: q });
  // World (0,0,-1.5) is local (1.5,0,0): inside along hx=2
  assert.equal(zoneContainsPoint(z, { x: 0, y: 0, z: -1.5 }), true);
  // World (1.5,0,0) is local (0,0,-1.5): outside along hz=0.5
  assert.equal(zoneContainsPoint(z, { x: 1.5, y: 0, z: 0 }), false);
});

test('non-finite points are never inside', () => {
  assert.equal(zoneContainsPoint(sphere(), { x: NaN, y: 0, z: 0 }), false);
});

test('parseQuat handles quaternion, Euler and invalid input', () => {
  assert.equal(parseQuat([0, 0, 0, 1]) !== null, true);
  assert.equal(parseQuat([0, 0, 0, 0]), null);
  assert.equal(parseQuat('nope'), null);
  const e = parseQuat([0, Math.PI / 2, 0])!;
  assert.ok(Math.abs(e.y - Math.sin(Math.PI / 4)) < 1e-9);
  assert.ok(Math.abs(e.w - Math.cos(Math.PI / 4)) < 1e-9);
});

test('parseOverlayData tolerates missing and malformed entries', () => {
  assert.deepEqual(parseOverlayData(null), { lifts: [], zones: [] });
  // Current overlay files have no lifts/zones keys at all
  assert.deepEqual(parseOverlayData({ rotation: {} }), { lifts: [], zones: [] });

  const data = parseOverlayData({
    lifts: [
      { poiId: 'a', x: 1, y: 2, z: 3, stops: [{ x: 1, y: 2, z: 3 }, { x: 'bad' }] },
      { poiId: 'a', x: 'nan' },
    ],
    zones: [
      { poiId: 'a', kind: 'kill', shape: 'sphere', x: 0, y: 0, z: 0, radius: 5 },
      { poiId: 'a', kind: 'kill', shape: 'sphere', x: 0, y: 0, z: 0, radius: -1 },
      { poiId: 'a', kind: 'bogus', shape: 'sphere', x: 0, y: 0, z: 0, radius: 5 },
      { poiId: 'a', kind: 'armistice', shape: 'box', x: 0, y: 0, z: 0, halfExtents: [1, 1, 1] },
      { poiId: 'a', kind: 'armistice', shape: 'cone', x: 0, y: 0, z: 0 },
    ],
  });
  assert.equal(data.lifts.length, 1);
  assert.equal(data.lifts[0].stops.length, 1);
  assert.equal(data.zones.length, 2);
  assert.equal(data.zones[1].shape, 'box');
});

test('filterOverlayForPoi keeps only the requested POI', () => {
  const data = parseOverlayData({
    lifts: [{ poiId: 'a', x: 0, y: 0, z: 0 }, { poiId: 'b', x: 0, y: 0, z: 0 }],
    zones: [{ poiId: 'a', kind: 'kill', shape: 'sphere', x: 0, y: 0, z: 0, radius: 1 }],
  });
  assert.equal(filterOverlayForPoi(data, 'b').lifts.length, 1);
  assert.equal(filterOverlayForPoi(data, 'b').zones.length, 0);
  assert.equal(filterOverlayForPoi(data, 'a').zones.length, 1);
  assert.equal(filterOverlayForPoi(data, null).lifts.length, 0);
});

test('killZoneOccupants reports only points inside kill zones', () => {
  const zones = [
    sphere({ center: { x: 0, y: 0, z: 0 } }),
    box({ kind: 'restricted', center: { x: 100, y: 0, z: 0 } }),
  ];
  const ids = killZoneOccupants(zones, [
    { id: 'in', position: { x: 1, y: 1, z: 1 } },
    { id: 'restricted-only', position: { x: 100, y: 0, z: 0 } },
    { id: 'out', position: { x: 50, y: 0, z: 0 } },
  ]);
  assert.deepEqual(ids, ['in']);
  assert.deepEqual(killZoneOccupants([], [{ id: 'x', position: { x: 0, y: 0, z: 0 } }]), []);
});

test('parseOverlayData reads the exported format (flat xyz, source, approx, quaternion)', () => {
  const data = parseOverlayData({
    zones: [
      {
        poiId: 'stanton2-orison', kind: 'restricted', shape: 'box',
        x: 8321.5, y: 873.4, z: -11751.6,
        halfExtents: { x: 220, y: 14, z: 345.5 },
        rotation: [0.000149, 0.000001, 0.000764, -1],
        name: 'TrespassArea', source: 'trespass', approx: true,
      },
      {
        poiId: 'stanton2-orison', kind: 'kill', shape: 'sphere',
        x: 1, y: 2, z: 3, radius: 6, name: 'Kill', source: 'restricted-area',
      },
    ],
    lifts: [{ poiId: 'stanton2-orison', x: 1, y: 2, z: 3, stops: [{ x: 1, y: 2, z: 3 }], name: 'L', cargo: false }],
  });
  assert.equal(data.zones.length, 2);
  assert.equal(data.zones[0].shape, 'box');
  assert.equal(data.zones[0].approx, true);
  assert.equal(isTrespassZone(data.zones[0]), true);
  assert.ok(data.zones[0].quat);
  assert.equal(data.zones[1].approx, false);
  assert.equal(isTrespassZone(data.zones[1]), false);
  assert.equal(data.lifts[0].stops.length, 1);
});

test('isTrespassZone only matches restricted zones tagged trespass', () => {
  assert.equal(isTrespassZone(box({ kind: 'restricted', source: 'trespass' })), true);
  assert.equal(isTrespassZone(box({ kind: 'restricted', source: 'despawn' })), false);
  assert.equal(isTrespassZone(sphere({ kind: 'kill', source: 'trespass' })), false);
});

test('appendBoxEdges emits 12 world-space edges of the box', () => {
  const out: number[] = [];
  appendBoxEdges(box({ center: { x: 10, y: 0, z: 0 } }), out);
  assert.equal(out.length, 12 * 6);
  // Every endpoint lies on the box surface (|dx|=2 or |dy|=1 or |dz|=0.5 on at least one axis)
  for (let i = 0; i < out.length; i += 3) {
    const dx = Math.abs(out[i] - 10), dy = Math.abs(out[i + 1]), dz = Math.abs(out[i + 2]);
    assert.ok(dx <= 2 + 1e-9 && dy <= 1 + 1e-9 && dz <= 0.5 + 1e-9);
    assert.ok(Math.abs(dx - 2) < 1e-9 || Math.abs(dy - 1) < 1e-9 || Math.abs(dz - 0.5) < 1e-9);
  }
});

test('appendBoxEdges respects rotation', () => {
  const out: number[] = [];
  appendBoxEdges(box({ quat: parseQuat([0, Math.PI / 2, 0]) }), out);
  // +90 deg about Y: local X half-extent (2) now runs along world Z
  let maxZ = 0;
  for (let i = 2; i < out.length; i += 3) maxZ = Math.max(maxZ, Math.abs(out[i]));
  assert.ok(Math.abs(maxZ - 2) < 1e-9);
});

test('appendSphereRings emits three rings of segments on the sphere', () => {
  const out: number[] = [];
  appendSphereRings(sphere({ center: { x: 0, y: 5, z: 0 }, radius: 4 }), 16, out);
  assert.equal(out.length, 16 * 3 * 6);
  for (let i = 0; i < out.length; i += 3) {
    const d = Math.hypot(out[i], out[i + 1] - 5, out[i + 2]);
    assert.ok(Math.abs(d - 4) < 1e-6);
  }
});

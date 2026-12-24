import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import {
  countDrawnTriangles,
  planPoiResidency,
  poiDownloadOrder,
  poiTriangleCap,
  type PoiResidencyCandidate,
} from './poiTriangleCap.ts';

test('a manifest may raise the triangle cap, but a malformed budget never removes it', () => {
  assert.equal(poiTriangleCap(100, 250), 250);
  assert.equal(poiTriangleCap(100, 50), 100);
  assert.equal(poiTriangleCap(100, 1e12), 800);
  for (const bad of [undefined, null, 'x', '250', Number.NaN, Infinity]) assert.equal(poiTriangleCap(100, bad), 100);
});

const poi = (id: string, distanceMeters: number, over: Partial<PoiResidencyCandidate> = {}): PoiResidencyCandidate => ({
  id, distanceMeters, wanted: true, selected: false, loaded: false, lastWantedMs: 0, triangles: 10, ...over,
});

test('planPoiResidency keeps the selected and nearest POIs under the shared caps', () => {
  const list = [poi('far', 900), poi('near', 100), poi('mid', 500), poi('picked', 800, { selected: true })];
  assert.deepEqual([...planPoiResidency(list, 30, 10)], ['picked', 'near', 'mid']);
  assert.deepEqual([...planPoiResidency(list, 1_000, 2)], ['picked', 'near']);
});

test('planPoiResidency drops cached POIs first, longest unwanted before the rest', () => {
  const list = [
    poi('old', 90, { wanted: false, loaded: true, lastWantedMs: 1 }),
    poi('recent', 95, { wanted: false, loaded: true, lastWantedMs: 5 }),
    poi('new', 100),
  ];
  assert.deepEqual([...planPoiResidency(list, 20, 10)], ['new', 'recent']);
});

test('planPoiResidency does not swap two POIs at nearly the same distance', () => {
  assert.deepEqual([...planPoiResidency([poi('a', 100), poi('b', 105, { loaded: true })], 10, 10)], ['b']);
});

test('poiDownloadOrder puts POIs in front of the camera first', () => {
  const ahead = { x: 0, y: 0, z: -1 };
  assert.ok(poiDownloadOrder({ x: 0, y: 0, z: -1_000 }, ahead) < poiDownloadOrder({ x: 0, y: 0, z: 600 }, ahead));
  assert.ok(poiDownloadOrder({ x: 0, y: 0, z: -1_000 }) > poiDownloadOrder({ x: 0, y: 0, z: 600 }));
});

test('countDrawnTriangles counts every instance', () => {
  const box = new THREE.BoxGeometry();
  const root = new THREE.Group().add(new THREE.Mesh(box), new THREE.InstancedMesh(box, undefined, 5));
  assert.equal(countDrawnTriangles(root), 12 * 6);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { CircleBatch } from './circleBatch.ts';
import { PoiMarkerLayer, type PoiMarker } from './PoiMarkerLayer.ts';

const marker = (x: number, over: Partial<PoiMarker> = {}): PoiMarker => ({
  view: { x, y: 0, z: -10 },
  viewDist: Math.hypot(x, 10),
  color: new THREE.Color(0xff0000),
  gate: null,
  exitDir: null,
  ...over,
});

test('PoiMarkerLayer draws only the markers added this frame, with a fixed set of objects', () => {
  const layer = new PoiMarkerLayer(3, 1);
  const [gems, rings, hoops, bars, links] = layer.root.children as THREE.InstancedMesh[];
  const camera = new THREE.Quaternion();

  layer.begin(0, camera);
  layer.add(marker(0), false, false);
  layer.add(marker(5), true, false);
  layer.add(marker(-5, { gate: 'closed', exitDir: { x: 1, y: 0, z: 0 } }), false, false);
  layer.end();
  assert.deepEqual([gems, rings, hoops, bars].map((m) => m.count), [2, 2, 1, 1]);
  assert.equal(links.visible, true);

  const m = new THREE.Matrix4();
  gems.getMatrixAt(1, m);
  assert.ok(new THREE.Vector3().setFromMatrixPosition(m).distanceTo(new THREE.Vector3(5, 0, -10)) < 1e-6);
  assert.ok(Math.abs(m.getMaxScaleOnAxis() - Math.hypot(5, 10) * 0.011) < 1e-6);

  layer.begin(1, camera);
  layer.end();
  assert.deepEqual([gems, rings, hoops, bars, links].map((o) => o.visible), Array(5).fill(false));
  layer.dispose();
});

test('CircleBatch starts each circle in the given direction, so an orbit meets its body', () => {
  const batch = new CircleBatch([
    { color: new THREE.Color(1, 1, 1), opacity: 0.2 },
    { color: new THREE.Color(1, 1, 1), opacity: 0.3 },
  ]);
  batch.setCircle(1, 10, 2, 0, 5, 0.6, 0.8);
  const position = batch.line.geometry.getAttribute('position');
  const first = new THREE.Vector3().fromBufferAttribute(position, 128);
  assert.ok(first.distanceTo(new THREE.Vector3(13, 2, 4)) < 1e-6);
  for (let i = 128; i < 256; i++) {
    const p = new THREE.Vector3().fromBufferAttribute(position, i);
    assert.ok(Math.abs(p.distanceTo(new THREE.Vector3(10, 2, 0)) - 5) < 1e-5);
  }
  batch.dispose();
});

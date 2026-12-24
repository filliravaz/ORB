import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { TacticalOverlayLayer } from './TacticalOverlayLayer.ts';

test('zone fills are sized by radius for spheres and by extents for boxes', () => {
  const layer = new TacticalOverlayLayer(new THREE.Plane());
  const zone = { poiId: 'p', kind: 'kill' as const, center: { x: 0, y: 0, z: 0 }, quat: null, source: '', approx: false };
  layer.setPoi('p', {
    lifts: [],
    zones: [
      { ...zone, shape: 'sphere', radius: 10, halfExtents: { x: 0, y: 0, z: 0 } },
      { ...zone, shape: 'box', radius: 0, halfExtents: { x: 1, y: 2, z: 3 } },
    ],
  });
  const scales: number[][] = [];
  layer.rootGroup.traverse((obj) => {
    if (!(obj instanceof THREE.InstancedMesh)) return;
    const matrix = new THREE.Matrix4();
    obj.getMatrixAt(0, matrix);
    scales.push(new THREE.Vector3().setFromMatrixScale(matrix).toArray());
  });
  assert.deepEqual(scales, [[2, 4, 6], [10, 10, 10]]);
  layer.dispose();
});

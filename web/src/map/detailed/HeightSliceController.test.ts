import assert from 'node:assert/strict';
import test from 'node:test';
import type * as THREE from 'three';
import { HeightSliceController } from './HeightSliceController.ts';

test('moving the height slice only moves the clipping plane', () => {
  const slice = new HeightSliceController();
  slice.configureBounds(-10, 30, 50);
  const geometries = () => slice.ringGroup.children.map((c) => (c as THREE.Mesh).geometry);
  const before = geometries();
  const plane = slice.slicePlane;
  for (const height of [5, 12, 20]) {
    slice.setHeight(height);
    assert.equal(slice.slicePlane, plane);
    assert.equal(plane.constant, height);
  }
  slice.setEnabled(false);
  assert.deepEqual(geometries(), before);
  slice.dispose();
});

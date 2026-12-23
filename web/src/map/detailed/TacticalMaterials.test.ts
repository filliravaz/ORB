import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { applyTacticalMaterials, createTacticalMaterials } from './TacticalMaterials.ts';

test('textured look shades vertex-coloured city models per face, others as authored', () => {
  const baked = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial({ vertexColors: true }));
  const textured = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial({ map: new THREE.Texture() }));
  const root = new THREE.Group().add(baked, textured);
  applyTacticalMaterials(root, createTacticalMaterials(new THREE.Plane()), 'textured', false);
  assert.equal((baked.material as THREE.MeshStandardMaterial).flatShading, true);
  assert.equal((textured.material as THREE.MeshStandardMaterial).flatShading, false);
});

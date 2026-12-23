import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { enableMetreLogDepth, separateCoplanar } from './metreLogDepth.ts';

// Fails if a three.js upgrade rewrites the chunks and the replacement silently stops applying.
test('enableMetreLogDepth patches both log depth chunks', () => {
  enableMetreLogDepth();
  assert.match(THREE.ShaderChunk.logdepthbuf_vertex, /gl_Position\.w \* 1\.0e6/);
  assert.match(THREE.ShaderChunk.logdepthbuf_fragment, /\/ 43\.0/);
});

test('separateCoplanar gives materials stable, different depth priorities', () => {
  const mesh = (name: string, alphaTest = 0) => {
    const material = new THREE.MeshStandardMaterial({ alphaTest });
    material.name = name;
    return new THREE.Mesh(new THREE.BufferGeometry(), material);
  };
  const stone = mesh('stone_herringbone_a_055');
  const trim = mesh('trim_herringbone_a_057');
  const leaves = mesh('leaves', 0.4);
  separateCoplanar(new THREE.Group().add(stone, trim, leaves));
  const bias = (m: THREE.Mesh) => (m.material as THREE.Material).userData.__orbDepthBias as number;
  assert.notEqual(bias(stone), bias(trim));
  assert.ok(bias(leaves) > Math.max(bias(stone), bias(trim)));
});

import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { detectFloorPresets } from './detectFloorPresets.ts';

function makeSlab(y: number, width: number, depth: number): THREE.Mesh {
  const geom = new THREE.PlaneGeometry(width, depth);
  geom.rotateX(-Math.PI / 2);
  const mesh = new THREE.Mesh(geom, new THREE.MeshBasicMaterial());
  mesh.position.y = y;
  return mesh;
}

test('detectFloorPresets detects distinct horizontal decks and ignores vertical walls', () => {
  const root = new THREE.Group();
  root.add(makeSlab(-10, 40, 40));
  root.add(makeSlab(0, 60, 60));
  root.add(makeSlab(12, 30, 30));

  // Large vertical wall (normal.y = 0) should be ignored
  const wall = new THREE.Mesh(
    new THREE.PlaneGeometry(100, 100),
    new THREE.MeshBasicMaterial(),
  );
  wall.position.set(0, 5, 25);
  root.add(wall);

  const presets = detectFloorPresets(root, { minY: -20, maxY: 40 });
  assert.ok(presets);
  assert.deepEqual(presets[0], { id: 'all', label: 'All', elevation: null });

  const elevations = presets.slice(1).map((p) => p.elevation);
  assert.equal(elevations.length, 3);
  assert.ok(Math.abs((elevations[0] ?? 0) - 14.4) < 0.2);
  assert.ok(Math.abs((elevations[1] ?? 0) - 2.4) < 0.2);
  assert.ok(Math.abs((elevations[2] ?? 0) - -7.6) < 0.2);
});

test('detectFloorPresets merges nearby slabs within minFloorSeparation', () => {
  const root = new THREE.Group();
  root.add(makeSlab(0, 50, 50));
  root.add(makeSlab(1.0, 20, 20));
  root.add(makeSlab(6, 40, 40));

  const presets = detectFloorPresets(root, { minY: -5, maxY: 15 });
  assert.ok(presets);
  assert.equal(presets.length, 3);
});

test('detectFloorPresets returns undefined when no upward-facing floors exist', () => {
  const root = new THREE.Group();
  const ceiling = new THREE.Mesh(
    new THREE.PlaneGeometry(20, 20),
    new THREE.MeshBasicMaterial(),
  );
  ceiling.rotateX(Math.PI / 2);
  root.add(ceiling);

  assert.equal(detectFloorPresets(root), undefined);
});

test('detectFloorPresets ignores exterior hull and terrain when interior modules exist', () => {
  const root = new THREE.Group();

  // Huge exterior hull slab that would dominate the histogram
  const exterior = new THREE.Group();
  exterior.userData.__orbModuleCategory = 'station';
  exterior.add(makeSlab(-40, 200, 200));
  exterior.add(makeSlab(40, 200, 200));
  root.add(exterior);

  // Terrain mesh should also be ignored
  const terrain = makeSlab(-1, 500, 500);
  terrain.userData.__orbTerrainMesh = true;
  root.add(terrain);

  // Actual interior decks (smaller than exterior hull)
  const interior = new THREE.Group();
  interior.userData.__orbModuleCategory = 'interior';
  interior.add(makeSlab(0, 20, 20));
  interior.add(makeSlab(6, 20, 20));
  root.add(interior);

  const presets = detectFloorPresets(root, { minY: -50, maxY: 50 });
  assert.ok(presets);
  const elevations = presets.slice(1).map((p) => p.elevation);
  assert.equal(elevations.length, 2);
  assert.ok(Math.abs((elevations[0] ?? 0) - 8.4) < 0.2);
  assert.ok(Math.abs((elevations[1] ?? 0) - 2.4) < 0.2);
});

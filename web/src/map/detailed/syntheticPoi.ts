import * as THREE from 'three';
import type { FloorPreset } from './HeightSliceController';
import type { LoadedPoiResult } from './PoiAssetLoader';

export const SYNTHETIC_POI_ID = 'synthetic-bunker-echo7';

function addBox(
  parent: THREE.Group,
  material: THREE.Material,
  w: number,
  h: number,
  d: number,
  x: number,
  y: number,
  z: number,
  name?: string,
): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
  mesh.position.set(x, y, z);
  if (name) mesh.name = name;
  parent.add(mesh);
  return mesh;
}

/**
 * Builds a pure Three.js primitive multi-floor tactical bunker + landing pad +
 * exterior perimeter walls (zero copyrighted game assets) so Height Slice,
 * X-Ray, and live squad overlays can be tested immediately without external
 * `map-assets/` packs.
 *
 * Elevations:
 * - `-12m` Sub-Level (Vault / Reactor Core)
 * - `-6m`  Lower Bunker (Command & Armory)
 * - `0m`   Ground / Landing Pad & Perimeter Walls
 * - `+6m`  Upper Deck (Overwatch Catwalk & Comms Mast)
 */
export function buildSyntheticTacticalBunker(): LoadedPoiResult {
  const root = new THREE.Group();
  root.name = SYNTHETIC_POI_ID;

  // Placeholder neutral material; TacticalMaterials replaces/styles all meshes.
  const baseMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#475569'),
    roughness: 0.85,
    metalness: 0.1,
  });

  // =========================================================================
  // LEVEL -12m : SUB-LEVEL (VAULT / REACTOR CORE)
  // =========================================================================
  const subLevel = new THREE.Group();
  subLevel.name = 'level-sub-12m';
  // Floor slab at y = -12m
  addBox(subLevel, baseMat, 30, 0.5, 28, 0, -12.25, 0, 'sub-floor');
  // Perimeter bunker walls (height 5.5m -> spans -12m to -6.5m)
  addBox(subLevel, baseMat, 30, 5.5, 0.8, 0, -9.25, -13.6, 'sub-wall-n');
  addBox(subLevel, baseMat, 30, 5.5, 0.8, 0, -9.25, 13.6, 'sub-wall-s');
  addBox(subLevel, baseMat, 0.8, 5.5, 28, -14.6, -9.25, 0, 'sub-wall-w');
  addBox(subLevel, baseMat, 0.8, 5.5, 28, 14.6, -9.25, 0, 'sub-wall-e');
  // Central reactor core + 4 structural pillars
  addBox(subLevel, baseMat, 5.5, 4.8, 5.5, 0, -9.6, 0, 'sub-reactor-core');
  const subPillarOffsets: [number, number][] = [
    [-8, -7],
    [8, -7],
    [-8, 7],
    [8, 7],
  ];
  for (const [px, pz] of subPillarOffsets) {
    addBox(subLevel, baseMat, 1.8, 5.5, 1.8, px, -9.25, pz, 'sub-pillar');
  }
  // Sub-level blast partitions & tactical cover
  addBox(subLevel, baseMat, 7, 3.6, 0.6, -8.5, -10.2, 0, 'sub-partition-w');
  addBox(subLevel, baseMat, 7, 3.6, 0.6, 8.5, -10.2, 0, 'sub-partition-e');
  addBox(subLevel, baseMat, 3.2, 1.4, 1.2, 0, -11.3, -8.5, 'sub-console-n');
  addBox(subLevel, baseMat, 3.2, 1.4, 1.2, 0, -11.3, 8.5, 'sub-console-s');
  root.add(subLevel);

  // =========================================================================
  // LEVEL -6m : LOWER BUNKER (COMMAND & ARMORY)
  // =========================================================================
  const lowerBunker = new THREE.Group();
  lowerBunker.name = 'level-lower-6m';
  // Floor deck with central atrium cutout (4 slabs around center shaft)
  addBox(lowerBunker, baseMat, 36, 0.5, 11, 0, -6.25, -10.5, 'lower-floor-n');
  addBox(lowerBunker, baseMat, 36, 0.5, 11, 0, -6.25, 10.5, 'lower-floor-s');
  addBox(lowerBunker, baseMat, 13, 0.5, 10, -11.5, -6.25, 0, 'lower-floor-w');
  addBox(lowerBunker, baseMat, 13, 0.5, 10, 11.5, -6.25, 0, 'lower-floor-e');
  // Outer bunker walls (-6m to -0.5m)
  addBox(lowerBunker, baseMat, 36, 5.5, 0.8, 0, -3.25, -15.6, 'lower-wall-n');
  addBox(lowerBunker, baseMat, 36, 5.5, 0.8, 0, -3.25, 15.6, 'lower-wall-s');
  addBox(lowerBunker, baseMat, 0.8, 5.5, 32, -17.6, -3.25, 0, 'lower-wall-w');
  addBox(lowerBunker, baseMat, 0.8, 5.5, 32, 17.6, -3.25, 0, 'lower-wall-e');
  // Interior room dividers (Command north, Armory west, Medbay east)
  addBox(lowerBunker, baseMat, 10, 4.4, 0.5, -10, -3.8, -6, 'lower-div-nw');
  addBox(lowerBunker, baseMat, 10, 4.4, 0.5, 10, -3.8, -6, 'lower-div-ne');
  addBox(lowerBunker, baseMat, 10, 4.4, 0.5, -10, -3.8, 6, 'lower-div-sw');
  addBox(lowerBunker, baseMat, 10, 4.4, 0.5, 10, -3.8, 6, 'lower-div-se');
  // Central elevator shaft frame
  addBox(lowerBunker, baseMat, 4.2, 5.5, 0.4, 0, -3.25, -2.6, 'shaft-n');
  addBox(lowerBunker, baseMat, 0.4, 5.5, 5.2, -2.1, -3.25, 0, 'shaft-w');
  addBox(lowerBunker, baseMat, 0.4, 5.5, 5.2, 2.1, -3.25, 0, 'shaft-e');
  // Tactical waist-high cover barriers in corridors
  addBox(lowerBunker, baseMat, 3.6, 1.3, 0.7, -7, -5.35, 0, 'lower-cover-w');
  addBox(lowerBunker, baseMat, 3.6, 1.3, 0.7, 7, -5.35, 0, 'lower-cover-e');
  addBox(lowerBunker, baseMat, 4.5, 1.2, 1.6, 0, -5.4, -11.5, 'lower-ops-desk');
  root.add(lowerBunker);

  // =========================================================================
  // LEVEL 0m : GROUND / LANDING PAD & EXTERIOR PERIMETER
  // =========================================================================
  const groundLevel = new THREE.Group();
  groundLevel.name = 'level-ground-0m';

  // Ground terrain apron plane
  const apronGeom = new THREE.PlaneGeometry(92, 92);
  apronGeom.rotateX(-Math.PI / 2);
  const apron = new THREE.Mesh(apronGeom, baseMat);
  apron.position.y = -0.05;
  apron.name = 'ground-apron';
  groundLevel.add(apron);

  // Main bunker ground superstructure (center)
  addBox(groundLevel, baseMat, 28, 0.5, 24, 0, 0.25, 0, 'bunker-ground-slab');
  // Bunker ground walls (0m to +6m) with South main airlock gap
  addBox(groundLevel, baseMat, 28, 5.5, 0.8, 0, 3.25, -11.6, 'ground-wall-n');
  addBox(groundLevel, baseMat, 10, 5.5, 0.8, -9, 3.25, 11.6, 'ground-wall-sw');
  addBox(groundLevel, baseMat, 10, 5.5, 0.8, 9, 3.25, 11.6, 'ground-wall-se');
  addBox(groundLevel, baseMat, 0.8, 5.5, 24, -13.6, 3.25, 0, 'ground-wall-w');
  addBox(groundLevel, baseMat, 0.8, 5.5, 24, 13.6, 3.25, 0, 'ground-wall-e');
  // Interior airlock vestibule baffles
  addBox(groundLevel, baseMat, 0.6, 4.2, 6, -4.5, 2.6, 8.2, 'airlock-w');
  addBox(groundLevel, baseMat, 0.6, 4.2, 6, 4.5, 2.6, 8.2, 'airlock-e');
  addBox(groundLevel, baseMat, 4.8, 1.4, 1.0, 0, 1.2, 3.5, 'lobby-desk');

  // Landing Pad (South-East exterior)
  addBox(groundLevel, baseMat, 26, 0.6, 26, 28, 0.3, 18, 'landing-pad-deck');
  addBox(groundLevel, baseMat, 26, 0.9, 1.0, 28, 0.45, 5.2, 'pad-lip-n');
  addBox(groundLevel, baseMat, 26, 0.9, 1.0, 28, 0.45, 30.8, 'pad-lip-s');
  addBox(groundLevel, baseMat, 1.0, 0.9, 26, 15.2, 0.45, 18, 'pad-lip-w');
  addBox(groundLevel, baseMat, 1.0, 0.9, 26, 40.8, 0.45, 18, 'pad-lip-e');
  // Landing pad lighting stanchions
  const padCorners: [number, number][] = [
    [16, 6],
    [40, 6],
    [16, 30],
    [40, 30],
  ];
  for (const [cx, cz] of padCorners) {
    addBox(groundLevel, baseMat, 1.2, 3.2, 1.2, cx, 1.6, cz, 'pad-pylon');
  }

  // Exterior perimeter blast walls (with South vehicle gate gap)
  addBox(groundLevel, baseMat, 88, 3.8, 1.2, 0, 1.9, -38, 'perim-wall-n');
  addBox(groundLevel, baseMat, 34, 3.8, 1.2, -27, 1.9, 38, 'perim-wall-sw');
  addBox(groundLevel, baseMat, 34, 3.8, 1.2, 27, 1.9, 38, 'perim-wall-se');
  addBox(groundLevel, baseMat, 1.2, 3.8, 76, -44, 1.9, 0, 'perim-wall-w');
  addBox(groundLevel, baseMat, 1.2, 3.8, 76, 44, 1.9, 0, 'perim-wall-e');

  // Corner guard watchtowers
  addBox(groundLevel, baseMat, 6, 7.5, 6, -40, 3.75, -34, 'watchtower-nw');
  addBox(groundLevel, baseMat, 6, 7.5, 6, 40, 3.75, -34, 'watchtower-ne');
  addBox(groundLevel, baseMat, 6, 7.5, 6, -40, 3.75, 34, 'watchtower-sw');

  // Exterior tactical cargo crates & jersey barriers
  addBox(groundLevel, baseMat, 4.2, 2.2, 2.2, -22, 1.1, 14, 'crate-w1');
  addBox(groundLevel, baseMat, 2.4, 1.8, 4.4, -26, 0.9, 8, 'crate-w2');
  addBox(groundLevel, baseMat, 5.0, 1.4, 0.9, 0, 0.7, 23, 'gate-barricade');
  addBox(groundLevel, baseMat, 3.2, 2.2, 2.2, -16, 1.1, -22, 'crate-n1');
  root.add(groundLevel);

  // =========================================================================
  // LEVEL +6m : UPPER DECK (OVERWATCH CATWALK & COMMS MAST)
  // =========================================================================
  const upperDeck = new THREE.Group();
  upperDeck.name = 'level-upper-6m';
  // Roof deck slab at +6m
  addBox(upperDeck, baseMat, 29, 0.5, 25, 0, 6.25, 0, 'upper-roof-slab');
  // Low tactical parapet walls (+6.5m to +8.1m)
  addBox(upperDeck, baseMat, 29, 1.6, 0.5, 0, 7.3, -12.25, 'parapet-n');
  addBox(upperDeck, baseMat, 29, 1.6, 0.5, 0, 7.3, 12.25, 'parapet-s');
  addBox(upperDeck, baseMat, 0.5, 1.6, 25, -14.25, 7.3, 0, 'parapet-w');
  addBox(upperDeck, baseMat, 0.5, 1.6, 25, 14.25, 7.3, 0, 'parapet-e');
  // Overwatch command penthouse & comms tower (+6.5m to +12.5m)
  addBox(upperDeck, baseMat, 11, 3.6, 9, -5.5, 8.3, -4.5, 'overwatch-house');
  addBox(upperDeck, baseMat, 1.4, 6.5, 1.4, -9, 9.75, -7.5, 'comms-mast');
  addBox(upperDeck, baseMat, 5.2, 0.4, 1.2, -9, 12.6, -7.5, 'radar-bar');
  // Rooftop HVAC & cover units
  addBox(upperDeck, baseMat, 4.2, 1.8, 3.2, 7.5, 7.4, -5.5, 'roof-hvac-ne');
  addBox(upperDeck, baseMat, 3.6, 1.6, 2.6, 6.5, 7.3, 6.0, 'roof-hvac-se');
  root.add(upperDeck);

  const floorPresets: FloorPreset[] = [
    { id: 'all', label: 'All', elevation: null },
    { id: 'upper', label: 'Upper Deck (+6m)', elevation: 10.2 },
    { id: 'ground', label: 'Ground / Pad (0m)', elevation: 4.5 },
    { id: 'lower', label: 'Lower Bunker (-6m)', elevation: -1.5 },
    { id: 'sub', label: 'Sub-Level (-12m)', elevation: -7.5 },
  ];

  return {
    manifest: {
      id: SYNTHETIC_POI_ID,
      name: 'Outpost Echo-7 (Synthetic Bunker)',
      systemId: 'synthetic',
      referenceFrame: 'LOCAL_METERS',
      origin: { x: 0, y: 0, z: 0 },
      boundingRadiusMeters: 52,
      bounds: {
        min: [-45, -13, -40],
        max: [45, 14, 40],
      },
      modules: [],
    },
    group: root,
    bounds: {
      minY: -13,
      maxY: 14,
      radius: 52,
    },
    floorPresets,
    source: 'synthetic',
  };
}

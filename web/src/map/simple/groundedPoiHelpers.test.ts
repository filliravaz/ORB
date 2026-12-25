import assert from 'node:assert/strict';
import test from 'node:test';
import type { CatalogPoiEntry } from '../../types/assets.ts';
import {
  sampleHeightmapAtDir,
  sampleModifiedTerrainHeightAtDir,
  type TerrainHeightmapInput,
  type TerrainModRect,
} from '../terrain/terrainWorker.ts';
import {
  changedTerrainMods,
  computeModuleGroundShiftMeters,
  computePoiFlatteningBasin,
  computePoiFlyDistanceMeters,
  computeSurfacePlacement,
  DEFAULT_DETAILED_LANDING_ZONE_FLY_DISTANCE_METERS,
  DEFAULT_DETAILED_POI_FLY_DISTANCE_METERS,
  DEFAULT_FALLBACK_POI_FLY_DISTANCE_METERS,
  matchCatalogPoi,
  normalizePoiKey,
  outpostPad,
  resolveTerrainAssetUrl,
  shouldStreamDetailedPoi,
  shouldUseManifestRotationQuat,
  terrainModTouchesTile,
} from './groundedPoiHelpers.ts';

const SAMPLE_CATALOG: CatalogPoiEntry[] = [
  {
    id: 'covalex-shipping-hub',
    name: 'Covalex Shipping Hub Gundo',
    systemId: 'stanton',
    path: 'pois/covalex-shipping-hub/manifest.json',
    hasDetailedModel: true,
  },
  {
    id: 'new-babbage',
    name: 'New Babbage',
    systemId: 'stanton',
    path: 'pois/new-babbage/manifest.json',
    hasDetailedModel: true,
  },
  {
    id: 'shubin-sm0-10',
    name: 'Shubin Mining Facility SM0-10',
    systemId: 'stanton',
    path: 'pois/shubin-sm0-10/manifest.json',
    hasDetailedModel: true,
  },
  {
    id: 'placeholder-no-model',
    name: 'Placeholder Outpost',
    systemId: 'stanton',
    path: 'pois/placeholder/manifest.json',
    hasDetailedModel: false,
  },
];

test('normalizePoiKey trims, lowercases, and collapses separators', () => {
  assert.equal(normalizePoiKey('  New_Babbage--LOC  '), 'new babbage loc');
  assert.equal(normalizePoiKey('Shubin   Mining Facility SM0-10'), 'shubin mining facility sm0 10');
  assert.equal(normalizePoiKey(undefined), '');
});

test('matchCatalogPoi prefers exact id match over normalized name match', () => {
  const byId = matchCatalogPoi({ id: 'NEW-BABBAGE', name: 'Other Name' }, SAMPLE_CATALOG);
  assert.equal(byId?.id, 'new-babbage');

  const byName = matchCatalogPoi(
    { id: '2c99093d-a429-41df-800e-476b14f34235', name: 'Shubin Mining Facility SM0-10' },
    SAMPLE_CATALOG,
  );
  assert.equal(byName?.id, 'shubin-sm0-10');
});

test('outpostPad levels the ground under small places only', () => {
  const at = (x: number, category?: string) => ({ position: [x, -20, 0], category });
  assert.deepEqual(outpostPad([at(0, 'poi'), at(30, 'poi')]), { radius: 110, apron: 150 });
  assert.equal(outpostPad([at(30, 'landingZone')]), null);
  assert.equal(outpostPad([at(700, 'poi')]), null);
  assert.equal(outpostPad([at(30)]), null);
});

test('matchCatalogPoi does not guess between places that share a name', () => {
  const cave = (id: string): CatalogPoiEntry => ({
    id, name: 'Cave 1', systemId: 'stanton', path: `pois/${id}/manifest.json`, hasDetailedModel: true,
  });
  const catalog = [cave('moon-a-cave'), cave('moon-b-cave')];
  assert.equal(matchCatalogPoi({ id: 'moon-b-cave', name: 'Cave 1' }, catalog)?.id, 'moon-b-cave');
  assert.equal(matchCatalogPoi({ id: 'moon-c-cave', name: 'Cave 1' }, catalog), null);
});

test('matchCatalogPoi does not take a namesake on another body or in another system', () => {
  const race: CatalogPoiEntry = {
    id: 'race-2c', name: 'Race course 2', systemId: 'stanton', parentBodyId: 'stanton2c',
    path: 'pois/race-2c/manifest.json', hasDetailedModel: true,
  };
  const { parentBodyId: _, ...older } = race;
  const poi = { id: 'race-1', name: 'Race course 2', systemId: 'stanton', parentBodyId: 'stanton1' };
  assert.equal(matchCatalogPoi(poi, [race]), null);
  assert.equal(matchCatalogPoi({ ...poi, parentBodyId: 'STANTON2C' }, [race]), race);
  assert.equal(matchCatalogPoi({ ...poi, parentBodyId: null }, [race]), race);
  assert.equal(matchCatalogPoi({ ...poi, id: 'RACE-2C' }, [race]), race, 'an id match ignores the place');
  assert.equal(matchCatalogPoi(poi, [older])?.id, 'race-2c');
  assert.equal(matchCatalogPoi({ ...poi, systemId: 'pyro' }, [older]), null);
});

test('matchCatalogPoi ignores entries without hasDetailedModel', () => {
  const missed = matchCatalogPoi(
    { id: 'placeholder-no-model', name: 'Placeholder Outpost' },
    SAMPLE_CATALOG,
  );
  assert.equal(missed, null);
});

test('computeSurfacePlacement aligns radial normal and clamps to planet radius', () => {
  const placement = computeSurfacePlacement(
    { x: 1000, y: 500_000, z: 0 },
    { x: 1000, y: 0, z: 0 },
    1_000_000,
    12,
  );
  assert.equal(placement.radialDir.x, 0);
  assert.equal(placement.radialDir.y, 1);
  assert.equal(placement.radialDir.z, 0);
  assert.equal(placement.surfacePos.x, 1000);
  assert.equal(placement.surfacePos.y, 1_000_012);
  assert.equal(placement.surfacePos.z, 0);
  assert.equal(placement.distanceFromCenterMeters, 1_000_012);
});

test('computeSurfacePlacement preserves radial distance above body radius', () => {
  const placement = computeSurfacePlacement(
    { x: 0, y: 0, z: 1_002_500 },
    { x: 0, y: 0, z: 0 },
    1_000_000,
  );
  assert.equal(placement.radialDir.z, 1);
  assert.equal(placement.surfacePos.z, 1_002_500);
});

test('shouldStreamDetailedPoi respects selection and proximity radius', () => {
  assert.equal(shouldStreamDetailedPoi(10_000_000, true), false);
  assert.equal(shouldStreamDetailedPoi(80_001, true), false);
  assert.equal(shouldStreamDetailedPoi(80_000, true), true);
  assert.equal(shouldStreamDetailedPoi(55_000, false), true);
  assert.equal(shouldStreamDetailedPoi(65_000, false), false);
  assert.equal(shouldStreamDetailedPoi(Number.POSITIVE_INFINITY, true), false);
});

test('computePoiFlyDistanceMeters scales detailed models to facility range', () => {
  assert.equal(computePoiFlyDistanceMeters(false, 500), DEFAULT_FALLBACK_POI_FLY_DISTANCE_METERS);
  assert.equal(computePoiFlyDistanceMeters(true, null), DEFAULT_DETAILED_POI_FLY_DISTANCE_METERS);
  assert.equal(
    computePoiFlyDistanceMeters(true, null, 'landingZone'),
    DEFAULT_DETAILED_LANDING_ZONE_FLY_DISTANCE_METERS,
  );
  assert.equal(
    computePoiFlyDistanceMeters(true, null, 'outpost'),
    DEFAULT_DETAILED_POI_FLY_DISTANCE_METERS,
  );
  assert.equal(computePoiFlyDistanceMeters(true, 400), 1400);
  assert.equal(computePoiFlyDistanceMeters(true, 20), 250);
  assert.equal(computePoiFlyDistanceMeters(true, 20_000), 25_000);
});

test('shouldUseManifestRotationQuat accepts Y-up aligned quats and rejects misaligned SC quats', () => {
  assert.equal(shouldUseManifestRotationQuat(undefined, { x: 0, y: 1, z: 0 }), false);
  // Identity quat keeps +Y pointing to (0, 1, 0)
  assert.equal(shouldUseManifestRotationQuat([0, 0, 0, 1], { x: 0, y: 1, z: 0 }), true);
  // Misconverted New Babbage quat (SC w,x,y,z misread as x,y,z,w) is rejected (dot ~ -0.353)
  assert.equal(
    shouldUseManifestRotationQuat(
      [0.92979735, 0.2589711, 0.24858309, -0.08134703],
      { x: 0.520712, y: 0.743639, z: -0.419356 },
    ),
    false,
  );
  // Converted NewBabbage_LOC quat (SC w,x,y,z -> C * q_sc * C^-1) aligns +Y to stanton4 radialDir
  const nbQuat: [number, number, number, number] = [-0.24858309, -0.08134703, -0.2589711, 0.92979735];
  const nbRadial = { x: 0.520712, y: 0.743639, z: -0.419356 };
  assert.equal(shouldUseManifestRotationQuat(nbQuat, nbRadial), true);
  const [x, y, z, w] = nbQuat;
  const upX = 2 * (x * y - w * z);
  const upY = 1 - 2 * (x * x + z * z);
  const upZ = 2 * (y * z + w * x);
  const dot = upX * nbRadial.x + upY * nbRadial.y + upZ * nbRadial.z;
  assert.ok(dot > 0.999, `expected dot > 0.999, got ${dot}`);
});

test('computeModuleGroundShiftMeters seats module bottom flush at terrain height', () => {
  // Module pivot is 1,001,020 m from planet center, bottom is 12 m below pivot, terrain is +850 m
  const shift = computeModuleGroundShiftMeters(1_001_020, 1_000_000, 850, 12);
  assert.equal(shift, -158);
});

test('New Babbage 21 km flattening basin seats Commons domes and Spaceport within < 1 m', () => {
  const radius = 1_000_000;
  // Build a non-flat synthetic heightmap with strong slopes across the New Babbage area
  const width = 64;
  const height = 32;
  const data = new Uint16Array(width * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      data[y * width + x] = Math.round(32768 + 18000 * Math.sin(x * 0.7) * Math.cos(y * 0.5));
    }
  }
  const hm: TerrainHeightmapInput = {
    data,
    width,
    height,
    heightScale: 4000,
    heightBias: 0,
  };

  // Real New Babbage offset relative to stanton4 center
  const origin = { x: 520722.992113, y: 743654.685314, z: -419364.313162 };
  const originDist = Math.hypot(origin.x, origin.y, origin.z);
  const radialDir: [number, number, number] = [
    origin.x / originDist,
    origin.y / originDist,
    origin.z / originDist,
  ];
  const targetHeight = sampleHeightmapAtDir(hm, radialDir, false);
  const innerRadius = 21_000;
  const apron = Math.max(2_500, innerRadius * 0.6);
  const totalRadius = innerRadius + apron;
  const mod: TerrainModRect = {
    center: [radialDir[0] * radius, radialDir[1] * radius, radialDir[2] * radius],
    radius: totalRadius,
    targetHeight,
    falloff: Math.min(0.95, Math.max(0.05, apron / totalRadius)),
  };

  // Build orthonormal tangent basis with +Y aligned to radialDir (matches setFromUnitVectors(Y_UP, radialDir))
  const axisX = radialDir[2];
  const axisZ = -radialDir[0];
  const axisLen = Math.hypot(axisX, axisZ);
  const kx = axisX / axisLen;
  const kz = axisZ / axisLen;
  const angle = Math.acos(Math.max(-1, Math.min(1, radialDir[1])));
  const sinA = Math.sin(angle);
  const cosA = Math.cos(angle);
  const rotateYUp = (v: [number, number, number]): [number, number, number] => {
    const dot = kx * v[0] + kz * v[2];
    const cx = -kz * v[1];
    const cy = kz * v[0] - kx * v[2];
    const cz = kx * v[1];
    return [
      v[0] * cosA + cx * sinA + kx * dot * (1 - cosA),
      v[1] * cosA + cy * sinA,
      v[2] * cosA + cz * sinA + kz * dot * (1 - cosA),
    ];
  };

  const placement = computeSurfacePlacement(origin, { x: 0, y: 0, z: 0 }, radius, targetHeight);
  const modules: Array<[string, [number, number, number]]> = [
    ['newbab-domes-ext', [1763.9693708321872, 1.001067722087523, -2752.1023311170557]],
    ['newbab-sp-ext', [-1530.6183001678128, 868.9677997220875, -17414.000000117056]],
  ];

  // Center itself matches targetHeight exactly
  const centerH = sampleModifiedTerrainHeightAtDir(hm, radialDir, radius, false, [mod], 180);
  assert.ok(Math.abs(centerH - targetHeight) < 1, `center diff too large: ${centerH - targetHeight}`);

  for (const [id, basePos] of modules) {
    const worldOffset = rotateYUp(basePos);
    const px = placement.surfacePos.x + worldOffset[0];
    const py = placement.surfacePos.y + worldOffset[1];
    const pz = placement.surfacePos.z + worldOffset[2];
    const dist = Math.hypot(px, py, pz);
    const modH = sampleModifiedTerrainHeightAtDir(
      hm,
      [px / dist, py / dist, pz / dist],
      radius,
      false,
      [mod],
      180,
    );
    assert.ok(
      Math.abs(modH - targetHeight) < 1,
      `${id} terrain height diff too large: ${modH - targetHeight}`,
    );

    const shift = computeModuleGroundShiftMeters(dist, radius, modH, 0);
    const shiftedOffset = rotateYUp([basePos[0], basePos[1] + shift, basePos[2]]);
    const seatedDist = Math.hypot(
      placement.surfacePos.x + shiftedOffset[0],
      placement.surfacePos.y + shiftedOffset[1],
      placement.surfacePos.z + shiftedOffset[2],
    );
    assert.ok(
      Math.abs(seatedDist - (radius + targetHeight)) < 1,
      `${id} seated distance diff too large: ${seatedDist - (radius + targetHeight)}`,
    );
  }
});

test('resolveTerrainAssetUrl prefixes terrain/ without double-prefixing', () => {
  assert.equal(
    resolveTerrainAssetUrl('/map-assets', 'stanton4.dcf6414bae9d.json'),
    '/map-assets/terrain/stanton4.dcf6414bae9d.json',
  );
  assert.equal(
    resolveTerrainAssetUrl('/map-assets', 'stanton4.b5911e674ff5.bin'),
    '/map-assets/terrain/stanton4.b5911e674ff5.bin',
  );
  assert.equal(
    resolveTerrainAssetUrl('/map-assets', 'terrain/delamar.26aa16411a02.json'),
    '/map-assets/terrain/delamar.26aa16411a02.json',
  );
  assert.equal(
    resolveTerrainAssetUrl('/map-assets/', '/terrain/ecos/eco_techv4_sand_dunes_04_512_604d9d2741.bin'),
    '/map-assets/terrain/ecos/eco_techv4_sand_dunes_04_512_604d9d2741.bin',
  );
  assert.equal(
    resolveTerrainAssetUrl('/map-assets/', '/ecos/eco_foo.bin'),
    '/map-assets/terrain/ecos/eco_foo.bin',
  );
});

test('computePoiFlatteningBasin keeps landingZone tight, expands only outposts, and skips real eco terrain', () => {
  assert.equal(computePoiFlatteningBasin('landingZone', 26_500, 22_000, true), null);
  assert.equal(computePoiFlatteningBasin('outpost', 400, 1_200, true), null);

  const lz = computePoiFlatteningBasin('landingZone', 26_500, 22_000);
  assert.ok(lz);
  assert.equal(lz.innerRadius, 11_500);
  assert.equal(lz.apron, 4_000);
  assert.equal(lz.totalRadius, 15_500);
  assert.ok(lz.totalRadius < 17_400, 'Spaceport at 17.4 km must stay outside landingZone basin');

  const outpost = computePoiFlatteningBasin('outpost', 400, 1_200);
  assert.ok(outpost);
  assert.equal(outpost.innerRadius, 2_200);
  assert.equal(outpost.apron, 2_500);
  assert.equal(outpost.totalRadius, 4_700);
});

test('changed flattening mods mark only the tiles they reach', () => {
  const R = 1_000_000;
  const a: TerrainModRect = { center: [R, 0, 0], radius: 500, targetHeight: 10, falloff: 0.3 };
  const b: TerrainModRect = { center: [0, R, 0], radius: 500, targetHeight: 10, falloff: 0.3 };
  assert.deepEqual(changedTerrainMods([a], [{ ...a }, b]), [b]);
  assert.deepEqual(changedTerrainMods([a, b], [a]), [b]);
  // A 3 km tile on a 4 km mountain, 3.2 km away along the ground: within reach
  assert.equal(terrainModTouchesTile(a, R, { x: R + 4_000, y: 3_200, z: 0 }, 3_000), true);
  assert.equal(terrainModTouchesTile(a, R, { x: R + 4_000, y: 9_000, z: 0 }, 3_000), false);
});

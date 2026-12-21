import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isSurfacePoi,
  shouldShowSurfacePoi,
  SURFACE_POI_PROXIMITY_FACTOR,
} from './poiVisibility.ts';

test('isSurfacePoi classifies planet/moon non-major POIs as surface', () => {
  assert.equal(isSurfacePoi('outpost', 'planet'), true);
  assert.equal(isSurfacePoi('poi', 'moon'), true);
  assert.equal(isSurfacePoi('bunker', 'planet'), true);
  assert.equal(isSurfacePoi('station', 'planet'), false);
  assert.equal(isSurfacePoi('commArray', 'moon'), false);
  assert.equal(isSurfacePoi('landingZone', 'planet'), false);
  assert.equal(isSurfacePoi('jumpPoint', 'planet'), false);
  assert.equal(isSurfacePoi('outpost', undefined), false);
  assert.equal(isSurfacePoi('outpost', 'star'), false);
});

test('shouldShowSurfacePoi culls by proximity and camera-facing hemisphere', () => {
  const body = { x: 0, y: 0, z: 0 };
  const radius = 1_000_000;
  const frontPoi = { x: radius, y: 0, z: 0 };
  const backPoi = { x: -radius, y: 0, z: 0 };
  const limbPoi = { x: 0, y: radius, z: 0 };

  // Too far (8 Mm > 3.5 Mm for 1 Mm microTech-sized body)
  assert.equal(
    shouldShowSurfacePoi(frontPoi, body, radius, { x: 8_000_000, y: 0, z: 0 }),
    false,
  );

  // Within proximity (exact boundary)
  const nearCam = { x: radius * SURFACE_POI_PROXIMITY_FACTOR, y: 0, z: 0 };
  assert.equal(shouldShowSurfacePoi(frontPoi, body, radius, nearCam), true);

  // Back-side POI is hemisphere-culled
  assert.equal(shouldShowSurfacePoi(backPoi, body, radius, nearCam), false);

  // Exactly on the limb (dot = 0 <= 0.1) is culled
  assert.equal(shouldShowSurfacePoi(limbPoi, body, radius, nearCam), false);
});

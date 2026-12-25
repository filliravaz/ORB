import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isGroundedPoi,
  isPoiDisclosed,
  type PoiDisclosureInput,
  shouldShowSurfacePoi,
  SURFACE_POI_PROXIMITY_FACTOR,
} from './poiVisibility.ts';

test('isGroundedPoi trusts the frame, then the altitude, never the category', () => {
  const moon = { kind: 'moon', radiusMeters: 1000, position: { x: 0, y: 0, z: 0 } };
  const at = (x: number) => ({ position: { x, y: 0, z: 0 } });
  assert.equal(isGroundedPoi(at(1010), moon), true);
  assert.equal(isGroundedPoi(at(2190), moon), false); // GrimHEX, an orbital landing zone
  assert.equal(isGroundedPoi({ ...at(1010), frameType: 'orbital' }, moon), false);
  assert.equal(isGroundedPoi({ ...at(1010), frameType: 'interior' }, moon), true);
  assert.equal(isGroundedPoi({ ...at(2190), frameType: 'interior' }, moon), false);
  assert.equal(isGroundedPoi({ ...at(1000), frameType: 'surface' }, { ...moon, kind: 'star' }), false);
  assert.equal(isGroundedPoi({ ...at(1000), frameType: 'surface' }, null), false);
});

test('isPoiDisclosed: majors from afar, the rest by proximity, selection or filter', () => {
  const far: PoiDisclosureInput = {
    major: false,
    selected: false,
    inFilter: null,
    parentSelected: false,
    bodyRadiusMeters: 1e6,
    bodyDistanceMeters: 1e10,
    poiDistanceMeters: 1e10,
    systemRadiusMeters: 5e10,
  };
  assert.equal(isPoiDisclosed(far), false);
  assert.equal(isPoiDisclosed({ ...far, major: true }), true);
  assert.equal(isPoiDisclosed({ ...far, parentSelected: true }), true);
  assert.equal(isPoiDisclosed({ ...far, bodyDistanceMeters: 3e7 }), true);
  assert.equal(isPoiDisclosed({ ...far, poiDistanceMeters: 3e7 }), true);

  // A filter replaces the default rule entirely, except for the selection.
  assert.equal(isPoiDisclosed({ ...far, inFilter: true }), true);
  assert.equal(isPoiDisclosed({ ...far, major: true, inFilter: false }), false);
  assert.equal(isPoiDisclosed({ ...far, selected: true, inFilter: false }), true);

  // Star and deep-space POIs compare with the size of the system.
  const deep = { ...far, bodyRadiusMeters: 0, bodyDistanceMeters: 0 };
  assert.equal(isPoiDisclosed(deep), false);
  assert.equal(isPoiDisclosed({ ...deep, poiDistanceMeters: 2e9 }), true);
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

  // A filtered-in POI ignores the distance but still hides on the far side
  const farCam = { x: 1e12, y: 0, z: 0 };
  assert.equal(shouldShowSurfacePoi(frontPoi, body, radius, farCam, Infinity), true);
  assert.equal(shouldShowSurfacePoi(backPoi, body, radius, farCam, Infinity), false);
});

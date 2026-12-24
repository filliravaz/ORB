import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import test from 'node:test';
import {
  classifyPoi,
  deriveFrameType,
  gateTargetSystem,
  POI_FRAME_TYPES,
  POI_TYPES,
  v1Category,
} from './poi-taxonomy.mjs';

const typeOf = (recordName, entityName, navIcon) => classifyPoi({ recordName, entityName, navIcon })?.poiType ?? null;

test('the type lists match the web contract', async () => {
  const source = await fs.readFile(new URL('../../../web/src/types/assets.ts', import.meta.url), 'utf8');
  const listOf = (name) => {
    const body = source.match(new RegExp(`${name} = \\[([^\\]]*)\\]`))?.[1];
    return body && [...body.matchAll(/'(\w+)'/g)].map((m) => m[1]);
  };
  assert.deepEqual(POI_TYPES, listOf('POI_TYPES'));
  const frames = source.match(/type PoiFrameType = ([^;]*);/)[1];
  assert.deepEqual([...POI_FRAME_TYPES].sort(), [...frames.matchAll(/'(\w+)'/g)].map((m) => m[1]).sort());
});

test('classifies the name patterns of records', () => {
  for (const [recordName, expected] of [
    ['JumpPoint_Alpha_Beta', 'jumpGate'],
    ['Alpha2_Comm001', 'commArray'],
    ['Alpha2_L4', 'lagrangePoint'],
    ['TransitPoint_Ring_One', 'transitPoint'],
    ['RR_ALP_L1', 'restStop'],
    ['AsteroidCluster_MiningBase_Alpha1_Small_01', 'asteroidBase'],
    ['AsteroidCluster_2Bases_Encounter_RegionA', 'asteroidBase'],
    ['AsteroidCluster_Alpha_RegionA_XYZ', 'asteroidCluster'],
    ['Alpha1a_ASD_Delve_Facility_001', 'onyxFacility'],
    ['FOB_Abandoned_Alpha1_FOB1', 'camp'],
    ['Alpha1_UGF_Example', 'bunker'],
    ['Alpha1_SecurityPost_Example', 'bunker'],
    ['Alpha1_DistributionCentre_Example', 'facility'],
    ['Alpha1_ASD_RF_ExampleComplex_1a', 'facility'],
    ['Outpost_OLP_Alpha1b_Example', 'facility'],
    ['Alpha1_DrugLab_001', 'facility'],
    ['Alpha1_EMShelter_Example', 'outpost'],
    ['Alpha1_Outpost_col_m_hmstd_indy_001', 'settlement'],
    ['Alpha1_Outpost_col_m_scrp_otlw_001', 'salvageYard'],
    ['Alpha1_Outpost_col_s_drlct_otpst_occ_001', 'derelict'],
    ['Alpha1_JunkSite_Example', 'salvageYard'],
    ['Race_TimeTrial_Alpha1_Example', 'raceTrack'],
    ['ExampleIasiPlatform_1', 'eventSite'],
  ]) {
    assert.equal(typeOf(recordName), expected, recordName);
    // The upgrade of v1 packs classifies the slug made from the same name.
    assert.equal(typeOf(recordName.toLowerCase().replace(/_/g, '-')), expected, `slug of ${recordName}`);
  }
});

test('recognises places that only exist as containers', () => {
  for (const [entityName, expected] of [
    ['RL_Alpha1_rock01_unoc_001_size02_001_001', 'cave'],
    ['Alpha1a_shipgraveyard_003', 'wreck'],
    ['SD_Cutlass_Alpha1_001', 'wreck'],
    ['p1_col_xs_otpst_001', 'outpost'],
    ['p1_col_bnkr_001', 'bunker'],
    ['location_xx_a_campsite_s_001 (Example Camp)', 'camp'],
    ['location_xx_a_meteorite_s_001', 'resourceZone'],
    ['location_xx_a_habitation_m_001 (Example Home)', 'settlement'],
  ]) {
    assert.equal(typeOf(undefined, entityName), expected, entityName);
  }
});

test('leaves props, tiles and test containers unclassified', () => {
  for (const entityName of [
    'light_rig_01',
    'tile_xx_a_cave_020m_001',
    'location_xx_a_game_logic_xs_001',
    'pbay_cluster_001_dust',
    'p1_col_bnkr_test_example_01',
    'alpha1_spacescape',
    '',
  ]) {
    assert.equal(typeOf(undefined, entityName), null, entityName);
  }
});

test('the landing zone icon wins, the station icon only fills gaps', () => {
  assert.equal(typeOf('ExampleTown', '', 'LandingZone'), 'landingZone');
  assert.equal(typeOf('ExampleDock', '', 'Station'), 'station');
  assert.equal(typeOf('RR_ALP_LEO', '', 'Station'), 'restStop');
});

test('marks spots that only fill at random as procedural', () => {
  assert.equal(classifyPoi({ entityName: 'ring_segment_mission_genrl_001' }).procedural, true);
  assert.equal(classifyPoi({ entityName: 'p1_col_bnkr_001' }).procedural, false);
});

test('frame type follows the altitude over the parent body', () => {
  const body = { kind: 'moon', radiusMeters: 1000, position: { x: 5000, y: 0, z: 0 } };
  assert.equal(deriveFrameType({ x: 6010, y: 0, z: 0 }, body), 'surface');
  assert.equal(deriveFrameType({ x: 6100, y: 0, z: 0 }, body), 'orbital');
  assert.equal(deriveFrameType({ x: 6010, y: 0, z: 0 }, { ...body, kind: 'star' }), 'orbital');
  assert.equal(deriveFrameType({ x: 0, y: 0, z: 0 }, undefined), 'orbital');
});

test('gate targets need an agreeing name and a system of the pack', () => {
  const gate = (recordName, displayName) =>
    gateTargetSystem({ recordName, displayName, systemId: 'alpha', systemIds: ['alpha', 'beta'] });
  assert.equal(gate('JumpPoint_Alpha_Beta', 'Alpha - Beta Jump Point'), 'beta');
  assert.equal(gate('JumpPoint_Alpha_Gamma', 'Alpha - Gamma Jump Point'), undefined);
  assert.equal(gate('JumpPoint_Alpha_Beta', 'Alpha - Gamma Jump Point'), undefined);
});

test('v1 category keeps the values the web relies on', () => {
  assert.equal(v1Category('jumpGate', 'Station'), 'jumpPoint');
  assert.equal(v1Category('restStop', 'Station'), 'station');
  assert.equal(v1Category('bunker', 'Outpost'), 'outpost');
  assert.equal(v1Category('asteroidBase', 'Default'), 'poi');
  assert.equal(v1Category('commArray', 'Default'), 'commArray');
  assert.equal(v1Category('bunker'), 'bunker');
  assert.equal(v1Category('cave'), 'poi');
});

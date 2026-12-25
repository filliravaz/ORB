import assert from 'node:assert/strict';
import test, { describe, it } from 'node:test';
import {
  findOriginInXml,
  isExteriorCityModule,
  parseCityChildRefs,
  parseScPos,
  parseScRotToThreeQuat,
  containerCacheKey,
} from './export-city.mjs';

describe('export-city math helpers', () => {
  it('converts Star Citizen Z-up pos to Three.js Y-up', () => {
    const pos = parseScPos('520722.99211300001,419364.31316199998,743654.685314');
    assert.deepEqual(pos, {
      x: 520722.992113,
      y: 743654.685314,
      z: -419364.313162,
    });
  });

  it('converts Star Citizen XML rot="w,x,y,z" to Three.js Y-up [qx, qz, -qy, qw]', () => {
    // Verified NewBabbage_LOC quaternion from stanton4.bin.xml
    const q = parseScRotToThreeQuat('0.92979735,-0.24858309,0.2589711,-0.081347033');
    assert.deepEqual(q, [-0.24858309, -0.08134703, -0.2589711, 0.92979735]);

    // Identity quaternion in SC (w=1, x=0, y=0, z=0)
    assert.deepEqual(parseScRotToThreeQuat('1,0,0,0'), [0, 0, 0, 1]);

    // Verified newbab_domes_ext_001 rotation
    assert.deepEqual(
      parseScRotToThreeQuat('0.087155968,0,0,0.99619466'),
      [0, 0.99619466, 0, 0.08715597],
    );
  });

  it('rejects malformed pos/rot strings', () => {
    assert.throws(() => parseScPos('1,2'), /Invalid SC pos/);
    assert.throws(() => parseScRotToThreeQuat('1,2,3'), /Invalid SC rot/);
  });
});

describe('export-city XML parsing and filtering', () => {
  const sampleXml = `
<ObjectContainer name="newbab_all">
  <Child external="1" name="Data/objectcontainers/pu/loc/flagship/stanton/newbab/newbab_sp_ext.socpak" entityName="sp" pos="-1530.5,17414,869" rot="-0.084693968,0.0012319996,0.0090999976,0.99636471"/>
  <Child external="1" name="Data/objectcontainers/pu/loc/flagship/stanton/newbab/newbab_city_clusters/newbab_city_cluster_lrg_003_a.socpak" entityName="c1" pos="10,20,30" rot="1,0,0,0"/>
  <Child external="1" name="Data/objectcontainers/pu/loc/flagship/stanton/newbab/newbab_sp_int.socpak" entityName="sp_int" pos="0,0,0" rot="1,0,0,0"/>
  <Child external="0" name="Data/objectcontainers/pu/loc/flagship/stanton/newbab/internal_only.socpak" entityName="int0" pos="0,0,0" rot="1,0,0,0"/>
</ObjectContainer>`;

  it('parses only external Child object container refs', () => {
    const refs = parseCityChildRefs(sampleXml);
    assert.equal(refs.length, 3);
    assert.equal(refs[0].socpakFilename, 'newbab_sp_ext.socpak');
    assert.deepEqual(refs[0].position, { x: -1530.5, y: 869, z: -17414 });
    assert.equal(refs[1].slug, 'newbab-city-cluster-lrg-003-a');
  });

  it('filters exterior city modules and skips interiors/loot/props/audio/vfx/transit', () => {
    assert.equal(
      isExteriorCityModule('Data/objectcontainers/pu/loc/flagship/stanton/newbab/newbab_sp_ext.socpak'),
      true,
    );
    assert.equal(
      isExteriorCityModule('Data/objectcontainers/pu/loc/flagship/stanton/newbab/newbab_city_clusters/newbab_city_cluster_dome_003_a.socpak'),
      true,
    );
    assert.equal(isExteriorCityModule('Data/loc/newbab/newbab_sp_int.socpak'), false);
    assert.equal(isExteriorCityModule('Data/loc/newbab/newbab_interior_hab.socpak'), false);
    assert.equal(isExteriorCityModule('Data/loc/newbab/newbab_loot_room.socpak'), false);
    assert.equal(isExteriorCityModule('Data/loc/newbab/newbab_props_01.socpak'), false);
    assert.equal(isExteriorCityModule('Data/loc/newbab/newbab_audio_amb.socpak'), false);
    assert.equal(isExteriorCityModule('Data/loc/newbab/newbab_vfx_snow.socpak'), false);
    assert.equal(isExteriorCityModule('Data/loc/newbab/newbab_decals_01.socpak'), false);
    assert.equal(isExteriorCityModule('Data/loc/newbab/newbab_lighting_ext.socpak'), false);
    assert.equal(isExteriorCityModule('Data/loc/newbab/newbab_rail_loop.socpak'), false);
    assert.equal(isExteriorCityModule('Data/loc/newbab/newbab_transit_car_a.socpak'), false);

    assert.equal(
      isExteriorCityModule('Data/loc/newbab/background_small_rooftop_01.socpak'),
      true,
    );
    assert.equal(
      isExteriorCityModule('Data/loc/newbab/newbab_iae.socpak'),
      false,
    );

    assert.equal(
      isExteriorCityModule('Data/loc/newbab/background_small_rooftop_01.socpak', {
        excludeRegex: 'rooftop',
      }),
      false,
    );

    // String includeRegex/excludeRegex match case-insensitively as literals (no regex injection / ReDoS)
    assert.equal(
      isExteriorCityModule('Data/loc/newbab/newbab_sp_ext.socpak', {
        includeRegex: 'newbab_sp_ext.socpak',
      }),
      true,
    );
    assert.equal(
      isExteriorCityModule('Data/loc/newbab/newbab_sp_extXsocpak.socpak', {
        includeRegex: 'newbab_sp_ext.socpak',
      }),
      false,
    );
    assert.equal(
      isExteriorCityModule('Data/loc/newbab/newbab_sp_ext.socpak', {
        includeRegex: '(a+)+$',
      }),
      false,
    );
    assert.equal(
      isExteriorCityModule('Data/loc/newbab/newbab_sp_ext.socpak', {
        excludeRegex: '[invalid',
      }),
      true,
    );

    // RegExp instances remain supported programmatically
    assert.equal(
      isExteriorCityModule('Data/loc/newbab/newbab_sp_ext.socpak', {
        includeRegex: /sp_ext|dome/i,
      }),
      true,
    );
    assert.equal(
      isExteriorCityModule('Data/loc/newbab/newbab_sp_ext.socpak', {
        excludeRegex: /sp_ext\.socpak$/i,
      }),
      false,
    );
  });

  it('finds verified origin entry in parent body XML', () => {
    const bodyXml = `<ObjectContainer><Child external="1" name="Data/objectcontainers/pu/loc/flagship/stanton/newbab/newbab_all.socpak" entityName="NewBabbage_LOC" starMapRecord="122e8057-831d-4517-a23b-0eb8382b90a2" pos="520722.99211300001,419364.31316199998,743654.685314" rot="0.92979735,-0.24858309,0.2589711,-0.081347033"/></ObjectContainer>`;
    const origin = findOriginInXml(bodyXml, { matchSocpak: 'newbab_all.socpak' });
    assert.ok(origin);
    assert.equal(origin.referenceFrame, 'NewBabbage_LOC');
    assert.equal(origin.starMapRecord, '122e8057-831d-4517-a23b-0eb8382b90a2');
    assert.deepEqual(origin.rotationQuat, [-0.24858309, -0.08134703, -0.2589711, 0.92979735]);
  });
});

it('keys the container XML cache by full path, not file name', () => {
  const a = containerCacheKey('Data/ObjectContainers/a/pad.socpak');
  assert.equal(a.dir, containerCacheKey('objectcontainers\\a\\pad.socpak').dir);
  assert.notEqual(a.dir, containerCacheKey('Data/ObjectContainers/b/pad.socpak').dir);
  const re = new RegExp(a.regex.replace('(?i)', ''), 'i');
  assert.ok(re.test('Data\\ObjectContainers\\a\\pad.socpak'));
  assert.ok(!re.test('Data\\ObjectContainers\\b\\pad.socpak'));
});

test('parseCityChildRefs places a nested child relative to the child around it', () => {
  const half = Math.SQRT1_2;
  const [outer, inner, next] = parseCityChildRefs(
    '<Child external="1" name="a.socpak" pos="100,0,0" rot="' + half + ',0,0,' + half + '"><ChildObjectContainers>' +
      '<Child external="1" name="b.socpak" pos="10,0,0" rot="1,0,0,0"/></ChildObjectContainers></Child>' +
      '<Child external="1" name="c.socpak" pos="1,2,3" rot="1,0,0,0"/>',
  );
  assert.deepEqual(outer.position, { x: 100, y: 0, z: 0 });
  // The outer child is turned 90 degrees: 10 m east becomes 10 m north, which is -z here.
  assert.ok(Math.abs(inner.position.x - 100) < 1e-6 && Math.abs(inner.position.z + 10) < 1e-6);
  assert.deepEqual(next.position, { x: 1, y: 3, z: -2 });
});

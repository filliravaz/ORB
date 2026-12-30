import assert from 'node:assert/strict';
import test from 'node:test';
import { ReferenceFrameResolver } from './ReferenceFrameResolver.ts';

const SYSTEM = {
  id: 'demo',
  name: 'Demo',
  star: {
    id: 'sol',
    name: 'Sol',
    kind: 'star',
    position: { x: 0, y: 0, z: 0 },
    radiusMeters: 1000,
  },
  bodies: [
    {
      id: 'terra',
      name: 'Terra',
      kind: 'planet',
      parentId: 'sol',
      referenceFrame: 'planet_terra',
      referenceFrameAliases: ['terra_main'],
      position: { x: 1000, y: 2000, z: 3000 },
      radiusMeters: 500,
    },
  ],
  pois: [],
};

test('ReferenceFrameResolver resolves exact, alias, prefix-stripped, and unknown frames', () => {
  const resolver = new ReferenceFrameResolver(SYSTEM);

  const exact = resolver.resolve({
    callsign: 'A',
    coords: { x: 10, y: 20, z: 30 },
    referenceFrame: 'planet_terra',
    aimDirection: null,
    altitude: 0,
    radarAltitude: 0,
    speed: 0,
    isLanded: false,
  });
  assert.deepEqual(exact && { x: exact.x, y: exact.y, z: exact.z, isMapped: exact.isMapped }, {
    x: 1010,
    y: 2020,
    z: 3030,
    isMapped: true,
  });

  const alias = resolver.resolve({
    callsign: 'A',
    coords: { x: 1, y: 2, z: 3 },
    referenceFrame: 'OOC_terra_main',
    aimDirection: null,
    altitude: 0,
    radarAltitude: 0,
    speed: 0,
    isLanded: false,
  });
  assert.deepEqual(alias && { x: alias.x, y: alias.y, z: alias.z, isMapped: alias.isMapped }, {
    x: 1001,
    y: 2002,
    z: 3003,
    isMapped: true,
  });

  const unknown = resolver.resolve({
    callsign: 'A',
    coords: { x: 5, y: 6, z: 7 },
    referenceFrame: 'mystery_station',
    aimDirection: null,
    altitude: 0,
    radarAltitude: 0,
    speed: 0,
    isLanded: false,
  });
  assert.deepEqual(unknown && { x: unknown.x, y: unknown.y, z: unknown.z, isMapped: unknown.isMapped }, {
    x: 5,
    y: 6,
    z: 7,
    isMapped: false,
  });
});

test('only POIs on the ground are body-fixed; orbital landing zones and asteroid bases are not', () => {
  const poi = (id: string, category: string, altitude: number) => ({
    id,
    name: id,
    category,
    systemId: 'demo',
    parentBodyId: 'terra',
    position: { x: 1000 + 500 + altitude, y: 2000, z: 3000 },
  });
  const resolver = new ReferenceFrameResolver({
    ...SYSTEM,
    pois: [
      poi('ground_city', 'landingZone', 5),
      poi('orbit_city', 'landingZone', 600),
      poi('orbit_rock', 'poi', 600),
    ],
  });
  const fixed = (referenceFrame: string) =>
    resolver.resolve({
      callsign: 'A',
      coords: { x: 1, y: 0, z: 0 },
      referenceFrame,
      aimDirection: null,
      altitude: 0,
      radarAltitude: 0,
      speed: 0,
      isLanded: false,
    })?.bodyFixed;
  assert.deepEqual(fixed('ground_city')?.local, { x: 506, y: 0, z: 0 });
  assert.equal(fixed('orbit_city'), null);
  assert.equal(fixed('orbit_rock'), null);
});

test('ReferenceFrameResolver picks the most specific POI or body from a > location hierarchy', () => {
  const resolver = new ReferenceFrameResolver({
    ...SYSTEM,
    pois: [
      {
        id: 'new_babbage',
        name: 'New Babbage',
        category: 'landingZone',
        systemId: 'demo',
        parentBodyId: 'terra',
        position: { x: 1500, y: 2000, z: 3000 },
      },
    ],
  });

  const at = (referenceFrame: string) =>
    resolver.resolve({
      callsign: 'A',
      coords: { x: 0, y: 0, z: 0 },
      referenceFrame,
      aimDirection: null,
      altitude: 0,
      radarAltitude: 0,
      speed: 0,
      isLanded: true,
    });

  // Broadest -> most specific (with deeper room segment not in catalog): matches POI, not star.
  const poiMatch = at('Sol > Terra > New Babbage > Hangar 04');
  assert.equal(poiMatch?.matchedPoiId, 'new_babbage');
  assert.equal(poiMatch?.x, 1500);

  // Reversed order (most specific -> broadest): still picks POI over planet and star.
  const revMatch = at('Hangar 04 > New Babbage > Terra > Sol');
  assert.equal(revMatch?.matchedPoiId, 'new_babbage');
  assert.equal(revMatch?.x, 1500);

  // Unknown POI on known planet: falls back to planet, not star.
  const planetMatch = at('Sol > Terra > Uncharted Cave');
  assert.equal(planetMatch?.parentBodyId, 'terra');
  assert.equal(planetMatch?.x, 1000);

  // Jump gate "<Target> Gateway" matches "<Src> - <Target> Jump Point".
  const nyxResolver = new ReferenceFrameResolver({
    id: 'nyx',
    name: 'Nyx',
    star: { id: 'nyxstar', name: 'Nyx', kind: 'star', position: { x: 0, y: 0, z: 0 }, radiusMeters: 100 },
    bodies: [],
    pois: [
      {
        id: 'jumppoint-nyx-castra',
        name: 'Nyx - Stanton Jump Point',
        category: 'jumpPoint',
        poiType: 'jumpGate',
        systemId: 'nyx',
        parentBodyId: 'nyxstar',
        position: { x: -13500, y: 0, z: 23380 },
      },
    ],
  });
  const gate = nyxResolver.resolve({
    callsign: 'A',
    coords: { x: 0, y: 0, z: 0 },
    referenceFrame: 'Nyx > Stanton Gateway',
    aimDirection: null,
    altitude: 0,
    radarAltitude: 0,
    speed: 0,
    isLanded: false,
  });
  assert.equal(gate?.matchedPoiId, 'jumppoint-nyx-castra');
  assert.equal(gate?.x, -13500);
});

test('ReferenceFrameResolver rejects other-system frames and leaves empty frames unmapped', () => {
  const stanton = new ReferenceFrameResolver(
    {
      id: 'stanton',
      name: 'Stanton',
      star: { id: 'stantonstar', name: 'Stanton', kind: 'star', position: { x: 0, y: 0, z: 0 }, radiusMeters: 100 },
      bodies: [],
      pois: [
        {
          id: 'jumppoint-stanton-pyro',
          name: 'Stanton-Pyro Jump Point',
          category: 'jumpPoint',
          poiType: 'jumpGate',
          gateTargetSystemId: 'pyro',
          systemId: 'stanton',
          parentBodyId: 'stantonstar',
          position: { x: 3310, y: 0, z: 2797 },
        },
      ],
    },
    ['stanton', 'pyro', 'nyx'],
  );

  const pyro = new ReferenceFrameResolver(
    {
      id: 'pyro',
      name: 'Pyro',
      star: { id: 'pyrostar', name: 'Pyro', kind: 'star', position: { x: 0, y: 0, z: 0 }, radiusMeters: 100 },
      bodies: [],
      pois: [
        {
          id: 'jumppoint-pyro-stanton',
          name: 'Pyro-Stanton Jump Point',
          category: 'jumpPoint',
          poiType: 'jumpGate',
          gateTargetSystemId: 'stanton',
          systemId: 'pyro',
          parentBodyId: 'pyrostar',
          position: { x: -3760, y: 0, z: -3743 },
        },
      ],
    },
    ['stanton', 'pyro', 'nyx'],
  );

  const makePos = (referenceFrame: string, coords = { x: 0, y: 0, z: 0 }) => ({
    callsign: 'Pilot',
    coords,
    referenceFrame,
    aimDirection: null,
    altitude: 0,
    radarAltitude: 0,
    speed: 0,
    isLanded: false,
  });

  // Empty frame must not map onto the star at (0,0,0)
  const empty = stanton.resolve(makePos(''));
  assert.equal(empty?.isMapped, false);

  // Pilot in Stanton at Pyro Gateway maps in Stanton, but is null in Pyro (never in Pyro's sun)
  assert.equal(stanton.resolve(makePos('Stanton > Pyro Gateway'))?.matchedPoiId, 'jumppoint-stanton-pyro');
  assert.equal(pyro.resolve(makePos('Stanton > Pyro Gateway')), null);
  assert.equal(pyro.resolve(makePos('Stanton > Pyro Gateway', { x: 120, y: 40, z: -15 })), null);

  // Pilot in Pyro at Stanton Gateway maps in Pyro, but is null in Stanton (never in Stanton's sun)
  assert.equal(pyro.resolve(makePos('Pyro > Stanton Gateway'))?.matchedPoiId, 'jumppoint-pyro-stanton');
  assert.equal(stanton.resolve(makePos('Pyro > Stanton Gateway')), null);

  // Pilot in Nyx at Stanton Gateway is null in both Stanton and Pyro
  assert.equal(stanton.resolve(makePos('Nyx > Stanton Gateway')), null);
  assert.equal(pyro.resolve(makePos('Nyx > Stanton Gateway')), null);

  // Bare "Pyro Gateway" without system prefix must not substring-match Pyro's star
  assert.equal(pyro.resolve(makePos('Pyro Gateway'))?.isMapped, false);
});

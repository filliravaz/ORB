import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  bodyToPoiLocal,
  extractBelts,
  dedupe,
  toLiftEntry,
  toZoneEntry,
  parseBodyRotation,
  parseJsonObjectStream,
  rotateVec,
  assertNotGameData,
} from './export-overlays.mjs';
import { areaVolumes, compose, pairTransports, parseChildTree, readEntities } from './poi-volumes.mjs';
import { findCryXml } from './socpak.mjs';
import { parseCityChildRefs } from './export-city.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(here, '..', '..', '..');
const STAGING = 'D:/orb-staging';
const POI_DIR = path.join(REPO, 'web', 'public', 'map-assets', 'pois');

const exists = async (p) => fs.access(p).then(() => true, () => false);
const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);

describe('POI transform (body frame <-> POI root frame)', () => {
  it('rotates a vector by 90 degrees about +Y', () => {
    const s = Math.SQRT1_2;
    const v = rotateVec([0, s, 0, s], { x: 1, y: 0, z: 0 });
    close(v.x, 0);
    close(v.y, 0);
    close(v.z, -1);
  });

  it('round-trips local -> body -> local for an arbitrary rotation', () => {
    const origin = { x: -328989.1, y: 572120.3, z: 752434.6 };
    const q = [0.17366207, 0.61993325, 0.43397915, 0.63022727];
    const local = { x: 12.5, y: -3.25, z: 40 };
    const r = rotateVec(q, local);
    const body = { x: origin.x + r.x, y: origin.y + r.y, z: origin.z + r.z };
    const back = bodyToPoiLocal(body, origin, q);
    close(back.x, local.x, 1e-6);
    close(back.y, local.y, 1e-6);
    close(back.z, local.z, 1e-6);
  });

  it('maps the POI origin to (0,0,0)', () => {
    const origin = { x: 5, y: 6, z: 7 };
    const q = [0.1, 0.2, 0.3, 0.9273618495495704];
    const l = bodyToPoiLocal(origin, origin, q);
    close(l.x, 0);
    close(l.y, 0);
    close(l.z, 0);
  });

  it('matches the real Lorville city child in stanton1.bin.xml to its manifest origin', async () => {
    const xmlPath = path.join(STAGING, 'socpak-xml', 'bodies', 'stanton1.bin.xml');
    const manifestPath = path.join(POI_DIR, 'lorville', 'manifest.json');
    if (!(await exists(xmlPath)) || !(await exists(manifestPath))) return; // data not staged
    const refs = parseCityChildRefs(await fs.readFile(xmlPath, 'utf8'));
    const hit = refs.find((r) => r.name.toLowerCase().endsWith('/lorville.socpak'));
    assert.ok(hit, 'lorville child not found');
    const m = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
    close(hit.position.x, m.origin.x, 1e-3);
    close(hit.position.y, m.origin.y, 1e-3);
    close(hit.position.z, m.origin.z, 1e-3);
    m.rotationQuat.forEach((v, i) => close(hit.rotationQuat[i], v, 1e-6));
  });
});

describe('body rotation', () => {
  it('reads planetRotationSpeed as hours and ignores a zero (tidally locked) period', () => {
    assert.deepEqual(parseBodyRotation('<X planetRadius="1" planetRotationSpeed="5.0999999" planetAxis="0,0,1"/>'), {
      dayHours: 5.1,
      axis: [0, 0, 1],
    });
    assert.equal(parseBodyRotation('<X planetRotationSpeed="0" planetAxis="0,0,1"/>'), null);
    assert.equal(parseBodyRotation('<X planetRadius="1"/>'), null);
  });
});

describe('StarMapObject parsing and belts', () => {
  it('parses concatenated objects with braces inside strings', () => {
    const txt = '\uFEFF{"_RecordName_":"StarMapObject.A","x":"}{"}\n{"_RecordName_":"StarMapObject.B"}';
    const recs = parseJsonObjectStream(txt);
    assert.equal(recs.length, 2);
    assert.equal(recs[0].x, '}{');
    assert.equal(recs[1]._RecordName_, 'StarMapObject.B');
  });

  it('builds belts only for non-empty asteroidRings on known bodies', () => {
    const universe = { star: { id: 'stantonstar' }, bodies: [{ id: 'stanton2c', name: 'Aberdeen' }] };
    const records = [
      { _RecordName_: 'StarMapObject.StantonStar', _RecordValue_: { asteroidRings: [{ innerRadius: 19e9, outerRadius: 20.5e9, depth: 29.6e6, densityScale: 1, sizeScale: 50 }] } },
      { _RecordName_: 'StarMapObject.Stanton2c', _RecordValue_: { asteroidRings: [{ innerRadius: 482000, outerRadius: 782000, depth: 2000, densityScale: 0.2 }] } },
      { _RecordName_: 'StarMapObject.Stanton2c_Empty', _RecordValue_: { asteroidRings: [] } },
      { _RecordName_: 'StarMapObject.Pyro5', _RecordValue_: { asteroidRings: [{ innerRadius: 1, outerRadius: 2, depth: 1, densityScale: 1 }] } },
    ];
    const belts = extractBelts(records, universe, 'stanton');
    assert.deepEqual(
      belts.map((b) => [b.id, b.name, b.parentBodyId, b.innerRadiusM, b.heightM, b.density]),
      [
        ['stanton-stantonstar-ring', 'Aaron Halo', null, 19e9, 29.6e6, 1],
        ['stanton-stanton2c-ring', 'Aberdeen ring', 'stanton2c', 482000, 2000, 0.2],
      ],
    );
  });
});

const el = (tag, attrs = {}, children = []) => ({ tag, attrs, children });
const entity = (cls, guid, attrs = {}, children = []) =>
  el('Entity', { EntityClass: cls, EntityCryGUID: guid, Name: guid, Pos: '0,0,0', ...attrs }, children);
const boxArea = (guid, links, attrs) =>
  entity('AreaBox', guid, attrs, [
    el('AreaBoxComponent', {}, [
      el('Segment', { Type: 'Box', BoxMin: '-1,-2,0', BoxMax: '1,2,6' }),
      el('Entities', {}, links.map((g) => el('Entity', { EntityCryGUID: g }))),
    ]),
  ]);

describe('container entities', () => {
  it('composes a child frame (90 degrees about SC +Z)', () => {
    const s = Math.SQRT1_2;
    const f = compose({ p: [10, 0, 0], q: [s, 0, 0, s] }, { p: [1, 0, 0], q: [1, 0, 0, 0] });
    close(f.p[0], 10);
    close(f.p[1], 1);
  });

  it('gives a linked area the kind of the entity that uses it', () => {
    const { zones } = readEntities([
      entity('GreenZone', 'g'),
      entity('TrespassArea', 't'),
      boxArea('a', ['g'], { Pos: '5,0,0' }),
      boxArea('b', ['t']),
      boxArea('c', []),
    ]);
    assert.deepEqual(zones.map((z) => [z.kind, z.source]), [['armistice', 'greenzone'], ['restricted', 'trespass']]);
    const entry = toZoneEntry('p', zones[0]);
    assert.deepEqual([entry.x, entry.y, entry.z], [5, 3, 0]);
    assert.deepEqual(entry.halfExtents, { x: 1, y: 3, z: 2 });
    assert.deepEqual(entry.rotation, [0, 0, 0, 1]);
  });

  it('marks kill patches as kill and ignores Allow areas', () => {
    const sphere = el('AreaSphereComponent', {}, [el('Segment', { Type: 'Sphere', SphereRadius: '35' })]);
    const params = (attrs) => el('PropertiesDataCore', {}, [el('X', attrs)]);
    const { zones } = readEntities([
      entity('RestrictedAreaSphere', 'k', {}, [params({ killPatch: '1' }), sphere]),
      entity('RestrictedAreaEntity', 'ok', {}, [params({ __type: 'RestrictedAreaComponentParams', state: 'Allow' }), sphere]),
    ]);
    assert.deepEqual(zones.map((z) => [z.name, z.kind, z.radius]), [['k', 'kill', 35]]);
  });

  it('flags a non-rectangular polygon as approximate', () => {
    const points = el('Points', {}, ['0,0,0', '10,0,0', '0,10,0'].map((Pos) => el('Point', { Pos })));
    const [v] = areaVolumes(
      entity('AreaShape', 's', {}, [el('AreaComponent', {}, [el('Segment', { Type: 'Shape', Height: '4' }, [points])])]),
    );
    assert.equal(v.approx, true);
    assert.deepEqual(v.half, [5, 5, 2]);
  });

  it('turns an elevator manager into one lift with stops and skips trams', () => {
    const manager = (carriage) =>
      entity('TransitManager', 'm', { Pos: '0,0,100' }, [
        el('carriageInterior', { path: carriage }),
        el('Destination', { destinationPos: '0,0,20' }),
        el('Destination', { destinationPos: '0,0,0' }),
      ]);
    assert.equal(readEntities([manager('x/lorville_tram.socpak')]).lifts.length, 0);
    const lift = toLiftEntry('p', readEntities([manager('x/elev_ht.socpak')]).lifts[0]);
    assert.equal(lift.y, 100);
    assert.deepEqual(lift.stops.map((s) => s.y), [100, 120]);
    assert.equal(dedupe([lift, { ...lift }]).length, 1);
  });

  it('pairs a transport manager with nearby destinations carrying its tags', () => {
    const m = { name: 'elev', p: [0, 0, 0], reach: 0, tags: ['a'] };
    const lifts = pairTransports([m], [
      { p: [1, 0, 0], tags: ['a'] },
      { p: [2, 0, 0], tags: ['b'] },
      { p: [9000, 0, 0], tags: ['a'] },
    ]);
    assert.deepEqual(lifts[0].stops, [[1, 0, 0]]);
  });

  it('parses nested <Child> elements', () => {
    const tree = parseChildTree('<Child name="a" pos="1,2,3"><X/><Child name="b" /></Child><Child name="c"/>');
    assert.deepEqual(tree.map((n) => [n.name, n.p, n.children.map((c) => c.name)]), [
      ['a', [1, 2, 3], ['b']],
      ['c', [0, 0, 0], []],
    ]);
  });

  it('rejects a buffer with no CryXmlB as empty', () => {
    assert.deepEqual(findCryXml(Buffer.from('CrChF')), []);
  });
});

describe('output safety', () => {
  it('refuses any target inside the game install', () => {
    assert.throws(() => assertNotGameData('D:\\RSI\\StarCitizen\\LIVE\\Data\\x.json'));
    assert.throws(() => assertNotGameData('D:/RSI/StarCitizen/LIVE'));
    assert.throws(() => assertNotGameData('D:/RSI/StarCitizen/PTU/x'));
    assert.doesNotThrow(() => assertNotGameData('D:\\orb-staging\\overlays'));
  });
});

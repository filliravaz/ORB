import assert from 'node:assert/strict';
import test from 'node:test';
import { buildCoverageReport, compileSystem, containerClass, parseContainerTree, parseLocalization, slugId } from './compile-universe.mjs';

const QT_TYPE = 'type-qt';
let guid = 0;

/** `<Child>` XML; `z` is up, as in the game files. */
const child = ({ name, pos = '0,0,0', rot, record, children = '' }) =>
  `<Child name="x.socpak" entityName="${name}" guid="${String(++guid).padStart(8, '0')}-aaaa" pos="${pos}"` +
  `${rot ? ` rot="${rot}"` : ''}${record ? ` starMapRecord="${record}"` : ''}>` +
  `<ChildObjectContainers>${children}</ChildObjectContainers></Child>`;
const doc = (...children) => `<ObjectContainer>${children.join('')}</ObjectContainer>`;

const record = (id, recordName, value) => [
  id,
  {
    _RecordId_: id,
    _RecordName_: `StarMapObject.${recordName}`,
    _RecordValue_: { name: `@${recordName}`, navIcon: 'Default', size: 1, type: { _RecordId_: 'type-other' }, quantumTravelData: {}, ...value },
  },
];
const RECORDS = new Map([
  record('r-star', 'AlphaStar', { navIcon: 'Star', size: 9000 }),
  record('r-planet', 'Alpha1', { navIcon: 'Planet', size: 1000 }),
  record('r-moon', 'Alpha1a', { navIcon: 'Moon', size: 100 }),
  record('r-outpost', 'Alpha1_EMShelter_One', { navIcon: 'Outpost', type: { _RecordId_: QT_TYPE } }),
  record('r-gate', 'JumpPoint_Alpha_Beta', { navIcon: 'Station', hideInStarmap: true }),
  record('r-odd', 'Alpha1_StoneRing', { name: '@LOC_UNINITIALIZED' }),
]);
const LOC = parseLocalization('Alpha1=First\nAlpha1_EMShelter_One,P=Shelter One\nJumpPoint_Alpha_Beta=Alpha - Beta\n');

const HALF_TURN = '0,0,0,1'; // 180 degrees around the up axis
const compile = (planetXml, { planetRot, moonXml = doc(), extra = '' } = {}) =>
  compileSystem({
    system: { id: 'alpha', name: 'Alpha' },
    systemXml: doc(
      child({
        name: 'OOC_AlphaStar',
        record: 'r-star',
        children:
          child({
            name: 'OOC_Alpha1',
            record: 'r-planet',
            pos: '100000,0,0',
            rot: planetRot,
            children: child({ name: 'OOC_Alpha1a', record: 'r-moon', pos: '5000,0,0' }),
          }) + extra,
      }),
    ),
    loadBodyXml: async (id) => ({ alpha1: planetXml, alpha1a: moonXml })[id] ?? null,
    records: RECORDS,
    quantumTypes: new Set([QT_TYPE]),
    loc: LOC,
    systemIds: ['alpha', 'beta'],
  });
const report = (...results) => buildCoverageReport(results.map(({ coverage }) => ({ systemId: 'alpha', coverage })));

test('parses nested containers, self-closing ones and entities', () => {
  const tree = parseContainerTree(doc('<Child entityName="a &apos;b&apos;"><X/><Child entityName="c"/></Child><Child entityName="d"/>'));
  assert.deepEqual(tree.map((n) => n.attrs.entityName), ["a 'b'", 'd']);
  assert.equal(tree[0].children[0].attrs.entityName, 'c');
});

test('slugs and report classes are stable', () => {
  assert.equal(slugId('OOC_Alpha_1a'), 'alpha-1a');
  assert.equal(containerClass('Thing_012_{ABCD}.socpak (Shown)'), 'thing_#');
});

test('compiles bodies and POIs with the v2 fields', async () => {
  const { data } = await compile(
    doc(child({ name: 'shelter', record: 'r-outpost', pos: '0,0,1000' }), child({ name: 'p1_col_bnkr_001', pos: '0,1000,0' })),
    { extra: child({ name: 'gate', record: 'r-gate', pos: '0,900000,0' }) },
  );
  assert.equal(data.star.id, 'alphastar');
  assert.deepEqual(data.bodies.map((b) => [b.id, b.name, b.parentId]), [
    ['alpha1', 'First', 'alphastar'],
    ['alpha1a', 'Alpha1a', 'alpha1'],
  ]);
  const [gate, shelter, bunker] = data.pois;
  assert.deepEqual(shelter, {
    id: 'alpha1-emshelter-one',
    name: 'Shelter One',
    category: 'outpost',
    systemId: 'alpha',
    parentBodyId: 'alpha1',
    referenceFrame: 'shelter',
    position: { x: 100000, y: 1000, z: 0 }, // game up (z) is y on the map
    poiType: 'outpost',
    frameType: 'surface',
    quantumTarget: true,
  });
  assert.equal(gate.category, 'jumpPoint');
  assert.equal(gate.gateTargetSystemId, 'beta');
  assert.equal(gate.quantumTarget, false);
  assert.equal(bunker.id, 'alpha1-p1-col-bnkr-001');
  assert.equal(bunker.name, 'Bunker');
  assert.equal(bunker.confidence, 'inferred');
  assert.equal('quantumTarget' in bunker, false);
});

test("a planet's rotation moves its moons, not the places on its own ground", async () => {
  const xml = doc(child({ name: 'shelter', record: 'r-outpost', pos: '1000,0,0' }));
  const moonXml = doc(child({ name: 'p1_col_bnkr_001', pos: '100,0,0' }));
  const { data } = await compile(xml, { planetRot: HALF_TURN, moonXml });
  assert.ok(Math.abs(data.bodies[1].position.x - 95000) < 1e-6);
  assert.equal(data.pois[0].position.x, 101000);
  assert.ok(Math.abs(data.pois[1].position.x - 95100) < 1e-6);
});

test('containers nested in a region compose its rotation', async () => {
  const { data } = await compile(
    doc(child({ name: 'region_01', pos: '1000,0,0', rot: HALF_TURN, children: child({ name: 'p1_col_bnkr_001', pos: '10,0,0' }) })),
  );
  assert.ok(Math.abs(data.pois[0].position.x - 100990) < 1e-6);
});

test('the same record at several places gives stable, distinct ids and numbered names', async () => {
  const at = (pos) => child({ name: 'shelter', record: 'r-outpost', pos });
  guid = 100;
  const { data } = await compile(doc(at('0,0,1000'), at('0,1000,0')));
  assert.equal(data.pois[0].id, 'alpha1-emshelter-one');
  assert.match(data.pois[1].id, /^alpha1-emshelter-one-\d{8}$/);
  assert.deepEqual(data.pois.map((p) => p.name), ['Shelter One 1', 'Shelter One 2']);
});

test('one place listed twice is one POI, and the star map record wins', async () => {
  const plain = child({ name: 'p1_col_xs_otpst_001', pos: '0,0,1000' });
  const known = child({ name: 'shelter', record: 'r-outpost', pos: '0,10,1000' });
  for (const xml of [doc(plain, known), doc(known, plain)]) {
    const result = await compile(xml);
    assert.deepEqual(result.data.pois.map((p) => p.id), ['alpha1-emshelter-one']);
    assert.equal(report(result).totals.deduplicated, 1);
    assert.equal(report(result).mappedByType.outpost, 1);
  }
});

test('the coverage report accounts for every container', async () => {
  const result = await compile(
    doc(
      child({ name: 'shelter', record: 'r-outpost', pos: '0,0,1000', children: child({ name: 'p1_col_bnkr_009' }) }),
      child({ name: 'odd', record: 'r-odd', pos: '0,1000,0' }),
      child({ name: 'light_rig_01', pos: '1,1,1', children: child({ name: 'light_rig_02' }) }),
      child({ name: 'p1_col_bnkr_002', pos: '1,oops,1', children: child({ name: 'inner' }) }),
    ),
    { extra: child({ name: 'gate', record: 'r-gate', pos: '0,900000,0' }) },
  );
  const { totals, unclassified, invalid, unmappedClasses, mappedByType } = report(result);
  assert.deepEqual(totals, {
    totalContainers: 11,
    bodies: 3,
    mapped: 3,
    deduplicated: 0,
    invalidCoordinates: 2,
    insideMappedPlace: 1,
    unmapped: 2,
    hiddenInGame: 1,
  });
  assert.equal(Object.values(mappedByType).reduce((a, b) => a + b), totals.mapped);
  assert.deepEqual(unclassified.map((p) => p.id), ['alpha1-stonering']);
  assert.equal(result.data.pois.find((p) => p.poiType === 'other').name, 'Stone Ring');
  assert.equal(invalid[0].entityName, 'p1_col_bnkr_002');
  assert.deepEqual([unmappedClasses[0].class, unmappedClasses[0].count], ['light_rig_#', 2]);
});

test('a report whose numbers do not add up is refused', async () => {
  const result = await compile(doc());
  result.coverage.totalContainers += 1;
  assert.throws(() => report(result), /does not add up/);
});

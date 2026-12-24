#!/usr/bin/env node
/**
 * Compiles extracted star map records and object containers into `universe/<system>.json`.
 *
 * Frames: positions are Y-up metres in the axes of the system's star. Planets and moons are placed
 * with their parent's rotation applied (microTech is turned by 180 degrees, so its moons are too).
 * Everything else a planet or moon holds is written as `body position + local offset`, NOT turned
 * by the body: that rotation is the start of its spin, which the web applies itself. The rotation
 * of the star is dropped, because it only turns a whole system at once.
 *
 * Every container met lands in exactly one bucket of the coverage report.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { composeFrame, IDENTITY_FRAME } from './container-tree.mjs';
import { parseScPos, parseScRotToThreeQuat } from './export-city.mjs';
import { classifyPoi, deriveFrameType, gateTargetSystem, v1Category } from './poi-taxonomy.mjs';
import { openSocpak } from './socpak.mjs';

const SYSTEMS = [
  { id: 'stanton', name: 'Stanton' },
  { id: 'pyro', name: 'Pyro' },
  { id: 'nyx', name: 'Nyx' },
];

/** Containers of the same kind closer than this are one place listed twice. */
const SAME_PLACE_METERS = 50;
const IDENTITY_Q = IDENTITY_FRAME.rotationQuat;
const BODY_DEFAULTS = {
  planet: { radius: 1000000, color: '#6f9fd8' },
  moon: { radius: 250000, color: '#9aa4b2' },
};

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

const XML_ENTITIES = { amp: '&', apos: "'", quot: '"', lt: '<', gt: '>' };
const decodeXml = (s) => s.replace(/&(amp|apos|quot|lt|gt);/g, (_, name) => XML_ENTITIES[name]);

/** Tree of the `<Child>` containers of an object-container XML: `{ attrs, children }`. */
export function parseContainerTree(xml) {
  const root = { attrs: {}, children: [] };
  const stack = [root];
  for (const m of xml.matchAll(/<Child\b((?:[^>"]|"[^"]*")*?)(\/?)>|<\/Child>/g)) {
    if (m[1] === undefined) {
      if (stack.length > 1) stack.pop();
      continue;
    }
    const attrs = {};
    for (const [, key, value] of m[1].matchAll(/([\w:.-]+)="([^"]*)"/g)) attrs[key] = decodeXml(value);
    const node = { attrs, children: [] };
    stack.at(-1).children.push(node);
    if (!m[2]) stack.push(node);
  }
  return root.children;
}

export function parseLocalization(text) {
  const map = new Map();
  for (const line of text.split(/\r?\n/)) {
    const eq = line.indexOf('=');
    const value = line.slice(eq + 1).trim();
    // Keys may carry a plural flag: `key,P=value`.
    if (eq > 0 && value) map.set(line.slice(0, eq).trim().toLowerCase().replace(/,.*$/, ''), value);
  }
  return map;
}

/** Name shown in game, or null for the placeholders of places the game never names. */
function localizedName(loc, key) {
  if (!key || /^@LOC_|UNINITIALIZED/i.test(key)) return null;
  const name = key.startsWith('@') ? loc.get(key.slice(1).toLowerCase()) : key;
  return name && !/UNINITIALIZED/.test(name) ? name : null;
}

export function slugId(raw) {
  return String(raw)
    .toLowerCase()
    .replace(/^ooc_/, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** `name_{GUID}.socpak (Shown Name)-012` -> `name_GUID8-012`: short, unique and stable. */
function containerSlug(entityName) {
  return slugId(
    entityName
      .replace(/\{([0-9a-f]{8})[^}]*\}(\.socpak)?/i, '$1')
      .replace(/\(.*?\)/, ''),
  );
}

/** Entity name without numbers, GUIDs and shown names, to group containers in the report. */
export function containerClass(entityName) {
  return entityName
    .toLowerCase()
    .replace(/_?\{.*$|\s*\(.*$/, '')
    .replace(/\d+/g, '#')
    .replace(/(-#)+$/, '');
}

function localFrame(attrs) {
  try {
    return {
      position: parseScPos(attrs.pos),
      rotationQuat: attrs.rot ? parseScRotToThreeQuat(attrs.rot) : IDENTITY_Q,
    };
  } catch {
    return null;
  }
}

const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

// ---------------------------------------------------------------------------
// Compile
// ---------------------------------------------------------------------------

/**
 * Compiles one system.
 *
 * @param {object} args
 * @param {{ id: string, name: string }} args.system
 * @param {string} args.systemXml
 * @param {(bodyId: string) => Promise<string|null>} args.loadBodyXml
 * @param {Map<string, object>} args.records  StarMapObject files by lower-case record id
 * @param {Set<string>} args.quantumTypes  ids of the StarMapObjectTypes a quantum drive can target
 * @param {Map<string, string>} args.loc
 * @param {string[]} [args.systemIds]  systems of the pack, to resolve gate targets
 * @param {(bodyId: string) => Promise<boolean>} [args.hasTexture]
 * @returns {Promise<{ data: object, coverage: object, layouts: Map<string, { node: object, rotationQuat: number[] }> }>}
 *   layouts: the container of each POI by id, for the model export (`export-pois.mjs`)
 */
export async function compileSystem({
  system,
  systemXml,
  loadBodyXml,
  records,
  quantumTypes,
  loc,
  systemIds = [],
  hasTexture = async () => false,
}) {
  let star = null;
  const bodies = [];
  const pois = [];
  const usedIds = new Set();
  const poiSources = []; // parallel to `pois`: { recordId, label, layout }
  const coverage = {
    totalContainers: 0,
    bodies: 0,
    mapped: 0,
    deduplicated: 0,
    invalidCoordinates: 0,
    insideMappedPlace: 0,
    unmapped: 0,
    hiddenInGame: 0,
    byType: {},
    unclassified: [],
    invalid: [],
    bodiesWithoutXml: [],
    unmappedClasses: new Map(),
  };

  const countAll = (nodes) => nodes.reduce((n, node) => n + 1 + countAll(node.children), 0);

  const recordOf = (attrs) => {
    const file = records.get((attrs.starMapRecord ?? '').toLowerCase());
    if (!file) return null;
    return {
      id: file._RecordId_.toLowerCase(),
      name: file._RecordName_.replace(/^StarMapObject\./, ''),
      value: file._RecordValue_,
    };
  };

  /** Adds the container as a POI. False when nothing says it is a place. */
  const addPoi = (node, record, { position, rotationQuat }, parent) => {
    const { attrs } = node;
    const entityName = attrs.entityName ?? '';
    const icon = record?.value.navIcon;
    const match = classifyPoi({ recordName: record?.name, entityName, navIcon: icon });
    if (!match && !record) return false;
    const poiType = match?.poiType ?? 'other';

    const twin = pois.findIndex((other, i) =>
      other.parentBodyId === (parent?.id ?? null) &&
      other.poiType === poiType &&
      (!record || !poiSources[i].recordId || poiSources[i].recordId === record.id) &&
      distance(other.position, position) <= SAME_PLACE_METERS);
    if (twin >= 0) {
      coverage.deduplicated += 1;
      if (!record || poiSources[twin].recordId) return true;
      // The one the star map knows wins, whatever the order: its id and name are the stable ones.
      const [dropped] = pois.splice(twin, 1);
      poiSources.splice(twin, 1);
      usedIds.delete(dropped.id);
      coverage.mapped -= 1;
      coverage.byType[poiType] -= 1;
    }

    // Names of plain containers repeat from one body to the next, so their ids carry the body.
    const slug = record ? slugId(record.name) : containerSlug(entityName);
    const owner = parent?.id ?? system.id;
    const base = record || `-${slug}-`.includes(`-${owner}-`) ? slug : `${owner}-${slug}`;
    // Further placements get the container's own guid, not a counter, so ids survive reordering.
    const id = usedIds.has(base) ? `${base}-${slugId(attrs.guid ?? '').slice(0, 8)}` : base;
    if (usedIds.has(id)) {
      coverage.deduplicated += 1;
      return true;
    }
    usedIds.add(id);

    const givenName = record ? localizedName(loc, record.value.name) : entityName.match(/\((.+?)\)/)?.[1];
    const gateTarget = poiType === 'jumpGate' && gateTargetSystem({
      recordName: record?.name,
      displayName: givenName,
      systemId: system.id,
      systemIds,
    });
    pois.push({
      id,
      name: givenName ?? '',
      category: v1Category(poiType, icon),
      systemId: system.id,
      parentBodyId: parent?.id ?? null,
      referenceFrame: entityName || record?.name || id,
      position,
      poiType,
      frameType: deriveFrameType(position, parent),
      ...(record
        ? { quantumTarget: Boolean(record.value.quantumTravelData && quantumTypes.has(record.value.type?._RecordId_)) }
        : {}),
      ...(gateTarget ? { gateTargetSystemId: gateTarget } : {}),
      // No field means the game's star map knows the place; without a record we rely on its name.
      ...(match?.procedural ? { confidence: 'procedural' } : record ? {} : { confidence: 'inferred' }),
    });
    poiSources.push({ recordId: record?.id, label: match?.label ?? humanize(record.name), layout: { node, rotationQuat } });
    coverage.mapped += 1;
    coverage.byType[poiType] = (coverage.byType[poiType] ?? 0) + 1;
    if (record?.value.hideInStarmap) coverage.hiddenInGame += 1;
    if (!match) coverage.unclassified.push({ id, recordName: record.name, entityName });
    return true;
  };

  /** Adds a star, planet or moon and returns the two frames its children use. */
  const addBody = async (kind, node, record, frames, parent) => {
    const local = localFrame(node.attrs);
    const id = slugId(record.name);
    const world = composeFrame(frames.bodies, local);
    const { size } = record.value;
    const name = localizedName(loc, record.value.name) ?? record.name;
    let body;
    if (kind === 'star') {
      body = { id, name, kind, position: world.position, radiusMeters: size > 0 ? size : 100000000, color: '#ffcf87' };
      star = body;
      world.rotationQuat = IDENTITY_Q;
    } else {
      const orbit = Math.hypot(local.position.x, local.position.y, local.position.z);
      body = {
        id,
        name,
        kind,
        parentId: parent?.id ?? null,
        referenceFrame: node.attrs.entityName || record.name,
        position: world.position,
        radiusMeters: size > 0 ? size : BODY_DEFAULTS[kind].radius,
        ...(orbit > 0 ? { orbitRadiusMeters: orbit } : {}),
        ...((await hasTexture(id)) ? { texturePath: `planets/${id}.png` } : {}),
        color: BODY_DEFAULTS[kind].color,
      };
      bodies.push(body);
    }
    usedIds.add(id);
    coverage.bodies += 1;
    return { body, frames: { bodies: world, places: { position: world.position, rotationQuat: IDENTITY_Q } } };
  };

  const visit = async (node, frames, parent, file) => {
    const { attrs, children } = node;
    coverage.totalContainers += 1;
    const local = localFrame(attrs);
    if (!local) {
      // Its children have no known position either.
      const lost = countAll(children);
      coverage.totalContainers += lost;
      coverage.invalidCoordinates += 1 + lost;
      coverage.invalid.push({ entityName: attrs.entityName ?? '', file, pos: attrs.pos ?? null, children: lost });
      return;
    }

    const record = recordOf(attrs);
    const kind = record?.value.navIcon?.toLowerCase();
    if ((kind === 'star' && !star) || kind === 'planet' || kind === 'moon') {
      if (usedIds.has(slugId(record.name))) {
        coverage.deduplicated += 1;
        return visitAll(children, frames, parent, file);
      }
      const added = await addBody(kind, node, record, frames, parent);
      return visitAll(children, added.frames, added.body, file);
    }

    const world = composeFrame(frames.places, local);
    if (addPoi(node, record, world, parent)) {
      const inside = countAll(children);
      coverage.totalContainers += inside;
      coverage.insideMappedPlace += inside;
      return;
    }

    coverage.unmapped += 1;
    const cls = containerClass(attrs.entityName ?? '');
    const seen = coverage.unmappedClasses.get(cls);
    if (seen) seen.count += 1;
    else coverage.unmappedClasses.set(cls, { count: 1, example: attrs.entityName ?? '', file });
    await visitAll(children, { bodies: world, places: world }, parent, file);
  };

  const visitAll = async (nodes, frames, parent, file) => {
    for (const node of nodes) await visit(node, frames, parent, file);
  };

  await visitAll(parseContainerTree(systemXml), { bodies: IDENTITY_FRAME, places: IDENTITY_FRAME }, null, `${system.id}system`);
  // What stands on or near each planet and moon is listed in the body's own container.
  for (const body of [...bodies]) {
    const xml = await loadBodyXml(body.id);
    if (xml === null) {
      coverage.bodiesWithoutXml.push(body.id);
      continue;
    }
    const frame = { position: body.position, rotationQuat: IDENTITY_Q };
    await visitAll(parseContainerTree(xml), { bodies: frame, places: frame }, body, body.id);
  }

  nameUnnamed(pois, poiSources);
  return {
    data: { id: system.id, name: system.name, scaleUnitMeters: 1000, ...(star ? { star } : {}), bodies, pois },
    coverage,
    layouts: new Map(pois.map((poi, i) => [poi.id, poiSources[i].layout])),
  };
}

/** `Moon2c_StoneRing` -> `Stone Ring` */
const humanize = (recordName) =>
  recordName.replace(/^[A-Za-z]+\d+[a-z]?_/, '').replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2');

/** Nameless places get their label. Names that repeat on a body are numbered: the game calls dozens "Cave". */
function nameUnnamed(pois, sources) {
  const groups = new Map();
  pois.forEach((poi, i) => {
    poi.name ||= sources[i].label;
    const key = `${poi.parentBodyId}|${poi.name}`;
    groups.set(key, [...(groups.get(key) ?? []), poi]);
  });
  for (const group of groups.values()) {
    if (group.length > 1) group.forEach((poi, n) => { poi.name = `${poi.name} ${n + 1}`; });
  }
}

/** Merges the per-system numbers into the report file. */
export function buildCoverageReport(coverages) {
  const keys = ['totalContainers', 'bodies', 'mapped', 'deduplicated', 'invalidCoordinates', 'insideMappedPlace', 'unmapped'];
  const totals = Object.fromEntries([...keys, 'hiddenInGame'].map((k) => [k, 0]));
  const byType = {};
  const classes = new Map();
  for (const { coverage } of coverages) {
    for (const key of Object.keys(totals)) totals[key] += coverage[key];
    for (const [type, n] of Object.entries(coverage.byType)) byType[type] = (byType[type] ?? 0) + n;
    for (const [cls, entry] of coverage.unmappedClasses) {
      const seen = classes.get(cls);
      if (seen) seen.count += entry.count;
      else classes.set(cls, { ...entry });
    }
  }
  const accounted = keys.slice(1).reduce((n, key) => n + totals[key], 0);
  if (accounted !== totals.totalContainers) {
    throw new Error(`Coverage does not add up: ${accounted} of ${totals.totalContainers} containers accounted for`);
  }
  const list = (key) =>
    coverages.flatMap(({ systemId, coverage }) =>
      coverage[key].map((entry) => (typeof entry === 'string' ? entry : { systemId, ...entry })));
  return {
    totals,
    mappedByType: Object.fromEntries(Object.entries(byType).sort((a, b) => b[1] - a[1])),
    mappedBySystem: Object.fromEntries(coverages.map(({ systemId, coverage }) => [systemId, coverage.mapped])),
    unclassified: list('unclassified'),
    invalid: list('invalid'),
    bodiesWithoutXml: list('bodiesWithoutXml'),
    unmappedClassCount: classes.size,
    unmappedClasses: [...classes]
      .map(([name, entry]) => ({ class: name, ...entry }))
      .sort((a, b) => b.count - a.count || a.class.localeCompare(b.class))
      .slice(0, 50),
  };
}

// ---------------------------------------------------------------------------
// Staging folder
// ---------------------------------------------------------------------------

/** Folders of a staging directory that hold files extracted from Data.p4k, newest layout first. */
const P4K_DIRS = ['universe/raw-p4k', 'socpak-raw', 'loc'];
const DCB_DIRS = ['universe/raw-dcb', 'dcb-extract-test'];

async function readFirst(files, read = (f) => fs.readFile(f, 'utf8')) {
  for (const file of files) {
    try {
      return await read(file);
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
  }
  return null;
}

/** Container list of a system or body: from its .socpak, or already unpacked under `socpak-xml/`. */
async function readContainerXml(staging, systemId, name) {
  // The .socpak first: a new extraction replaces it, while an unpacked copy can be from an older patch.
  const packed = await readFirst(
    P4K_DIRS.map((dir) => path.join(staging, dir, 'Data/ObjectContainers/PU/system', systemId, `${name}.socpak`)),
    async (file) => {
      const entry = openSocpak(file).find((e) => e.name.toLowerCase() === `${name}.xml`);
      if (!entry) throw new Error(`${name}.xml not found in ${file}`);
      return entry.data().toString('utf8');
    },
  );
  if (packed !== null) return packed;
  return readFirst([
    path.join(staging, 'socpak-xml', `${name}.xml`),
    path.join(staging, 'socpak-xml', 'bodies-decoded', `${name}.xml`),
  ]);
}

async function loadRecords(staging) {
  const records = new Map();
  const quantumTypes = new Set();
  for (const dir of DCB_DIRS) {
    const root = path.join(staging, dir, 'libs/foundry/records/starmap');
    let files;
    try {
      files = await fs.readdir(root, { recursive: true });
    } catch (err) {
      if (err.code === 'ENOENT') continue;
      throw err;
    }
    for (const file of files.filter((f) => f.toLowerCase().endsWith('.json')).sort()) {
      const data = JSON.parse(await fs.readFile(path.join(root, file), 'utf8'));
      const value = data._RecordValue_;
      if (value?._Type_ === 'StarMapObject') records.set(data._RecordId_.toLowerCase(), data);
      for (const type of value?._Type_ === 'StarMapObjectTypes' ? value.types : []) {
        if (type.validQuantumTravelDestination) quantumTypes.add(type._RecordId_);
      }
    }
    return { records, quantumTypes };
  }
  throw new Error(`No star map records found under ${staging} (looked in ${DCB_DIRS.join(', ')})`);
}

/** Compiles every system found in a staging folder: `[{ system, data, coverage, layouts }]`. */
export async function compileStaging(staging) {
  const { records, quantumTypes } = await loadRecords(staging);
  const locText = await readFirst(
    P4K_DIRS.map((dir) => path.join(staging, dir, 'Data/Localization/english/global.ini')),
  );
  if (locText === null) throw new Error(`No Localization/english/global.ini found under ${staging}`);
  const loc = parseLocalization(locText);

  const inputs = [];
  for (const system of SYSTEMS) {
    const systemXml = await readContainerXml(staging, system.id, `${system.id}system`);
    if (systemXml === null) console.warn(`[warn] No ${system.id}system container found, skipping ${system.name}`);
    else inputs.push({ system, systemXml });
  }
  if (inputs.length === 0) throw new Error(`No system containers found under ${staging}`);

  const compiled = [];
  for (const { system, systemXml } of inputs) {
    compiled.push({
      system,
      ...(await compileSystem({
        system,
        systemXml,
        loadBodyXml: (bodyId) => readContainerXml(staging, system.id, bodyId),
        records,
        quantumTypes,
        loc,
        systemIds: inputs.map((i) => i.system.id),
        hasTexture: (id) => fs.access(path.join(staging, 'planets', `${id}.png`)).then(() => true, () => false),
      })),
    });
  }
  return compiled;
}

export async function compileUniverse({ staging, output, reportCoverage }) {
  const compiled = await compileStaging(staging);
  const outDir = path.join(output, 'universe');
  await fs.mkdir(outDir, { recursive: true });
  const coverages = [];
  for (const { system, data, coverage } of compiled) {
    await fs.writeFile(path.join(outDir, `${system.id}.json`), JSON.stringify(data), 'utf8');
    coverages.push({ systemId: system.id, coverage });
    console.log(`[ok] universe/${system.id}.json: ${data.bodies.length} bodies, ${data.pois.length} POIs`);
  }

  const report = buildCoverageReport(coverages);
  if (reportCoverage) {
    await fs.mkdir(path.dirname(path.resolve(reportCoverage)), { recursive: true });
    await fs.writeFile(reportCoverage, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  }
  return report;
}

function printReport(report) {
  const { totals } = report;
  console.log(
    `     containers: ${totals.totalContainers} = ${totals.bodies} bodies + ${totals.mapped} POIs + ` +
      `${totals.insideMappedPlace} parts of a POI + ${totals.deduplicated} duplicates + ` +
      `${totals.invalidCoordinates} without coordinates + ${totals.unmapped} unmapped`,
  );
  console.log(`     by type: ${Object.entries(report.mappedByType).map(([t, n]) => `${t} ${n}`).join(', ')}`);
  console.log(`     hidden on the game's star map: ${totals.hiddenInGame} | unclassified: ${report.unclassified.length}`);
  console.log(`     top unmapped: ${report.unmappedClasses.slice(0, 5).map((c) => `${c.class} x${c.count}`).join(', ')}`);
  if (report.bodiesWithoutXml.length > 0) {
    console.warn(`[warn] No container list for ${report.bodiesWithoutXml.join(', ')}: their surface POIs are missing`);
  }
}

function parseArgs(argv) {
  const flags = { '--staging': 'staging', '--output': 'output', '--report-coverage': 'reportCoverage' };
  const opts = {};
  for (let i = 0; i < argv.length; i += 2) {
    const key = flags[argv[i]];
    if (!key) throw new Error(`Unknown option: ${argv[i]}`);
    if (argv[i + 1] === undefined || argv[i + 1].startsWith('--')) throw new Error(`Missing value for ${argv[i]}`);
    opts[key] = argv[i + 1];
  }
  if (!opts.staging || !opts.output) {
    throw new Error('Usage: compile-universe.mjs --staging <dir> --output <dir> [--report-coverage <file>]');
  }
  return opts;
}

const isEntry = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntry) {
  try {
    printReport(await compileUniverse(parseArgs(process.argv.slice(2))));
  } catch (err) {
    console.error(`[error] ${err.message}`);
    process.exit(1);
  }
}

#!/usr/bin/env node
/**
 * export-overlays.mjs
 *
 * Builds per-system overlay JSON (stanton, pyro, nyx) from already-extracted
 * Star Citizen data in a staging directory. Reads only; never writes to the
 * game install (D:\RSI\StarCitizen\LIVE is refused as an output target).
 *
 * Output: <out>/<system>.json with
 *   rotation          { <bodyId>: { dayHours } }            from planetRotationSpeed (hours)
 *   bodyRadiusMeters  { <bodyId>: meters }                  from universe/<system>.json
 *   belts             [ { id, name, parentBodyId, innerRadiusM, outerRadiusM, heightM, density } ]
 *                     from DCB StarMapObject.asteroidRings (raw-dcb-query/StarMapObject.json)
 *   lifts             [ { poiId, x, y, z, stops: [{x,y,z}], name, cargo } ]  POI-local, Y-up, metres
 *   zones             [ { poiId, kind, shape, x, y, z, radius | halfExtents, rotation?, name, source, approx? } ]
 *                     kind armistice | kill | restricted (source says trespass / despawn / ...)
 *
 * Frames: lifts and zones come from the POI's object container tree (poi-volumes.mjs),
 * whose root frame is the one module positions in pois/<id>/manifest.json use.
 * Volumes placed in the parent body container are taken into the POI root frame with
 * the inverse of the manifest origin/rotationQuat.
 *
 * Containers are extracted from Data.p4k into <staging>/overlays-2026-12-23/p4k.
 *
 * Usage:
 *   node src/export-overlays.mjs [--staging <dir>] [--p4k <Data.p4k>] [--starbreaker <exe>]
 *                                [--out <dir>] [--copy-out <dir>] [--dry-run]
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { promisify } from 'node:util';
import { collectTree, compose, readContainer } from './poi-volumes.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');

export const SYSTEMS = ['stanton', 'pyro', 'nyx'];
export const LIVE_ROOT = 'D:/RSI/StarCitizen/LIVE';
const DEFAULT_STAGING = 'D:/orb-staging';
const DEFAULT_P4K = `${LIVE_ROOT}/Data.p4k`;
const DEFAULT_STARBREAKER = 'D:/Star Citizen Related Stuff/StarBreaker CLI/starbreaker.exe';
// POIs whose manifest does not record its source container.
const SOCPAK_FALLBACK = { 'covalex-shipping-hub': 'Data/objectcontainers/pu/station/shippinghub/covalexshippinghub.socpak' };
const DEFAULT_UNIVERSE = path.join(REPO_ROOT, 'web', 'public', 'map-assets', 'universe');
const DEFAULT_POIS = path.join(REPO_ROOT, 'web', 'public', 'map-assets', 'pois');
const DEFAULT_OUT = path.join(REPO_ROOT, 'web', 'public', 'map-assets', 'overlays');
const DEFAULT_COPY_OUT = path.join(REPO_ROOT, 'map-assets', 'overlays');

// Named belts. The DCB record for the Stanton star halo is "StarMapObject.StantonStar".
const BELT_NAME_OVERRIDES = { stantonstar: 'Aaron Halo' };

const round = (n, d = 6) => {
  const f = 10 ** d;
  const r = Math.round(n * f) / f;
  return Object.is(r, -0) ? 0 : r;
};

export function normalizeFsPath(p) {
  return path.resolve(p).replace(/\\/g, '/').toLowerCase();
}

/** Throws if the target path is inside the read-only game install. */
export function assertNotGameData(targetPath) {
  const target = normalizeFsPath(targetPath);
  const live = normalizeFsPath(LIVE_ROOT);
  if (target === live || target.startsWith(`${live}/`)) {
    throw new Error(`refusing to write under read-only game data: ${targetPath}`);
  }
}

// ---------- quaternion helpers (Y-up, [qx, qy, qz, qw]) ----------

export function quatConj([qx, qy, qz, qw]) {
  return [-qx, -qy, -qz, qw];
}

/** Rotates vector v = {x,y,z} by unit quaternion q = [qx,qy,qz,qw]. */
export function rotateVec(q, v) {
  // Manifest quaternions are rounded to ~8 digits; normalise so the inverse is exact.
  const len = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  const [qx, qy, qz, qw] = q.map((c) => c / len);
  const vx = v.x;
  const vy = v.y;
  const vz = v.z;
  const tx = 2 * (qy * vz - qz * vy);
  const ty = 2 * (qz * vx - qx * vz);
  const tz = 2 * (qx * vy - qy * vx);
  return {
    x: vx + qw * tx + (qy * tz - qz * ty),
    y: vy + qw * ty + (qz * tx - qx * tz),
    z: vz + qw * tz + (qx * ty - qy * tx),
  };
}

/** Body-frame point -> POI root frame (inverse of origin + R * local). */
export function bodyToPoiLocal(bodyPoint, origin, rotationQuat) {
  const d = { x: bodyPoint.x - origin.x, y: bodyPoint.y - origin.y, z: bodyPoint.z - origin.z };
  return rotateVec(quatConj(rotationQuat), d);
}

/** POI root frame point -> body frame (origin + R * local). */
export function poiLocalToBody(local, origin, rotationQuat) {
  const r = rotateVec(rotationQuat, local);
  return { x: origin.x + r.x, y: origin.y + r.y, z: origin.z + r.z };
}

// ---------- parsers ----------

/** Reads planetRotationSpeed (hours per rotation) and planetAxis from a body .bin.xml. */
export function parseBodyRotation(xmlText) {
  const speed = xmlText.match(/planetRotationSpeed="([^"]+)"/);
  if (!speed) return null;
  const dayHours = Number(speed[1]);
  if (!Number.isFinite(dayHours) || dayHours <= 0) return null;
  const axisMatch = xmlText.match(/planetAxis="([^"]+)"/);
  const axis = axisMatch ? axisMatch[1].split(',').map(Number) : null;
  return { dayHours: round(dayHours), axis };
}

/** Parses either a JSON array or a concatenation of top-level JSON objects (BOM tolerated). */
export function parseJsonObjectStream(text) {
  const src = text.replace(/^\uFEFF/, '');
  const trimmed = src.trimStart();
  if (trimmed.startsWith('[')) return JSON.parse(trimmed);
  const out = [];
  let depth = 0;
  let inStr = false;
  let esc = false;
  let start = -1;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === '{') {
      if (depth === 0) start = i;
      depth++;
    } else if (c === '}') {
      depth--;
      if (depth === 0 && start >= 0) {
        out.push(JSON.parse(src.slice(start, i + 1)));
        start = -1;
      }
    }
  }
  return out;
}

/**
 * Builds belts for one system from StarMapObject records.
 * Only records whose asteroidRings array is non-empty are used.
 */
export function extractBelts(records, universe, system) {
  const bodyIds = new Set((universe.bodies || []).map((b) => b.id));
  const starId = universe.star?.id;
  const belts = [];
  for (const rec of records) {
    const rings = rec?._RecordValue_?.asteroidRings;
    if (!Array.isArray(rings) || rings.length === 0) continue;
    const suffix = String(rec._RecordName_ || '').replace(/^StarMapObject\./, '');
    const key = suffix.toLowerCase();
    let parentBodyId;
    if (starId && key === starId.toLowerCase()) parentBodyId = null;
    else if (bodyIds.has(key)) parentBodyId = key;
    else continue; // not part of this system
    rings.forEach((ring, i) => {
      const label =
        BELT_NAME_OVERRIDES[key] ||
        `${(universe.bodies || []).find((b) => b.id === key)?.name || suffix} ring`;
      belts.push({
        id: `${system}-${key}-ring${rings.length > 1 ? `-${i + 1}` : ''}`,
        name: label,
        parentBodyId,
        innerRadiusM: round(ring.innerRadius, 1),
        outerRadiusM: round(ring.outerRadius, 1),
        heightM: round(ring.depth, 1),
        density: round(ring.densityScale, 4),
      });
    });
  }
  return belts;
}

// ---------- game containers ----------

const run = promisify(execFile);
const escapeRegex = (v) => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Resolves socpak names against Data.p4k and extracts them on demand (read-only on the game). */
export async function openGameContainers({ p4k, starbreaker, extractDir }) {
  assertNotGameData(extractDir);
  const { stdout } = await run(starbreaker, ['p4k', 'list', '--p4k', p4k, '--regex', '(?i)\\.socpak$'], {
    maxBuffer: 64 * 1024 * 1024,
  });
  const index = new Map();
  for (const line of stdout.split(/\r?\n/)) {
    const entry = line.split('\t')[0].trim().replace(/\\/g, '/');
    if (entry) index.set(entry.toLowerCase(), entry);
  }
  const entryOf = (name) => {
    const n = name.toLowerCase().replace(/\\/g, '/');
    return index.get(n.startsWith('data/') ? n : `data/${n}`) ?? null;
  };
  const resolve = (name) => {
    const entry = entryOf(name);
    const file = entry && path.join(extractDir, entry);
    return file && existsSync(file) ? file : null;
  };
  const fetch = async (names) => {
    const wanted = names.map(entryOf).filter((e) => e && !existsSync(path.join(extractDir, e)));
    for (let i = 0; i < wanted.length; i += 40) {
      const alternatives = wanted.slice(i, i + 40).map((e) => e.split('/').map(escapeRegex).join('[\\\\/]'));
      await run(starbreaker, ['p4k', 'extract', '--p4k', p4k, '-o', extractDir, '--regex', `(?i)^(${alternatives.join('|')})$`]);
    }
  };
  return { resolve, fetch };
}

// ---------- manifest frame ----------

/** SC Z-up (x,y,z) -> manifest Y-up {x, y: z, z: -y}. */
export const toYUp = ([x, y, z]) => ({ x, y: z, z: -y });

const roundVec = (v) => ({ x: round(v.x, 3), y: round(v.y, 3), z: round(v.z, 3) });
const within = (v, radius) => !radius || Math.hypot(v.x, v.y, v.z) <= radius;

export function toZoneEntry(poiId, zone, place = (v) => v, rotation = [0, 0, 0, 1]) {
  const [qw, qx, qy, qz] = zone.frame.q;
  const center = roundVec(place(toYUp(zone.frame.p)));
  const base = { poiId, kind: zone.kind, shape: zone.shape, ...center };
  const meta = { name: zone.name, source: zone.source };
  if (zone.shape === 'sphere') return { ...base, radius: round(zone.radius, 3), ...meta };
  // rotation = (manifest frame correction) * (area rotation in Y-up), [x,y,z,w]
  const [ax, ay, az, aw] = rotation;
  const q = compose({ p: [0, 0, 0], q: [aw, ax, ay, az] }, { p: [0, 0, 0], q: [qw, qx, qz, -qy] }).q;
  const [hx, hy, hz] = zone.half;
  return {
    ...base,
    halfExtents: { x: round(hx, 3), y: round(hz, 3), z: round(hy, 3) },
    rotation: [q[1], q[2], q[3], q[0]].map((c) => round(c, 6)),
    ...meta,
    ...(zone.approx ? { approx: true } : {}),
  };
}

export function toLiftEntry(poiId, lift, place = (v) => v) {
  const stops = lift.stops.map((p) => roundVec(place(toYUp(p)))).sort((a, b) => a.y - b.y);
  return { poiId, ...stops[0], stops, name: lift.name, cargo: lift.cargo };
}

/** Drops repeats of the same volume / shaft (containers are often placed twice, e.g. base + _int). */
export function dedupe(items) {
  const seen = new Set();
  return items.filter((i) => {
    const key = JSON.stringify([i.kind, i.shape, i.x, i.y, i.z, i.radius, i.halfExtents, i.stops], (_, v) =>
      typeof v === 'number' ? Math.round(v * 10) / 10 : v,
    );
    return !seen.has(key) && seen.add(key);
  });
}

/** Fraction of points inside the axis-aligned box of module pivots, padded by `pad` metres. */
export function fractionInBounds(points, modulePositions, pad) {
  if (!points.length || !modulePositions.length) return null;
  const inside = points.filter((p) =>
    ['x', 'y', 'z'].every((axis, i) => {
      const values = modulePositions.map((m) => m[i]);
      return p[axis] >= Math.min(...values) - pad && p[axis] <= Math.max(...values) + pad;
    }),
  );
  return round(inside.length / points.length, 3);
}

// ---------- loaders ----------

async function exists(p) {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

async function loadPois(poisDir) {
  const entries = await fs.readdir(poisDir, { withFileTypes: true });
  const pois = [];
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    const mp = path.join(poisDir, ent.name, 'manifest.json');
    if (!(await exists(mp))) continue;
    const m = JSON.parse(await fs.readFile(mp, 'utf8'));
    pois.push({
      id: m.id,
      systemId: m.systemId,
      parentBodyId: m.parentBodyId ?? null,
      origin: m.origin,
      rotationQuat: m.rotationQuat,
      boundingRadiusMeters: m.boundingRadiusMeters ?? null,
      socpakPath: m.socpakPath ?? null,
      modulePositions: (m.modules || []).map((mod) => mod.position),
    });
  }
  return pois.sort((a, b) => a.id.localeCompare(b.id));
}

// ---------- main export ----------

export async function buildOverlays({ staging, universeDir, poisDir, containers }) {
  const socpakXml = path.join(staging, 'socpak-xml');
  const bodiesDir = path.join(socpakXml, 'bodies');
  const report = { gaps: [], counts: {}, pois: {} };

  const pois = await loadPois(poisDir);
  const recordsPath = path.join(staging, 'raw-dcb-query', 'StarMapObject.json');
  const records = (await exists(recordsPath))
    ? parseJsonObjectStream(await fs.readFile(recordsPath, 'utf8'))
    : [];
  if (records.length === 0) report.gaps.push(`no StarMapObject records at ${recordsPath}`);

  const outputs = {};
  for (const system of SYSTEMS) {
    const uPath = path.join(universeDir, `${system}.json`);
    const universe = JSON.parse(await fs.readFile(uPath, 'utf8'));

    const rotation = {};
    const bodyRadiusMeters = {};
    const bodyIds = [];
    if (universe.star) {
      bodyRadiusMeters[universe.star.id] = universe.star.radiusMeters;
    }
    for (const b of universe.bodies || []) {
      bodyIds.push(b.id);
      if (typeof b.radiusMeters === 'number') bodyRadiusMeters[b.id] = b.radiusMeters;
      const xmlPath = path.join(bodiesDir, `${b.id}.bin.xml`);
      if (!(await exists(xmlPath))) {
        report.gaps.push(`${system}: no body XML for ${b.id} (rotation omitted)`);
        continue;
      }
      const rot = parseBodyRotation(await fs.readFile(xmlPath, 'utf8'));
      if (!rot) {
        report.gaps.push(`${system}: planetRotationSpeed missing for ${b.id}`);
        continue;
      }
      if (rot.axis && (rot.axis[0] !== 0 || rot.axis[1] !== 0 || rot.axis[2] !== 1)) {
        report.gaps.push(`${system}: ${b.id} planetAxis ${rot.axis.join(',')} is not 0,0,1`);
      }
      rotation[b.id] = { dayHours: rot.dayHours };
    }

    const belts = extractBelts(records, universe, system);
    const lifts = [];
    const zones = [];
    for (const poi of pois.filter((p) => p.systemId === system)) {
      const socpak = poi.socpakPath ?? SOCPAK_FALLBACK[poi.id];
      if (!socpak) {
        report.gaps.push(`${poi.id}: no source container known`);
        continue;
      }
      const tree = await collectTree(socpak, containers);
      const poiLifts = tree.lifts.map((l) => toLiftEntry(poi.id, l));
      const poiZones = tree.zones.map((z) => toZoneEntry(poi.id, z));

      // Volumes and lifts authored in the parent body container, near this POI.
      if (poi.parentBodyId) {
        const body = `Data/objectcontainers/pu/system/${system}/${poi.parentBodyId}.socpak`;
        await containers.fetch([body]);
        const file = containers.resolve(body);
        if (!file) report.gaps.push(`${poi.id}: parent body container ${body} not found`);
        else {
          const data = (containers.read ?? readContainer)(file);
          const place = (v) => bodyToPoiLocal(v, poi.origin, poi.rotationQuat);
          poiZones.push(
            ...data.zones
              .map((z) => toZoneEntry(poi.id, z, place, quatConj(poi.rotationQuat)))
              .filter((z) => within(z, poi.boundingRadiusMeters)),
          );
          poiLifts.push(...data.lifts.map((l) => toLiftEntry(poi.id, l, place)).filter((l) => within(l, poi.boundingRadiusMeters)));
        }
      }

      const l = dedupe(poiLifts);
      const z = dedupe(poiZones);
      lifts.push(...l);
      zones.push(...z);
      const pad = 500;
      report.pois[poi.id] = {
        lifts: l.length,
        cargoLifts: l.filter((i) => i.cargo).length,
        stops: l.reduce((n, i) => n + i.stops.length, 0),
        zones: z.reduce((acc, i) => ((acc[`${i.kind}/${i.source}`] = (acc[`${i.kind}/${i.source}`] || 0) + 1), acc), {}),
        approxBoxes: z.filter((i) => i.approx).length,
        stopsInModuleBounds: fractionInBounds(l.flatMap((i) => i.stops), poi.modulePositions, pad),
        zoneCentresInModuleBounds: fractionInBounds(z.filter((i) => i.kind !== 'armistice'), poi.modulePositions, pad),
        containers: tree.containers,
        missingContainers: tree.missing,
        failedContainers: tree.failed,
      };
      if (!l.length) report.gaps.push(`${poi.id}: no lifts found`);
      if (!z.some((i) => i.kind === 'armistice')) report.gaps.push(`${poi.id}: no armistice volume found`);
    }

    outputs[system] = { rotation, bodyRadiusMeters, belts, lifts, zones };
    report.counts[system] = {
      bodiesWithRotation: Object.keys(rotation).length,
      bodiesTotal: bodyIds.length,
      belts: belts.length,
      lifts: lifts.length,
      zones: zones.length,
      zonesByKind: zones.reduce((acc, z) => ((acc[z.kind] = (acc[z.kind] || 0) + 1), acc), {}),
    };
  }

  report.gaps.push('pyro/nyx: no POI manifests; lifts/zones left empty');
  return { outputs, report, pois };
}

export async function writeOverlays(outputs, dirs) {
  for (const dir of dirs) {
    assertNotGameData(dir);
    await fs.mkdir(dir, { recursive: true });
    for (const system of SYSTEMS) {
      await fs.writeFile(path.join(dir, `${system}.json`), `${JSON.stringify(outputs[system], null, 2)}\n`, 'utf8');
    }
  }
}

function parseArgs(argv) {
  const opts = { staging: DEFAULT_STAGING, p4k: process.env.SC_DATA_P4K || DEFAULT_P4K, starbreaker: process.env.STARBREAKER_EXE || DEFAULT_STARBREAKER, universe: DEFAULT_UNIVERSE, pois: DEFAULT_POIS, out: DEFAULT_OUT, copyOut: DEFAULT_COPY_OUT, dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--staging') opts.staging = argv[++i];
    else if (a === '--p4k') opts.p4k = argv[++i];
    else if (a === '--starbreaker') opts.starbreaker = argv[++i];
    else if (a === '--universe') opts.universe = argv[++i];
    else if (a === '--pois') opts.pois = argv[++i];
    else if (a === '--out') opts.out = argv[++i];
    else if (a === '--copy-out') opts.copyOut = argv[++i];
    else if (a === '--no-copy') opts.copyOut = null;
    else throw new Error(`unknown argument: ${a}`);
  }
  return opts;
}

const isMain = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    const { outputs, report } = await buildOverlays({
      staging: opts.staging,
      universeDir: opts.universe,
      poisDir: opts.pois,
      containers: await openGameContainers({
        p4k: opts.p4k,
        starbreaker: opts.starbreaker,
        extractDir: path.join(opts.staging, 'overlays-2026-12-23', 'p4k'),
      }),
    });
    console.log(JSON.stringify(report, null, 2));
    if (!opts.dryRun) {
      const dirs = [opts.out, opts.copyOut].filter(Boolean);
      await writeOverlays(outputs, dirs);
      const reportPath = path.join(opts.staging, 'overlays', 'export-report.json');
      assertNotGameData(reportPath);
      await fs.mkdir(path.dirname(reportPath), { recursive: true });
      await fs.writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
      console.log(`[overlays] wrote ${SYSTEMS.join(', ')} to ${dirs.join(' and ')}`);
    }
  } catch (err) {
    console.error(`[error] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

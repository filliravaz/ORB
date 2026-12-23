#!/usr/bin/env node
/**
 * Exports player-flyable ship and ground-vehicle meshes for the ORB map as low-poly
 * GLB player markers.
 *
 * Pipeline
 *   1. Dump EntityClassDefinition records via `starbreaker dcb query` (read-only on Data.p4k),
 *      or reuse an existing dump with --ecd <file>.
 *   2. Keep VehicleComponentParams records (movementClass Spaceship | ArcadeWheeled),
 *      drop AI / wreck / template / test / debris variants, and group the rest by their
 *      geometry path, so paint and edition variants share one base mesh.
 *   3. For each group: `starbreaker entity export <class> --materials none --lod 4
 *      --no-interior --no-attachments`, then bake node transforms, drop non-POSITION/NORMAL
 *      data, orient to nose = -Z / up = +Y, weld, simplify to <= MAX_TRIANGLES, quantize,
 *      meshopt-compress, and write <staging>/... -> web/public/map-assets/ships/<file>.glb.
 *   4. Write ships/index.json: { classes: { "<class lowercased>": { file, lengthM } } } where
 *      file is relative to map-assets (e.g. "ships/drak_cutlass_black.glb") and every
 *      non-noise variant name is an alias. The ships folder is mirrored to <repo>/map-assets/ships.
 *
 * Usage
 *   node src/export-ships.mjs [--p4k <Data.p4k>] [--starbreaker <starbreaker.exe>]
 *     [--staging <dir>] [--out <dir>] [--mirror <dir>|none] [--concurrency 2]
 *     [--ecd <dcb-dump.json>] [--keep-dump] [--only <name,name,...>] [--limit <n>] [--dry-run]
 *
 * Environment: SC_DATA_P4K, STARBREAKER_EXE (same as extract-starbreaker.mjs).
 * The game directory is read-only: nothing is ever written under it.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import { createReadStream, createWriteStream } from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Document, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { meshopt, quantize, simplify } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import { countDocumentTriangles, stripProxyPrimitives } from './optimize-glb.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TOOL_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(TOOL_ROOT, '../..');

export const MAX_TRIANGLES = 6000;
const SIMPLIFY_TARGET = 5800;
const SIMPLIFY_ERRORS = [0.01, 0.05, 0.2, 0.5, 1];
const EXPORT_TIMEOUT_MS = 15 * 60 * 1000;
const MIN_FREE_BYTES = 10 * 1024 * 1024 * 1024;
const MAX_CANDIDATES_PER_GROUP = 3;

const DEFAULT_P4K = 'D:\\RSI\\StarCitizen\\LIVE\\Data.p4k';
const DEFAULT_STARBREAKER = 'D:\\Star Citizen Related Stuff\\StarBreaker CLI\\starbreaker.exe';
const DEFAULT_STAGING = 'D:\\orb-staging\\ships-2026-12-23';

/** Variant names that are not player-flyable ships (AI, wrecks, templates, tests, props). */
export const NOISE_NAME_RE = new RegExp(
  [
    '_AI(_|$)', '^AI_', 'Template', 'Derelict', 'Unmanned', 'Crewless', 'Mission', 'Wreck',
    'Test', 'Dummy', 'TEMP', 'Teach', 'Boarded', 'Boarding', 'Hijacked', 'Debris', '^EA',
    'EAObjective', 'Orbital_Sentry', '^probe_', 'Prototype', 'Pirate', 'Outlaw', 'Story',
    'Prison', 'NoCrimes', 'Indestructible', 'Reinforcement', '_Size2', '_PU_', 'Lowest',
    'Stealth', 'Spawner', 'Controller', 'Tractor', 'Cargo', 'Seat', 'Bed_', 'Flair', 'Display',
  ].join('|'),
  'i',
);
const NOSE_NODE_RE = /nose|cockpit|canopy|prow/i;
const REAR_NODE_RE = /thruster|exhaust|nozzle|engine/i;
const GEAR_NODE_RE = /gear|landing|strut|skid|wheel/i;
const ALLOWED_MOVEMENT = new Set(['Spaceship', 'ArcadeWheeled']);

// ---------- argument parsing ----------

export function parseArgs(argv) {
  const opts = {
    p4k: process.env.SC_DATA_P4K || DEFAULT_P4K,
    starbreaker: process.env.STARBREAKER_EXE || DEFAULT_STARBREAKER,
    staging: DEFAULT_STAGING,
    out: path.resolve(REPO_ROOT, 'web/public/map-assets/ships'),
    mirror: path.resolve(REPO_ROOT, 'map-assets/ships'),
    concurrency: 2,
    ecd: null,
    keepDump: false,
    only: null,
    limit: null,
    dryRun: false,
  };
  const need = (i, flag) => {
    if (argv[i + 1] === undefined) throw new Error(`Missing value for ${flag}`);
    return argv[i + 1];
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    switch (a) {
      case '--p4k': opts.p4k = need(i++, a); break;
      case '--starbreaker': opts.starbreaker = need(i++, a); break;
      case '--staging': opts.staging = need(i++, a); break;
      case '--out': opts.out = path.resolve(need(i++, a)); break;
      case '--mirror': { const v = need(i++, a); opts.mirror = v === 'none' ? null : path.resolve(v); break; }
      case '--concurrency': opts.concurrency = Math.max(1, Math.min(2, Number(need(i++, a)) || 2)); break;
      case '--ecd': opts.ecd = path.resolve(need(i++, a)); break;
      case '--keep-dump': opts.keepDump = true; break;
      case '--only': opts.only = need(i++, a).toLowerCase().split(',').filter(Boolean); break;
      case '--limit': opts.limit = Number(need(i++, a)); break;
      case '--dry-run': opts.dryRun = true; break;
      case '--help': case '-h': opts.help = true; break;
      default: throw new Error(`Unknown argument: ${a}`);
    }
  }
  return opts;
}

/** Refuses any path under the read-only LIVE game data directory. */
export function assertNotGameData(p) {
  const norm = path.resolve(p).replace(/\\/g, '/').toLowerCase();
  if (norm.startsWith('d:/rsi/')) throw new Error(`Refusing to write under game data: ${p}`);
}

export function normGeom(p) {
  return String(p).replace(/\\/g, '/').replace(/^\/+/, '').trim().toLowerCase();
}

// ---------- step 1: DataCore dump and vehicle scan ----------

function runProcess(command, args, { stdoutFile = null, logFile = null, timeoutMs = EXPORT_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    const outStream = stdoutFile ? createWriteStream(stdoutFile) : null;
    const logStream = logFile ? createWriteStream(logFile) : null;
    const child = spawn(command, args, { windowsHide: true, stdio: ['ignore', outStream ?? 'pipe', 'pipe'] });
    let stderr = '';
    if (!outStream) child.stdout?.on('data', (d) => { logStream?.write(d); });
    child.stderr.on('data', (d) => { stderr += d; logStream?.write(d); });
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.on('error', (err) => { clearTimeout(timer); reject(err); });
    child.on('close', (code) => {
      clearTimeout(timer);
      outStream?.end();
      logStream?.end();
      resolve({ code, stderr });
    });
  });
}

export async function dumpEntityClasses(opts, dumpFile) {
  const args = ['dcb', 'query', 'EntityClassDefinition', '--p4k', opts.p4k, '--filter', '*'];
  const { code, stderr } = await runProcess(opts.starbreaker, args, { stdoutFile: dumpFile, timeoutMs: 60 * 60 * 1000 });
  if (code !== 0) throw new Error(`dcb query failed (exit ${code}): ${stderr.slice(0, 500)}`);
}

/**
 * The CLI prints one pretty-printed JSON object per record, each starting with "{" in column 0.
 * The file can exceed V8's string limit, so it is scanned line by line.
 */
export async function scanVehicles(dumpFile) {
  const rl = readline.createInterface({ input: createReadStream(dumpFile), crlfDelay: Infinity });
  const out = [];
  let buf = [];
  const handle = (text) => {
    let rec;
    try { rec = JSON.parse(text); } catch { return; }
    const v = rec._RecordValue_ || {};
    const comps = (v.Components || []).filter(Boolean);
    const vc = comps.find((c) => c._Type_ === 'VehicleComponentParams');
    if (!vc) return;
    const sg = comps.find((c) => c._Type_ === 'SGeometryResourceParams');
    out.push({
      name: String(rec._RecordName_ || '').replace(/^EntityClassDefinition\./, ''),
      movement: vc.movementClass,
      geom: sg ? findGeometryPath(sg.Geometry ?? sg) : null,
    });
  };
  for await (const line of rl) {
    if (line.startsWith('{')) {
      if (buf.length) handle(buf.join('\n'));
      buf = [line];
    } else {
      buf.push(line);
    }
  }
  if (buf.length) handle(buf.join('\n'));
  return out;
}

function findGeometryPath(node, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 12) return null;
  if (typeof node.path === 'string' && /\.(cga|cgf|skin)$/i.test(node.path)) return node.path;
  for (const k of Object.keys(node)) {
    const r = findGeometryPath(node[k], depth + 1);
    if (r) return r;
  }
  return null;
}

/** Groups player-flyable variants by geometry. Returns jobs sorted by file name. */
export function buildGroups(vehicles, { only = null, limit = null } = {}) {
  const groups = new Map();
  for (const v of vehicles) {
    if (!ALLOWED_MOVEMENT.has(v.movement) || !v.geom) continue;
    if (NOISE_NAME_RE.test(v.name)) continue;
    const key = normGeom(v.geom);
    if (!groups.has(key)) groups.set(key, { geom: key, names: [] });
    groups.get(key).names.push(v.name);
  }
  let jobs = [...groups.values()].map((g) => {
    const names = [...new Set(g.names)].sort((a, b) => a.length - b.length || a.localeCompare(b));
    return { file: names[0].toLowerCase(), names, geom: g.geom };
  });
  jobs.sort((a, b) => a.file.localeCompare(b.file));
  // `only` holds lower-case name parts; plain text, so nothing from the command line runs as a regex.
  const wanted = (name) => only.some((part) => name.toLowerCase().includes(part));
  if (only) jobs = jobs.filter((j) => wanted(j.file) || j.names.some(wanted));
  if (limit) jobs = jobs.slice(0, limit);
  return jobs;
}

// ---------- step 2: GLB processing ----------

let ioPromise = null;
async function getIO() {
  if (!ioPromise) {
    ioPromise = (async () => {
      await Promise.all([MeshoptEncoder.ready, MeshoptDecoder.ready, MeshoptSimplifier.ready]);
      return new NodeIO()
        .registerExtensions(ALL_EXTENSIONS)
        .registerDependencies({ 'meshopt.encoder': MeshoptEncoder, 'meshopt.decoder': MeshoptDecoder });
    })();
  }
  return ioPromise;
}

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

/** Column-major 4x4 multiply (glTF layout). */
export function mat4Mul(a, b) {
  const o = new Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
      o[c * 4 + r] = s;
    }
  }
  return o;
}

/** Inverse-transpose of the upper 3x3, used for normals. Returns row-major 3x3. */
function normalMatrix(w) {
  const m = [
    [w[0], w[4], w[8]],
    [w[1], w[5], w[9]],
    [w[2], w[6], w[10]],
  ];
  const det =
    m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) -
    m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) +
    m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
  if (Math.abs(det) < 1e-12) return { inv: m, det, transposed: false };
  const inv = [
    [(m[1][1] * m[2][2] - m[1][2] * m[2][1]) / det, (m[0][2] * m[2][1] - m[0][1] * m[2][2]) / det, (m[0][1] * m[1][2] - m[0][2] * m[1][1]) / det],
    [(m[1][2] * m[2][0] - m[1][0] * m[2][2]) / det, (m[0][0] * m[2][2] - m[0][2] * m[2][0]) / det, (m[0][2] * m[1][0] - m[0][0] * m[1][2]) / det],
    [(m[1][0] * m[2][1] - m[1][1] * m[2][0]) / det, (m[0][1] * m[2][0] - m[0][0] * m[2][1]) / det, (m[0][0] * m[1][1] - m[0][1] * m[1][0]) / det],
  ];
  return { inv, det, transposed: true };
}

function applyPoint(w, x, y, z) {
  return [
    w[0] * x + w[4] * y + w[8] * z + w[12],
    w[1] * x + w[5] * y + w[9] * z + w[13],
    w[2] * x + w[6] * y + w[10] * z + w[14],
  ];
}

/** Walks the scene graph and returns world transforms for meshes and named nodes. */
function collectScene(doc) {
  const meshes = [];
  const named = [];
  const visit = (node, parentM) => {
    const w = mat4Mul(parentM, node.getMatrix());
    const name = node.getName() || '';
    if (name) named.push({ name, origin: [w[12], w[13], w[14]] });
    const mesh = node.getMesh();
    if (mesh) meshes.push({ mesh, w });
    for (const child of node.listChildren()) visit(child, w);
  };
  for (const scene of doc.getRoot().listScenes()) {
    for (const node of scene.listChildren()) visit(node, IDENTITY);
  }
  return { meshes, named };
}

/**
 * StarBreaker exports already carry a `CryEngine_Z_up` root transform that maps the
 * CryEngine frame to glTF (forward -> -Z, up -> +Y); verified on the Aurora Mk2 sample
 * (nose at z < 0, fin at +y) and on the Cutlass / ROC exports. This only checks that
 * convention per ship from the nose and landing-gear nodes, and returns the diagonal
 * 180-degree flip needed when a check fails. Every flip is a proper rotation (det +1).
 */
export function chooseOrientation(named, bounds) {
  const center = [0, 1, 2].map((a) => (bounds.min[a] + bounds.max[a]) / 2);
  const span = [0, 1, 2].map((a) => bounds.max[a] - bounds.min[a]);
  const noses = named.filter((n) => NOSE_NODE_RE.test(n.name) && !GEAR_NODE_RE.test(n.name));
  const gears = named.filter((n) => GEAR_NODE_RE.test(n.name));
  const mean = (list, a) => list.reduce((s, n) => s + n.origin[a], 0) / list.length;

  let flipForward = false;
  let forwardMethod = 'default(-Z)';
  if (noses.length) {
    const dz = mean(noses, 2) - center[2];
    if (Math.abs(dz) > 0.02 * span[2]) {
      flipForward = dz > 0;
      forwardMethod = `nodes(${noses.length})`;
    } else {
      forwardMethod = 'nodes-ambiguous';
    }
  }
  let flipUp = false;
  let upMethod = 'default(+Y)';
  if (gears.length) {
    const dy = mean(gears, 1) - center[1];
    if (Math.abs(dy) > 0.02 * span[1]) {
      flipUp = dy > 0;
      upMethod = `gear(${gears.length})`;
    } else {
      upMethod = 'gear-ambiguous';
    }
  }
  // Diagonal of a proper rotation (det +1): flip forward = 180deg about Y, flip up = 180deg
  // about Z, both = 180deg about X.
  const diag = [
    flipForward !== flipUp ? -1 : 1,
    flipUp ? -1 : 1,
    flipForward ? -1 : 1,
  ];
  return {
    diag,
    flipForward,
    flipUp,
    forwardMethod,
    upMethod,
  };
}

/** Orientation matrix rows (diagonal, det +1). */
export function orientationRows(orient) {
  return [
    [orient.diag[0], 0, 0],
    [0, orient.diag[1], 0],
    [0, 0, orient.diag[2]],
  ];
}

/**
 * Converts a raw StarBreaker GLB into a simplified, oriented, positions+normals-only document.
 * Returns the glTF Document plus stats (triangles before/after, length in metres, orientation).
 */
export async function buildShipDocument(rawPath) {
  const io = await getIO();
  const doc = await io.read(rawPath);
  const stripped = stripProxyPrimitives(doc);

  const { meshes, named } = collectScene(doc);
  // Pass 1: gather world-space vertices, normals and indices from every triangle primitive.
  const positions = [];
  const normals = [];
  const indices = [];
  let missingNormals = 0;
  let skippedModes = 0;
  const tmp = [0, 0, 0];
  for (const { mesh, w } of meshes) {
    const nm = normalMatrix(w);
    const flip = nm.det < 0;
    for (const prim of mesh.listPrimitives()) {
      const mode = prim.getMode();
      if (mode !== 4) { skippedModes++; continue; }
      const posAcc = prim.getAttribute('POSITION');
      if (!posAcc) continue;
      const nrmAcc = prim.getAttribute('NORMAL');
      const base = positions.length / 3;
      const count = posAcc.getCount();
      for (let i = 0; i < count; i++) {
        posAcc.getElement(i, tmp);
        const p = applyPoint(w, tmp[0], tmp[1], tmp[2]);
        positions.push(p[0], p[1], p[2]);
        if (nrmAcc) {
          nrmAcc.getElement(i, tmp);
          const { inv } = nm;
          const n = [
            inv[0][0] * tmp[0] + inv[1][0] * tmp[1] + inv[2][0] * tmp[2],
            inv[0][1] * tmp[0] + inv[1][1] * tmp[1] + inv[2][1] * tmp[2],
            inv[0][2] * tmp[0] + inv[1][2] * tmp[1] + inv[2][2] * tmp[2],
          ];
          const nn = normalize3(n);
          normals.push(nn[0], nn[1], nn[2]);
        } else {
          normals.push(0, 0, 0);
          missingNormals++;
        }
      }
      const idxAcc = prim.getIndices();
      const triCount = idxAcc ? idxAcc.getCount() : count;
      for (let t = 0; t + 2 < triCount; t += 3) {
        const ia = idxAcc ? idxAcc.getScalar(t) : t;
        const ib = idxAcc ? idxAcc.getScalar(t + 1) : t + 1;
        const ic = idxAcc ? idxAcc.getScalar(t + 2) : t + 2;
        if (flip) indices.push(base + ia, base + ic, base + ib);
        else indices.push(base + ia, base + ib, base + ic);
      }
    }
  }
  if (!positions.length) throw new Error('no triangle geometry found in raw export');

  // Pass 2: bounds and orientation.
  const bounds = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
  for (let i = 0; i < positions.length; i += 3) {
    for (let a = 0; a < 3; a++) {
      const v = positions[i + a];
      if (v < bounds.min[a]) bounds.min[a] = v;
      if (v > bounds.max[a]) bounds.max[a] = v;
    }
  }
  const orient = chooseOrientation(named, bounds);
  const [Xn, Yn, Zn] = orientationRows(orient);
  const rot = (v) => [
    Xn[0] * v[0] + Xn[1] * v[1] + Xn[2] * v[2],
    Yn[0] * v[0] + Yn[1] * v[1] + Yn[2] * v[2],
    Zn[0] * v[0] + Zn[1] * v[1] + Zn[2] * v[2],
  ];
  const outPos = new Float32Array(positions.length);
  const outNrm = new Float32Array(normals.length);
  let zMin = Infinity;
  let zMax = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    const p = rot([positions[i], positions[i + 1], positions[i + 2]]);
    outPos[i] = p[0]; outPos[i + 1] = p[1]; outPos[i + 2] = p[2];
    if (p[2] < zMin) zMin = p[2];
    if (p[2] > zMax) zMax = p[2];
    const n = rot([normals[i], normals[i + 1], normals[i + 2]]);
    outNrm[i] = n[0]; outNrm[i + 1] = n[1]; outNrm[i + 2] = n[2];
  }
  let lengthM = zMax - zMin; // replaced below by the post-simplification length

  // Weld by position only: the raw normals split vertices at hard edges, which leaves the
  // simplifier with a fragmented mesh it cannot reduce. Normals are rebuilt after simplifying.
  const welded = weldPositions(outPos, indices);

  const out = new Document();
  const buffer = out.createBuffer();
  const posA = out.createAccessor('positions').setType('VEC3').setArray(welded.positions).setBuffer(buffer);
  const idxA = out.createAccessor('indices').setType('SCALAR').setArray(welded.indices).setBuffer(buffer);
  const prim = out.createPrimitive().setAttribute('POSITION', posA).setIndices(idxA);
  const mesh = out.createMesh('ship').addPrimitive(prim);
  const node = out.createNode('ship').setMesh(mesh);
  out.createScene('ship').addChild(node);

  const trisBefore = countDocumentTriangles(out);
  // meshopt stops early once the error bound is hit, so the allowed error grows step by step.
  for (const error of SIMPLIFY_ERRORS) {
    const tris = countDocumentTriangles(out);
    if (tris <= SIMPLIFY_TARGET) break;
    const ratio = SIMPLIFY_TARGET / tris;
    await out.transform(simplify({ simplifier: MeshoptSimplifier, ratio, error }));
  }
  const trisAfter = countDocumentTriangles(out);
  if (trisAfter > MAX_TRIANGLES) throw new Error(`still ${trisAfter} triangles after simplification`);

  const simpPos = prim.getAttribute('POSITION').getArray();
  const simpIdx = prim.getIndices().getArray();
  const nrmBuf = vertexNormals(simpPos, simpIdx);
  // Length is measured on the mesh that ships, after simplification (nose-to-tail along Z).
  let sMin = Infinity;
  let sMax = -Infinity;
  for (let i = 2; i < simpPos.length; i += 3) {
    if (simpPos[i] < sMin) sMin = simpPos[i];
    if (simpPos[i] > sMax) sMax = simpPos[i];
  }
  lengthM = sMax - sMin;
  prim.setAttribute('NORMAL', out.createAccessor('normals').setType('VEC3').setArray(nrmBuf).setBuffer(buffer));

  await out.transform(quantize(), meshopt({ encoder: MeshoptEncoder, level: 'medium' }));
  return {
    doc: out,
    io,
    stats: {
      trisBefore,
      trisAfter,
      lengthM: Math.round(lengthM * 100) / 100,
      stripped,
      skippedModes,
      missingNormals,
      orientation: `forward=${orient.flipForward ? '+Z(flipped)' : '-Z'} (${orient.forwardMethod}), up=${orient.flipUp ? '-Y(flipped)' : '+Y'} (${orient.upMethod})`,
    },
  };
}

function normalize3(v) {
  const l = Math.hypot(v[0], v[1], v[2]);
  return l > 0 ? [v[0] / l, v[1] / l, v[2] / l] : [0, 0, 0];
}

/** Merges vertices that share a position (to 0.1 mm) and drops triangles that collapse. */
export function weldPositions(positions, indices) {
  const keyToId = new Map();
  const unique = [];
  const count = positions.length / 3;
  const remap = new Uint32Array(count);
  for (let i = 0; i < count; i++) {
    const x = positions[i * 3];
    const y = positions[i * 3 + 1];
    const z = positions[i * 3 + 2];
    const key = `${Math.round(x * 1e4)},${Math.round(y * 1e4)},${Math.round(z * 1e4)}`;
    let id = keyToId.get(key);
    if (id === undefined) {
      id = unique.length / 3;
      keyToId.set(key, id);
      unique.push(x, y, z);
    }
    remap[i] = id;
  }
  const idx = [];
  for (let t = 0; t + 2 < indices.length; t += 3) {
    const a = remap[indices[t]];
    const b = remap[indices[t + 1]];
    const c = remap[indices[t + 2]];
    if (a === b || b === c || a === c) continue;
    idx.push(a, b, c);
  }
  return { positions: new Float32Array(unique), indices: new Uint32Array(idx) };
}

/** Smooth per-vertex normals: area-weighted sum of incident face normals. */
export function vertexNormals(positions, indices) {
  const n = new Float32Array(positions.length);
  for (let t = 0; t + 2 < indices.length; t += 3) {
    const a = indices[t] * 3;
    const b = indices[t + 1] * 3;
    const c = indices[t + 2] * 3;
    const ux = positions[b] - positions[a];
    const uy = positions[b + 1] - positions[a + 1];
    const uz = positions[b + 2] - positions[a + 2];
    const vx = positions[c] - positions[a];
    const vy = positions[c + 1] - positions[a + 1];
    const vz = positions[c + 2] - positions[a + 2];
    const cx = uy * vz - uz * vy;
    const cy = uz * vx - ux * vz;
    const cz = ux * vy - uy * vx;
    for (const k of [a, b, c]) {
      n[k] += cx;
      n[k + 1] += cy;
      n[k + 2] += cz;
    }
  }
  for (let i = 0; i < n.length; i += 3) {
    const l = Math.hypot(n[i], n[i + 1], n[i + 2]);
    if (l > 0) {
      n[i] /= l;
      n[i + 1] /= l;
      n[i + 2] /= l;
    } else {
      n[i + 2] = 1;
    }
  }
  return n;
}

// ---------- step 3: per-group job ----------

/**
 * Class map to publish. Old entries survive when this run did not cover them: every
 * one on a partial (--only / --limit) run, and those of ships that failed to export.
 */
export function mergeIndex(oldClasses, results, { partial = false, failedFiles = new Set() } = {}) {
  const failed = new Set([...failedFiles].map((f) => `ships/${f}.glb`));
  const classes = Object.fromEntries(
    Object.entries(oldClasses).filter(([, entry]) => partial || failed.has(entry.file)),
  );
  for (const r of results) {
    for (const alias of r.aliases) classes[alias] = { file: `ships/${r.file}.glb`, lengthM: r.lengthM };
  }
  return Object.fromEntries(Object.entries(classes).sort(([a], [b]) => a.localeCompare(b)));
}

async function exportRaw(job, opts, rawPath, logDir) {
  const failures = [];
  for (const candidate of job.names.slice(0, MAX_CANDIDATES_PER_GROUP)) {
    const logPath = path.join(logDir, `${job.file}.${candidate}.log`);
    const args = [
      'entity', 'export', candidate, rawPath,
      '--p4k', opts.p4k,
      '--materials', 'none',
      '--lod', '4',
      '--no-interior',
      '--no-attachments',
      '-v',
    ];
    const { code } = await runProcess(opts.starbreaker, args, { logFile: logPath });
    const log = await fs.readFile(logPath, 'utf8').catch(() => '');
    // Root geometry line only; "SubGeometry:" lines name attached parts and must not match.
    const m = log.match(/^Geometry:\s*(.+)$/m);
    const got = m ? normGeom(m[1]) : null;
    if (code === 0 && got === job.geom) return { candidate, geometry: got };
    failures.push(`${candidate}: exit=${code} geometry=${got ?? 'n/a'}`);
  }
  throw new Error(`export failed (${failures.join('; ')})`);
}

async function processJob(job, opts, dirs) {
  const rawPath = path.join(dirs.raw, `${job.file}.raw.glb`);
  const outPath = path.join(dirs.out, `${job.file}.glb`);
  const { candidate } = await exportRaw(job, opts, rawPath, dirs.logs);
  const { doc, io, stats } = await buildShipDocument(rawPath);
  const bytes = await io.writeBinary(doc);
  await fs.writeFile(outPath, bytes);
  await fs.rm(rawPath, { force: true });
  return {
    file: job.file,
    exportedAs: candidate,
    aliases: job.names.map((n) => n.toLowerCase()),
    lengthM: stats.lengthM,
    triangles: stats.trisAfter,
    trianglesBefore: stats.trisBefore,
    bytes: bytes.byteLength,
    orientation: stats.orientation,
    stripped: stats.stripped,
    missingNormals: stats.missingNormals,
  };
}

async function runPool(items, concurrency, worker) {
  let next = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (next < items.length) {
      const idx = next++;
      await worker(items[idx], idx);
    }
  });
  await Promise.all(runners);
}

// ---------- main ----------

export async function main(argv = process.argv.slice(2), log = console.log) {
  const opts = parseArgs(argv);
  if (opts.help) {
    log('See the header of tools/sc-map-builder/src/export-ships.mjs for usage.');
    return null;
  }
  for (const p of [opts.staging, opts.out, opts.mirror].filter(Boolean)) assertNotGameData(p);

  const dirs = {
    staging: opts.staging,
    raw: path.join(opts.staging, 'raw'),
    logs: path.join(opts.staging, 'logs'),
    out: opts.out,
  };
  await fs.mkdir(dirs.raw, { recursive: true });
  await fs.mkdir(dirs.logs, { recursive: true });
  await fs.mkdir(dirs.out, { recursive: true });

  const free = await fs.statfs(opts.staging);
  const freeBytes = Number(free.bavail) * Number(free.bsize);
  log(`[ships] staging free space: ${(freeBytes / 1024 ** 3).toFixed(1)} GiB`);
  if (freeBytes < MIN_FREE_BYTES) throw new Error('less than 10 GiB free in staging; aborting');

  // Step 1: class list.
  const vehiclesCache = path.join(opts.staging, 'vehicles.json');
  let vehicles;
  if (opts.ecd) {
    log(`[ships] scanning existing dump ${opts.ecd}`);
    vehicles = await scanVehicles(opts.ecd);
  } else {
    const dumpFile = path.join(opts.staging, 'ecd-dump.json');
    log('[ships] dumping EntityClassDefinition records (read-only on Data.p4k; large output)');
    await dumpEntityClasses(opts, dumpFile);
    vehicles = await scanVehicles(dumpFile);
    if (!opts.keepDump) await fs.rm(dumpFile, { force: true });
  }
  await fs.writeFile(vehiclesCache, JSON.stringify(vehicles));
  log(`[ships] vehicle records: ${vehicles.length}`);

  // Step 2: group.
  const jobs = buildGroups(vehicles, { only: opts.only, limit: opts.limit });
  const aliasCount = jobs.reduce((s, j) => s + j.names.length, 0);
  log(`[ships] groups (base meshes): ${jobs.length}, class aliases: ${aliasCount}`);
  if (opts.dryRun) {
    for (const j of jobs) log(`  ${j.file}  <- ${j.names.join(', ')}`);
    return { jobs };
  }

  // Step 3: export + optimise, two at a time.
  const results = [];
  const failures = [];
  let done = 0;
  await runPool(jobs, opts.concurrency, async (job) => {
    try {
      const r = await processJob(job, opts, dirs);
      results.push(r);
      log(`[ships] ${++done}/${jobs.length} ok ${r.file} tris=${r.triangles} len=${r.lengthM}m ${(r.bytes / 1024).toFixed(0)}KB (${r.orientation})`);
    } catch (err) {
      failures.push({ file: job.file, names: job.names, error: String(err.message || err) });
      await fs.rm(path.join(dirs.raw, `${job.file}.raw.glb`), { force: true });
      log(`[ships] ${++done}/${jobs.length} FAILED ${job.file}: ${err.message}`);
    }
  });

  // Step 4: index.json and mirror.
  results.sort((a, b) => a.file.localeCompare(b.file));
  const partial = Boolean(opts.only || opts.limit);
  const oldClasses = await fs
    .readFile(path.join(opts.out, 'index.json'), 'utf8')
    .then((text) => JSON.parse(text).classes ?? {})
    .catch((err) => {
      if (err.code === 'ENOENT') return {};
      throw err;
    });
  const sorted = mergeIndex(oldClasses, results, {
    partial,
    failedFiles: new Set(failures.map((f) => f.file)),
  });
  const indexJson = JSON.stringify({ classes: sorted }, null, 2) + '\n';
  await fs.writeFile(path.join(opts.out, 'index.json'), indexJson);

  // A full run drops models the index no longer references; a partial run deletes nothing.
  if (!partial) {
    const keep = new Set(Object.values(sorted).map((e) => path.posix.basename(e.file)));
    for (const f of await fs.readdir(opts.out)) {
      if (f.endsWith('.glb') && !keep.has(f)) await fs.rm(path.join(opts.out, f), { force: true });
    }
  }
  if (opts.mirror) {
    await fs.mkdir(opts.mirror, { recursive: true });
    for (const f of await fs.readdir(opts.out)) {
      await fs.copyFile(path.join(opts.out, f), path.join(opts.mirror, f));
    }
  }

  const totalBytes = results.reduce((s, r) => s + r.bytes, 0);
  const manifest = { generatedAt: new Date().toISOString(), ships: results, failures };
  await fs.writeFile(path.join(opts.staging, 'manifest.json'), JSON.stringify(manifest, null, 2));

  const summary = {
    baseMeshes: results.length,
    classAliases: Object.keys(sorted).length,
    totalMB: +(totalBytes / 1024 / 1024).toFixed(2),
    failures: failures.map((f) => `${f.file}: ${f.error}`),
    out: opts.out,
    mirror: opts.mirror,
  };
  log(`[ships] done: ${JSON.stringify(summary, null, 2)}`);
  return summary;
}

const isEntry = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isEntry) {
  main().catch((err) => {
    console.error(`[error] ${err.stack || err.message}`);
    process.exit(1);
  });
}

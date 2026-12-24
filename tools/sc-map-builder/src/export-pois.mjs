#!/usr/bin/env node
/**
 * Exports the 3D models of every POI of the universe in one go. Places share most of their
 * containers, so each container is exported once and every manifest points at the shared copy.
 *
 *   node src/export-pois.mjs --staging <dir> --p4k <Data.p4k> --starbreaker <exe>
 *     [--skip <catalog.json>] [--only <POI id regex>] [--lod 2] [--concurrency 8]
 *
 * --staging holds what the `universe` step extracts, plus every container under
 * `p4k/Data/ObjectContainers`. Writes `raw-modules/pois/*.glb` and `pois/<id>/manifest.json`.
 * Stop and restart it freely: finished models are kept, per game build and --lod, in `export-cache/`. --skip leaves out the POIs a pack already has.
 *
 * Then: node src/build-pack.mjs --input <dir> --output <pack> --textures low
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { renameSync, writeFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { getBounds, Logger, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { fitTriangles } from './city-lod.mjs';
import { compileStaging } from './compile-universe.mjs';
import { composeFrame, expandContainerTree, IDENTITY_FRAME } from './container-tree.mjs';
import { normalizeTextureStem } from './embed-textures.mjs';
import { isExteriorCityModule, parseCityChildRefs, parseScPos, parseScRotToThreeQuat } from './export-city.mjs';
import { loadOptionalSharp } from './optimize-glb.mjs';
import { escapeRegex, openSocpak, p4kStamp } from './socpak.mjs';

const run = promisify(execFile);
const EXEC_OPTIONS = { maxBuffer: 64 * 1024 * 1024 };
/** The web draws at most this many triangles of one POI unless its manifest asks for more. */
const DEFAULT_TRIANGLE_BUDGET = 3_000_000;
const MAX_MODULE_TRIANGLES = 150_000;
const TEXTURES_PER_CALL = 60;
const MODULE_DIR = 'pois';

/** Path below `Data/`, in lower case: the same container is spelled in several ways. */
export const containerPath = (name) =>
  name.replace(/&amp;/g, '&').replace(/\\/g, '/').replace(/^data\//i, '').toLowerCase();

/** File names repeat across folders, so the id carries a hash of the path. */
export function moduleSlug(container) {
  const stem = path.posix.basename(container, '.socpak').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return `${stem}-${createHash('sha1').update(container).digest('hex').slice(0, 8)}`;
}

/** Finished work of one game build and level of detail: nothing else may reuse it. */
export const exportCacheDir = (staging, p4k, lod) => path.join(staging, 'export-cache', `${p4kStamp(p4k)}-lod${lod}`);

/** Every container a POI's node lists, itself included, placed relative to the POI. */
export function layoutRefs(node) {
  const refs = [];
  const add = ({ attrs, children }, frame) => {
    if (/\.socpak$/i.test(attrs.name ?? '')) {
      refs.push({ name: attrs.name, socpakFilename: path.posix.basename(containerPath(attrs.name)), ...frame });
    }
    for (const child of children) {
      let local;
      try {
        local = {
          position: child.attrs.pos ? parseScPos(child.attrs.pos) : IDENTITY_FRAME.position,
          rotationQuat: child.attrs.rot ? parseScRotToThreeQuat(child.attrs.rot) : IDENTITY_FRAME.rotationQuat,
        };
      } catch {
        continue; // no usable position: nowhere to put it
      }
      add(child, composeFrame(frame, local));
    }
  };
  add(node, IDENTITY_FRAME);
  return refs;
}

const round = (n) => Math.round(n * 1e6) / 1e6;

/** All placements of a POI. A container listed by both its parent and the body counts once. */
export async function placePoi(node, loadChildRefs) {
  const { placements } = await expandContainerTree({
    rootRefs: layoutRefs(node),
    loadChildRefs,
    isExterior: (name) => isExteriorCityModule(name),
  });
  const seen = new Set();
  return placements.flatMap(({ name, position: p, rotationQuat }) => {
    const container = containerPath(name);
    // Not toFixed: it tells "-0.0" from "0.0".
    const key = `${container}|${[p.x, p.y, p.z].map((n) => Math.round(n * 10)).join()}`;
    if (seen.has(key)) return [];
    seen.add(key);
    return [{ container, position: [p.x, p.y, p.z].map(round), rotationQuat: rotationQuat.map(round) }];
  });
}

/** Runs `work` over `items` with a fixed number at a time. */
async function inParallel(items, concurrency, work) {
  const queue = [...items];
  await Promise.all(Array.from({ length: concurrency }, async () => {
    for (let item = queue.shift(); item !== undefined; item = queue.shift()) await work(item);
  }));
}

const exists = (file) => fs.access(file).then(() => true, () => false);
const readJson = async (file, fallback) => ((await exists(file)) ? JSON.parse(await fs.readFile(file, 'utf8')) : fallback);
/** Synchronous, so parallel saves cannot overlap; renamed into place, so a stop cannot leave half a file. */
function saveJson(file, data, indent) {
  writeFileSync(`${file}.tmp`, JSON.stringify(data, null, indent));
  renameSync(`${file}.tmp`, file);
}
const createIo = () => new NodeIO().setLogger(new Logger(Logger.Verbosity.WARN)).registerExtensions(ALL_EXTENSIONS);

function diffuseStem(material) {
  const extras = material.getExtras() ?? {};
  const slot = extras.semantic?.texture_slots?.find((s) => s?.role === 'base_color' && !s.is_virtual);
  return normalizeTextureStem(extras.diffuse_tex ?? slot?.path);
}

// ---------------------------------------------------------------------------
// Worker: thins one exported model
// ---------------------------------------------------------------------------

/** Clouds of gas and beams of light: solid walls once drawn without their shader. */
const isEffect = (name) => /gascloud|interplanetary_nebula|light_beam|_glow\b/i.test(name);
/** The game's lagrange points reach 17,000 km. Some parts of Levski have a size or place far beyond, or none. */
const MAX_TRANSFORM = 1e8;
/** Asteroids come without a material (linear RGB). */
const ROCK_COLOR = [0.14, 0.12, 0.1, 1];

/** Takes out what cannot be drawn as a solid and colours what has no material. */
export function cleanModel(doc) {
  let rock = null;
  for (const node of doc.getRoot().listNodes()) {
    if (node.getWorldMatrix().some((v) => !(Math.abs(v) < MAX_TRANSFORM))) {
      node.setMesh(null);
      node.setMatrix([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    }
  }
  for (const mesh of doc.getRoot().listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      const material = prim.getMaterial();
      if (isEffect(`${mesh.getName()} ${material?.getName() ?? ''}`)) prim.dispose();
      else if (!material?.getName()) {
        rock ??= doc.createMaterial('rock').setBaseColorFactor(ROCK_COLOR).setRoughnessFactor(1).setMetallicFactor(0);
        prim.setMaterial(rock);
      }
    }
  }
}

/** Distance from the origin within which half of the model's vertices are. */
function halfRadius(doc) {
  const distances = [];
  for (const node of doc.getRoot().listNodes()) {
    const m = node.getWorldMatrix();
    for (const prim of node.getMesh()?.listPrimitives() ?? []) {
      const position = prim.getAttribute('POSITION');
      const v = [0, 0, 0];
      // A sample is enough for a median.
      for (let i = 0; i < position.getCount(); i += 7) {
        position.getElement(i, v);
        distances.push(Math.hypot(
          m[0] * v[0] + m[4] * v[1] + m[8] * v[2] + m[12],
          m[1] * v[0] + m[5] * v[1] + m[9] * v[2] + m[13],
          m[2] * v[0] + m[6] * v[1] + m[10] * v[2] + m[14],
        ));
      }
    }
  }
  return Math.ceil(distances.sort((a, b) => a - b)[distances.length >> 1] ?? 0);
}

/** Like `halfRadius`, for a whole POI: where most of it is, whatever drifts far away from it. */
export function viewRadius(modules) {
  const sorted = [...modules].sort((a, b) => a.radius - b.radius);
  let left = sorted.reduce((sum, m) => sum + m.triangles, 0) / 2;
  return sorted.find((m) => (left -= m.triangles) <= 0)?.radius ?? 0;
}

const toLinear = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

/** Longest side of the box around the whole model. */
function modelSize(doc) {
  const scene = doc.getRoot().listScenes()[0];
  if (!scene) return 0;
  const { min, max } = getBounds(scene);
  const size = Math.max(...max.map((v, i) => v - min[i]));
  return Number.isFinite(size) ? size : 0;
}

/** Returns what the manifests need to know: triangles (0 = nothing to draw) and radius from the origin. */
async function thinModel(io, source, target, colors) {
  const read = async () => {
    const doc = await io.read(source);
    cleanModel(doc);
    for (const material of doc.getRoot().listMaterials()) {
      const mean = colors[diffuseStem(material)];
      if (!mean) continue;
      material.setBaseColorTexture(null);
      material.setBaseColorFactor(material.getBaseColorFactor().map((c, i) => c * mean[i]));
    }
    return doc;
  };
  // Small places are seen from close by: keep detail in proportion to the model.
  const whole = await io.read(source);
  cleanModel(whole);
  const size = modelSize(whole);
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const doc = await fitTriangles(
    read, clamp(size * 0.02, 0.4, 2.5), clamp(size * 0.002, 0.05, 0.3), MAX_MODULE_TRIANGLES, 0, true,
  );
  let triangles = 0;
  for (const node of doc.getRoot().listNodes()) {
    for (const prim of node.getMesh()?.listPrimitives() ?? []) triangles += (prim.getIndices()?.getCount() ?? 0) / 3;
  }
  if (triangles === 0) return { triangles, radius: 0 };
  const { min, max } = getBounds(doc.getRoot().listScenes()[0]);
  await io.write(target, doc);
  return { triangles, half: halfRadius(doc), radius: Math.ceil(Math.hypot(...max.map((v, i) => Math.max(Math.abs(v), Math.abs(min[i]))))) };
}

/** Reports every job once through `onDone`. A job that crashes its worker is reported as failed. */
export function thinInWorkers(jobs, colors, concurrency, onDone,
  createWorker = () => new Worker(new URL(import.meta.url), { workerData: { colors } })) {
  const queue = [...jobs];
  return Promise.all(Array.from({ length: Math.min(concurrency, jobs.length) }, () => new Promise((resolve) => {
    const start = () => {
      const worker = createWorker();
      let job;
      let crash;
      const next = () => {
        job = queue.shift();
        if (job) worker.postMessage(job);
        else worker.terminate();
      };
      worker.on('message', (result) => {
        onDone(result);
        next();
      });
      worker.on('error', (err) => { crash = err; });
      // Also follows every 'error'. Without a job it is our own terminate().
      worker.on('exit', (code) => {
        if (job) onDone({ container: job.container, error: crash?.message || `worker stopped with code ${code}` });
        if (queue.length > 0) start();
        else resolve();
      });
      next();
    };
    start();
  })));
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

/** Average colour (linear RGB, alpha) of every texture the models use, kept in `file`. */
async function averageColors(stems, { file, dir, p4k, starbreaker }) {
  const sharp = await loadOptionalSharp();
  if (!sharp) throw new Error('Optional "sharp" is needed for the colours: npm install --no-save sharp');
  const colors = await readJson(file, {});
  const todo = [...stems].filter((stem) => !(stem in colors));
  for (let i = 0; i < todo.length; i += TEXTURES_PER_CALL) {
    const batch = todo.slice(i, i + TEXTURES_PER_CALL);
    await fs.rm(dir, { recursive: true, force: true });
    const names = batch.map((stem) => escapeRegex(stem.replace(/\//g, '\\'))).join('|');
    // Only the .dds itself, which holds the smallest sizes: plenty for an average.
    await run(starbreaker, ['p4k', 'extract', '--p4k', p4k, '-o', dir, '--convert', 'dds-png',
      '--regex', `(?i)^Data\\\\(${names})\\.dds$`], EXEC_OPTIONS);
    const pngs = new Map();
    for (const e of await fs.readdir(dir, { recursive: true, withFileTypes: true }).catch(() => [])) {
      if (!e.isFile() || !e.name.toLowerCase().endsWith('.png')) continue;
      const full = path.join(e.parentPath, e.name);
      pngs.set(normalizeTextureStem(path.relative(dir, full)), full);
    }
    for (const stem of batch) {
      const png = pngs.get(stem);
      const stats = png && (await sharp(png).ensureAlpha().stats().catch(() => null));
      colors[stem] = stats ? stats.channels.map((c, k) => (k < 3 ? toLinear(c.mean / 255) : c.mean / 255)) : null;
    }
    saveJson(file, colors);
    console.log(`[colors] ${Math.min(i + TEXTURES_PER_CALL, todo.length)}/${todo.length}`);
  }
  await fs.rm(dir, { recursive: true, force: true });
  return colors;
}

function progress(label, total) {
  let done = 0;
  const started = Date.now();
  return () => {
    done += 1;
    if (done % 50 && done !== total) return;
    const left = Math.round(((Date.now() - started) / done) * (total - done) / 60000);
    console.log(`[${label}] ${done}/${total}, about ${left} min left`);
  };
}

async function main() {
  const { values: o } = parseArgs({
    options: {
      staging: { type: 'string' },
      p4k: { type: 'string', default: process.env.SC_DATA_P4K },
      starbreaker: { type: 'string', default: process.env.STARBREAKER_EXE },
      skip: { type: 'string' },
      only: { type: 'string' },
      lod: { type: 'string', default: '2' },
      concurrency: { type: 'string', default: '8' },
    },
  });
  if (!o.staging || !o.p4k || !o.starbreaker) throw new Error('--staging, --p4k and --starbreaker are required');
  if (!(await exists(o.p4k))) throw new Error(`--p4k not found: ${o.p4k}`);
  if (o.skip !== undefined && !(await exists(o.skip))) throw new Error(`--skip not found: ${o.skip}`);
  const concurrency = Math.max(1, Number(o.concurrency) || 1);
  const containers = path.join(o.staging, 'p4k', 'Data');
  const cacheDir = exportCacheDir(o.staging, o.p4k, o.lod);
  const rawDir = path.join(cacheDir, 'raw');
  const thinDir = path.join(cacheDir, 'thin');
  const outDir = path.join(o.staging, 'raw-modules', MODULE_DIR);
  await fs.mkdir(rawDir, { recursive: true });
  await fs.mkdir(thinDir, { recursive: true });
  await fs.mkdir(outDir, { recursive: true });

  const missing = new Set();
  const childRefs = new Map();
  const loadChildRefs = async (name) => {
    const container = containerPath(name);
    if (!childRefs.has(container)) {
      let refs = [];
      try {
        const want = `${path.posix.basename(container, '.socpak')}.xml`;
        const xml = openSocpak(path.join(containers, container)).find((e) => e.name.toLowerCase() === want);
        if (xml) refs = parseCityChildRefs(xml.data().toString('utf8'));
      } catch (err) {
        if (err.code !== 'ENOENT') throw err;
        missing.add(container);
      }
      childRefs.set(container, refs);
    }
    return childRefs.get(container);
  };

  const skip = new Set((await readJson(o.skip ?? '', { pois: [] })).pois.map((p) => p.id));
  const only = o.only ? new RegExp(o.only, 'i') : null;
  const places = [];
  for (const { data, layouts } of await compileStaging(o.staging)) {
    const bodies = new Map(data.bodies.map((b) => [b.id, b]));
    for (const poi of data.pois) {
      if (skip.has(poi.id) || (only && !only.test(poi.id))) continue;
      const { node, rotationQuat } = layouts.get(poi.id);
      places.push({ poi, body: bodies.get(poi.parentBodyId), rotationQuat, placements: await placePoi(node, loadChildRefs) });
    }
  }
  const wanted = [...new Set(places.flatMap((p) => p.placements.map((m) => m.container)))].filter((c) => !missing.has(c));
  console.log(`[plan] ${places.length} POIs, ${wanted.length} models; ${missing.size} containers not extracted`);

  // 1. Export. A failure is remembered, so a restart does not try it again.
  const failedFile = path.join(cacheDir, 'failed.json');
  const failed = await readJson(failedFile, {});
  const rawOf = (container) => path.join(rawDir, `${moduleSlug(container)}.glb`);
  const toExport = [];
  for (const c of wanted) if (!(c in failed) && !(await exists(rawOf(c)))) toExport.push(c);
  const exportedOne = progress('export', toExport.length);
  await inParallel(toExport, concurrency, async (container) => {
    const partial = `${rawOf(container)}.partial.glb`;
    try {
      await run(o.starbreaker, ['socpak', 'export', '--p4k', o.p4k, '--kind', 'bundled', '--materials', 'textures',
        '--lod', o.lod, '--mip', '4', '--no-attachments', '--no-interior', '--no-lights', '--threads', '2',
        container.replace(/\//g, '\\'), partial], { ...EXEC_OPTIONS, timeout: 15 * 60 * 1000 });
      await fs.rename(partial, rawOf(container));
    } catch (err) {
      // Starbreaker itself did not start: no fault of this container.
      if (err.syscall?.startsWith('spawn')) throw new Error(`Cannot run --starbreaker ${o.starbreaker}: ${err.message}`);
      failed[container] = String(err.stderr || err.message).trim().split('\n').at(-1).slice(0, 200);
      await fs.rm(partial, { force: true });
      saveJson(failedFile, failed, 1);
    }
    exportedOne();
  });

  // 2. Colours.
  const exported = wanted.filter((c) => !(c in failed));
  const io = createIo();
  const stems = new Set();
  const infoFile = path.join(cacheDir, 'info.json');
  const info = await readJson(infoFile, {});
  const toThin = exported.filter((c) => !(c in info));
  for (const container of toThin) {
    try {
      const doc = await io.read(rawOf(container));
      for (const material of doc.getRoot().listMaterials()) {
        const stem = diffuseStem(material);
        if (stem) stems.add(stem);
      }
    } catch (err) {
      failed[container] = `unreadable: ${err.message}`;
    }
  }
  const colors = await averageColors(stems, {
    file: path.join(cacheDir, 'colors.json'),
    dir: path.join(o.staging, 'export-textures'),
    p4k: o.p4k,
    starbreaker: o.starbreaker,
  });

  // 3. Thin.
  const jobs = toThin.filter((c) => !(c in failed)).map((container) => ({
    container, source: rawOf(container), target: path.join(thinDir, `${moduleSlug(container)}.glb`),
  }));
  const thinned = progress('thin', jobs.length);
  let unsaved = 0;
  const save = () => {
    saveJson(infoFile, info);
    saveJson(failedFile, failed, 1);
  };
  await thinInWorkers(jobs, colors, Math.min(concurrency, os.availableParallelism()), ({ container, error, ...result }) => {
    if (error) failed[container] = `thin: ${error}`;
    else info[container] = result;
    thinned();
    unsaved += 1;
    if (unsaved % 100 === 0) save();
  });
  save();

  // 4. Manifests, and the models they use.
  const used = new Set(places.flatMap((p) => p.placements.map((m) => m.container)).filter((c) => info[c]?.triangles > 0));
  await inParallel(used, concurrency, (container) => {
    const file = `${moduleSlug(container)}.glb`;
    return fs.copyFile(path.join(thinDir, file), path.join(outDir, file));
  });
  let empty = 0;
  for (const { poi, body, rotationQuat, placements } of places) {
    const drawn = placements.filter((m) => info[m.container]?.triangles > 0);
    if (drawn.length === 0) {
      empty += 1;
      continue;
    }
    const seen = new Map();
    const modules = drawn.map(({ container, position, rotationQuat: q }) => {
      const slug = moduleSlug(container);
      const n = (seen.get(slug) ?? 0) + 1;
      seen.set(slug, n);
      return {
        id: n === 1 ? slug : `${slug}-${n}`, assetPath: `${MODULE_DIR}/${slug}.glb`,
        position, rotationQuat: q, scale: 1, category: poi.category,
      };
    });
    const triangles = drawn.reduce((sum, m) => sum + info[m.container].triangles, 0);
    const center = body?.position ?? { x: 0, y: 0, z: 0 };
    const manifest = {
      id: poi.id,
      name: poi.name,
      systemId: poi.systemId,
      ...(body ? { parentBodyId: body.id } : {}),
      referenceFrame: poi.referenceFrame,
      // Relative to the body, like the containers of the game.
      origin: { x: poi.position.x - center.x, y: poi.position.y - center.y, z: poi.position.z - center.z },
      rotationQuat,
      boundingRadiusMeters: Math.max(12, ...drawn.map((m) => Math.ceil(Math.hypot(...m.position) + info[m.container].radius))),
      viewRadiusMeters: Math.max(12, viewRadius(drawn.map((m) => ({
        triangles: info[m.container].triangles, radius: Math.ceil(Math.hypot(...m.position) + info[m.container].half),
      })))),
      ...(triangles > DEFAULT_TRIANGLE_BUDGET ? { triangleBudget: triangles } : {}),
      modules,
    };
    const dir = path.join(o.staging, 'pois', poi.id);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, 'manifest.json'), JSON.stringify(manifest));
  }
  console.log(`[done] ${places.length - empty} manifests; ${empty} POIs have nothing to draw; ` +
    `${Object.keys(failed).length} models failed (${failedFile})`);
}

if (!isMainThread && workerData?.colors) {
  const io = createIo();
  parentPort.on('message', async ({ container, source, target }) => {
    try {
      parentPort.postMessage({ container, ...(await thinModel(io, source, target, workerData.colors)) });
    } catch (err) {
      parentPort.postMessage({ container, error: err.message });
    }
  });
} else if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await main();
}

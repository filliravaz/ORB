#!/usr/bin/env node
/**
 * Re-exports the modules an existing POI manifest already places at one of the game's own
 * lower detail levels, so a whole city fits the viewer's load budget. Placement is kept;
 * only the meshes change. Writes a build-pack input folder (raw-modules/ + pois/) to --staging.
 *
 *   node src/city-lod.mjs --manifest <manifest.json> --staging <dir> --p4k <Data.p4k>
 *     --starbreaker <exe> [--lod 3] [--detail-regex <re> --detail-lod 2] [--min-size 2.5]
 *
 * Add --containers <extracted p4k dir> to place every container of the POI's tree, interiors and
 * train platforms included, plus the root's own meshes, instead of only what the manifest lists.
 *
 * --only <id regex> redoes just those modules.
 * --textured models are coarsened until each fits --max-triangles (default 1500000).
 *
 * Then: node src/build-pack.mjs --input <dir> --output <dir>/pack --textures low
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { NodeIO, getBounds } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { compactPrimitive, dedup, flatten, join, prune, weld } from '@gltf-transform/functions';
import { MeshoptSimplifier } from 'meshoptimizer';
import { expandContainerTree } from './container-tree.mjs';
import { embedTexturesInGlbs } from './embed-textures.mjs';
import { parseCityChildRefs } from './export-city.mjs';
import { assertNotGameData } from './export-overlays.mjs';
import { loadOptionalSharp } from './optimize-glb.mjs';
import { openSocpak } from './socpak.mjs';

const run = promisify(execFile);
const ROOT_ID = 'city-base';

/** One container per unique asset. Repeat placements carry a -02, -03, ... id suffix. */
export function containersOf(modules) {
  const byAsset = new Map();
  for (const m of modules) {
    const best = byAsset.get(m.assetPath);
    if (!best || m.id.length < best.length) byAsset.set(m.assetPath, m.id);
  }
  return byAsset;
}

/** Containers that only hold game logic, or seasonal event dressing. */
const NOT_SCENERY = /^(generic_action_area|terminal_|atc_|locker_location)|holidayboxes|(^|_)iae(_|$)|fleetweek|munwrk/i;

/** The p4k path of a container, as StarBreaker's substring pattern: file names repeat across folders. */
export const p4kPattern = (name) => name.replace(/&amp;/g, '&').replace(/^data[\\/]/i, '').replace(/\//g, '\\');

/** Every placement below `rootSocpak`, read from containers already extracted under `dir`. */
export async function walkContainers(dir, rootSocpak) {
  const missing = new Set();
  const load = async (name) => {
    const file = path.join(dir, 'Data', name.replace(/&amp;/g, '&').replace(/^data[\\/]/i, ''));
    const want = `${path.basename(file).replace(/\.socpak$/i, '')}.xml`.toLowerCase();
    try {
      const xml = openSocpak(file).find((e) => e.name.toLowerCase() === want);
      return xml ? parseCityChildRefs(xml.data().toString('utf8')) : [];
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      missing.add(name);
      return null;
    }
  };
  const rootRefs = await load(rootSocpak);
  if (!rootRefs) throw new Error(`not extracted under ${dir}: ${rootSocpak}`);
  const { placements } = await expandContainerTree({ rootRefs, loadChildRefs: load, isExterior: () => true, maxDepth: 8 });
  return { placements, missing: [...missing] };
}

/** Manifest modules for every placement of a container tree (ids repeat as name, name-02, ...). */
export function modulesFromPlacements(placements, category) {
  const seen = new Map();
  const sourcesBySlug = new Map();
  const modules = [];
  for (const p of placements) {
    const stem = p.socpakFilename.replace(/\.socpak$/i, '');
    if (NOT_SCENERY.test(stem)) continue;
    const slug = stem.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    const n = (seen.get(slug) ?? 0) + 1;
    seen.set(slug, n);
    // Different folders reuse file names, so the asset is told apart by its full path.
    const socpak = p.name ? p4kPattern(p.name) : p.socpakFilename;
    const sources = sourcesBySlug.get(slug) ?? [];
    sourcesBySlug.set(slug, sources);
    let source = sources.indexOf(socpak.toLowerCase());
    if (source < 0) source = sources.push(socpak.toLowerCase()) - 1;
    modules.push({
      id: n === 1 ? slug : `${slug}-${String(n).padStart(2, '0')}`,
      assetPath: source ? `${slug}~${source + 1}` : slug,
      socpak,
      position: [p.position.x, p.position.y, p.position.z],
      rotationQuat: p.rotationQuat,
      scale: 1,
      category,
    });
  }
  return modules;
}

/** Collapses detail below `errorMeters`, leaving anything that would move further than that. */
async function simplifyByMeters(doc, errorMeters) {
  await MeshoptSimplifier.ready;
  for (const node of doc.getRoot().listNodes()) {
    const scale = Math.max(...node.getWorldScale().map(Math.abs)) || 1;
    for (const prim of node.getMesh()?.listPrimitives() ?? []) {
      const position = prim.getAttribute('POSITION');
      const indices = prim.getIndices();
      if (!indices || !(position?.getArray() instanceof Float32Array)) continue;
      const [kept] = MeshoptSimplifier.simplify(
        new Uint32Array(indices.getArray()), position.getArray(), 3, 0, errorMeters / scale,
        ['ErrorAbsolute', 'Permissive'],
      );
      if (kept.length === 0 || kept.length === indices.getCount()) continue;
      prim.setIndices(indices.clone().setArray(kept));
      compactPrimitive(prim);
    }
  }
}

/**
 * Groups flattened nodes into ground squares so `join` only merges neighbours. Packing
 * quantizes each mesh to its own box; one mesh across a whole city would move by metres.
 */
function groupByCell(doc, cellMeters) {
  const scene = doc.getRoot().listScenes()[0];
  const cells = new Map();
  for (const node of [...scene.listChildren()]) {
    if (!node.getMesh()) continue;
    const { min, max } = getBounds(node);
    const key = `${Math.floor((min[0] + max[0]) / 2 / cellMeters)},${Math.floor((min[2] + max[2]) / 2 / cellMeters)}`;
    let cell = cells.get(key);
    if (!cell) {
      cell = doc.createNode(`cell:${key}`);
      cells.set(key, cell);
      scene.addChild(cell);
    }
    cell.addChild(node);
  }
}

const toLinear = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

/**
 * Replaces every material with one vertex-coloured one, each surface taking its texture's
 * average colour, so `join` can turn a whole model into a single draw call.
 */
export async function flattenColors(doc) {
  const sharp = await loadOptionalSharp();
  if (!sharp) {
    console.warn('[warn] optional "sharp" is not installed: textures are kept, so each surface draws separately.');
    return;
  }
  const flat = doc.createMaterial('flat').setRoughnessFactor(0.9).setMetallicFactor(0.1).setDoubleSided(true);
  const buffer = doc.getRoot().listBuffers()[0];
  const means = new Map();
  const meanOf = async (texture) => {
    if (!texture?.getImage()) return [1, 1, 1, 1];
    if (!means.has(texture)) {
      const { channels } = await sharp(texture.getImage()).ensureAlpha().stats();
      means.set(texture, channels.map((c, i) => (i < 3 ? toLinear(c.mean / 255) : c.mean / 255)));
    }
    return means.get(texture);
  };
  for (const mesh of doc.getRoot().listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      const material = prim.getMaterial();
      const factor = material?.getBaseColorFactor() ?? [1, 1, 1, 1];
      const mean = await meanOf(material?.getBaseColorTexture());
      // Mostly see-through decals and glass would turn into solid slabs.
      if (material && material.getAlphaMode() !== 'OPAQUE' && factor[3] * mean[3] < 0.5) {
        prim.dispose();
        continue;
      }
      const count = prim.getAttribute('POSITION').getCount();
      const rgb = [0, 1, 2].map((i) => Math.round(Math.min(1, factor[i] * mean[i]) * 65535));
      const colors = new Uint16Array(count * 3);
      for (let v = 0; v < count; v++) colors.set(rgb, v * 3);
      for (const semantic of prim.listSemantics()) {
        if (semantic !== 'POSITION' && semantic !== 'NORMAL') prim.setAttribute(semantic, null);
      }
      prim.setAttribute('COLOR_0', doc.createAccessor().setType('VEC3').setArray(colors).setNormalized(true).setBuffer(buffer));
      prim.setMaterial(flat);
    }
  }
}

/** Light shafts and fog cards: see-through in the game, kilometre-wide walls as plain geometry. */
const EFFECT_MESH = /light_?beam|god_?ray|sun_?shaft|(fog|cloud)_(plane|card)/i;

/**
 * Thins with twice the minimum size and error until the model fits `maxTriangles`. The viewer
 * never shows a close-up model over its own budget, so an oversized one is worse than a coarser one.
 */
export async function fitTriangles(read, minSizeMeters, errorMeters, maxTriangles, cellMeters = 0, flat = false) {
  for (let k = 1; ; k *= 2) {
    const doc = await thinDocument(await read(), minSizeMeters * k, errorMeters * k, cellMeters, flat);
    let triangles = 0;
    for (const node of doc.getRoot().listNodes()) {
      for (const prim of node.getMesh()?.listPrimitives() ?? []) triangles += (prim.getIndices()?.getCount() ?? 0) / 3;
    }
    if (triangles <= maxTriangles || k >= 16) return doc;
  }
}

/** Drops objects too small to see at city scale, merges the rest per material, then simplifies. */
export async function thinDocument(doc, minSizeMeters, errorMeters = 0.3, cellMeters = 0, flat = false) {
  for (const node of doc.getRoot().listNodes()) {
    if (!node.getMesh()) continue;
    if (EFFECT_MESH.test(`${node.getName()} ${node.getMesh().getName()}`)) {
      node.setMesh(null);
      continue;
    }
    const { min, max } = getBounds(node);
    if (Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) < minSizeMeters) node.setMesh(null);
  }
  if (flat) await flattenColors(doc);
  await doc.transform(dedup(), flatten());
  if (cellMeters > 0) groupByCell(doc, cellMeters);
  await doc.transform(join({ keepNamed: false }), weld());
  await simplifyByMeters(doc, errorMeters);
  await doc.transform(prune());
  return doc;
}

/** Staged modules that a partial (--only) run did not replace. */
export function keptModules(staged, exported) {
  const ids = new Set(exported.map((m) => m.id));
  return staged.filter((m) => !ids.has(m.id));
}

async function main() {
  const { values: o } = parseArgs({
    options: {
      manifest: { type: 'string' },
      staging: { type: 'string' },
      p4k: { type: 'string', default: process.env.SC_DATA_P4K },
      starbreaker: { type: 'string', default: process.env.STARBREAKER_EXE },
      lod: { type: 'string', default: '3' },
      'detail-regex': { type: 'string' },
      'detail-lod': { type: 'string', default: '2' },
      'min-size': { type: 'string', default: '2.5' },
      containers: { type: 'string' },
      textured: { type: 'boolean', default: false },
      'no-root': { type: 'boolean', default: false },
      only: { type: 'string' },
      'max-triangles': { type: 'string', default: '1500000' },
      'root-min-size': { type: 'string', default: '8' },
      'root-error': { type: 'string', default: '2' },
      error: { type: 'string', default: '0.3' },
    },
  });
  if (!o.manifest || !o.staging || !o.p4k || !o.starbreaker) {
    throw new Error('--manifest, --staging, --p4k and --starbreaker are required');
  }
  const manifest = JSON.parse(await fs.readFile(o.manifest, 'utf8'));
  assertNotGameData(o.staging);
  if (o.containers) {
    const { placements, missing } = await walkContainers(o.containers, manifest.socpakPath);
    if (missing.length) console.warn(`[walk] ${missing.length} containers not extracted, e.g. ${missing.slice(0, 3).join(', ')}`);
    const category = manifest.modules[0]?.category;
    manifest.modules = modulesFromPlacements(placements, category);
    // The root container's own meshes (the ground slabs, tunnels and walls) are not a child of anything.
    if (manifest.socpakPath && !o['no-root']) {
      const socpak = p4kPattern(manifest.socpakPath);
      manifest.modules.unshift({
        id: ROOT_ID, assetPath: ROOT_ID, socpak, position: [0, 0, 0], rotationQuat: [0, 0, 0, 1], scale: 1, category,
      });
    }
  }
  if (o.only) manifest.modules = manifest.modules.filter((m) => new RegExp(o.only, 'i').test(m.id));
  const socpakOf = new Map(manifest.modules.map((m) => [m.assetPath, m.socpak]));
  const rawDir = path.join(o.staging, 'raw-modules', 'v1');
  const poiDir = path.join(o.staging, 'pois', path.basename(path.dirname(path.resolve(o.manifest))));
  await fs.mkdir(rawDir, { recursive: true });
  await fs.mkdir(poiDir, { recursive: true });

  const detail = o['detail-regex'] ? new RegExp(o['detail-regex'], 'i') : null;
  const queue = [...containersOf(manifest.modules)];
  const exported = new Map();
  const worker = async () => {
    for (let item = queue.pop(); item; item = queue.pop()) {
      const [asset, id] = item;
      // Named after the asset: a repeat's id (hab-02) can equal another container's own name.
      const name = path.basename(asset, '.glb');
      const out = path.join(rawDir, `${name}.glb`);
      const lod = detail?.test(id) ? o['detail-lod'] : o.lod;
      const socpak = socpakOf.get(asset) ?? `${id.replace(/-/g, '_')}.socpak`;
      const interior = /_int(_|\.|$)|_floor|_room|^(?!.*_ext).*_(hosp|habs)/i.test(socpak);
      try {
        await run(
          o.starbreaker,
          ['socpak', 'export', '--p4k', o.p4k, '--kind', 'bundled', '--materials', 'textures', '--lod', lod,
            '--mip', '3', '--no-attachments', ...(interior || o.containers ? [] : ['--no-interior']), '--no-lights',
            socpak, out],
          { maxBuffer: 64 * 1024 * 1024 },
        );
        if ((await fs.stat(out)).size === 0) throw new Error('empty export');
      } catch (error) {
        console.warn(`[skip] ${socpak}: ${String(error.message).split('\n')[0]}`);
        continue;
      }
      exported.set(asset, `v1/${name}.glb`);
      console.log(`[export lod ${lod}] ${id}`);
    }
  };
  await Promise.all([worker(), worker(), worker()]);

  const files = [...exported.values()].map((f) => path.join(o.staging, 'raw-modules', f));
  if (files.length === 0) throw new Error('Nothing was exported; the staged manifest is unchanged.');
  await embedTexturesInGlbs({
    inputs: files, inPlace: true, maxRes: 256, p4kPath: o.p4k, starbreakerPath: o.starbreaker,
  });

  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
  for (const file of files) {
    const root = path.basename(file, '.glb') === ROOT_ID;
    const minSize = Number(root ? o['root-min-size'] : o['min-size']);
    const error = Number(root ? o['root-error'] : o.error);
    const doc = o.textured
      ? await fitTriangles(() => io.read(file), minSize, error, Number(o['max-triangles']))
      : await thinDocument(await io.read(file), minSize, error, root ? 4000 : 0, true);
    await io.write(file, doc);
  }

  // Containers with nothing to draw are dropped along with their placements.
  const drawn = new Set();
  for (const [asset, rel] of exported) {
    const doc = await io.read(path.join(o.staging, 'raw-modules', rel));
    if (doc.getRoot().listMeshes().length) drawn.add(asset);
  }
  const modules = manifest.modules
    .filter((m) => drawn.has(m.assetPath))
    .map(({ lodPaths: _old, socpak: _socpak, ...m }) => ({ ...m, assetPath: exported.get(m.assetPath) }));
  const outFile = path.join(poiDir, 'manifest.json');
  if (o.only) {
    // The modules this run did not export stay as they are staged.
    const staged = await fs.readFile(outFile, 'utf8').then(JSON.parse, (err) => {
      if (err.code === 'ENOENT') return { modules: [] };
      throw err;
    });
    modules.unshift(...keptModules(staged.modules, modules));
  }
  await fs.writeFile(outFile, `${JSON.stringify({ ...manifest, modules }, null, 2)}\n`);
  console.log(`[done] ${files.length} containers for ${modules.length} placements -> ${o.staging}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();

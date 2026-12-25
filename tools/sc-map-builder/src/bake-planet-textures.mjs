#!/usr/bin/env node
/**
 * Makes orbit textures for the planets and moons the game has no picture of (Pyro, Nyx I), from
 * their climate and height maps and the colour table of their terrain. An approximation: it has the
 * right colours in the right regions, not the exact look of the game.
 *
 *   node src/bake-planet-textures.mjs --terrain <pack dir with terrain/index.json>
 *     --maps <dir with the extracted planet maps as .png> --output <planets dir> --bodies pyro1,pyro2
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { loadOptionalSharp } from './optimize-glb.mjs';

const WIDTH = 2048;
const HEIGHT = 1024;
/** Light from the upper left, as on printed relief maps. */
const RELIEF = 3;

/** Colour of a climate: `x` and `y` in 0..1 are the two climate channels, the table is RGBA. */
export function climateColor(table, size, x, y) {
  const at = (v) => Math.min(size - 1, Math.max(0, Math.round(v * (size - 1))));
  const i = (at(y) * size + at(x)) * 4;
  return [table[i], table[i + 1], table[i + 2]];
}

async function findMaps(dir) {
  const maps = new Map();
  for (const e of await fs.readdir(dir, { recursive: true, withFileTypes: true })) {
    if (e.isFile() && e.name.endsWith('.png')) maps.set(e.name.slice(0, -4).toLowerCase(), path.join(e.parentPath, e.name));
  }
  return maps;
}

async function main() {
  const { values: o } = parseArgs({
    options: { terrain: { type: 'string' }, maps: { type: 'string' }, output: { type: 'string' }, bodies: { type: 'string' } },
  });
  if (!o.terrain || !o.maps || !o.output || !o.bodies) throw new Error('--terrain, --maps, --output and --bodies are required');
  const sharp = await loadOptionalSharp();
  if (!sharp) throw new Error('Optional "sharp" is needed: npm install --no-save sharp');
  const maps = await findMaps(o.maps);
  const { bodies } = JSON.parse(await fs.readFile(path.join(o.terrain, 'terrain/index.json'), 'utf8'));
  await fs.mkdir(o.output, { recursive: true });

  const pixels = (file) => sharp(file).removeAlpha().resize(WIDTH, HEIGHT, { fit: 'fill' }).raw().toBuffer();
  for (const id of o.bodies.split(',').map((s) => s.trim()).filter(Boolean)) {
    const out = Buffer.alloc(WIDTH * HEIGHT * 3);
    const clouds = maps.get(`${id}_cloud_global`);
    const gradient = maps.get(`${id}_cloud_tint_gradient`);
    const climate = maps.get(`${id}_clim`) ?? maps.get(`${id}_global_clim`);
    if (climate && bodies[id]) {
      const meta = JSON.parse(await fs.readFile(path.join(o.terrain, bodies[id].json), 'utf8'));
      const bin = await fs.readFile(path.join(o.terrain, bodies[id].bin));
      const { byteOffset, byteLength } = meta.luts.nearColorGloss;
      const table = bin.subarray(byteOffset, byteOffset + byteLength);
      const { width: w, height: h } = meta.heightmap;
      const heightAt = (x, y) =>
        bin.readUInt16LE(meta.heightmap.byteOffset + (Math.min(h - 1, Math.max(0, y)) * w + ((x + w) % w)) * 2) / 65535;
      const clim = await pixels(climate);
      for (let y = 0; y < HEIGHT; y++) {
        for (let x = 0; x < WIDTH; x++) {
          const i = (y * WIDTH + x) * 3;
          const hx = Math.floor((x / WIDTH) * w);
          const hy = Math.floor((y / HEIGHT) * h);
          const slope = heightAt(hx + 1, hy + 1) - heightAt(hx - 1, hy - 1);
          const light = Math.min(1.35, Math.max(0.6, 1 + slope * RELIEF));
          const rgb = climateColor(table, meta.luts.size, clim[i] / 255, clim[i + 1] / 255);
          for (let c = 0; c < 3; c++) out[i + c] = Math.min(255, rgb[c] * light);
        }
      }
    } else if (clouds && gradient) {
      // Gas giant: cloud density picks the tint.
      const { data: tint, info } = await sharp(gradient).removeAlpha().raw().toBuffer({ resolveWithObject: true });
      const cloud = await pixels(clouds);
      for (let i = 0; i < out.length; i += 3) {
        const t = Math.round((cloud[i] / 255) * (info.width - 1)) * 3;
        const light = 0.75 + (cloud[i + 1] / 255) * 0.5;
        for (let c = 0; c < 3; c++) out[i + c] = Math.min(255, tint[t + c] * light);
      }
    } else {
      console.warn(`[skip] ${id}: no climate or cloud map found`);
      continue;
    }
    await sharp(out, { raw: { width: WIDTH, height: HEIGHT, channels: 3 } }).blur(0.7).png().toFile(path.join(o.output, `${id}.png`));
    console.log(`[ok] ${id}.png`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) await main();

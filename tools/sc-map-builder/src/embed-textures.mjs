#!/usr/bin/env node
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { loadOptionalSharp } from './optimize-glb.mjs';
import { escapeRegex, p4kStamp } from './socpak.mjs';

const DEFAULT_CACHE_DIR = path.join(os.tmpdir(), 'orb-sc-texture-cache');
const DEFAULT_MAX_RES = 512;
const REGEX_CHUNK_SIZE = 60;

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

function toPosix(p) {
  return p.replace(/\\/g, '/');
}

/**
 * Normalizes a CryEngine texture reference from `material.extras` (e.g.
 * `Objects/foo/bar_diff.tif` or `Data\\Objects\\foo\\bar_diff.dds`) to a
 * lowercase POSIX stem relative to `Data/` with no extension.
 *
 * Returns `null` for empty/placeholder/virtual references.
 */
export function normalizeTextureStem(rawPath) {
  if (!rawPath || typeof rawPath !== 'string') return null;
  let cleaned = toPosix(rawPath.trim()).replace(/^\/+/, '');
  if (!cleaned || cleaned.startsWith('$')) return null;
  cleaned = cleaned.replace(/^data\//i, '');
  cleaned = cleaned.replace(/\.(tif|tiff|dds|png|jpg|jpeg|webp)(\.\d+)?$/i, '');
  cleaned = cleaned.replace(/\/+/g, '/').replace(/^\/+|\/+$/g, '');
  if (!cleaned) return null;
  return cleaned.toLowerCase();
}

/**
 * Extracts referenced texture stems from a glTF-Transform Material's `extras`
 * metadata written by `starbreaker.exe socpak export`.
 */
function readMaterialTextureRefs(mat, includeNormals) {
  const extras = mat.getExtras();
  if (!extras || typeof extras !== 'object') {
    return { diffuse: null, normal: null };
  }

  let diffuseRaw =
    typeof extras.diffuse_tex === 'string' ? extras.diffuse_tex : null;
  let normalRaw =
    includeNormals && typeof extras.normal_tex === 'string'
      ? extras.normal_tex
      : null;

  const slots = extras.semantic?.texture_slots;
  if (Array.isArray(slots)) {
    for (const slot of slots) {
      if (!slot || typeof slot !== 'object' || slot.is_virtual) continue;
      if (!diffuseRaw && slot.role === 'base_color' && typeof slot.path === 'string') {
        diffuseRaw = slot.path;
      }
      if (
        includeNormals &&
        !normalRaw &&
        (slot.role === 'normal_gloss' || slot.role === 'normal') &&
        typeof slot.path === 'string'
      ) {
        normalRaw = slot.path;
      }
    }
  }

  return {
    diffuse: normalizeTextureStem(diffuseRaw),
    normal: includeNormals ? normalizeTextureStem(normalRaw) : null,
  };
}

async function exists(targetPath) {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function walkPngFiles(dir) {
  const index = new Map();
  if (!(await exists(dir))) return index;

  const resolvedRoot = path.resolve(dir);
  const stack = [resolvedRoot];
  while (stack.length > 0) {
    const current = stack.pop();
    let entries;
    try {
      entries = await fs.readdir(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile() && /\.(png|webp|jpe?g)$/i.test(entry.name)) {
        const rel = toPosix(path.relative(resolvedRoot, full));
        const stem = normalizeTextureStem(rel);
        if (stem && !index.has(stem)) {
          index.set(stem, full);
        }
      }
    }
  }
  return index;
}

function runStarbreakerExtract({ starbreakerPath, p4kPath, outputDir, regex }) {
  return new Promise((resolve, reject) => {
    const args = [
      'p4k',
      'extract',
      '--p4k',
      p4kPath,
      '-o',
      outputDir,
      '--regex',
      regex,
      '--convert',
      'dds-png',
    ];
    const child = spawn(starbreakerPath, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(
          new Error(
            `starbreaker exited with code ${code}${stderr ? `: ${stderr.trim()}` : ''}`,
          ),
        );
      }
    });
  });
}

async function extractMissingTextures({
  stems,
  starbreakerPath,
  p4kPath,
  cacheDir,
}) {
  if (stems.length === 0) return;
  await fs.mkdir(cacheDir, { recursive: true });

  // Split into safe regex chunks so we never hit OS command-line length limits.
  for (let i = 0; i < stems.length; i += REGEX_CHUNK_SIZE) {
    const chunk = stems.slice(i, i + REGEX_CHUNK_SIZE);
    const alternation = chunk.map((s) => escapeRegex(s.replace(/\//g, '\\'))).join('|');
    const alternationPosix = chunk.map((s) => escapeRegex(s)).join('|');
    const regex = `(?i)^data[/\\\\](?:${alternation}|${alternationPosix})\\.dds(?:\\.\\d+)?$`;
    console.log(
      `[extract] Batch ${Math.floor(i / REGEX_CHUNK_SIZE) + 1}/${Math.ceil(stems.length / REGEX_CHUNK_SIZE)}: requesting ${chunk.length} texture(s) from Data.p4k...`,
    );
    await runStarbreakerExtract({
      starbreakerPath,
      p4kPath,
      outputDir: cacheDir,
      regex,
    });
  }
}

async function prepareImageBytes(filePath, sharp, maxRes) {
  const raw = await fs.readFile(filePath);
  const ext = path.extname(filePath).toLowerCase();
  const fallbackMime =
    ext === '.webp'
      ? 'image/webp'
      : ext === '.jpg' || ext === '.jpeg'
        ? 'image/jpeg'
        : 'image/png';

  if (!sharp) {
    return { bytes: new Uint8Array(raw), mimeType: fallbackMime };
  }

  try {
    let pipeline = sharp(raw);
    const meta = await pipeline.metadata();
    if (
      (meta.width && meta.width > maxRes) ||
      (meta.height && meta.height > maxRes)
    ) {
      pipeline = pipeline.resize({
        width: maxRes,
        height: maxRes,
        fit: 'inside',
        withoutEnlargement: true,
      });
    }
    const out = await pipeline.webp({ quality: 82 }).toBuffer();
    return { bytes: new Uint8Array(out), mimeType: 'image/webp' };
  } catch {
    return { bytes: new Uint8Array(raw), mimeType: fallbackMime };
  }
}

/** A file itself, or every .glb below a folder. */
async function findGlbFiles(input) {
  if (!(await fs.stat(input)).isDirectory()) return [input];
  const names = await fs.readdir(input, { recursive: true });
  return names.filter((n) => /\.glb$/i.test(n)).sort().map((n) => path.join(input, n));
}

/**
 * Embeds Star Citizen textures referenced by `material.extras` into one or more
 * `.glb` files produced by `starbreaker.exe socpak export`.
 */
export async function embedTexturesInGlbs({
  inputs,
  outDir = null,
  inPlace = false,
  p4kPath = null,
  starbreakerPath = null,
  textureDir = null,
  cacheDir = DEFAULT_CACHE_DIR,
  maxRes = DEFAULT_MAX_RES,
  includeNormals = false,
}) {
  if (!Array.isArray(inputs) || inputs.length === 0) {
    throw new Error('At least one input .glb file is required.');
  }

  const files = [];
  for (const input of inputs) files.push(...(await findGlbFiles(input)));
  if (files.length === 0) {
    console.log(`[skip] No .glb files in ${inputs.join(', ')}`);
    return [];
  }
  if (p4kPath) cacheDir = path.join(cacheDir, p4kStamp(p4kPath));

  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
  const sharp = await loadOptionalSharp();
  if (!sharp) {
    console.log(
      '[info] Optional "sharp" not installed; embedding extracted PNG textures without resizing/WebP conversion.',
    );
  }

  // 1. Load all documents and collect unique referenced texture stems
  const loaded = [];
  const neededStems = new Set();

  for (const inputPath of files) {
    const absInput = path.resolve(inputPath);
    const stat = await fs.stat(absInput);
    const doc = await io.read(absInput);
    const root = doc.getRoot();
    const materials = root.listMaterials();
    const refs = materials.map((mat) => ({
      mat,
      ...readMaterialTextureRefs(mat, includeNormals),
    }));
    // Slots that already hold a texture are never replaced, so they need nothing.
    for (const r of refs) {
      if (r.mat.getBaseColorTexture()) r.diffuse = null;
      if (r.mat.getNormalTexture()) r.normal = null;
      if (r.diffuse) neededStems.add(r.diffuse);
      if (r.normal) neededStems.add(r.normal);
    }
    loaded.push({
      inputPath: absInput,
      inputBytes: stat.size,
      doc,
      refs,
    });
  }

  console.log(
    `[scan] ${loaded.length} GLB file(s) | ${neededStems.size} texture(s) still to embed.`,
  );

  // 2. Index existing extracted textures from textureDir + cacheDir
  const searchDirs = [textureDir, cacheDir].filter(Boolean);
  let textureIndex = new Map();
  for (const dir of searchDirs) {
    const found = await walkPngFiles(dir);
    for (const [stem, file] of found.entries()) {
      if (!textureIndex.has(stem)) textureIndex.set(stem, file);
    }
  }

  // 3. Extract any missing textures in batched Data.p4k scans
  const missingBefore = Array.from(neededStems).filter(
    (stem) => !textureIndex.has(stem),
  );
  if (missingBefore.length > 0 && p4kPath && starbreakerPath) {
    await extractMissingTextures({
      stems: missingBefore,
      starbreakerPath,
      p4kPath,
      cacheDir,
    });
    const freshlyExtracted = await walkPngFiles(cacheDir);
    for (const [stem, file] of freshlyExtracted.entries()) {
      if (!textureIndex.has(stem)) textureIndex.set(stem, file);
    }
  } else if (missingBefore.length > 0) {
    console.warn(
      `[warn] ${missingBefore.length} texture(s) not found in local cache and --p4k/--starbreaker not provided.`,
    );
  }

  // 4. Encode and attach textures per GLB (deduplicating images within each doc)
  const missingAfter = new Set();
  const preparedCache = new Map(); // stem -> Promise<{ bytes, mimeType }>
  const results = [];

  for (const item of loaded) {
    const docTextures = new Map(); // stem -> glTF Texture
    let embeddedCount = 0;

    const getOrCreateTexture = async (stem) => {
      if (docTextures.has(stem)) return docTextures.get(stem);
      const filePath = textureIndex.get(stem);
      if (!filePath) {
        missingAfter.add(stem);
        return null;
      }
      if (!preparedCache.has(stem)) {
        preparedCache.set(stem, prepareImageBytes(filePath, sharp, maxRes));
      }
      const { bytes, mimeType } = await preparedCache.get(stem);
      const tex = item.doc
        .createTexture(path.basename(stem))
        .setImage(bytes)
        .setMimeType(mimeType);
      docTextures.set(stem, tex);
      return tex;
    };

    for (const { mat, diffuse, normal } of item.refs) {
      if (diffuse && !mat.getBaseColorTexture()) {
        const tex = await getOrCreateTexture(diffuse);
        if (tex) {
          mat.setBaseColorTexture(tex);
          embeddedCount++;
        }
      }
      if (includeNormals && normal && !mat.getNormalTexture()) {
        const tex = await getOrCreateTexture(normal);
        if (tex) {
          mat.setNormalTexture(tex);
          embeddedCount++;
        }
      }
    }

    let outputPath = item.inputPath;
    if (!inPlace) {
      if (outDir) {
        outputPath = path.join(path.resolve(outDir), path.basename(item.inputPath));
      } else {
        const ext = path.extname(item.inputPath);
        outputPath = item.inputPath.slice(0, -ext.length) + '.textured' + ext;
      }
    }
    // Nothing bound in place: the file already is the result, so leave it untouched.
    if (embeddedCount > 0 || outputPath !== item.inputPath) {
      await fs.mkdir(path.dirname(outputPath), { recursive: true });
      await io.write(outputPath, item.doc);
    }
    const outStat = await fs.stat(outputPath);

    console.log(
      `[ok] ${path.basename(item.inputPath)} -> ${path.basename(outputPath)} | ${docTextures.size} unique image(s), ${embeddedCount} slot(s) bound | ${formatBytes(item.inputBytes)} -> ${formatBytes(outStat.size)}`,
    );
    results.push({
      inputPath: item.inputPath,
      outputPath,
      uniqueImages: docTextures.size,
      boundSlots: embeddedCount,
      inputBytes: item.inputBytes,
      outputBytes: outStat.size,
    });
  }

  if (missingAfter.size > 0) {
    const sample = Array.from(missingAfter).slice(0, 5);
    console.warn(
      `[warn] ${missingAfter.size} referenced texture(s) could not be resolved. Sample:\n  - ${sample.join('\n  - ')}`,
    );
  }

  return results;
}

function printHelp() {
  console.log(`ORB SC Texture Embedder (pairs with starbreaker.exe socpak export)

Usage:
  node src/embed-textures.mjs [options] <file.glb | folder> [...]

Options:
  --p4k <path>           Path to Star Citizen Data.p4k (required to auto-extract missing textures)
  --starbreaker <path>   Path to starbreaker.exe (required with --p4k)
  --texture-dir <dir>    Optional folder of already-extracted PNG/WebP textures (Data/ relative)
  --cache-dir <dir>      Shared extraction cache folder (default: <tmp>/orb-sc-texture-cache)
  --out-dir <dir>        Write updated GLBs to this folder (default: <name>.textured.glb)
  --in-place             Overwrite the input GLB files directly
  --max-res <px>         Max texture dimension when sharp is installed (default: 512)
  --normals              Also embed normal/ddna textures (increases pack size)
  -h, --help             Show this help text

Notes:
  starbreaker.exe socpak export records original .tif texture paths in each
  material's extras instead of embedding image bytes. This tool reads those
  references, extracts matching .dds files via starbreaker.exe --convert dds-png
  in batched Data.p4k scans, optionally resizes/WebP-encodes them with sharp, and
  embeds them into the GLB before running build-pack.mjs.
`);
}

function parseArgs(argv) {
  const opts = {
    inputs: [],
    p4kPath: process.env.SC_DATA_P4K || null,
    starbreakerPath: process.env.STARBREAKER_EXE || null,
    textureDir: null,
    cacheDir: DEFAULT_CACHE_DIR,
    outDir: null,
    inPlace: false,
    maxRes: DEFAULT_MAX_RES,
    includeNormals: false,
    help: false,
  };

  const readVal = (flag, idx) => {
    const val = argv[idx + 1];
    if (val === undefined || val.startsWith('--')) {
      throw new Error(`Missing value for ${flag}`);
    }
    return val;
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      opts.help = true;
    } else if (arg === '--p4k') {
      opts.p4kPath = readVal(arg, i++);
    } else if (arg.startsWith('--p4k=')) {
      opts.p4kPath = arg.slice('--p4k='.length);
    } else if (arg === '--starbreaker') {
      opts.starbreakerPath = readVal(arg, i++);
    } else if (arg.startsWith('--starbreaker=')) {
      opts.starbreakerPath = arg.slice('--starbreaker='.length);
    } else if (arg === '--texture-dir') {
      opts.textureDir = readVal(arg, i++);
    } else if (arg.startsWith('--texture-dir=')) {
      opts.textureDir = arg.slice('--texture-dir='.length);
    } else if (arg === '--cache-dir') {
      opts.cacheDir = readVal(arg, i++);
    } else if (arg.startsWith('--cache-dir=')) {
      opts.cacheDir = arg.slice('--cache-dir='.length);
    } else if (arg === '--out-dir') {
      opts.outDir = readVal(arg, i++);
    } else if (arg.startsWith('--out-dir=')) {
      opts.outDir = arg.slice('--out-dir='.length);
    } else if (arg === '--in-place') {
      opts.inPlace = true;
    } else if (arg === '--max-res') {
      opts.maxRes = Number(readVal(arg, i++));
    } else if (arg.startsWith('--max-res=')) {
      opts.maxRes = Number(arg.slice('--max-res='.length));
    } else if (arg === '--normals') {
      opts.includeNormals = true;
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      opts.inputs.push(arg);
    }
  }

  if (!Number.isFinite(opts.maxRes) || opts.maxRes < 64) {
    throw new Error('--max-res must be a number >= 64.');
  }

  return opts;
}

const isMain =
  process.argv[1] &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isMain) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    if (opts.help || opts.inputs.length === 0) {
      printHelp();
      process.exit(opts.help ? 0 : 1);
    }
    await embedTexturesInGlbs(opts);
  } catch (err) {
    console.error(`[error] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

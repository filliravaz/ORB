import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import {
  dedup,
  meshopt,
  prune,
  quantize,
  textureCompress,
  weld,
} from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';

export const TEXTURE_MODES = new Set(['none', 'low', 'standard']);

const TEXTURE_PRESETS = {
  low: { maxSize: 512, quality: 72 },
  standard: { maxSize: 1024, quality: 82 },
};

let sharpLoadPromise = null;
let ioPromise = null;

/**
 * Dynamically loads optional `sharp` if installed by the operator.
 * Returns `null` when unavailable so JSON and geometry-only GLB builds
 * work cleanly without native image-processing dependencies.
 */
export async function loadOptionalSharp() {
  if (!sharpLoadPromise) {
    sharpLoadPromise = import('sharp')
      .then((mod) => mod.default ?? mod)
      .catch(() => null);
  }
  return sharpLoadPromise;
}

async function getNodeIO() {
  if (!ioPromise) {
    ioPromise = (async () => {
      await Promise.all([MeshoptEncoder.ready, MeshoptDecoder.ready]);
      const io = new NodeIO()
        .registerExtensions(ALL_EXTENSIONS)
        .registerDependencies({
          'meshopt.encoder': MeshoptEncoder,
          'meshopt.decoder': MeshoptDecoder,
        });
      return io;
    })();
  }
  return ioPromise;
}

/**
 * Computes a 12-character lowercase hex SHA-256 content hash.
 * @param {Uint8Array | Buffer} bytes
 * @returns {string}
 */
export function computeShortHash(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 12);
}

/**
 * Removes all embedded textures, UV attributes, and extra materials,
 * leaving a single lightweight untextured base material for Holo/Clay rendering.
 */
function stripTexturesAndMaterials(document) {
  const root = document.getRoot();
  const baseMat = document
    .createMaterial('orb_geometry_base')
    .setBaseColorFactor([0.55, 0.62, 0.7, 1.0])
    .setMetallicFactor(0.1)
    .setRoughnessFactor(0.85);

  const oldMaterials = root.listMaterials().filter((m) => m !== baseMat);
  for (const mesh of root.listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      prim.setMaterial(baseMat);
      for (const semantic of prim.listSemantics()) {
        if (semantic.startsWith('TEXCOORD_')) {
          prim.setAttribute(semantic, null);
        }
      }
    }
  }

  for (const mat of oldMaterials) {
    mat.dispose();
  }
  for (const tex of root.listTextures()) {
    tex.dispose();
  }
}

/**
 * Runs the optimization pipeline on an in-memory glTF-Transform `Document`.
 */
export async function optimizeGlbDocument(
  document,
  { textures = 'none', sharp = null, onWarning = null } = {},
) {
  if (!TEXTURE_MODES.has(textures)) {
    throw new Error(
      `Invalid --textures mode "${textures}". Expected one of: none, low, standard`,
    );
  }

  await MeshoptEncoder.ready;

  if (textures === 'none') {
    stripTexturesAndMaterials(document);
  } else if (document.getRoot().listTextures().length > 0) {
    if (sharp) {
      const preset = TEXTURE_PRESETS[textures];
      await document.transform(
        textureCompress({
          encoder: sharp,
          targetFormat: 'webp',
          resize: [preset.maxSize, preset.maxSize],
          quality: preset.quality,
        }),
      );
    } else if (typeof onWarning === 'function') {
      onWarning(
        `Optional dependency "sharp" is not installed; skipping texture resize/WebP encoding for --textures ${textures}. Install it with "npm install --no-save sharp" in tools/sc-map-builder/.`,
      );
    }
  }

  await document.transform(
    dedup(),
    prune(),
    weld(),
    quantize(),
    meshopt({ encoder: MeshoptEncoder, level: 'medium' }),
  );

  return document;
}

/**
 * Reads a raw `.glb` or `.gltf` file, optimizes it, hashes the output bytes
 * (12-char SHA-256), and writes it to `<outputDir>/modules/<hash>.glb` for
 * cross-POI deduplication and immutable caching.
 */
export async function optimizeGlbFile(
  inputPath,
  outputDir,
  { textures = 'none', sharp = undefined, onWarning = null } = {},
) {
  const io = await getNodeIO();
  const stat = await fs.stat(inputPath);
  const resolvedSharp = sharp === undefined ? await loadOptionalSharp() : sharp;

  const document = await io.read(inputPath);
  await optimizeGlbDocument(document, {
    textures,
    sharp: resolvedSharp,
    onWarning,
  });

  const glbBytes = await io.writeBinary(document);
  const hash = computeShortHash(glbBytes);
  const assetPath = `modules/${hash}.glb`;
  const modulesDir = path.join(outputDir, 'modules');
  const outputPath = path.join(modulesDir, `${hash}.glb`);

  await fs.mkdir(modulesDir, { recursive: true });

  let deduplicated = false;
  try {
    await fs.access(outputPath);
    deduplicated = true;
  } catch {
    await fs.writeFile(outputPath, glbBytes);
  }

  return {
    hash,
    assetPath,
    outputPath,
    originalBytes: stat.size,
    optimizedBytes: glbBytes.byteLength,
    deduplicated,
  };
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

async function runCli(argv) {
  const positional = [];
  let textures = 'none';

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--textures') {
      textures = argv[++i] ?? '';
    } else if (arg.startsWith('--textures=')) {
      textures = arg.slice('--textures='.length);
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: node src/optimize-glb.mjs <input.glb|gltf> <outputDir> [--textures none|low|standard]',
      );
      return;
    } else {
      positional.push(arg);
    }
  }

  if (positional.length < 2) {
    throw new Error(
      'Usage: node src/optimize-glb.mjs <input.glb|gltf> <outputDir> [--textures none|low|standard]',
    );
  }

  const [inputPath, outputDir] = positional.map((p) => path.resolve(p));
  const warnings = new Set();
  const result = await optimizeGlbFile(inputPath, outputDir, {
    textures,
    onWarning: (msg) => {
      if (!warnings.has(msg)) {
        warnings.add(msg);
        console.warn(`[warn] ${msg}`);
      }
    },
  });

  const tag = result.deduplicated ? ' (deduplicated, existing file kept)' : '';
  console.log(
    `[ok] ${result.assetPath}: ${formatBytes(result.originalBytes)} -> ${formatBytes(result.optimizedBytes)}${tag}`,
  );
}

const isEntry =
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntry) {
  runCli(process.argv.slice(2)).catch((err) => {
    console.error(`[error] ${err.message}`);
    process.exit(1);
  });
}

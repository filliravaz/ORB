import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import {
  cloneDocument,
  dedup,
  meshopt,
  prune,
  quantize,
  simplify,
  textureCompress,
  weld,
} from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';

export const TEXTURE_MODES = new Set(['none', 'low', 'standard']);

export const LOD_RATIOS = {
  mid: 0.35,
  far: 0.12,
};

export const DEFAULT_LOD_MIN_TRIANGLES = 250;

const PROXY_NAME_RE = /proxy/i;
const COLOR_TOL = 0.02;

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
 * Detects untextured shadow/physics proxy materials matching Loot Verse's rules:
 * - material name matches `/proxy/i`, OR
 * - untextured pure green `[0, 1, 0]` (OPAQUE), pure blue `[0, 0, 1]` (OPAQUE),
 *   or pure red `[1, 0, 0]` (BLEND or MASK).
 */
export function isProxyMaterial(material) {
  if (!material) return false;
  const name = material.getName?.() ?? '';
  if (PROXY_NAME_RE.test(name)) return true;

  // Textured materials are kept unless explicitly named *proxy*.
  if (material.getBaseColorTexture?.()) return false;

  const [r, g, b] = material.getBaseColorFactor?.() ?? [1, 1, 1, 1];
  const alphaMode = material.getAlphaMode?.() ?? 'OPAQUE';

  const isPureGreen = r <= COLOR_TOL && g >= 1 - COLOR_TOL && b <= COLOR_TOL;
  const isPureBlue = r <= COLOR_TOL && g <= COLOR_TOL && b >= 1 - COLOR_TOL;
  const isPureRed = r >= 1 - COLOR_TOL && g <= COLOR_TOL && b <= COLOR_TOL;

  if (alphaMode === 'OPAQUE' && (isPureGreen || isPureBlue)) return true;
  if ((alphaMode === 'BLEND' || alphaMode === 'MASK') && isPureRed) return true;
  return false;
}

/**
 * Removes primitives using shadow/physics proxy materials from a Document.
 * Returns the number of primitives stripped.
 */
export function stripProxyPrimitives(document) {
  const root = document.getRoot();
  let stripped = 0;

  for (const mesh of root.listMeshes()) {
    for (const prim of [...mesh.listPrimitives()]) {
      if (isProxyMaterial(prim.getMaterial())) {
        mesh.removePrimitive(prim);
        stripped += 1;
      }
    }
  }

  return stripped;
}

/**
 * Counts approximate triangle count across all mesh primitives in a Document.
 */
export function countDocumentTriangles(document) {
  let triangles = 0;
  for (const mesh of document.getRoot().listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      // TRIANGLES mode is 4 (glTF default).
      if (prim.getMode() !== 4) continue;
      const indices = prim.getIndices();
      const pos = prim.getAttribute('POSITION');
      const count = indices ? indices.getCount() : pos ? pos.getCount() : 0;
      triangles += Math.floor(count / 3);
    }
  }
  return triangles;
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

async function prepareGlbDocument(
  document,
  { textures = 'none', sharp = null, onWarning = null, stripProxies = true } = {},
) {
  if (!TEXTURE_MODES.has(textures)) {
    throw new Error(
      `Invalid --textures mode "${textures}". Expected one of: none, low, standard`,
    );
  }

  await MeshoptEncoder.ready;

  // Strip shadow/physics proxies before flattening materials for --textures none.
  const strippedProxies = stripProxies ? stripProxyPrimitives(document) : 0;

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

  await document.transform(dedup(), prune(), weld());
  return strippedProxies;
}

async function encodeGlbDocument(document, { simplifyRatio = null } = {}) {
  await MeshoptEncoder.ready;
  const transforms = [];
  if (simplifyRatio !== null && simplifyRatio > 0 && simplifyRatio < 1) {
    await MeshoptSimplifier.ready;
    transforms.push(
      simplify({
        simplifier: MeshoptSimplifier,
        ratio: simplifyRatio,
        error: 0.01,
      }),
    );
  }
  transforms.push(
    quantize(),
    meshopt({ encoder: MeshoptEncoder, level: 'medium' }),
  );
  await document.transform(...transforms);
  return document;
}

/**
 * Runs the optimization pipeline on an in-memory glTF-Transform `Document`.
 */
export async function optimizeGlbDocument(
  document,
  {
    textures = 'none',
    sharp = null,
    onWarning = null,
    stripProxies = true,
    simplifyRatio = null,
  } = {},
) {
  await prepareGlbDocument(document, {
    textures,
    sharp,
    onWarning,
    stripProxies,
  });
  return encodeGlbDocument(document, { simplifyRatio });
}

async function writeHashedModule(io, document, outputDir) {
  const glbBytes = await io.writeBinary(document);
  const hash = computeShortHash(glbBytes);
  const assetPath = `modules/${hash}.glb`;
  const modulesDir = path.join(outputDir, 'modules');
  const outputPath = path.join(modulesDir, `${hash}.glb`);

  await fs.mkdir(modulesDir, { recursive: true });

  let deduplicated = false;
  // A size mismatch means a damaged file from an interrupted run: write it again.
  if ((await fs.stat(outputPath).catch(() => null))?.size === glbBytes.byteLength) {
    deduplicated = true;
  } else {
    // Temp name + rename: workers producing the same bytes never expose a partial file.
    const temp = `${outputPath}.${crypto.randomUUID()}.tmp`;
    await fs.writeFile(temp, glbBytes);
    try {
      await fs.rename(temp, outputPath);
    } catch (err) {
      // Windows refuses to replace a file another worker just wrote and still holds.
      await fs.rm(temp, { force: true });
      await fs.access(outputPath).catch(() => Promise.reject(err));
    }
  }

  return {
    hash,
    assetPath,
    outputPath,
    optimizedBytes: glbBytes.byteLength,
    deduplicated,
  };
}

/**
 * Reads a raw `.glb` or `.gltf` file, optimizes it, hashes the output bytes
 * (12-char SHA-256), and writes it to `<outputDir>/modules/<hash>.glb` for
 * cross-POI deduplication and immutable caching.
 *
 * When `lods` is true and the stripped mesh has at least `lodMinTriangles`
 * triangles, also emits `mid` (~0.35 ratio) and `far` (~0.12 ratio) simplified
 * LOD files and returns `lodPaths: { far, mid, full }`.
 */
export async function optimizeGlbFile(
  inputPath,
  outputDir,
  {
    textures = 'none',
    sharp = undefined,
    onWarning = null,
    stripProxies = true,
    lods = false,
    lodMinTriangles = DEFAULT_LOD_MIN_TRIANGLES,
  } = {},
) {
  const io = await getNodeIO();
  const stat = await fs.stat(inputPath);
  const resolvedSharp = sharp === undefined ? await loadOptionalSharp() : sharp;

  const baseDoc = await io.read(inputPath);
  const strippedProxies = await prepareGlbDocument(baseDoc, {
    textures,
    sharp: resolvedSharp,
    onWarning,
    stripProxies,
  });
  const triangles = countDocumentTriangles(baseDoc);

  const shouldGenerateLods = Boolean(lods) && triangles >= lodMinTriangles;
  const midSource = shouldGenerateLods ? cloneDocument(baseDoc) : null;
  const farSource = shouldGenerateLods ? cloneDocument(baseDoc) : null;

  await encodeGlbDocument(baseDoc);
  const fullRes = await writeHashedModule(io, baseDoc, outputDir);
  let lodPaths;

  if (shouldGenerateLods) {
    await encodeGlbDocument(midSource, { simplifyRatio: LOD_RATIOS.mid });
    const midRes = await writeHashedModule(io, midSource, outputDir);

    await encodeGlbDocument(farSource, { simplifyRatio: LOD_RATIOS.far });
    const farRes = await writeHashedModule(io, farSource, outputDir);

    lodPaths = {
      full: fullRes.assetPath,
      mid: midRes.assetPath,
      far: farRes.assetPath,
    };
  }

  return {
    hash: fullRes.hash,
    assetPath: fullRes.assetPath,
    outputPath: fullRes.outputPath,
    originalBytes: stat.size,
    optimizedBytes: fullRes.optimizedBytes,
    deduplicated: fullRes.deduplicated,
    strippedProxies,
    triangles,
    ...(lodPaths ? { lodPaths } : {}),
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
  let lods = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--textures') {
      textures = argv[++i] ?? '';
    } else if (arg.startsWith('--textures=')) {
      textures = arg.slice('--textures='.length);
    } else if (arg === '--lods') {
      lods = true;
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: node src/optimize-glb.mjs <input.glb|gltf> <outputDir> [--textures none|low|standard] [--lods]',
      );
      return;
    } else {
      positional.push(arg);
    }
  }

  if (positional.length < 2) {
    throw new Error(
      'Usage: node src/optimize-glb.mjs <input.glb|gltf> <outputDir> [--textures none|low|standard] [--lods]',
    );
  }

  const [inputPath, outputDir] = positional.map((p) => path.resolve(p));
  const warnings = new Set();
  const result = await optimizeGlbFile(inputPath, outputDir, {
    textures,
    lods,
    onWarning: (msg) => {
      if (!warnings.has(msg)) {
        warnings.add(msg);
        console.warn(`[warn] ${msg}`);
      }
    },
  });

  const tag = result.deduplicated ? ' (deduplicated, existing file kept)' : '';
  const lodTag = result.lodPaths
    ? ` | lods: mid=${result.lodPaths.mid}, far=${result.lodPaths.far}`
    : '';
  console.log(
    `[ok] ${result.assetPath}: ${formatBytes(result.originalBytes)} -> ${formatBytes(result.optimizedBytes)}${tag}${lodTag}`,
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

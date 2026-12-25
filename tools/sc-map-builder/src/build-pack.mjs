#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  computeShortHash,
  loadOptionalSharp,
  TEXTURE_MODES,
} from './optimize-glb.mjs';
import { optimizeModules } from './module-pool.mjs';
import { addPoiFields, buildPoiIndex, poiCoverage } from './poi-index.mjs';
import {
  isSafeRelativePath,
  isTerrainAssetKey,
  VALID_TIERS,
  validateCatalog,
  validatePlanetAtmo,
  validatePoiIndex,
  validatePoiManifest,
  validateTerrainIndex,
  validateUniverseSystem,
} from './schemas.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const TOOL_ROOT = path.resolve(__dirname, '..');
const DEFAULT_OUTPUT_DIR = path.resolve(TOOL_ROOT, '../../map-assets');

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp']);
const MODEL_EXTS = new Set(['.glb', '.gltf']);
const VALID_PLANET_RES = new Set([512, 2048]);

function toPosix(relPath) {
  return relPath.split(path.sep).join('/');
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

async function exists(targetPath) {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function walkFiles(dir) {
  if (!(await exists(dir))) return [];
  const results = [];
  const entries = await fs.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await walkFiles(full)));
    } else if (entry.isFile()) {
      results.push(full);
    }
  }
  return results.sort();
}

async function readJsonFile(filePath) {
  const raw = await fs.readFile(filePath, 'utf8');
  return JSON.parse(raw);
}

async function writeJsonFile(filePath, data) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
}

/** For the large files: indentation would add about half to their size. */
async function writeCompactJsonFile(filePath, data) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, JSON.stringify(data), 'utf8');
}

function isWithinDir(baseDir, targetPath) {
  const rel = path.relative(path.resolve(baseDir), path.resolve(targetPath));
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function parseTiers(raw) {
  const tokens = raw
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (tokens.length === 0) {
    throw new Error('--tiers must specify at least one tier: universe, planets, terrain, pois');
  }
  const tiers = new Set();
  for (const token of tokens) {
    if (!VALID_TIERS.has(token)) {
      throw new Error(
        `Invalid tier "${token}". Expected a comma-separated subset of: universe, planets, terrain, pois`,
      );
    }
    tiers.add(token);
  }
  return tiers;
}

function printHelp() {
  console.log(`ORB SC Map Builder (standalone operator CLI)

Usage:
  node src/build-pack.mjs --input <stagingDir> [options]
  node src/build-pack.mjs --validate <packDir>
  node src/build-pack.mjs --upgrade <packDir> --output <dir>
  node src/build-pack.mjs --init-template <stagingDir>

Options:
  --input <dir>           Extracted staging folder (universe/, planets/, terrain/, pois/, raw-modules/)
  --output <dir>          Output pack directory (default: ../../map-assets)
  --game-version <str>    Star Citizen build tag recorded in catalog.json (default: "custom")
  --tiers <csv>           Comma-separated tiers: universe,planets,terrain,pois (default: "universe,planets,pois")
  --textures <mode>       Module texture mode: none | low | standard (default: "none")
  --lods                  Emit simplified mid/far LOD GLBs and record lodPaths in manifest.json
  --concurrency <n>       Parallel module workers (default: CPUs - 1, at most 8)
  --no-cache              Rebuild every module; neither read nor write .build-cache.json
  --planet-res <px>       Planet equirectangular max width: 512 | 2048 (default: 512)
  --report-coverage <file> Write POI numbers as JSON: types, unclassified, no coordinates, no 3D
  --upgrade <dir>         Classify the POIs of a v1 pack; writes catalog, index and universe JSON
                          to --output (required, may be the pack itself)
  --validate <dir>        Validate an existing map-assets/ pack and exit non-zero on errors
  --init-template <dir>   Create an empty staging folder structure with README.md
  -h, --help              Show this help text
`);
}

function parseConcurrency(value) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) {
    throw new Error(`Invalid --concurrency "${value}". Expected a whole number of at least 1`);
  }
  return n;
}

function parseArgs(argv) {
  const opts = {
    input: null,
    output: null,
    gameVersion: 'custom',
    tiers: 'universe,planets,pois',
    textures: 'none',
    lods: false,
    concurrency: undefined,
    cache: true,
    planetRes: 512,
    reportCoverage: null,
    upgrade: null,
    validate: null,
    initTemplate: null,
    help: false,
  };

  const readValue = (flag, idx) => {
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
    } else if (arg === '--input') {
      opts.input = readValue(arg, i++);
    } else if (arg.startsWith('--input=')) {
      opts.input = arg.slice('--input='.length);
    } else if (arg === '--output') {
      opts.output = readValue(arg, i++);
    } else if (arg.startsWith('--output=')) {
      opts.output = arg.slice('--output='.length);
    } else if (arg === '--game-version') {
      opts.gameVersion = readValue(arg, i++);
    } else if (arg.startsWith('--game-version=')) {
      opts.gameVersion = arg.slice('--game-version='.length);
    } else if (arg === '--tiers') {
      opts.tiers = readValue(arg, i++);
    } else if (arg.startsWith('--tiers=')) {
      opts.tiers = arg.slice('--tiers='.length);
    } else if (arg === '--textures') {
      opts.textures = readValue(arg, i++);
    } else if (arg.startsWith('--textures=')) {
      opts.textures = arg.slice('--textures='.length);
    } else if (arg === '--lods') {
      opts.lods = true;
    } else if (arg === '--concurrency') {
      opts.concurrency = parseConcurrency(readValue(arg, i++));
    } else if (arg.startsWith('--concurrency=')) {
      opts.concurrency = parseConcurrency(arg.slice('--concurrency='.length));
    } else if (arg === '--no-cache') {
      opts.cache = false;
    } else if (arg === '--planet-res') {
      opts.planetRes = Number(readValue(arg, i++));
    } else if (arg.startsWith('--planet-res=')) {
      opts.planetRes = Number(arg.slice('--planet-res='.length));
    } else if (arg === '--report-coverage') {
      opts.reportCoverage = readValue(arg, i++);
    } else if (arg.startsWith('--report-coverage=')) {
      opts.reportCoverage = arg.slice('--report-coverage='.length);
    } else if (arg === '--upgrade') {
      opts.upgrade = readValue(arg, i++);
    } else if (arg.startsWith('--upgrade=')) {
      opts.upgrade = arg.slice('--upgrade='.length);
    } else if (arg === '--validate') {
      opts.validate = readValue(arg, i++);
    } else if (arg.startsWith('--validate=')) {
      opts.validate = arg.slice('--validate='.length);
    } else if (arg === '--init-template') {
      opts.initTemplate = readValue(arg, i++);
    } else if (arg.startsWith('--init-template=')) {
      opts.initTemplate = arg.slice('--init-template='.length);
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  return opts;
}

/**
 * Initializes an empty operator staging directory with README instructions.
 * Never writes any Star Citizen or third-party assets.
 */
export async function initTemplate(targetDir) {
  const root = path.resolve(targetDir);
  const dirs = ['universe', 'planets', 'terrain', 'pois', 'raw-modules'];
  await Promise.all(dirs.map((d) => fs.mkdir(path.join(root, d), { recursive: true })));

  const readme = `# ORB Map Builder Staging Folder

Place locally extracted files from your own copy of Star Citizen (or your own
custom synthetic test data) into the folders below. Never commit these files to
the ORB repository.

## Folder Layout

- \`universe/<system-id>.json\`
  System hierarchy JSON matching \`UniverseSystemData\` in \`web/src/types/assets.ts\`:
  - \`id\`, \`name\`, optional \`scaleUnitMeters\`, optional \`star\`
  - \`bodies[]\`: planets, moons, stations, jumpPoints, asteroidBelts
  - \`pois[]\`: optional summary markers linking to detailed manifests

- \`planets/<relative-path>.png|.jpg|.webp\`
  Optional equirectangular planet/moon textures (convert \`.dds\` to \`.png\`/\`.webp\`
  first). Referenced from \`bodies[].texturePath\`, \`bodies[].textureUrl\`, or
  \`bodies[].textures.{lowRes,standard}\`.
  Optional \`planets/atmo.json\` for physical Rayleigh/Mie/absorption configs and
  \`planets/cc/*.png\` color-grading LUTs.

- \`terrain/index.json\` + terrain binary/JSON files
  Optional planetary terrain pack (\`--tiers terrain\`). Referenced body \`.json\`,
  \`.bin\`, \`eco_*\`, \`clim_*\`, \`ddn_*\`, and \`gtex\` assets are content-hashed into
  \`<output>/terrain/<name>.<sha256-12>.<ext>\` with rewritten index paths.

- \`raw-modules/<relative-path>.glb|.gltf\`
  Reusable building/interior meshes converted from \`.cgf\` via \`cgf-converter\`.
  \`sc-map-builder\` deduplicates, welds, quantizes, compresses with meshopt, and
  writes each unique file to \`<output>/modules/<sha256-12>.glb\`.

- \`pois/<poi-id>/manifest.json\`
  POI layout manifest matching \`PoiManifest\` in \`web/src/types/assets.ts\`:
  - \`id\`, \`name\`, \`systemId\`, optional \`referenceFrame\`
  - \`origin: { x, y, z }\`, \`boundingRadiusMeters\`, optional \`bounds\`
  - \`modules[]\`: instances with \`id\`, \`assetPath\`, \`position: [x, y, z]\`,
    optional \`rotationQuat: [x, y, z, w]\` or \`rotationEuler: [x, y, z]\`, \`scale\`
  - Optional \`terrain\`: \`{ path, width, height, sizeMeters, minHeight, maxHeight }\`
    paired with a raw little-endian \`Uint16Array\` file at \`pois/<poi-id>/terrain.bin\`.

  Each \`module.assetPath\` can reference a file relative to \`raw-modules/\`
  (e.g. \`station/hab_a.glb\`), relative to the POI folder, or an already-hashed
  \`modules/<hash>.glb\` staged in \`modules/\`.

## Build & Validate

\`\`\`bash
# Fast geometry-only Holo/Clay pack (default: --textures none)
node src/build-pack.mjs --input "${toPosix(root)}" --output ../../map-assets

# Validate the compiled pack
node src/build-pack.mjs --validate ../../map-assets
\`\`\`
`;

  await fs.writeFile(path.join(root, 'README.md'), readme, 'utf8');
  return root;
}

function rewriteBodyTextureRefs(body, planetPathMap) {
  const mapRef = (val) => {
    if (typeof val !== 'string') return val;
    const norm = val.replace(/\\/g, '/').replace(/^\/+/, '');
    return planetPathMap.get(norm) ?? planetPathMap.get(norm.toLowerCase()) ?? val;
  };

  if (body.texturePath) body.texturePath = mapRef(body.texturePath);
  if (body.textureUrl) body.textureUrl = mapRef(body.textureUrl);
  if (body.textures && typeof body.textures === 'object') {
    if (body.textures.lowRes) body.textures.lowRes = mapRef(body.textures.lowRes);
    if (body.textures.standard) body.textures.standard = mapRef(body.textures.standard);
  }
}

/**
 * Resolves a terrain index reference against either the pack root (`terrain/...`)
 * or the `terrain/` directory itself.
 */
function resolveTerrainRef(rootDir, terrainDir, ref) {
  const clean = ref.replace(/\\/g, '/').replace(/^\.?\//, '');
  const inTerrain = path.join(terrainDir, clean);
  const inRoot = path.join(rootDir, clean);
  return { clean, inTerrain, inRoot };
}

async function copyHashedTerrainFile(absSrc, outputRoot, cache) {
  const resolved = path.resolve(absSrc);
  if (cache.has(resolved)) return cache.get(resolved);

  const bytes = await fs.readFile(resolved);
  const hash = computeShortHash(bytes);
  const ext = path.extname(resolved);
  const base = path.basename(resolved, ext);
  // Strip any existing 12-char hash suffix to avoid double-hashing.
  const cleanBase = base.replace(/[._][a-f0-9]{12}$/i, '');
  const outName = `${cleanBase}.${hash}${ext}`;
  const outRel = `terrain/${outName}`;
  const outAbs = path.join(outputRoot, outRel);

  await fs.mkdir(path.dirname(outAbs), { recursive: true });
  if (!(await exists(outAbs))) {
    await fs.writeFile(outAbs, bytes);
  }
  cache.set(resolved, outRel);
  return outRel;
}

/** Catalog of the pack that is already in the output folder, or null. */
async function readPreviousCatalog(outputRoot) {
  const file = path.join(outputRoot, 'catalog.json');
  if (!(await exists(file))) return null;
  // Building on without it would drop everything this run does not rebuild.
  const catalog = await readJsonFile(file).catch((err) => {
    throw new Error(`Cannot read the existing pack ${file}: ${err.message}. Repair or delete it first.`);
  });
  const check = validateCatalog(catalog);
  if (!check.valid) {
    throw new Error(`The existing pack ${file} is invalid. Repair or delete it first:\n  - ${check.errors.join('\n  - ')}`);
  }
  return catalog;
}

/**
 * Builds a self-hosted `map-assets/` pack from a local operator staging folder.
 */
export async function buildPack({
  inputDir,
  outputDir = DEFAULT_OUTPUT_DIR,
  gameVersion = 'custom',
  tiers: tiersArg = 'universe,planets,pois',
  textures = 'none',
  lods = false,
  planetRes = 512,
  reportCoverage = null,
  concurrency,
  cache = true,
}) {
  const inputRoot = path.resolve(inputDir);
  const outputRoot = path.resolve(outputDir);
  const enabledTiers =
    tiersArg instanceof Set ? tiersArg : parseTiers(String(tiersArg));

  if (!TEXTURE_MODES.has(textures)) {
    throw new Error(
      `Invalid --textures mode "${textures}". Expected one of: none, low, standard`,
    );
  }
  if (!VALID_PLANET_RES.has(planetRes)) {
    throw new Error(`Invalid --planet-res "${planetRes}". Expected 512 or 2048`);
  }
  if (!(await exists(inputRoot))) {
    throw new Error(`Input staging directory not found: ${inputRoot}`);
  }

  await fs.mkdir(outputRoot, { recursive: true });
  const previous = await readPreviousCatalog(outputRoot);

  const warnings = new Set();
  const warn = (msg) => {
    if (!warnings.has(msg)) {
      warnings.add(msg);
      console.warn(`[warn] ${msg}`);
    }
  };

  const sharp =
    textures !== 'none' || enabledTiers.has('planets')
      ? await loadOptionalSharp()
      : null;

  const stats = {
    rawModulesSeen: 0,
    uniqueModules: 0,
    deduplicatedModules: 0,
    cachedModules: 0,
    builtModules: 0,
    originalModuleBytes: 0,
    optimizedModuleBytes: 0,
    planetTextures: 0,
    terrainBodies: 0,
    terrainFiles: 0,
    systems: 0,
    pois: 0,
  };

  const producedTiers = [];
  const planetPathMap = new Map();

  // --- Tier: planets (equirectangular texture assets) ---
  if (enabledTiers.has('planets')) {
    const planetsDir = path.join(inputRoot, 'planets');
    const files = await walkFiles(planetsDir);
    let wroteAnyPlanet = false;

    for (const filePath of files) {
      const ext = path.extname(filePath).toLowerCase();
      const rel = toPosix(path.relative(planetsDir, filePath));

      // LUTs in cc/ are copied verbatim below; raw/ and atmo-raw/ hold what extract-starbreaker found.
      if (/^(cc|raw|atmo-raw)\//.test(rel)) continue;

      if (ext === '.dds') {
        warn(
          `Skipping unsupported .dds texture "${rel}". Convert DDS files to .png or .webp before running sc-map-builder.`,
        );
        continue;
      }
      if (!IMAGE_EXTS.has(ext)) continue;

      const origRelAsset = `planets/${rel}`;
      if (sharp) {
        const relWebp = `${rel.slice(0, rel.length - ext.length)}.webp`;
        const outAsset = `planets/${relWebp}`;
        const outAbs = path.join(outputRoot, 'planets', relWebp);
        await fs.mkdir(path.dirname(outAbs), { recursive: true });
        await sharp(filePath)
          .resize({
            width: planetRes,
            height: Math.round(planetRes / 2),
            fit: 'inside',
            withoutEnlargement: true,
          })
          .webp({ quality: planetRes >= 2048 ? 84 : 76 })
          .toFile(outAbs);
        planetPathMap.set(origRelAsset, outAsset);
        planetPathMap.set(origRelAsset.toLowerCase(), outAsset);
      } else {
        if (!wroteAnyPlanet) {
          warn(
            `Optional dependency "sharp" is not installed; copying planet textures without resizing to --planet-res ${planetRes}. Install it with "npm install --no-save sharp" in tools/sc-map-builder/.`,
          );
        }
        const outAbs = path.join(outputRoot, 'planets', rel);
        await fs.mkdir(path.dirname(outAbs), { recursive: true });
        await fs.copyFile(filePath, outAbs);
      }

      wroteAnyPlanet = true;
      stats.planetTextures += 1;
    }

    // Optional physical atmosphere config (`planets/atmo.json`)
    const atmoSrc = path.join(planetsDir, 'atmo.json');
    if (await exists(atmoSrc)) {
      const atmoData = await readJsonFile(atmoSrc);
      const atmoCheck = validatePlanetAtmo(atmoData);
      if (!atmoCheck.valid) {
        throw new Error(
          `planets/atmo.json validation failed:\n  - ${atmoCheck.errors.join('\n  - ')}`,
        );
      }
      await writeJsonFile(path.join(outputRoot, 'planets', 'atmo.json'), atmoData);
      wroteAnyPlanet = true;
    }

    // Optional color-grading LUTs (`planets/cc/*.png|webp|jpg`)
    const ccFiles = (await walkFiles(path.join(planetsDir, 'cc'))).filter((f) =>
      IMAGE_EXTS.has(path.extname(f).toLowerCase()),
    );
    for (const ccFile of ccFiles) {
      const relCc = toPosix(path.relative(planetsDir, ccFile));
      const outAbs = path.join(outputRoot, 'planets', relCc);
      await fs.mkdir(path.dirname(outAbs), { recursive: true });
      await fs.copyFile(ccFile, outAbs);
      wroteAnyPlanet = true;
    }

    if (wroteAnyPlanet) {
      producedTiers.push('planets');
    }
  }

  // --- Tier: terrain (planetary raw height/splat/eco/clim/gtex pack) ---
  if (enabledTiers.has('terrain')) {
    const terrainDir = path.join(inputRoot, 'terrain');
    const terrainIndexPath = path.join(terrainDir, 'index.json');
    if (await exists(terrainIndexPath)) {
      const rawIndex = await readJsonFile(terrainIndexPath);
      const indexCheck = validateTerrainIndex(rawIndex);
      if (!indexCheck.valid) {
        throw new Error(
          `terrain/index.json validation failed:\n  - ${indexCheck.errors.join('\n  - ')}`,
        );
      }

      const outIndex = structuredClone(rawIndex);
      const hashedCache = new Map();

      const rewriteAndCopyRef = async (ref, label) => {
        const { clean, inTerrain, inRoot } = resolveTerrainRef(inputRoot, terrainDir, ref);
        let srcAbs = null;
        if (isWithinDir(inputRoot, inRoot) && (await exists(inRoot))) {
          srcAbs = inRoot;
        } else if (isWithinDir(terrainDir, inTerrain) && (await exists(inTerrain))) {
          srcAbs = inTerrain;
        }
        if (!srcAbs) {
          throw new Error(`Missing terrain file "${clean}" referenced by ${label}`);
        }
        const outRel = await copyHashedTerrainFile(srcAbs, outputRoot, hashedCache);
        return outRel;
      };

      for (const [bodyId, body] of Object.entries(outIndex.bodies)) {
        body.json = await rewriteAndCopyRef(body.json, `terrainIndex.bodies.${bodyId}.json`);
        body.bin = await rewriteAndCopyRef(body.bin, `terrainIndex.bodies.${bodyId}.bin`);
        stats.terrainBodies += 1;
      }

      const rewriteMap = async (mapObj, label) => {
        if (!mapObj || typeof mapObj !== 'object') return;
        for (const [key, val] of Object.entries(mapObj)) {
          if (typeof val === 'string') {
            mapObj[key] = await rewriteAndCopyRef(val, `${label}.${key}`);
          } else if (val && typeof val === 'object') {
            for (const [subKey, subVal] of Object.entries(val)) {
              if (typeof subVal === 'string' && isTerrainAssetKey(subKey)) {
                val[subKey] = await rewriteAndCopyRef(subVal, `${label}.${key}.${subKey}`);
              }
            }
          }
        }
      };

      await rewriteMap(outIndex.ecos, 'terrainIndex.ecos');
      await rewriteMap(outIndex.gtex, 'terrainIndex.gtex');

      // Copy deduplicated content-hashed ecosystem height tiles (terrain/ecos/*.bin)
      // referenced by individual body JSON `ecos[].file` entries.
      const ecoTilesSrcDir = path.join(terrainDir, 'ecos');
      if (await exists(ecoTilesSrcDir)) {
        const ecoTilesOutDir = path.join(outputRoot, 'terrain', 'ecos');
        await fs.mkdir(ecoTilesOutDir, { recursive: true });
        const ecoEntries = await fs.readdir(ecoTilesSrcDir, { withFileTypes: true });
        for (const entry of ecoEntries) {
          if (!entry.isFile()) continue;
          const src = path.join(ecoTilesSrcDir, entry.name);
          const dst = path.join(ecoTilesOutDir, entry.name);
          if (!(await exists(dst))) {
            await fs.copyFile(src, dst);
          }
          hashedCache.set(`terrain/ecos/${entry.name}`, `terrain/ecos/${entry.name}`);
        }
      }

      stats.terrainFiles = hashedCache.size;
      await writeJsonFile(path.join(outputRoot, 'terrain', 'index.json'), outIndex);
      producedTiers.push('terrain');
    } else {
      warn(`--tiers includes "terrain" but ${terrainIndexPath} was not found; skipping terrain tier.`);
    }
  }

  // --- Tier: pois (optimize raw-modules first for cross-POI deduplication) ---
  const poiEntries = [];
  const poiCategoryById = new Map();
  const detailedPoiManifestById = new Map();

  if (enabledTiers.has('pois')) {
    const rawModulesDir = path.join(inputRoot, 'raw-modules');
    const rawModuleFiles = (await walkFiles(rawModulesDir)).filter((f) =>
      MODEL_EXTS.has(path.extname(f).toLowerCase()),
    );

    // Every model is collected before any is optimized, so one parallel run covers them all.
    // A module is either { source: <file to optimize> } or { asset: <already packed path> }.
    const moduleByKey = new Map();
    const basenameCounts = new Map();
    const moduleByBasename = new Map();
    const sources = new Set();

    const register = (key, module) => {
      const norm = toPosix(key).replace(/^\.?\//, '');
      moduleByKey.set(norm, module);
      moduleByKey.set(norm.toLowerCase(), module);
    };

    for (const filePath of rawModuleFiles) {
      const rel = toPosix(path.relative(rawModulesDir, filePath));
      const base = path.posix.basename(rel).toLowerCase();
      const module = { source: path.resolve(filePath) };
      sources.add(module.source);
      basenameCounts.set(base, (basenameCounts.get(base) ?? 0) + 1);
      moduleByBasename.set(base, module);
      register(rel, module);
      register(`raw-modules/${rel}`, module);
    }

    /** Finds the model a manifest names. */
    const resolveRef = async (ref, poiDir, poiLabel) => {
      const rawRef = ref.replace(/\\/g, '/').replace(/^\.?\//, '');
      const lowerRef = rawRef.toLowerCase();

      const baseName = path.posix.basename(lowerRef);
      const known =
        moduleByKey.get(rawRef) ??
        moduleByKey.get(lowerRef) ??
        (basenameCounts.get(baseName) === 1 ? moduleByBasename.get(baseName) : undefined);
      if (known !== undefined) return known;

      // Check direct staged file locations if not already in raw-modules/
      const candidates = [
        path.join(rawModulesDir, rawRef),
        path.join(poiDir, rawRef),
        path.join(inputRoot, rawRef),
      ];
      let resolvedCandidate = null;
      for (const candidate of candidates) {
        if (isWithinDir(inputRoot, candidate) && (await exists(candidate))) {
          resolvedCandidate = candidate;
          break;
        }
      }

      if (!resolvedCandidate) {
        throw new Error(`Missing module asset "${ref}" referenced by POI "${poiLabel}"`);
      }

      const ext = path.extname(resolvedCandidate).toLowerCase();
      if (!MODEL_EXTS.has(ext)) {
        throw new Error(
          `Unsupported module format "${ext}" for "${ref}" in POI "${poiLabel}" (expected .glb or .gltf)`,
        );
      }

      let module;
      if (
        rawRef.startsWith('modules/') &&
        resolvedCandidate === path.join(inputRoot, rawRef) &&
        /^[a-f0-9]{12}\.glb$/i.test(path.basename(rawRef))
      ) {
        // Already content-hashed module staged under input/modules/
        const outModAbs = path.join(outputRoot, rawRef);
        await fs.mkdir(path.dirname(outModAbs), { recursive: true });
        if (!(await exists(outModAbs))) {
          await fs.copyFile(resolvedCandidate, outModAbs);
        }
        module = { asset: rawRef };
      } else {
        module = { source: path.resolve(resolvedCandidate) };
        sources.add(module.source);
      }
      register(rawRef, module);
      return module;
    };

    const poisInputDir = path.join(inputRoot, 'pois');
    const manifestFiles = (await walkFiles(poisInputDir)).filter(
      (f) => path.basename(f).toLowerCase() === 'manifest.json',
    );

    const manifests = [];
    for (const manifestFile of manifestFiles) {
      const poiDir = path.dirname(manifestFile);
      const relFromPois = toPosix(path.relative(poisInputDir, manifestFile));
      const manifest = await readJsonFile(manifestFile);

      if (!manifest || typeof manifest !== 'object') {
        throw new Error(`Invalid POI manifest JSON: ${manifestFile}`);
      }
      if (!Array.isArray(manifest.modules)) {
        throw new Error(`POI manifest is missing modules[]: ${manifestFile}`);
      }

      const refs = [];
      for (const mod of manifest.modules) {
        const poiLabel = manifest.id ?? relFromPois;
        if (typeof mod?.assetPath !== 'string' || !mod.assetPath.trim()) {
          throw new Error(`POI "${poiLabel}" contains a module without assetPath`);
        }
        const model = await resolveRef(mod.assetPath, poiDir, poiLabel);
        const near =
          typeof mod.nearPath === 'string' && mod.nearPath.trim()
            ? await resolveRef(mod.nearPath, poiDir, poiLabel)
            : null;
        refs.push({ mod, model, near });
      }
      manifests.push({ poiDir, relFromPois, manifest, refs });
    }

    const files = [...sources];
    const optimized = files.length
      ? await optimizeModules(files, outputRoot, {
          textures,
          lods,
          concurrency,
          cache,
          onWarning: warn,
        })
      : null;
    const resultBySource = new Map(files.map((file, i) => [file, optimized.results[i]]));

    if (optimized) {
      const unique = new Map(optimized.results.map((res) => [res.hash, res.optimizedBytes]));
      stats.rawModulesSeen = files.length;
      stats.uniqueModules = unique.size;
      stats.deduplicatedModules = files.length - unique.size;
      stats.cachedModules = optimized.cached;
      stats.builtModules = optimized.built;
      stats.originalModuleBytes = optimized.results.reduce((sum, r) => sum + r.originalBytes, 0);
      stats.optimizedModuleBytes = [...unique.values()].reduce((sum, bytes) => sum + bytes, 0);
    }

    /** Where a resolved model landed in the pack. */
    const packed = (module) =>
      module.source ? resultBySource.get(module.source) : { assetPath: module.asset };

    const referenced = new Set();

    for (const { poiDir, relFromPois, manifest, refs } of manifests) {
      const relFolder = path.posix.dirname(relFromPois);
      const outPoiRelDir = relFolder === '.' ? `pois/${manifest.id}` : `pois/${relFolder}`;
      const outManifestRel = `${outPoiRelDir}/manifest.json`;

      for (const { mod, model, near } of refs) {
        const { assetPath, lodPaths } = packed(model);
        mod.assetPath = assetPath;
        if (lodPaths) mod.lodPaths = { ...lodPaths };
        if (near) mod.nearPath = packed(near).assetPath;
      }

      // Optional terrain heightmap (`terrain.bin`)
      const declaredTerrainPath =
        typeof manifest.terrain?.path === 'string' && manifest.terrain.path.trim()
          ? manifest.terrain.path.replace(/\\/g, '/').replace(/^\.?\//, '')
          : null;

      let terrainSrc = null;
      if (declaredTerrainPath) {
        const inInput = path.join(inputRoot, declaredTerrainPath);
        const inPoi = path.join(poiDir, declaredTerrainPath);
        if (isWithinDir(inputRoot, inInput) && (await exists(inInput))) {
          terrainSrc = inInput;
        } else if (isWithinDir(inputRoot, inPoi) && (await exists(inPoi))) {
          terrainSrc = inPoi;
        } else {
          warn(
            `POI "${manifest.id}" declares terrain.path "${declaredTerrainPath}" which was not found; ignoring terrain file copy.`,
          );
        }
      } else {
        const localTerrain = path.join(poiDir, 'terrain.bin');
        if (await exists(localTerrain)) {
          terrainSrc = localTerrain;
        }
      }

      if (terrainSrc) {
        const terrainBuf = await fs.readFile(terrainSrc);
        if (terrainBuf.byteLength < 8 || terrainBuf.byteLength % 2 !== 0) {
          throw new Error(
            `Invalid terrain.bin for POI "${manifest.id}": expected even Uint16Array byte length >= 8 (got ${terrainBuf.byteLength})`,
          );
        }
        const outTerrainRel = `${outPoiRelDir}/terrain.bin`;
        const outTerrainAbs = path.join(outputRoot, outTerrainRel);
        await fs.mkdir(path.dirname(outTerrainAbs), { recursive: true });
        await fs.writeFile(outTerrainAbs, terrainBuf);

        const sampleCount = terrainBuf.byteLength / 2;
        const side = Math.round(Math.sqrt(sampleCount));
        if (!manifest.terrain || typeof manifest.terrain !== 'object') {
          manifest.terrain = {
            path: outTerrainRel,
            ...(side * side === sampleCount ? { width: side, height: side } : {}),
          };
        } else {
          manifest.terrain.path = outTerrainRel;
        }
      }

      const check = validatePoiManifest(manifest);
      if (!check.valid) {
        throw new Error(
          `POI manifest validation failed (${relFromPois}):\n  - ${check.errors.join('\n  - ')}`,
        );
      }

      for (const mod of manifest.modules) {
        for (const ref of [mod.assetPath, mod.nearPath, ...Object.values(mod.lodPaths ?? {})]) {
          referenced.add(ref);
        }
      }

      await writeCompactJsonFile(path.join(outputRoot, outManifestRel), manifest);
      detailedPoiManifestById.set(manifest.id, outManifestRel);
      poiEntries.push({
        id: manifest.id,
        name: manifest.name,
        systemId: manifest.systemId,
        ...(manifest.parentBodyId ? { parentBodyId: manifest.parentBodyId } : {}),
        path: outManifestRel,
        hasDetailedModel: manifest.modules.length > 0,
        // How far to stand back before the model has loaded.
        ...(manifest.viewRadiusMeters > 0 ? { viewRadiusMeters: manifest.viewRadiusMeters } : {}),
      });
      stats.pois += 1;
    }

    // LODs are made before the manifests say which models they need, so near-only and unused
    // models get some that nothing points at.
    await optimized?.settle(referenced);

  }

  // POIs of the existing pack that this run did not build again stay in it.
  for (const entry of previous?.pois ?? []) {
    if (detailedPoiManifestById.has(entry.id) || !(await exists(path.join(outputRoot, entry.path)))) continue;
    detailedPoiManifestById.set(entry.id, entry.path);
    poiEntries.push(entry);
  }
  if (poiEntries.length > 0) producedTiers.push('pois');

  // --- Tier: universe (system hierarchy JSONs) ---
  const systemEntries = [];
  let poiIndexPath;
  const systems = [];
  if (enabledTiers.has('universe')) {
    const universeDir = path.join(inputRoot, 'universe');
    for (const sysFile of await walkFiles(universeDir)) {
      const rel = toPosix(path.relative(universeDir, sysFile));
      // extract-starbreaker leaves the game's own records in universe/raw-dcb/.
      if (path.extname(rel).toLowerCase() !== '.json' || rel.startsWith('raw-')) continue;
      systems.push({ rel, sysData: await readJsonFile(sysFile) });
    }
  }
  // Systems of the existing pack that this run did not build stay in it, with links to new POIs updated.
  const builtSystems = new Set(systems.map(({ sysData }) => sysData.id));
  for (const { id, path: rel } of previous?.systems ?? []) {
    if (builtSystems.has(id)) continue;
    systems.push({
      rel: rel.replace(/^universe\//, ''),
      sysData: await readJsonFile(path.join(outputRoot, rel)),
    });
  }
  if (enabledTiers.has('universe') || systems.length > 0) {
    const allSystems = systems.map(({ sysData }) => sysData);
    const systemIds = allSystems.map((s) => s.id);
    for (const sysData of allSystems) {
      addPoiFields(sysData, systemIds);
      for (const poi of sysData.pois ?? []) {
        if (poi.category && !poiCategoryById.has(poi.id)) {
          poiCategoryById.set(poi.id, poi.category);
        }
        const builtManifest = detailedPoiManifestById.get(poi.id);
        if (builtManifest) {
          poi.manifestPath = builtManifest;
          poi.hasDetailedManifest = true;
        }
      }
    }
    // Before validation, which stops at the bad POIs this report lists.
    if (reportCoverage) await writeJsonFile(path.resolve(reportCoverage), poiCoverage(allSystems));

    for (const { rel, sysData } of systems) {
      const outRel = `universe/${rel}`;
      const check = validateUniverseSystem(sysData);
      if (!check.valid) {
        throw new Error(
          `Universe system validation failed (${rel}):\n  - ${check.errors.join('\n  - ')}`,
        );
      }

      if (planetPathMap.size > 0) {
        if (sysData.star) rewriteBodyTextureRefs(sysData.star, planetPathMap);
        for (const body of sysData.bodies) {
          rewriteBodyTextureRefs(body, planetPathMap);
        }
      }

      await writeCompactJsonFile(path.join(outputRoot, outRel), sysData);
      systemEntries.push({
        id: sysData.id,
        name: sysData.name,
        path: outRel,
        bodyCount: sysData.bodies.length + (sysData.star ? 1 : 0),
        poiCount: (sysData.pois ?? []).length,
      });
      stats.systems += 1;
    }

    if (systemEntries.length > 0) {
      producedTiers.push('universe');
      poiIndexPath = 'index.json';
      await writeCompactJsonFile(path.join(outputRoot, poiIndexPath), buildPoiIndex(allSystems, gameVersion));
    }
  }

  for (const poiEntry of poiEntries) {
    const category = poiCategoryById.get(poiEntry.id);
    if (category) {
      poiEntry.category = category;
    }
  }

  const orderedTiers = ['universe', 'planets', 'terrain', 'pois'].filter((t) =>
    producedTiers.includes(t) || previous?.tiers?.includes(t),
  );

  const catalog = {
    version: '2',
    ...(poiIndexPath ? { poiIndexPath } : {}),
    generatedAt: new Date().toISOString(),
    gameVersion,
    tiers: orderedTiers,
    systems: systemEntries,
    pois: poiEntries,
  };

  const catalogCheck = validateCatalog(catalog);
  if (!catalogCheck.valid) {
    throw new Error(
      `Generated catalog.json failed validation:\n  - ${catalogCheck.errors.join('\n  - ')}`,
    );
  }

  await writeJsonFile(path.join(outputRoot, 'catalog.json'), catalog);

  return {
    outputRoot,
    catalog,
    stats,
    warnings: Array.from(warnings),
  };
}

/**
 * Turns a v1 pack into v2 without the extracted game files: classifies its POIs and writes the JSON
 * files that change (catalog, index, universe). Models, textures and manifests are not touched.
 */
export async function upgradePack({ packDir, outputDir, reportCoverage = null }) {
  if (!outputDir) throw new Error('--upgrade needs --output <dir> (it may be the pack itself)');
  const packRoot = path.resolve(packDir);
  const outputRoot = path.resolve(outputDir);

  const catalog = await readJsonFile(path.join(packRoot, 'catalog.json'));
  const check = validateCatalog(catalog);
  if (!check.valid) throw new Error(`Invalid catalog.json:\n  - ${check.errors.join('\n  - ')}`);

  const systems = await Promise.all(catalog.systems.map((s) => readJsonFile(path.join(packRoot, s.path))));
  const systemIds = catalog.systems.map((s) => s.id);
  systems.forEach((sysData, i) => {
    addPoiFields(sysData, systemIds);
    const result = validateUniverseSystem(sysData);
    if (!result.valid) {
      throw new Error(`Invalid ${catalog.systems[i].path}:\n  - ${result.errors.join('\n  - ')}`);
    }
  });

  // Nothing is written before every system has passed, so a bad pack is never left half upgraded.
  const poiIndexPath = 'index.json';
  for (const [i, sysData] of systems.entries()) {
    await writeCompactJsonFile(path.join(outputRoot, catalog.systems[i].path), sysData);
  }
  await writeCompactJsonFile(path.join(outputRoot, poiIndexPath), buildPoiIndex(systems, catalog.gameVersion));
  await writeJsonFile(path.join(outputRoot, 'catalog.json'), { ...catalog, version: '2', poiIndexPath });

  const coverage = poiCoverage(systems);
  if (reportCoverage) await writeJsonFile(path.resolve(reportCoverage), coverage);
  return { outputRoot, coverage };
}

/**
 * Validates a compiled `map-assets/` pack directory against all frontend
 * schemas and verifies every referenced file exists on disk.
 * @returns {Promise<{ valid: boolean, errors: string[], warnings: string[], summary: object }>}
 */
export async function validatePack(packDir) {
  const root = path.resolve(packDir);
  const errors = [];
  const warnings = [];
  const summary = { systems: 0, pois: 0, terrainBodies: 0, checkedFiles: 0 };

  const catalogPath = path.join(root, 'catalog.json');
  if (!(await exists(catalogPath))) {
    return {
      valid: false,
      errors: [`Missing catalog.json at ${catalogPath}`],
      warnings,
      summary,
    };
  }

  let catalog;
  try {
    catalog = await readJsonFile(catalogPath);
  } catch (err) {
    return {
      valid: false,
      errors: [`Failed to parse catalog.json: ${err.message}`],
      warnings,
      summary,
    };
  }

  const catalogResult = validateCatalog(catalog);
  if (!catalogResult.valid) {
    errors.push(...catalogResult.errors);
    return { valid: false, errors, warnings, summary };
  }

  const knownSystemIds = new Set();
  const universePoiIds = [];

  for (const sysEntry of catalog.systems) {
    knownSystemIds.add(sysEntry.id);
    const sysPath = path.join(root, sysEntry.path);
    if (!isWithinDir(root, sysPath) || !(await exists(sysPath))) {
      errors.push(`Missing system file referenced by catalog: ${sysEntry.path}`);
      continue;
    }

    let sysData;
    try {
      sysData = await readJsonFile(sysPath);
    } catch (err) {
      errors.push(`Failed to parse system JSON "${sysEntry.path}": ${err.message}`);
      continue;
    }

    const res = validateUniverseSystem(sysData);
    if (!res.valid) {
      errors.push(...res.errors.map((e) => `[${sysEntry.path}] ${e}`));
      continue;
    }

    if (sysData.id !== sysEntry.id) {
      errors.push(
        `[${sysEntry.path}] system.id "${sysData.id}" does not match catalog id "${sysEntry.id}"`,
      );
    }

    const checkOptionalAssetRef = async (ref, label) => {
      if (!ref || ref.startsWith('http://') || ref.startsWith('https://')) return;
      if (!isSafeRelativePath(ref)) {
        errors.push(`[${sysEntry.path}] ${label}: unsafe path "${ref}"`);
        return;
      }
      const abs = path.join(root, ref);
      if (!isWithinDir(root, abs) || !(await exists(abs))) {
        errors.push(`[${sysEntry.path}] ${label}: missing file "${ref}"`);
      } else {
        summary.checkedFiles += 1;
      }
    };

    const allBodies = sysData.star ? [sysData.star, ...sysData.bodies] : sysData.bodies;
    for (const body of allBodies) {
      await checkOptionalAssetRef(body.texturePath, `${body.id}.texturePath`);
      await checkOptionalAssetRef(body.textureUrl, `${body.id}.textureUrl`);
      await checkOptionalAssetRef(body.modelUrl, `${body.id}.modelUrl`);
      await checkOptionalAssetRef(body.textures?.lowRes, `${body.id}.textures.lowRes`);
      await checkOptionalAssetRef(body.textures?.standard, `${body.id}.textures.standard`);
    }

    for (const poiSummary of sysData.pois ?? []) {
      universePoiIds.push(poiSummary.id);
      await checkOptionalAssetRef(poiSummary.manifestPath, `poi "${poiSummary.id}".manifestPath`);
    }

    summary.systems += 1;
  }

  if (catalog.poiIndexPath) {
    const indexPath = path.join(root, catalog.poiIndexPath);
    if (!(await exists(indexPath))) {
      errors.push(`Missing POI index referenced by catalog: ${catalog.poiIndexPath}`);
    } else {
      try {
        const index = await readJsonFile(indexPath);
        const res = validatePoiIndex(index);
        errors.push(...res.errors.map((e) => `[${catalog.poiIndexPath}] ${e}`));
        // Search opens what the index lists, so it must hold exactly the POIs of the universe files.
        if (res.valid && [...index.id].sort().join('\n') !== [...universePoiIds].sort().join('\n')) {
          errors.push(`[${catalog.poiIndexPath}] does not list the same POIs as the universe files`);
        }
        summary.checkedFiles += 1;
      } catch (err) {
        errors.push(`Failed to parse ${catalog.poiIndexPath}: ${err.message}`);
      }
    }
  }

  for (const poiEntry of catalog.pois) {
    const manifestPath = path.join(root, poiEntry.path);
    if (!isWithinDir(root, manifestPath) || !(await exists(manifestPath))) {
      errors.push(`Missing POI manifest referenced by catalog: ${poiEntry.path}`);
      continue;
    }

    let manifest;
    try {
      manifest = await readJsonFile(manifestPath);
    } catch (err) {
      errors.push(`Failed to parse POI manifest "${poiEntry.path}": ${err.message}`);
      continue;
    }

    const res = validatePoiManifest(manifest);
    if (!res.valid) {
      errors.push(...res.errors.map((e) => `[${poiEntry.path}] ${e}`));
      continue;
    }

    if (manifest.id !== poiEntry.id) {
      errors.push(
        `[${poiEntry.path}] manifest.id "${manifest.id}" does not match catalog id "${poiEntry.id}"`,
      );
    }
    if (manifest.systemId !== poiEntry.systemId) {
      errors.push(
        `[${poiEntry.path}] manifest.systemId "${manifest.systemId}" does not match catalog systemId "${poiEntry.systemId}"`,
      );
    } else if (knownSystemIds.size > 0 && !knownSystemIds.has(manifest.systemId)) {
      warnings.push(
        `[${poiEntry.path}] manifest.systemId "${manifest.systemId}" is not present in catalog.systems`,
      );
    }

    for (const mod of manifest.modules) {
      const modAbs = path.join(root, mod.assetPath);
      if (!isWithinDir(root, modAbs) || !(await exists(modAbs))) {
        errors.push(
          `[${poiEntry.path}] module "${mod.id}" missing asset file "${mod.assetPath}"`,
        );
      } else {
        summary.checkedFiles += 1;
      }
      if (mod.nearPath) {
        const abs = path.join(root, mod.nearPath);
        if (!isWithinDir(root, abs) || !(await exists(abs))) {
          errors.push(`[${poiEntry.path}] module "${mod.id}" nearPath missing file "${mod.nearPath}"`);
        } else {
          summary.checkedFiles += 1;
        }
      }
      if (mod.lodPaths) {
        for (const [lodKey, rel] of Object.entries(mod.lodPaths)) {
          if (!rel) continue;
          const abs = path.join(root, rel);
          if (!isWithinDir(root, abs) || !(await exists(abs))) {
            errors.push(
              `[${poiEntry.path}] module "${mod.id}" lodPaths.${lodKey} missing file "${rel}"`,
            );
          } else {
            summary.checkedFiles += 1;
          }
        }
      }
    }

    if (manifest.lods) {
      for (const [lodKey, rel] of Object.entries(manifest.lods)) {
        if (!rel) continue;
        const abs = path.join(root, rel);
        if (!isWithinDir(root, abs) || !(await exists(abs))) {
          errors.push(`[${poiEntry.path}] lods.${lodKey} missing file "${rel}"`);
        } else {
          summary.checkedFiles += 1;
        }
      }
    }

    if (manifest.terrain) {
      const poiDir = path.posix.dirname(poiEntry.path);
      const terrainRel = manifest.terrain.path ?? `${poiDir}/terrain.bin`;
      const terrainAbs = path.join(root, terrainRel);
      if (!isWithinDir(root, terrainAbs) || !(await exists(terrainAbs))) {
        errors.push(`[${poiEntry.path}] terrain missing file "${terrainRel}"`);
      } else {
        const stat = await fs.stat(terrainAbs);
        if (stat.size < 8 || stat.size % 2 !== 0) {
          errors.push(
            `[${poiEntry.path}] terrain "${terrainRel}" has invalid Uint16Array byte length (${stat.size})`,
          );
        } else if (
          manifest.terrain.width !== undefined &&
          manifest.terrain.height !== undefined
        ) {
          const requiredBytes = manifest.terrain.width * manifest.terrain.height * 2;
          if (stat.size < requiredBytes) {
            errors.push(
              `[${poiEntry.path}] terrain "${terrainRel}" is too small (${stat.size} bytes; expected >= ${requiredBytes} for ${manifest.terrain.width}x${manifest.terrain.height} Uint16Array)`,
            );
          }
        }
        summary.checkedFiles += 1;
      }
    }

    summary.pois += 1;
  }

  // Optional `planets/atmo.json` validation
  const atmoPath = path.join(root, 'planets', 'atmo.json');
  if (await exists(atmoPath)) {
    try {
      const atmoData = await readJsonFile(atmoPath);
      const res = validatePlanetAtmo(atmoData);
      if (!res.valid) {
        errors.push(...res.errors.map((e) => `[planets/atmo.json] ${e}`));
      } else {
        summary.checkedFiles += 1;
      }
    } catch (err) {
      errors.push(`Failed to parse planets/atmo.json: ${err.message}`);
    }
  }

  // Optional (or required if tier declared) `terrain/index.json` validation
  const terrainIndexPath = path.join(root, 'terrain', 'index.json');
  const terrainDeclared = Array.isArray(catalog.tiers) && catalog.tiers.includes('terrain');
  if (await exists(terrainIndexPath)) {
    let terrainIndex = null;
    try {
      terrainIndex = await readJsonFile(terrainIndexPath);
    } catch (err) {
      errors.push(`Failed to parse terrain/index.json: ${err.message}`);
    }
    if (terrainIndex !== null) {
      const res = validateTerrainIndex(terrainIndex);
      if (!res.valid) {
        errors.push(...res.errors.map((e) => `[terrain/index.json] ${e}`));
      } else {
        const terrainDir = path.join(root, 'terrain');
        const checkTerrainRef = async (ref, label) => {
          const { clean, inTerrain, inRoot } = resolveTerrainRef(root, terrainDir, ref);
          const ok =
            (isWithinDir(root, inRoot) && (await exists(inRoot))) ||
            (isWithinDir(terrainDir, inTerrain) && (await exists(inTerrain)));
          if (!ok) {
            errors.push(`[terrain/index.json] ${label}: missing file "${clean}"`);
          } else {
            summary.checkedFiles += 1;
          }
        };

        for (const [bodyId, body] of Object.entries(terrainIndex.bodies)) {
          await checkTerrainRef(body.json, `bodies.${bodyId}.json`);
          await checkTerrainRef(body.bin, `bodies.${bodyId}.bin`);
          summary.terrainBodies += 1;
        }

        const checkMap = async (mapObj, label) => {
          if (!mapObj || typeof mapObj !== 'object') return;
          for (const [key, val] of Object.entries(mapObj)) {
            if (typeof val === 'string') {
              await checkTerrainRef(val, `${label}.${key}`);
            } else if (val && typeof val === 'object') {
              for (const [subKey, subVal] of Object.entries(val)) {
                if (typeof subVal === 'string' && isTerrainAssetKey(subKey)) {
                  await checkTerrainRef(subVal, `${label}.${key}.${subKey}`);
                }
              }
            }
          }
        };

        await checkMap(terrainIndex.ecos, 'ecos');
        await checkMap(terrainIndex.gtex, 'gtex');
      }
    }
  } else if (terrainDeclared) {
    errors.push('Catalog declares "terrain" tier but terrain/index.json is missing');
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    summary,
  };
}

function printPoiCoverage({ totalPois, byType, unclassified, without3d }) {
  console.log(`     POIs: ${totalPois} | unclassified: ${unclassified.length} | without 3D: ${without3d}`);
  console.log(`     by type: ${Object.entries(byType).map(([type, n]) => `${type} ${n.total}`).join(', ')}`);
}

async function runCli(argv) {
  const opts = parseArgs(argv);
  if (opts.help) {
    printHelp();
    return;
  }

  const actions = [opts.initTemplate, opts.validate, opts.upgrade, opts.input].filter(Boolean);
  if (actions.length === 0) {
    printHelp();
    throw new Error('Specify one of: --input <dir>, --upgrade <dir>, --validate <dir>, or --init-template <dir>');
  }
  if (actions.length > 1) {
    throw new Error('Use only one mode at a time: --input, --upgrade, --validate, or --init-template');
  }

  if (opts.initTemplate) {
    const dir = await initTemplate(opts.initTemplate);
    console.log(`[ok] Initialized empty staging template at ${dir}`);
    return;
  }

  if (opts.validate) {
    const result = await validatePack(opts.validate);
    for (const warning of result.warnings) {
      console.warn(`[warn] ${warning}`);
    }
    if (!result.valid) {
      console.error(`[error] Pack validation failed (${result.errors.length} error(s)):`);
      for (const err of result.errors) {
        console.error(`  - ${err}`);
      }
      process.exit(1);
    }
    console.log(
      `[ok] Pack valid: ${result.summary.systems} system(s), ${result.summary.pois} POI(s), ${result.summary.checkedFiles} referenced file(s) verified.`,
    );
    return;
  }

  if (opts.upgrade) {
    const { outputRoot, coverage } = await upgradePack({
      packDir: opts.upgrade,
      outputDir: opts.output,
      reportCoverage: opts.reportCoverage,
    });
    console.log(`[ok] Wrote catalog.json, index.json and universe/ (pack v2) to ${outputRoot}`);
    printPoiCoverage(coverage);
    return;
  }

  const res = await buildPack({
    inputDir: opts.input,
    outputDir: opts.output ?? undefined,
    gameVersion: opts.gameVersion,
    tiers: opts.tiers,
    textures: opts.textures,
    lods: opts.lods,
    planetRes: opts.planetRes,
    reportCoverage: opts.reportCoverage,
    concurrency: opts.concurrency,
    cache: opts.cache,
  });

  console.log(`[ok] Wrote pack to ${res.outputRoot}`);
  console.log(
    `     tiers: ${res.catalog.tiers.length > 0 ? res.catalog.tiers.join(', ') : '(none)'} | gameVersion: ${res.catalog.gameVersion}`,
  );
  console.log(
    `     systems: ${res.stats.systems} | planet textures: ${res.stats.planetTextures} | pois: ${res.stats.pois}`,
  );
  if (res.stats.rawModulesSeen > 0) {
    console.log(
      `     modules: ${res.stats.uniqueModules} unique (${res.stats.deduplicatedModules} deduplicated) | ${formatBytes(res.stats.originalModuleBytes)} -> ${formatBytes(res.stats.optimizedModuleBytes)} | cached ${res.stats.cachedModules}, built ${res.stats.builtModules}`,
    );
  }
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

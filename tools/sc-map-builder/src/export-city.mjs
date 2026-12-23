#!/usr/bin/env node
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { EXPECTED_SKIP_REASONS, expandContainerTree } from './container-tree.mjs';
import { openSocpak } from './socpak.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const EMBED_TEXTURES_SCRIPT = path.join(__dirname, 'embed-textures.mjs');

// Matched against the file name only. Folder names are not content: a landing pad lives
// in `surfaceop_ht_prop_a/` and must not be dropped because of that folder.
const EXTERIOR_EXCLUDE_PATTERNS = [
  /(?:^|[/_-])int(?:$|[/_.-])/i,
  /interior/i,
  /loot/i,
  /props?(?:$|[/_.-])/i,
  /audio/i,
  /vfx/i,
  /decals?/i,
  /lighting/i,
  /rail(?:s|way)?(?:$|[/_.-])/i,
  /transit_car/i,
  /collision/i,
  /navmesh/i,
  /occlusion/i,
  /(?:^|[/_-])iae(?:$|[/_.-])/i,
];

// Folder names that really mean "not exterior content".
const EXTERIOR_EXCLUDE_DIRS = [/(?:^|\/)interior(?:\/|$)/i, /(?:^|\/)loot(?:\/|$)/i];

function roundFloat(n, decimals = 8) {
  const factor = 10 ** decimals;
  const rounded = Math.round(n * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

/**
 * Parses a Star Citizen Z-up `pos="x,y,z"` string into Three.js Y-up `{ x, y: z, z: -y }`.
 */
export function parseScPos(posStr) {
  if (typeof posStr !== 'string') {
    throw new Error(`Invalid SC pos value: expected string, got ${typeof posStr}`);
  }
  const parts = posStr.split(',').map((s) => Number(s.trim()));
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) {
    throw new Error(`Invalid SC pos string: "${posStr}"`);
  }
  const [x, y, z] = parts;
  return {
    x,
    y: z,
    z: y === 0 ? 0 : -y,
  };
}

/**
 * Converts a Star Citizen Z-up `rot="w,x,y,z"` quaternion string into a
 * Three.js Y-up quaternion tuple `[qx, qz, -qy, qw]` via `C · q_sc · C⁻¹`.
 *
 * NOTE: Star Citizen XML stores quaternions as `(w, x, y, z)`, NOT `(x, y, z, w)`.
 */
export function parseScRotToThreeQuat(rotStr) {
  if (typeof rotStr !== 'string') {
    throw new Error(`Invalid SC rot value: expected string, got ${typeof rotStr}`);
  }
  const parts = rotStr.split(',').map((s) => Number(s.trim()));
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) {
    throw new Error(`Invalid SC rot string: "${rotStr}"`);
  }
  const [qw, qx, qy, qz] = parts;
  return [
    roundFloat(qx),
    roundFloat(qz),
    roundFloat(-qy),
    roundFloat(qw),
  ];
}

function parseXmlAttrs(attrString) {
  const attrs = {};
  const attrRe = /([A-Za-z_][A-Za-z0-9_:.-]*)\s*=\s*"([^"]*)"/g;
  let m;
  while ((m = attrRe.exec(attrString))) {
    attrs[m[1]] = m[2];
  }
  return attrs;
}

function toPosix(p) {
  return String(p || '').replace(/\\/g, '/');
}

export function slugifyModuleId(nameOrPath) {
  const base = path.posix.basename(toPosix(nameOrPath)).replace(/\.socpak$/i, '');
  return base
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Parses all `<Child external="1" ...>` object container references from an
 * extracted Star Citizen `.bin.xml` file.
 */
export function parseCityChildRefs(xmlText) {
  if (typeof xmlText !== 'string') return [];
  const refs = [];
  const childRe = /<Child\s+([^>]*?)\s*\/?>/g;
  let m;
  while ((m = childRe.exec(xmlText))) {
    const attrs = parseXmlAttrs(m[1]);
    if (attrs.external !== '1' || !attrs.name) continue;
    const posixName = toPosix(attrs.name);
    const socpakFilename = path.posix.basename(posixName);
    const position = attrs.pos ? parseScPos(attrs.pos) : { x: 0, y: 0, z: 0 };
    const rotationQuat = attrs.rot ? parseScRotToThreeQuat(attrs.rot) : [0, 0, 0, 1];
    refs.push({
      name: posixName,
      socpakFilename,
      slug: slugifyModuleId(socpakFilename),
      entityName: attrs.entityName || '',
      label: attrs.label || '',
      className: attrs.class || '',
      starMapRecord: attrs.starMapRecord || null,
      guid: attrs.guid || null,
      posRaw: attrs.pos || null,
      rotRaw: attrs.rot || null,
      position,
      rotationQuat,
    });
  }
  return refs;
}

/**
 * Filters a referenced `.socpak` path to exterior city structures only,
 * skipping interiors, loot, props, audio, VFX, decals, lighting, rails,
 * transit cars, and temporary IAE event overlays. Supports optional
 * `includeRegex` and `excludeRegex` overrides.
 */
export function isExteriorCityModule(socpakPath, options = {}) {
  const normalized = toPosix(socpakPath || '').trim();
  if (!normalized || !/\.socpak$/i.test(normalized)) return false;

  const includeRe = options.includeRegex
    ? options.includeRegex instanceof RegExp
      ? options.includeRegex
      : new RegExp(options.includeRegex, 'i')
    : null;
  const excludeRe = options.excludeRegex
    ? options.excludeRegex instanceof RegExp
      ? options.excludeRegex
      : new RegExp(options.excludeRegex, 'i')
    : null;

  if (includeRe && !includeRe.test(normalized)) return false;
  if (excludeRe && excludeRe.test(normalized)) return false;

  const filename = path.posix.basename(normalized);
  for (const pat of EXTERIOR_EXCLUDE_PATTERNS) {
    if (pat.test(filename)) return false;
  }
  for (const pat of EXTERIOR_EXCLUDE_DIRS) {
    if (pat.test(normalized)) return false;
  }
  return true;
}

/**
 * Finds a city/POI container's origin & rotation inside a parent body XML
 * (e.g. `stanton4.bin.xml`). Matches by socpak filename, substring, entityName,
 * or starMapRecord UUID.
 */
export function findOriginInXml(
  xmlText,
  { matchSocpak = null, matchEntityName = null, matchStarMapRecord = null } = {},
) {
  const refs = parseCityChildRefs(xmlText);
  const needleSocpak = matchSocpak ? toPosix(matchSocpak).toLowerCase() : null;
  const needleBase = needleSocpak ? path.posix.basename(needleSocpak) : null;
  const needleEntity = matchEntityName ? matchEntityName.toLowerCase() : null;
  const needleRecord = matchStarMapRecord ? matchStarMapRecord.toLowerCase() : null;

  const hit = refs.find((r) => {
    if (needleRecord && r.starMapRecord && r.starMapRecord.toLowerCase() === needleRecord) {
      return true;
    }
    if (needleEntity && r.entityName && r.entityName.toLowerCase() === needleEntity) {
      return true;
    }
    if (needleBase && r.socpakFilename.toLowerCase() === needleBase) {
      return true;
    }
    if (needleSocpak && r.name.toLowerCase().includes(needleSocpak)) {
      return true;
    }
    return false;
  });

  if (!hit) return null;
  return {
    origin: hit.position,
    rotationQuat: hit.rotationQuat,
    referenceFrame: hit.entityName || undefined,
    starMapRecord: hit.starMapRecord || undefined,
    socpakPath: hit.name,
  };
}

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function exists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function fileSize(filePath) {
  try {
    const st = await fs.stat(filePath);
    return st.isFile() ? st.size : 0;
  } catch {
    return 0;
  }
}

function runCommand(command, args, { label } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    let stdout = '';
    child.stdout.on('data', (chunk) => {
      const text = chunk.toString();
      stdout += text;
    });
    child.stderr.on('data', (chunk) => {
      const text = chunk.toString();
      stderr += text;
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) {
        resolve({ stdout, stderr });
      } else {
        const detail = (stderr || stdout).trim().split(/\r?\n/).slice(-8).join(' | ');
        reject(new Error(`${label || path.basename(command)} exited with code ${code}${detail ? `: ${detail}` : ''}`));
      }
    });
  });
}

/**
 * Finds a container's own XML under `dir`: `<stem>.xml` (or `<stem>.bin.xml`), never an
 * editor or entity file. Returns null when the container has no such file.
 */
async function findContainerXml(dir, stem) {
  const want = [`${stem}.xml`, `${stem}.bin.xml`].map((n) => n.toLowerCase());
  const stack = [dir];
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
      if (entry.isDirectory()) stack.push(full);
      else if (entry.isFile() && want.includes(entry.name.toLowerCase())) return full;
    }
  }
  return null;
}

/**
 * Cache folder and archive regex for one container, keyed by its full path: the same
 * file name exists in several folders.
 */
export function containerCacheKey(socpak) {
  const full = toPosix(socpak).toLowerCase().replace(/^data\//, '');
  const stem = path.posix.basename(toPosix(socpak)).replace(/\.socpak$/i, '');
  const hash = createHash('sha1').update(full).digest('hex').slice(0, 8);
  const body = full.replace(/\.socpak$/, '').split('/').map(escapeRegex).join('[\\\\/]');
  return { stem, dir: `${stem}-${hash}`, regex: `(?i)(^|[\\\\/])${body}\\.socpak$` };
}

/**
 * XML of a container, extracted from Data.p4k into staging/socpak-xml/<stem>-<hash>/ on first use.
 * With `extract: false` (dry runs) only an existing extraction is used.
 */
async function readContainerXml(socpak, { p4k, starbreaker, staging, extract = true }) {
  const { stem, dir, regex } = containerCacheKey(socpak);
  const outDir = path.join(staging, 'socpak-xml', dir);
  const cached = await findContainerXml(outDir, stem);
  if (cached) return cached;

  let archive = await findArchive(outDir, `${stem}.socpak`);
  if (!archive) {
    if (!extract) return null;
    await fs.mkdir(outDir, { recursive: true });
    console.log(`[xml] Extracting container ${stem} -> ${outDir}`);
    await runCommand(
      starbreaker,
      ['p4k', 'extract', '--p4k', p4k, '-o', outDir, '--regex', regex],
      { label: `starbreaker p4k extract ${stem}` },
    );
    archive = await findArchive(outDir, `${stem}.socpak`);
    if (!archive) return null;
  }

  // starbreaker writes the .socpak archive itself; its XML lives inside the zip.
  const want = [`${stem}.xml`, `${stem}.bin.xml`].map((n) => n.toLowerCase());
  const entry = openSocpak(archive).find((e) => {
    const name = e.name.toLowerCase();
    return !/(^|\/)(entdata|metadata)\//.test(name) && want.includes(path.posix.basename(name));
  });
  if (!entry) return null;
  const xmlPath = path.join(outDir, `${stem}.xml`);
  await fs.writeFile(xmlPath, entry.data());
  return xmlPath;
}

/** The extracted archive named exactly `fileName` (case-insensitive) under `dir`. */
async function findArchive(dir, fileName) {
  const want = fileName.toLowerCase();
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop();
    let entries;
    try {
      entries = await fs.readdir(current, { withFileTypes: true });
    } catch {
      continue; // missing folder: nothing extracted yet
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.isFile() && entry.name.toLowerCase() === want) return full;
    }
  }
  return null;
}

async function extractRootXml(args) {
  const xml = await readContainerXml(args.socpak, args);
  if (!xml) {
    throw new Error(`No ${path.posix.basename(toPosix(args.socpak))} XML found after extraction into staging`);
  }
  return xml;
}

function parseArgs(argv, env = process.env) {
  const opts = {
    xml: null,
    socpak: null,
    p4k: env.SC_DATA_P4K || null,
    starbreaker: env.STARBREAKER_EXE || null,
    staging: null,
    poiId: null,
    slug: null,
    title: null,
    parentBody: null,
    systemId: 'stanton',
    originXml: null,
    referenceFrame: null,
    boundingRadius: null,
    category: 'landingZone',
    lod: 1,
    mip: 2,
    materials: 'textures',
    maxRes: 256,
    maxModules: null,
    includeRegex: null,
    excludeRegex: null,
    skipExisting: false,
    dryRun: false,
    strictCoverage: false,
    coverageOnly: false,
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
    } else if (arg === '--dry-run') {
      opts.dryRun = true;
    } else if (arg === '--skip-existing') {
      opts.skipExisting = true;
    } else if (arg === '--strict-coverage') {
      opts.strictCoverage = true;
    } else if (arg === '--coverage-only') {
      opts.coverageOnly = true;
    } else if (arg === '--xml') {
      opts.xml = readValue(arg, i++);
    } else if (arg.startsWith('--xml=')) {
      opts.xml = arg.slice('--xml='.length);
    } else if (arg === '--socpak') {
      opts.socpak = readValue(arg, i++);
    } else if (arg.startsWith('--socpak=')) {
      opts.socpak = arg.slice('--socpak='.length);
    } else if (arg === '--p4k') {
      opts.p4k = readValue(arg, i++);
    } else if (arg.startsWith('--p4k=')) {
      opts.p4k = arg.slice('--p4k='.length);
    } else if (arg === '--starbreaker') {
      opts.starbreaker = readValue(arg, i++);
    } else if (arg.startsWith('--starbreaker=')) {
      opts.starbreaker = arg.slice('--starbreaker='.length);
    } else if (arg === '--staging') {
      opts.staging = readValue(arg, i++);
    } else if (arg.startsWith('--staging=')) {
      opts.staging = arg.slice('--staging='.length);
    } else if (arg === '--poi-id') {
      opts.poiId = readValue(arg, i++);
    } else if (arg.startsWith('--poi-id=')) {
      opts.poiId = arg.slice('--poi-id='.length);
    } else if (arg === '--slug') {
      opts.slug = readValue(arg, i++);
    } else if (arg.startsWith('--slug=')) {
      opts.slug = arg.slice('--slug='.length);
    } else if (arg === '--title') {
      opts.title = readValue(arg, i++);
    } else if (arg.startsWith('--title=')) {
      opts.title = arg.slice('--title='.length);
    } else if (arg === '--parent-body') {
      opts.parentBody = readValue(arg, i++);
    } else if (arg.startsWith('--parent-body=')) {
      opts.parentBody = arg.slice('--parent-body='.length);
    } else if (arg === '--system-id') {
      opts.systemId = readValue(arg, i++);
    } else if (arg.startsWith('--system-id=')) {
      opts.systemId = arg.slice('--system-id='.length);
    } else if (arg === '--origin-xml') {
      opts.originXml = readValue(arg, i++);
    } else if (arg.startsWith('--origin-xml=')) {
      opts.originXml = arg.slice('--origin-xml='.length);
    } else if (arg === '--reference-frame') {
      opts.referenceFrame = readValue(arg, i++);
    } else if (arg.startsWith('--reference-frame=')) {
      opts.referenceFrame = arg.slice('--reference-frame='.length);
    } else if (arg === '--bounding-radius') {
      opts.boundingRadius = Number(readValue(arg, i++));
    } else if (arg.startsWith('--bounding-radius=')) {
      opts.boundingRadius = Number(arg.slice('--bounding-radius='.length));
    } else if (arg === '--category') {
      opts.category = readValue(arg, i++);
    } else if (arg.startsWith('--category=')) {
      opts.category = arg.slice('--category='.length);
    } else if (arg === '--lod') {
      opts.lod = Number(readValue(arg, i++));
    } else if (arg.startsWith('--lod=')) {
      opts.lod = Number(arg.slice('--lod='.length));
    } else if (arg === '--mip') {
      opts.mip = Number(readValue(arg, i++));
    } else if (arg.startsWith('--mip=')) {
      opts.mip = Number(arg.slice('--mip='.length));
    } else if (arg === '--materials') {
      opts.materials = readValue(arg, i++);
    } else if (arg.startsWith('--materials=')) {
      opts.materials = arg.slice('--materials='.length);
    } else if (arg === '--max-res') {
      opts.maxRes = Number(readValue(arg, i++));
    } else if (arg.startsWith('--max-res=')) {
      opts.maxRes = Number(arg.slice('--max-res='.length));
    } else if (arg === '--max-modules') {
      opts.maxModules = Number(readValue(arg, i++));
    } else if (arg.startsWith('--max-modules=')) {
      opts.maxModules = Number(arg.slice('--max-modules='.length));
    } else if (arg === '--include-regex') {
      opts.includeRegex = readValue(arg, i++);
    } else if (arg.startsWith('--include-regex=')) {
      opts.includeRegex = arg.slice('--include-regex='.length);
    } else if (arg === '--exclude-regex') {
      opts.excludeRegex = readValue(arg, i++);
    } else if (arg.startsWith('--exclude-regex=')) {
      opts.excludeRegex = arg.slice('--exclude-regex='.length);
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  return opts;
}

function printHelp() {
  console.log(`ORB Reusable Multi-Planet City Exporter

Usage:
  node src/export-city.mjs --xml <root.bin.xml> --p4k <Data.p4k> --starbreaker <starbreaker.exe> --staging <dir> [options]

Options:
  --xml <path>               Root city .bin.xml file (or omit and pass --socpak)
  --socpak <name>            Root city .socpak filename/path (used to extract XML or match origin)
  --p4k <path>               Path to Data.p4k (or SC_DATA_P4K env)
  --starbreaker <path>       Path to starbreaker.exe (or STARBREAKER_EXE env)
  --staging <dir>            Operator staging directory
  --poi-id <id>              POI id in manifest.json (e.g. stanton4-newbabbage)
  --slug <dir>               Folder name under staging/pois/ (default: kebab-case of title/poi-id)
  --title <name>             Display title (e.g. "New Babbage")
  --parent-body <id>         Parent celestial body id (e.g. stanton4)
  --system-id <id>           Star system id (default: stanton)
  --origin-xml <path>        Parent body XML (e.g. stanton4.bin.xml) to read exact origin/rotation
  --reference-frame <name>   Override referenceFrame name
  --bounding-radius <m>      Override boundingRadiusMeters
  --category <str>           Module category (default: landingZone)
  --lod <n>                  StarBreaker LOD level (default: 1)
  --mip <n>                  StarBreaker texture mip level (default: 2)
  --materials <mode>         StarBreaker materials mode (default: textures)
  --max-res <px>             embed-textures.mjs max resolution (default: 256)
  --max-modules <n>          Limit number of unique .socpak modules exported
  --include-regex <re>       Only include child .socpak paths matching regex
  --exclude-regex <re>       Exclude child .socpak paths matching regex
  --skip-existing            Reuse existing GLBs in staging/raw-modules/v1/
  --strict-coverage          Fail (before writing manifest.json) if any placement is dropped for an unexpected reason
  --coverage-only            Walk the whole container tree (extracting XML) and write audit/<slug>/export-report.json; no GLBs or manifest
  --dry-run                 Print plan without running starbreaker or writing manifest
  -h, --help                 Show this help
`);
}

function buildModuleInstanceId(ref, index, slugCounts) {
  const count = slugCounts.get(ref.slug) || 0;
  slugCounts.set(ref.slug, count + 1);
  if (count === 0) return ref.slug;
  return `${ref.slug}-${String(count + 1).padStart(2, '0')}`;
}

function computeBoundingRadius(modules) {
  let maxDist = 0;
  for (const mod of modules) {
    const [x, y, z] = mod.position;
    const d = Math.hypot(x, y, z);
    if (d > maxDist) maxDist = d;
  }
  return Math.max(1000, Math.ceil((maxDist + 1500) / 500) * 500);
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

export async function exportCity(opts) {
  if (!opts.staging) throw new Error('--staging is required');
  if (!opts.poiId) throw new Error('--poi-id is required');
  if (!opts.title) throw new Error('--title is required');
  if (!opts.xml && !opts.socpak) throw new Error('Either --xml or --socpak is required');
  if (!opts.dryRun && (!opts.p4k || !opts.starbreaker)) {
    throw new Error('--p4k and --starbreaker are required unless --dry-run is set');
  }

  const slug =
    opts.slug ||
    opts.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');

  const xmlPath =
    opts.xml ||
    (opts.dryRun
      ? path.join(opts.staging, 'socpak-xml', `${slugifyModuleId(opts.socpak)}.bin.xml`)
      : await extractRootXml({
          socpak: opts.socpak,
          p4k: opts.p4k,
          starbreaker: opts.starbreaker,
          staging: opts.staging,
        }));

  const xmlText = await fs.readFile(xmlPath, 'utf8');
  const allRefs = parseCityChildRefs(xmlText);

  // Placed geometry = the root container's own content + every child container below it,
  // recursively (pads hold cargo pads, cargo pads hold freight elevators, ...). Each
  // placement carries its world transform, composed down the tree.
  const rootName = opts.socpak ? toPosix(opts.socpak) : null;
  const xmlCache = new Map();
  const loadChildRefs = async (name) => {
    const key = toPosix(name).toLowerCase();
    if (!xmlCache.has(key)) {
      let refs = null;
      try {
        const file = await readContainerXml(name, {
          p4k: opts.p4k,
          starbreaker: opts.starbreaker,
          staging: opts.staging,
          extract: !opts.dryRun,
        });
        // A container without its own XML has no children. In a dry run an
        // unextracted container is unknown, not empty.
        refs = file ? parseCityChildRefs(await fs.readFile(file, 'utf8')) : opts.dryRun ? null : [];
      } catch (err) {
        console.warn(`[warn] Could not read child list of ${name}: ${err.message}`);
        refs = null;
      }
      xmlCache.set(key, refs);
    }
    return xmlCache.get(key);
  };
  const tree = await expandContainerTree({
    rootRefs: allRefs,
    loadChildRefs,
    isExterior: (name) =>
      isExteriorCityModule(name, { includeRegex: opts.includeRegex, excludeRegex: opts.excludeRegex }),
  });

  const placements = [];
  if (rootName) {
    placements.push({
      name: rootName,
      socpakFilename: path.posix.basename(rootName),
      slug: slugifyModuleId(rootName),
      position: { x: 0, y: 0, z: 0 },
      rotationQuat: [0, 0, 0, 1],
      depth: 0,
    });
  }
  placements.push(...tree.placements);
  const skipped = [...tree.skipped];
  const sourceTotal = tree.sourceRefs + (rootName ? 1 : 0);

  // Deduplicate unique .socpak filenames
  const uniqueByFilename = new Map();
  for (const p of placements) {
    const key = p.socpakFilename.toLowerCase();
    if (!uniqueByFilename.has(key)) {
      uniqueByFilename.set(key, p);
    }
  }

  let uniqueModules = [...uniqueByFilename.values()];
  if (opts.maxModules !== null && Number.isFinite(opts.maxModules) && opts.maxModules >= 0) {
    const dropped = new Set(uniqueModules.slice(opts.maxModules).map((m) => m.socpakFilename.toLowerCase()));
    for (const p of placements) {
      if (dropped.has(p.socpakFilename.toLowerCase())) {
        skipped.push({ name: p.name, socpakFilename: p.socpakFilename, depth: p.depth, reason: 'max-modules' });
      }
    }
    uniqueModules = uniqueModules.slice(0, opts.maxModules);
  }
  const allowedFilenames = new Set(uniqueModules.map((m) => m.socpakFilename.toLowerCase()));
  const placedRefs = placements.filter((p) => allowedFilenames.has(p.socpakFilename.toLowerCase()));

  // Resolve origin metadata from --origin-xml, or existing manifest.json
  const manifestDir = path.join(opts.staging, 'pois', slug);
  const manifestPath = path.join(manifestDir, 'manifest.json');
  let existingManifest = null;
  if (await exists(manifestPath)) {
    try {
      existingManifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
    } catch {
      existingManifest = null;
    }
  }

  let originMeta = null;
  if (opts.originXml) {
    const originXmlText = await fs.readFile(opts.originXml, 'utf8');
    originMeta = findOriginInXml(originXmlText, {
      matchSocpak: opts.socpak || path.basename(xmlPath).replace(/\.bin\.xml$/i, '.socpak'),
      matchEntityName: opts.referenceFrame || existingManifest?.referenceFrame || null,
      matchStarMapRecord: existingManifest?.starMapRecord || null,
    });
    if (!originMeta) {
      throw new Error(`Could not find origin entry in ${opts.originXml} for ${opts.socpak || xmlPath}`);
    }
  }

  const rawModulesDir = path.join(opts.staging, 'raw-modules', 'v1');
  console.log(
    `[city] ${opts.title}: ${allRefs.length} root child refs, ${sourceTotal} placements in the tree (root included) -> ${placedRefs.length} placed instances (${uniqueModules.length} unique .socpak files)`,
  );
  for (const w of tree.warnings) {
    console.warn(`[warn] ${w.name}: child list unreadable (${w.reason}); its children are not placed`);
  }

  if (opts.coverageOnly) {
    // Audit: walk the whole tree (extracting containers as needed) and report what would be
    // dropped, without exporting GLBs or writing a manifest.
    const auditDir = path.join(opts.staging, 'audit', slug);
    await fs.mkdir(auditDir, { recursive: true });
    const coverage = {
      rootIncluded: Boolean(rootName),
      sourcePlacements: sourceTotal,
      plannedPlacements: placedRefs.length,
      uniqueGlbs: uniqueModules.length,
      skippedByReason: skipped.reduce((acc, sk) => ((acc[sk.reason] = (acc[sk.reason] || 0) + 1), acc), {}),
      skipped,
      unexpected: [...skipped.filter((sk) => !EXPECTED_SKIP_REASONS.has(sk.reason)), ...tree.warnings],
    };
    const reportPath = path.join(auditDir, 'export-report.json');
    await fs.writeFile(reportPath, `${JSON.stringify(coverage, null, 2)}\n`, 'utf8');
    console.log(
      `[audit] ${opts.poiId}: ${coverage.plannedPlacements} of ${coverage.sourcePlacements} source placements would export ` +
        `(${uniqueModules.length} GLBs); skipped ${JSON.stringify(coverage.skippedByReason)}; ` +
        `unexpected ${coverage.unexpected.length}; report: ${reportPath}`,
    );
    return { coverage, reportPath };
  }

  if (opts.dryRun) {
    for (const mod of uniqueModules) {
      const count = placedRefs.filter(
        (r) => r.socpakFilename.toLowerCase() === mod.socpakFilename.toLowerCase(),
      ).length;
      console.log(`  [dry-run] ${mod.socpakFilename} -> v1/${mod.slug}.glb (${count}x)`);
    }
    if (originMeta) {
      console.log(`  [dry-run] origin from XML: ${JSON.stringify(originMeta)}`);
    }
    return {
      uniqueCount: uniqueModules.length,
      placedCount: placedRefs.length,
      manifestPath,
    };
  }

  await fs.mkdir(rawModulesDir, { recursive: true });
  await fs.mkdir(manifestDir, { recursive: true });

  const exportedGlbs = [];
  const failedFilenames = new Set();
  const failureReasons = new Map();

  for (let i = 0; i < uniqueModules.length; i++) {
    const mod = uniqueModules[i];
    const outGlb = path.join(rawModulesDir, `${mod.slug}.glb`);
    const existingBytes = await fileSize(outGlb);
    if (opts.skipExisting && existingBytes > 0) {
      console.log(
        `[export ${i + 1}/${uniqueModules.length}] Skipping existing ${mod.slug}.glb (${formatBytes(existingBytes)})`,
      );
      exportedGlbs.push(outGlb);
      continue;
    }

    const args = [
      'socpak',
      'export',
      '--p4k',
      opts.p4k,
      '--kind',
      'bundled',
      '--materials',
      opts.materials,
      '--lod',
      String(opts.lod),
      '--mip',
      String(opts.mip),
      '--no-attachments',
      '--no-interior',
      '--no-lights',
      mod.socpakFilename,
      outGlb,
    ];
    console.log(`[export ${i + 1}/${uniqueModules.length}] ${mod.socpakFilename} -> ${mod.slug}.glb`);
    try {
      await runCommand(opts.starbreaker, args, {
        label: `starbreaker socpak export ${mod.socpakFilename}`,
      });
      const size = await fileSize(outGlb);
      if (size === 0) {
        console.warn(`[warn] Empty export for ${mod.socpakFilename}, skipping.`);
        failedFilenames.add(mod.socpakFilename.toLowerCase());
        failureReasons.set(mod.socpakFilename.toLowerCase(), 'empty-export');
      } else {
        console.log(`  -> ${formatBytes(size)}`);
        exportedGlbs.push(outGlb);
      }
    } catch (err) {
      console.warn(`[warn] Failed to export ${mod.socpakFilename}: ${err.message}`);
      failedFilenames.add(mod.socpakFilename.toLowerCase());
      failureReasons.set(mod.socpakFilename.toLowerCase(), 'export-failed');
    }
  }

  // Embed compact WebP textures across all exported GLBs in one batched scan
  if (exportedGlbs.length > 0 && opts.maxRes > 0) {
    console.log(
      `[textures] Embedding WebP textures (max-res ${opts.maxRes}) across ${exportedGlbs.length} GLB(s)...`,
    );
    await runCommand(
      process.execPath,
      [
        EMBED_TEXTURES_SCRIPT,
        ...exportedGlbs,
        '--in-place',
        '--max-res',
        String(opts.maxRes),
        '--p4k',
        opts.p4k,
        '--starbreaker',
        opts.starbreaker,
      ],
      { label: 'embed-textures.mjs' },
    );
  }

  // Build manifest.json preserving exact verified origin & rotationQuat
  // Coverage: every placement must end up exported or listed in `skipped` with a reason.
  const exportedPlacements = placedRefs.filter((r) => !failedFilenames.has(r.socpakFilename.toLowerCase()));
  for (const r of placedRefs) {
    const key = r.socpakFilename.toLowerCase();
    if (failedFilenames.has(key)) {
      skipped.push({ name: r.name, socpakFilename: r.socpakFilename, depth: r.depth, reason: failureReasons.get(key) });
    }
  }
  const unexpected = [...skipped.filter((s) => !EXPECTED_SKIP_REASONS.has(s.reason)), ...tree.warnings.map((w) => ({ name: w.name, reason: w.reason }))];
  const coverage = {
    rootIncluded: Boolean(rootName),
    sourcePlacements: sourceTotal,
    exportedPlacements: exportedPlacements.length,
    uniqueExportedGlbs: uniqueModules.length - failedFilenames.size,
    balanced: exportedPlacements.length + skipped.length === sourceTotal,
    skippedByReason: skipped.reduce((acc, s) => ((acc[s.reason] = (acc[s.reason] || 0) + 1), acc), {}),
    skipped,
    unexpected,
  };
  const reportPath = path.join(manifestDir, 'export-report.json');
  await fs.writeFile(reportPath, `${JSON.stringify(coverage, null, 2)}\n`, 'utf8');
  console.log(
    `[coverage] ${coverage.exportedPlacements} of ${coverage.sourcePlacements} source placements exported; ` +
      `${skipped.length} skipped (${JSON.stringify(coverage.skippedByReason)}); report: ${reportPath}`,
  );
  if (!coverage.balanced) {
    throw new Error('Coverage accounting is inconsistent: placements were neither exported nor reported as skipped');
  }
  if (unexpected.length > 0) {
    const list = unexpected.map((u) => `${u.name} (${u.reason})`).join(', ');
    console.warn(`[warn] ${unexpected.length} placement(s) dropped for unexpected reasons: ${list}`);
    if (opts.strictCoverage) {
      throw new Error(`strict coverage: ${unexpected.length} placement(s) dropped; see ${reportPath}`);
    }
  }

  const slugCounts = new Map();
  const modules = exportedPlacements.map((ref, idx) => ({
    id: buildModuleInstanceId(ref, idx, slugCounts),
    assetPath: `v1/${ref.slug}.glb`,
    position: [ref.position.x, ref.position.y, ref.position.z],
    rotationQuat: ref.rotationQuat,
    scale: 1,
    category: opts.category,
  }));

  const origin = originMeta?.origin || existingManifest?.origin || { x: 0, y: 0, z: 0 };
  const rotationQuat =
    originMeta?.rotationQuat || existingManifest?.rotationQuat || [0, 0, 0, 1];
  const referenceFrame =
    opts.referenceFrame || originMeta?.referenceFrame || existingManifest?.referenceFrame;
  const starMapRecord = originMeta?.starMapRecord || existingManifest?.starMapRecord;
  const socpakPath = originMeta?.socpakPath || existingManifest?.socpakPath;
  const boundingRadiusMeters =
    opts.boundingRadius && Number.isFinite(opts.boundingRadius) && opts.boundingRadius > 0
      ? opts.boundingRadius
      : Math.max(existingManifest?.boundingRadiusMeters || 0, computeBoundingRadius(modules));

  const manifest = {
    id: opts.poiId,
    name: opts.title,
    systemId: opts.systemId,
    ...(opts.parentBody || existingManifest?.parentBodyId
      ? { parentBodyId: opts.parentBody || existingManifest.parentBodyId }
      : {}),
    ...(referenceFrame ? { referenceFrame } : {}),
    ...(starMapRecord ? { starMapRecord } : {}),
    ...(socpakPath ? { socpakPath } : {}),
    origin,
    rotationQuat,
    boundingRadiusMeters,
    modules,
  };

  await fs.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  console.log(
    `[manifest] Wrote ${manifestPath} (${modules.length} placed instances, ${uniqueModules.length - failedFilenames.size} unique GLBs)`,
  );

  return {
    uniqueCount: uniqueModules.length - failedFilenames.size,
    placedCount: modules.length,
    failedCount: failedFilenames.size,
    manifestPath,
  };
}

const isMain =
  process.argv[1] &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isMain) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    if (opts.help) {
      printHelp();
      process.exit(0);
    }
    await exportCity(opts);
  } catch (err) {
    console.error(`[error] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

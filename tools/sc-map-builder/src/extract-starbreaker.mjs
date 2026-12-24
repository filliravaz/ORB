#!/usr/bin/env node
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const TOOL_ROOT = path.resolve(__dirname, '..');

export const DEFAULT_OUTPUT_DIR = path.resolve(TOOL_ROOT, '../../map-assets');
export const EMBED_TEXTURES_SCRIPT = path.join(__dirname, 'embed-textures.mjs');
export const COMPILE_UNIVERSE_SCRIPT = path.join(__dirname, 'compile-universe.mjs');
export const BUILD_PACK_SCRIPT = path.join(__dirname, 'build-pack.mjs');

export const ALL_STEPS = [
  'universe',
  'planets',
  'atmo',
  'terrain',
  'pois',
  'textures',
  'build',
];
const ALL_STEPS_SET = new Set(ALL_STEPS);
export const VALID_TEXTURES = new Set(['none', 'low', 'standard']);
export const VALID_PLANET_RES = new Set([512, 2048]);
export const VALID_SOCPAK_KINDS = new Set(['bundled', 'decomposed']);
const BUILD_TIERS = new Set(['universe', 'planets', 'terrain', 'pois']);

// Verified against Star Citizen LIVE Data.p4k using starbreaker 0.3.2.
// Note: no loot/item/inventory filters — ORB extracts map/geometry/environment data only.
// DCB --filter uses case-sensitive full record paths with '/' (* does not cross '/').
export const UNIVERSE_DCB_FILTERS = [
  'libs/foundry/records/starmap/**',
  'libs/foundry/records/environments/**',
];

export const ATMO_DCB_FILTERS = [
  'libs/foundry/records/roomsystem/atmospherestatetemplates/system/**',
  'libs/foundry/records/roomsystem/gascompositiontemplates/system/**',
];

// P4K --regex matches backslash-separated paths (e.g. Data\ObjectContainers\...).
// System and body socpaks contain plaintext <ObjectContainer> XML with pos/rot & starMapRecord UUIDs.
// The body ones (planets and moons) list everything on the ground.
export const UNIVERSE_P4K_REGEXES = [
  '(?i)^Data\\\\ObjectContainers\\\\PU\\\\system\\\\(stanton|pyro|nyx)\\\\(stanton|pyro|nyx)(system|\\d+[a-z]?)\\.socpak$',
  '(?i)^Data\\\\Localization\\\\english\\\\global\\.ini$',
];

export const PLANET_P4K_REGEXES = [
  '(?i)^Engine\\\\EngineAssets\\\\Textures\\\\Planets\\\\global\\\\.*\\.dds$',
  '(?i)^Data\\\\Textures\\\\planets\\\\.*\\.dds$',
];

export const ATMO_P4K_REGEXES = [
  '(?i)^Data\\\\Textures\\\\colorcharts\\\\.*_cch\\.dds$',
];

// Top-level ecosystem presets in Data.p4k; avoid bare "eco_" which false-matches "pu_pacheco_*.caf".
// Per-planet proprietary .ale/.altg/.brmp/.soc files live inside each planet's .socpak archive.
export const TERRAIN_P4K_REGEXES = [
  '(?i)^Data\\\\Libs\\\\EcoSystems\\\\PU\\\\system\\\\.*\\.eco$',
];

function parseCsvList(raw) {
  return String(raw)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function parseNonNegInt(raw, flag) {
  const num = Number(raw);
  if (!Number.isInteger(num) || num < 0) {
    throw new Error(`${flag} must be a non-negative integer (got "${raw}").`);
  }
  return num;
}

export function deriveTiers(steps) {
  const stepSet = new Set(steps);
  const tiers = ['universe', 'planets', 'terrain', 'pois'].filter((t) => {
    if (t === 'planets') return stepSet.has('planets') || stepSet.has('atmo');
    return stepSet.has(t);
  });
  return tiers.length > 0 ? tiers : ['universe', 'planets', 'pois'];
}

export function printHelp() {
  console.log(`ORB StarBreaker Extraction & Build Orchestrator

Usage:
  node src/extract-starbreaker.mjs --p4k <Data.p4k> --starbreaker <starbreaker.exe> --staging <dir> [options]

Required (unless --help):
  --p4k <path>             Path to Star Citizen Data.p4k (or SC_DATA_P4K env)
  --starbreaker <path>     Path to starbreaker.exe (or STARBREAKER_EXE env)
  --staging <dir>          Operator staging directory (never committed)

Options:
  --output <dir>           Output pack directory (default: ../../map-assets)
  --steps <csv>            Stages to run: universe,planets,atmo,terrain,pois,textures,build
                           (default: all)
  --game-version <str>     Star Citizen build tag recorded in catalog.json (default: "custom")
  --tiers <csv>            Override build-pack.mjs --tiers value
  --socpaks <csv>          Comma-separated socpak names to export in "pois" step
  --socpak-list <file>     Text file with one socpak name per line (# comments allowed)
  --socpak-kind <str>      Value passed to starbreaker socpak export --kind: bundled | decomposed (default: "bundled")
  --lod <n>                LOD level for socpak export (default: 0)
  --mip <n>                Mip level for socpak export (default: 0)
  --normals                Pass --normals to embed-textures.mjs
  --lods                   Pass --lods to build-pack.mjs
  --textures <mode>        none | low | standard (default: "none")
  --planet-res <px>        512 | 2048 (default: 512)
  --dry-run                Print every planned command without executing anything
  -h, --help               Show this help text
`);
}

export function parseArgs(argv, env = process.env) {
  const opts = {
    p4k: env.SC_DATA_P4K || null,
    starbreaker: env.STARBREAKER_EXE || null,
    staging: null,
    output: DEFAULT_OUTPUT_DIR,
    steps: [...ALL_STEPS],
    gameVersion: 'custom',
    tiers: null,
    socpaks: [],
    socpakList: null,
    socpakKind: 'bundled',
    lod: 0,
    mip: 0,
    normals: false,
    lods: false,
    textures: 'none',
    planetRes: 512,
    dryRun: false,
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
    } else if (arg === '--normals') {
      opts.normals = true;
    } else if (arg === '--lods') {
      opts.lods = true;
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
    } else if (arg === '--output') {
      opts.output = readValue(arg, i++);
    } else if (arg.startsWith('--output=')) {
      opts.output = arg.slice('--output='.length);
    } else if (arg === '--steps') {
      opts.steps = parseCsvList(readValue(arg, i++));
    } else if (arg.startsWith('--steps=')) {
      opts.steps = parseCsvList(arg.slice('--steps='.length));
    } else if (arg === '--game-version') {
      opts.gameVersion = readValue(arg, i++);
    } else if (arg.startsWith('--game-version=')) {
      opts.gameVersion = arg.slice('--game-version='.length);
    } else if (arg === '--tiers') {
      opts.tiers = parseCsvList(readValue(arg, i++));
    } else if (arg.startsWith('--tiers=')) {
      opts.tiers = parseCsvList(arg.slice('--tiers='.length));
    } else if (arg === '--socpaks') {
      opts.socpaks.push(...parseCsvList(readValue(arg, i++)));
    } else if (arg.startsWith('--socpaks=')) {
      opts.socpaks.push(...parseCsvList(arg.slice('--socpaks='.length)));
    } else if (arg === '--socpak-list') {
      opts.socpakList = readValue(arg, i++);
    } else if (arg.startsWith('--socpak-list=')) {
      opts.socpakList = arg.slice('--socpak-list='.length);
    } else if (arg === '--socpak-kind') {
      opts.socpakKind = readValue(arg, i++);
    } else if (arg.startsWith('--socpak-kind=')) {
      opts.socpakKind = arg.slice('--socpak-kind='.length);
    } else if (arg === '--lod') {
      opts.lod = parseNonNegInt(readValue(arg, i++), '--lod');
    } else if (arg.startsWith('--lod=')) {
      opts.lod = parseNonNegInt(arg.slice('--lod='.length), '--lod');
    } else if (arg === '--mip') {
      opts.mip = parseNonNegInt(readValue(arg, i++), '--mip');
    } else if (arg.startsWith('--mip=')) {
      opts.mip = parseNonNegInt(arg.slice('--mip='.length), '--mip');
    } else if (arg === '--textures') {
      opts.textures = readValue(arg, i++).toLowerCase();
    } else if (arg.startsWith('--textures=')) {
      opts.textures = arg.slice('--textures='.length).toLowerCase();
    } else if (arg === '--planet-res') {
      opts.planetRes = Number(readValue(arg, i++));
    } else if (arg.startsWith('--planet-res=')) {
      opts.planetRes = Number(arg.slice('--planet-res='.length));
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  if (opts.help) return opts;

  if (!opts.p4k) throw new Error('Missing required option: --p4k <Data.p4k>');
  if (!opts.starbreaker) throw new Error('Missing required option: --starbreaker <starbreaker.exe>');
  if (!opts.staging) throw new Error('Missing required option: --staging <dir>');

  if (opts.steps.length === 0) {
    throw new Error(`--steps must contain at least one of: ${ALL_STEPS.join(', ')}`);
  }
  const normalizedSteps = [];
  for (const raw of opts.steps) {
    const step = raw.toLowerCase();
    if (!ALL_STEPS_SET.has(step)) {
      throw new Error(
        `Invalid step "${raw}". Expected a subset of: ${ALL_STEPS.join(', ')}`,
      );
    }
    if (!normalizedSteps.includes(step)) normalizedSteps.push(step);
  }
  opts.steps = normalizedSteps;

  if (!VALID_TEXTURES.has(opts.textures)) {
    throw new Error(
      `Invalid --textures mode "${opts.textures}". Expected one of: none, low, standard`,
    );
  }
  if (!VALID_PLANET_RES.has(opts.planetRes)) {
    throw new Error(
      `Invalid --planet-res "${opts.planetRes}". Expected 512 or 2048`,
    );
  }
  if (!VALID_SOCPAK_KINDS.has(opts.socpakKind)) {
    throw new Error(
      `Invalid --socpak-kind "${opts.socpakKind}". Expected bundled or decomposed`,
    );
  }

  if (opts.tiers) {
    for (const tier of opts.tiers) {
      if (!BUILD_TIERS.has(tier.toLowerCase())) {
        throw new Error(
          `Invalid tier "${tier}". Expected a subset of: universe, planets, terrain, pois`,
        );
      }
    }
    opts.tiers = opts.tiers.map((t) => t.toLowerCase());
  }

  return opts;
}

export async function loadSocpakNames(opts) {
  const names = [...(opts.socpaks ?? [])];
  if (opts.socpakList) {
    const text = await fs.readFile(opts.socpakList, 'utf8');
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      names.push(trimmed);
    }
  }
  return Array.from(new Set(names));
}

async function findGlbFiles(dir) {
  const found = [];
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
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.glb')) {
        found.push(full);
      }
    }
  }
  return found.sort();
}

/**
 * Pure planner returning ordered `{ step, label, command, args, note? }` entries.
 * Never constructs shell strings so Windows paths with spaces stay safe.
 */
export function buildExtractionPlan(opts, { socpakNames = opts.socpaks ?? [], glbFiles = [] } = {}) {
  const plan = [];
  const stepSet = new Set(opts.steps);
  const staging = path.resolve(opts.staging);
  const output = path.resolve(opts.output ?? DEFAULT_OUTPUT_DIR);
  const rawModulesDir = path.join(staging, 'raw-modules');
  const sb = opts.starbreaker;
  const p4k = opts.p4k;

  if (stepSet.has('universe')) {
    const dcbOutDir = path.join(staging, 'universe', 'raw-dcb');
    for (const filter of UNIVERSE_DCB_FILTERS) {
      plan.push({
        step: 'universe',
        label: `Extract universe DCB records (${filter})`,
        command: sb,
        args: ['dcb', 'extract', '--p4k', p4k, '--format', 'json', '-o', dcbOutDir, '--filter', filter],
      });
    }
    const p4kOutDir = path.join(staging, 'universe', 'raw-p4k');
    for (const regex of UNIVERSE_P4K_REGEXES) {
      plan.push({
        step: 'universe',
        label: `Extract system hierarchy / localization (${regex})`,
        command: sb,
        args: ['p4k', 'extract', '--p4k', p4k, '-o', p4kOutDir, '--regex', regex],
      });
    }
    plan.push({
      step: 'universe',
      label: 'Compile universe/<system>.json',
      command: process.execPath,
      args: [
        COMPILE_UNIVERSE_SCRIPT,
        '--staging',
        staging,
        '--output',
        staging,
        '--report-coverage',
        path.join(staging, 'audit', 'universe-coverage.json'),
      ],
    });
  }

  if (stepSet.has('planets')) {
    const outDir = path.join(staging, 'planets', 'raw');
    for (const regex of PLANET_P4K_REGEXES) {
      plan.push({
        step: 'planets',
        label: `Extract planet maps (${regex})`,
        command: sb,
        args: ['p4k', 'extract', '--p4k', p4k, '-o', outDir, '--regex', regex, '--convert', 'dds-png'],
      });
    }
  }

  if (stepSet.has('atmo')) {
    const dcbOutDir = path.join(staging, 'planets', 'atmo-dcb');
    for (const filter of ATMO_DCB_FILTERS) {
      plan.push({
        step: 'atmo',
        label: `Extract atmosphere / gas DCB records (${filter})`,
        command: sb,
        args: ['dcb', 'extract', '--p4k', p4k, '--format', 'json', '-o', dcbOutDir, '--filter', filter],
      });
    }
    const outDir = path.join(staging, 'planets', 'atmo-raw');
    for (const regex of ATMO_P4K_REGEXES) {
      plan.push({
        step: 'atmo',
        label: `Extract color-chart LUTs (${regex})`,
        command: sb,
        args: ['p4k', 'extract', '--p4k', p4k, '-o', outDir, '--regex', regex],
      });
    }
  }

  if (stepSet.has('terrain')) {
    const outDir = path.join(staging, 'terrain', 'raw');
    const note =
      'StarBreaker extracts top-level .eco presets only; per-planet proprietary .ale/.altg/.brmp/.soc files reside inside each planet .socpak (e.g. stanton1.socpak) and compiling them into terrain/index.json + <body>_<hash>.bin requires an operator conversion step.';
    TERRAIN_P4K_REGEXES.forEach((regex, idx) => {
      plan.push({
        step: 'terrain',
        label: `Extract raw terrain ecosystem inputs (${regex})`,
        command: sb,
        args: ['p4k', 'extract', '--p4k', p4k, '-o', outDir, '--regex', regex],
        ...(idx === 0 ? { note } : {}),
      });
    });
  }

  if (stepSet.has('pois')) {
    for (const name of socpakNames) {
      const safeBase = name
        .replace(/\.socpak$/i, '')
        .replace(/\.glb$/i, '')
        .replace(/[\\/:*?"<>|\s]+/g, '_');
      const outGlb = path.join(rawModulesDir, `${safeBase}.glb`);
      plan.push({
        step: 'pois',
        label: `Export socpak "${name}"`,
        command: sb,
        args: [
          'socpak',
          'export',
          name,
          outGlb,
          '--p4k',
          p4k,
          '--kind',
          opts.socpakKind ?? 'bundled',
          '--lod',
          String(opts.lod ?? 0),
          '--mip',
          String(opts.mip ?? 0),
        ],
      });
    }
  }

  if (stepSet.has('textures') && opts.textures !== 'none') {
    const maxRes = opts.textures === 'standard' ? 1024 : 512;
    const args = [
      EMBED_TEXTURES_SCRIPT,
      '--p4k',
      p4k,
      '--starbreaker',
      sb,
      '--in-place',
      '--max-res',
      String(maxRes),
    ];
    if (opts.normals) args.push('--normals');
    const targets =
      glbFiles.length > 0 ? glbFiles : [path.join(rawModulesDir, '<exported>.glb')];
    args.push(...targets);
    plan.push({
      step: 'textures',
      label: `Embed textures into staged GLBs (${opts.textures}, max ${maxRes}px)`,
      command: process.execPath,
      args,
    });
  }

  if (stepSet.has('build')) {
    const tiers = opts.tiers ?? deriveTiers(opts.steps);
    const buildArgs = [
      BUILD_PACK_SCRIPT,
      '--input',
      staging,
      '--output',
      output,
      '--game-version',
      opts.gameVersion ?? 'custom',
      '--tiers',
      tiers.join(','),
      '--textures',
      opts.textures,
      '--planet-res',
      String(opts.planetRes ?? 512),
    ];
    if (opts.lods) buildArgs.push('--lods');
    plan.push({
      step: 'build',
      label: 'Compile ORB map-assets pack',
      command: process.execPath,
      args: buildArgs,
    });
    plan.push({
      step: 'build',
      label: 'Validate compiled pack',
      command: process.execPath,
      args: [BUILD_PACK_SCRIPT, '--validate', output],
    });
  }

  return plan;
}

function formatCommand(command, args) {
  const quote = (token) => (/\s|"/.test(token) ? `"${token.replace(/"/g, '\\"')}"` : token);
  return [command, ...args].map(quote).join(' ');
}

function runCommand(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: 'inherit',
      shell: false,
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${path.basename(command)} exited with code ${code}`));
    });
  });
}

export async function runExtraction(opts, { execute = runCommand, log = console.log } = {}) {
  const socpakNames = await loadSocpakNames(opts);
  const staging = path.resolve(opts.staging);
  const rawModulesDir = path.join(staging, 'raw-modules');
  const glbFiles =
    !opts.dryRun && opts.steps.includes('textures') && opts.textures !== 'none'
      ? await findGlbFiles(rawModulesDir)
      : [];

  if (opts.steps.includes('pois') && socpakNames.length === 0) {
    log('[warn] "pois" step enabled but no --socpaks or --socpak-list supplied; skipping socpak exports.');
  }

  if (!opts.dryRun && opts.steps.includes('pois') && socpakNames.length > 0) {
    await fs.mkdir(rawModulesDir, { recursive: true });
  }

  const plan = buildExtractionPlan(opts, { socpakNames, glbFiles });

  for (const item of plan) {
    if (item.note) {
      log(`[note] ${item.note}`);
    }
    if (opts.dryRun) {
      log(`[dry-run:${item.step}] ${formatCommand(item.command, item.args)}`);
      continue;
    }
    if (item.step === 'textures' && glbFiles.length === 0) {
      log(`[skip:textures] No .glb files found in ${rawModulesDir}`);
      continue;
    }
    log(`[run:${item.step}] ${item.label}`);
    await execute(item.command, item.args);
  }

  return plan;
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
    await runExtraction(opts);
  } catch (err) {
    console.error(`[error] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

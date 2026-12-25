import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  ALL_STEPS,
  ATMO_DCB_FILTERS,
  BUILD_PACK_SCRIPT,
  COMPILE_UNIVERSE_SCRIPT,
  EMBED_TEXTURES_SCRIPT,
  TERRAIN_P4K_REGEXES,
  UNIVERSE_DCB_FILTERS,
  UNIVERSE_P4K_REGEXES,
  buildExtractionPlan,
  parseArgs,
  runExtraction,
} from './extract-starbreaker.mjs';

const BASE_ARGS = [
  '--p4k',
  'C:\\Program Files\\RSI\\StarCitizen\\LIVE\\Data.p4k',
  '--starbreaker',
  'C:\\My Tools\\starbreaker.exe',
  '--staging',
  'C:\\orb staging',
];

describe('extract-starbreaker parseArgs', () => {
  it('accepts --help without required args', () => {
    const opts = parseArgs(['--help'], {});
    assert.equal(opts.help, true);
  });

  it('rejects missing required args', () => {
    assert.throws(() => parseArgs([], {}), /--p4k/);
    assert.throws(() => parseArgs(['--p4k', 'Data.p4k'], {}), /--starbreaker/);
    assert.throws(
      () => parseArgs(['--p4k', 'Data.p4k', '--starbreaker', 'sb.exe'], {}),
      /--staging/,
    );
  });

  it('rejects invalid steps, textures, planet-res, and lod/mip', () => {
    assert.throws(() => parseArgs([...BASE_ARGS, '--steps', 'universe,nope'], {}), /Invalid step/);
    assert.throws(() => parseArgs([...BASE_ARGS, '--textures', 'ultra'], {}), /Invalid --textures/);
    assert.throws(() => parseArgs([...BASE_ARGS, '--planet-res', '1024'], {}), /Invalid --planet-res/);
    assert.throws(() => parseArgs([...BASE_ARGS, '--lod', '-1'], {}), /--lod/);
    assert.throws(() => parseArgs([...BASE_ARGS, '--mip', 'abc'], {}), /--mip/);
    assert.throws(() => parseArgs([...BASE_ARGS, '--socpak-kind', 'poi'], {}), /Invalid --socpak-kind/);
  });

  it('defaults to all steps, --textures none, and --socpak-kind bundled', () => {
    const opts = parseArgs(BASE_ARGS, {});
    assert.deepEqual(opts.steps, ALL_STEPS);
    assert.equal(opts.textures, 'none');
    assert.equal(opts.planetRes, 512);
    assert.equal(opts.socpakKind, 'bundled');
    assert.equal(opts.lods, false);
    assert.equal(opts.normals, false);
  });
});

describe('extract-starbreaker buildExtractionPlan', () => {
  it('builds safe argv arrays with Windows paths containing spaces and no loot globs', () => {
    const opts = parseArgs(
      [...BASE_ARGS, '--socpaks', 'covalexshippinghub,newbabbage', '--textures', 'low', '--lods'],
      {},
    );
    const plan = buildExtractionPlan(opts, { socpakNames: opts.socpaks });

    assert.ok(plan.length > 0);
    for (const item of plan) {
      assert.equal(typeof item.command, 'string');
      assert.ok(Array.isArray(item.args));
      assert.ok(item.args.every((a) => typeof a === 'string'));
      const joined = item.args.join(' ').toLowerCase();
      assert.equal(/loot/.test(joined), false, `unexpected loot glob in ${joined}`);
    }

    const poiItems = plan.filter((p) => p.step === 'pois');
    assert.equal(poiItems.length, 2);
    assert.equal(poiItems[0].command, opts.starbreaker);
    assert.ok(poiItems[0].args.includes(opts.p4k));
    assert.equal(poiItems[0].args[0], 'socpak');
    assert.equal(poiItems[0].args[1], 'export');
    assert.equal(poiItems[0].args[2], 'covalexshippinghub');
    assert.equal(poiItems[0].args[3], path.join(path.resolve(opts.staging), 'raw-modules', 'covalexshippinghub.glb'));
    const kindIdx = poiItems[0].args.indexOf('--kind');
    assert.equal(poiItems[0].args[kindIdx + 1], 'bundled');
  });

  it('filters steps and omits embed-textures when --textures none', () => {
    const opts = parseArgs([...BASE_ARGS, '--steps', 'universe,textures,build', '--textures', 'none'], {});
    const plan = buildExtractionPlan(opts);
    assert.equal(plan.some((p) => p.step === 'textures'), false);
    assert.equal(plan.some((p) => p.step === 'planets'), false);
    assert.equal(plan.some((p) => p.step === 'universe'), true);
    assert.equal(plan.some((p) => p.step === 'build'), true);
  });

  it('includes embed-textures with --normals and build-pack with --lods + --validate', () => {
    const opts = parseArgs(
      [
        ...BASE_ARGS,
        '--steps',
        'textures,build',
        '--textures',
        'standard',
        '--normals',
        '--lods',
        '--planet-res',
        '2048',
      ],
      {},
    );
    const plan = buildExtractionPlan(opts);
    const texStep = plan.find((p) => p.step === 'textures');
    assert.ok(texStep);
    assert.equal(texStep.args[0], EMBED_TEXTURES_SCRIPT);
    assert.ok(texStep.args.includes('--normals'));
    assert.ok(texStep.args.includes('1024'));
    assert.ok(texStep.args.at(-1).endsWith('raw-modules'));

    const buildSteps = plan.filter((p) => p.step === 'build');
    assert.equal(buildSteps.length, 2);
    assert.equal(buildSteps[0].args[0], BUILD_PACK_SCRIPT);
    assert.ok(buildSteps[0].args.includes('--lods'));
    assert.ok(buildSteps[0].args.includes('2048'));
    assert.equal(buildSteps[1].args[0], BUILD_PACK_SCRIPT);
    assert.equal(buildSteps[1].args[1], '--validate');
  });

  it('includes verified LIVE DCB filters, --regex p4k patterns, and terrain note', () => {
    const opts = parseArgs([...BASE_ARGS, '--steps', 'universe,planets,atmo,terrain'], {});
    const plan = buildExtractionPlan(opts);

    const universeDcb = plan.filter((p) => p.step === 'universe' && p.args[0] === 'dcb');
    assert.deepEqual(
      universeDcb.map((p) => p.args[p.args.indexOf('--filter') + 1]),
      UNIVERSE_DCB_FILTERS,
    );
    const universeP4k = plan.filter((p) => p.step === 'universe' && p.args[0] === 'p4k');
    assert.deepEqual(
      universeP4k.map((p) => p.args[p.args.indexOf('--regex') + 1]),
      UNIVERSE_P4K_REGEXES,
    );

    const compile = plan.findIndex((p) => p.args[0] === COMPILE_UNIVERSE_SCRIPT);
    assert.equal(plan[compile].step, 'universe');
    assert.ok(compile > plan.indexOf(universeP4k.at(-1)), 'compiles after everything is extracted');

    const atmoDcb = plan.filter((p) => p.step === 'atmo' && p.args[0] === 'dcb');
    assert.deepEqual(
      atmoDcb.map((p) => p.args[p.args.indexOf('--filter') + 1]),
      ATMO_DCB_FILTERS,
    );

    const p4kItems = plan.filter((p) => p.args[0] === 'p4k');
    assert.ok(p4kItems.length > 0);
    for (const item of p4kItems) {
      assert.ok(item.args.includes('--regex'), `expected --regex in ${item.args.join(' ')}`);
      assert.equal(item.args.includes('--filter'), false, `unexpected --filter in ${item.args.join(' ')}`);
    }

    const terrainItems = plan.filter((p) => p.step === 'terrain');
    assert.equal(terrainItems.length, TERRAIN_P4K_REGEXES.length);
    assert.equal(TERRAIN_P4K_REGEXES.some((r) => /\*eco_\*/.test(r)), false);
    assert.ok(terrainItems.some((p) => typeof p.note === 'string' && p.note.includes('.ale')));
  });
});

describe('extract-starbreaker runExtraction --dry-run', () => {
  it('never executes subprocesses in --dry-run mode', async () => {
    let calls = 0;
    const logs = [];
    const opts = parseArgs(
      [...BASE_ARGS, '--dry-run', '--socpaks', 'covalexshippinghub', '--textures', 'low', '--lods'],
      {},
    );
    const plan = await runExtraction(opts, {
      execute: async () => {
        calls += 1;
      },
      log: (msg) => logs.push(msg),
    });

    assert.equal(calls, 0);
    assert.ok(plan.length > 0);
    assert.ok(logs.some((line) => line.startsWith('[dry-run:')));
    assert.ok(logs.some((line) => line.startsWith('[note]')));
  });

  it('escapes backslashes and quotes in dry-run command output', async () => {
    const logs = [];
    const opts = parseArgs(
      [
        '--p4k',
        'C:\\Game\\Dir "Quoted"\\Data.p4k',
        '--starbreaker',
        'C:\\Tools\\starbreaker.exe',
        '--staging',
        'C:\\orb staging\\',
        '--steps',
        'pois',
        '--socpaks',
        'demo',
        '--dry-run',
      ],
      {},
    );
    await runExtraction(opts, {
      execute: async () => {},
      log: (msg) => logs.push(msg),
    });

    const poiLine = logs.find((line) => line.startsWith('[dry-run:pois] '));
    assert.ok(poiLine, 'expected a [dry-run:pois] line');
    assert.ok(poiLine.includes('"C:\\\\Tools\\\\starbreaker.exe"'), poiLine);
    assert.ok(poiLine.includes('"C:\\\\Game\\\\Dir \\"Quoted\\"\\\\Data.p4k"'), poiLine);
    const expectedOut = path
      .join(path.resolve('C:\\orb staging\\'), 'raw-modules', 'demo.glb')
      .replace(/\\/g, '\\\\');
    assert.ok(poiLine.includes(`"${expectedOut}"`), poiLine);
  });
});

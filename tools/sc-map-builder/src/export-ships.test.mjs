import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildGroups, mergeIndex, parseArgs, runProcess, weldPositions } from './export-ships.mjs';

test('buildGroups shares one job per geometry and skips noise', () => {
  const v = (name, geom) => ({ name, geom, movement: 'Spaceship' });
  const jobs = buildGroups([
    v('DRAK_Cutlass_Black', 'a/cutlass.cga'),
    v('DRAK_Cutlass', 'a/cutlass.cga'),
    v('DRAK_Cutlass_AI', 'a/cutlass.cga'),
    v('AEGS_Gladius', 'a/gladius.cga'),
  ]);
  assert.deepEqual(jobs.map((j) => [j.file, j.names.length]), [['aegs_gladius', 1], ['drak_cutlass', 2]]);
});

test('--only keeps ships whose name contains one of the listed parts', () => {
  const v = (name) => ({ name, geom: `${name}.cga`, movement: 'Spaceship' });
  const { only } = parseArgs(['--only', 'Cutlass,gladius']);
  const jobs = buildGroups([v('DRAK_Cutlass'), v('AEGS_Gladius'), v('ANVL_Arrow')], { only });
  assert.deepEqual(jobs.map((j) => j.file), ['aegs_gladius', 'drak_cutlass']);
});

test('weldPositions merges shared corners and drops collapsed triangles', () => {
  const positions = [0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 0, 0];
  const out = weldPositions(positions, [0, 1, 2, 1, 3, 2]);
  assert.equal(out.positions.length, 9);
  assert.deepEqual([...out.indices], [0, 1, 2]);
});

test('mergeIndex keeps ships a run did not replace', () => {
  const old = {
    a: { file: 'ships/a.glb', lengthM: 1 },
    b: { file: 'ships/b.glb', lengthM: 2 },
  };
  const results = [{ file: 'c', aliases: ['c'], lengthM: 3 }];
  assert.deepEqual(Object.keys(mergeIndex(old, results, { partial: true })), ['a', 'b', 'c']);
  assert.deepEqual(Object.keys(mergeIndex(old, results, { failedFiles: new Set(['b']) })), ['b', 'c']);
});

test('runProcess writes the output of a program to a file', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'orb-ships-'));
  try {
    const stdoutFile = path.join(dir, 'dump.json');
    const { code } = await runProcess(process.execPath, ['-e', 'process.stdout.write("{}")'], { stdoutFile });
    assert.equal(code, 0);
    assert.equal(await fs.readFile(stdoutFile, 'utf8'), '{}');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

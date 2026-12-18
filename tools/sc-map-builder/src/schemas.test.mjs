import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { validatePack } from './build-pack.mjs';
import { isSafeRelativePath } from './schemas.mjs';

test('isSafeRelativePath blocks traversal, absolute paths, backslashes, and schemes', () => {
  assert.equal(isSafeRelativePath('universe/stanton.json'), true);
  assert.equal(isSafeRelativePath('modules/abc123def456.glb'), true);
  assert.equal(isSafeRelativePath('../secret.json'), false);
  assert.equal(isSafeRelativePath('pois/../../secret.json'), false);
  assert.equal(isSafeRelativePath('/etc/passwd'), false);
  assert.equal(isSafeRelativePath('C:\\Windows\\win.ini'), false);
  assert.equal(isSafeRelativePath('pois\\outpost\\manifest.json'), false);
  assert.equal(isSafeRelativePath('https://example.com/a.json'), false);
});

test('validatePack rejects unsafe poiSummary.manifestPath traversal', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'orb-pack-test-'));
  try {
    await fs.mkdir(path.join(tmpDir, 'universe'), { recursive: true });
    await fs.writeFile(
      path.join(tmpDir, 'catalog.json'),
      JSON.stringify({
        version: '1',
        systems: [{ id: 'sys', name: 'Sys', path: 'universe/sys.json' }],
        pois: [],
      }),
    );
    await fs.writeFile(
      path.join(tmpDir, 'universe', 'sys.json'),
      JSON.stringify({
        id: 'sys',
        name: 'Sys',
        bodies: [],
        pois: [
          {
            id: 'poi-1',
            name: 'POI 1',
            category: 'station',
            systemId: 'sys',
            position: { x: 0, y: 0, z: 0 },
            manifestPath: '../outside.json',
          },
        ],
      }),
    );

    const res = await validatePack(tmpDir);
    assert.equal(res.valid, false);
    assert.ok(
      res.errors.some((e) => e.includes('expected safe relative POSIX path')),
      `Expected unsafe path error, got: ${res.errors.join('; ')}`,
    );
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

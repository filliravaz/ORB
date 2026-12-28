import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { resolveExternalUri } from './module-cache.mjs';

const INPUT = path.join('/assets', 'ships', 'hull.gltf');

test('resolveExternalUri allows relative paths inside the input directory', () => {
  assert.equal(
    resolveExternalUri(INPUT, 'textures/diffuse.png'),
    path.resolve(path.dirname(INPUT), 'textures/diffuse.png'),
  );
  assert.equal(
    resolveExternalUri(INPUT, '..texture.png'),
    path.resolve(path.dirname(INPUT), '..texture.png'),
  );
});

test('resolveExternalUri rejects path traversal and null bytes', () => {
  assert.throws(() => resolveExternalUri(INPUT, '../secret.txt'), /escapes input directory/);
  assert.throws(() => resolveExternalUri(INPUT, '%2e%2e/secret.txt'), /escapes input directory/);
  assert.throws(() => resolveExternalUri(INPUT, 'a%00.png'), /null byte/);
});

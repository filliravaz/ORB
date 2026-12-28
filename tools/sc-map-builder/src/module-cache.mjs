import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CACHE_FILE = '.build-cache.json';
const PIPELINE_PACKAGES = [
  '@gltf-transform/core',
  '@gltf-transform/extensions',
  '@gltf-transform/functions',
  'meshoptimizer',
];

export function packageVersion(name) {
  let dir = path.dirname(fileURLToPath(import.meta.resolve(name)));
  for (;;) {
    const file = path.join(dir, 'package.json');
    if (fsSync.existsSync(file)) {
      const pkg = JSON.parse(fsSync.readFileSync(file, 'utf8'));
      if (pkg.name === name) return pkg.version;
    }
    const parent = path.dirname(dir);
    if (parent === dir) throw new Error(`Cannot find the version of ${name}`);
    dir = parent;
  }
}

let toolVersion = null;

function getToolVersion() {
  toolVersion ??= crypto
    .createHash('sha256')
    .update(fsSync.readFileSync(new URL('./optimize-glb.mjs', import.meta.url)))
    .update(PIPELINE_PACKAGES.map((name) => `${name}@${packageVersion(name)}`).join())
    .digest('hex');
  return toolVersion;
}

/** External buffers and images of a .gltf (or a .glb, which may also point outside itself). */
function externalUris(bytes) {
  const isGlb = bytes.length > 20 && bytes.toString('latin1', 0, 4) === 'glTF';
  const json = JSON.parse(
    (isGlb ? bytes.subarray(20, 20 + bytes.readUInt32LE(12)) : bytes).toString('utf8'),
  );
  return [...(json.buffers ?? []), ...(json.images ?? [])]
    .map((item) => item.uri)
    .filter((uri) => uri && !uri.startsWith('data:'));
}

/** Resolves an external glTF URI strictly inside the input file's directory. */
export function resolveExternalUri(inputPath, uri) {
  const decoded = decodeURIComponent(uri);
  if (decoded.includes('\0')) {
    throw new Error(`Invalid external URI in ${inputPath}: contains null byte`);
  }
  const baseDir = path.resolve(path.dirname(inputPath));
  const resolved = path.resolve(baseDir, decoded);
  const rel = path.relative(baseDir, resolved);
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new Error(`External URI escapes input directory in ${inputPath}: ${uri}`);
  }
  return resolved;
}

/** Content key of one input under the options that change its output. */
export async function cacheKey(inputPath, options) {
  const bytes = await fs.readFile(inputPath);
  const hash = crypto.createHash('sha256');
  // Lengths keep the boundaries between parts unambiguous.
  const add = (part) => hash.update(`${part.length}:`).update(part);
  add(getToolVersion());
  add(JSON.stringify(options));
  add(bytes);
  for (const uri of externalUris(bytes)) {
    add(await fs.readFile(resolveExternalUri(inputPath, uri)));
  }
  return hash.digest('hex');
}

export async function loadCache(outputDir) {
  try {
    const data = JSON.parse(await fs.readFile(path.join(outputDir, CACHE_FILE), 'utf8'));
    return new Map(Object.entries(data.entries));
  } catch {
    return new Map();
  }
}

export async function saveCache(outputDir, entries) {
  await fs.mkdir(outputDir, { recursive: true });
  const file = path.join(outputDir, CACHE_FILE);
  const temp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(temp, JSON.stringify({ entries: Object.fromEntries(entries) }));
  await fs.rename(temp, file);
}

export async function fileSize(file) {
  try {
    return (await fs.stat(file)).size;
  } catch {
    return null;
  }
}

/** A hit needs every output at its recorded size; only LODs recorded as dropped may be absent. */
export async function isHit(outputDir, entry) {
  if (!entry?.sizes || !entry.result?.assetPath) return false;
  for (const [rel, size] of Object.entries(entry.sizes)) {
    const actual = await fileSize(path.join(outputDir, rel));
    if (actual === size) continue;
    if (actual !== null || rel === entry.result.assetPath || !entry.dropped?.includes(rel)) {
      return false;
    }
  }
  return true;
}

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import {
  cacheKey,
  fileSize,
  isHit,
  loadCache,
  packageVersion,
  saveCache,
} from './module-cache.mjs';
import { DEFAULT_LOD_MIN_TRIANGLES, loadOptionalSharp, optimizeGlbFile } from './optimize-glb.mjs';

const WORKER_TAG = 'orb-module-pool';

if (!isMainThread && workerData === WORKER_TAG) {
  parentPort.on('message', async ({ file, outputDir, options }) => {
    try {
      const warnings = [];
      const result = await optimizeGlbFile(file, outputDir, {
        ...options,
        onWarning: (msg) => warnings.push(msg),
      });
      parentPort.postMessage({ result, warnings });
    } catch (err) {
      parentPort.postMessage({ error: err.message });
    }
  });
}

/**
 * Optimizes `files[i]` for each `i` in `indices`, calling `onDone(i, result, warnings)`.
 * After a failure no new file is started; the ones in flight finish, then the first
 * failing file in input order is reported.
 */
async function runPool(files, indices, outputDir, options, concurrency, onDone) {
  let next = 0;
  let failure = null;
  const fail = (index, message) => {
    if (!failure || index < failure.index) failure = { index, message };
  };
  const size = Math.min(concurrency, indices.length);

  const lane = async () => {
    let worker = null;
    try {
      while (!failure && next < indices.length) {
        const index = indices[next++];
        const file = files[index];
        try {
          let reply;
          if (size === 1) {
            const warnings = [];
            const result = await optimizeGlbFile(file, outputDir, {
              ...options,
              onWarning: (msg) => warnings.push(msg),
            });
            reply = { result, warnings };
          } else {
            worker ??= new Worker(new URL(import.meta.url), { workerData: WORKER_TAG });
            reply = await ask(worker, { file, outputDir, options });
            if (reply.error !== undefined) throw new Error(reply.error);
          }
          await onDone(index, reply.result, reply.warnings);
        } catch (err) {
          fail(index, err.message);
        }
      }
    } finally {
      await worker?.terminate();
    }
  };

  await Promise.all(Array.from({ length: size }, lane));
  if (failure) {
    throw new Error(`Failed to optimize ${files[failure.index]}: ${failure.message}`);
  }
}

function ask(worker, message) {
  return new Promise((resolve, reject) => {
    const settle = (fn, value) => {
      worker.off('message', onMessage).off('error', onError).off('exit', onExit);
      fn(value);
    };
    const onMessage = (reply) => settle(resolve, reply);
    const onError = (err) => settle(reject, err);
    const onExit = (code) => settle(reject, new Error(`worker exited with code ${code}`));
    worker.on('message', onMessage).on('error', onError).on('exit', onExit);
    worker.postMessage(message);
  });
}

/**
 * Incremental, parallel `optimizeGlbFile` over many inputs.
 *
 * Resolves to `{ results, cached, built, settle }`; `results[i]` belongs to `files[i]`.
 * `settle(referenced)` is the LOD clean-up, to call once the manifests are known with the
 * set of asset paths they name: it regenerates named LODs that an earlier run dropped,
 * deletes unnamed LODs that this run added, and records them as dropped in the cache.
 */
export async function optimizeModules(
  files,
  outputDir,
  {
    textures = 'none',
    lods = false,
    lodMinTriangles = DEFAULT_LOD_MIN_TRIANGLES,
    stripProxies = true,
    concurrency = Math.max(1, Math.min(os.cpus().length - 1, 8)),
    cache = true,
    onWarning = null,
  } = {},
) {
  const options = { textures, lods: Boolean(lods), lodMinTriangles, stripProxies };
  // Loaded here first: the key depends on it, and native add-ons want the main thread first.
  const sharp = await loadOptionalSharp();
  const keyOptions = { ...options, sharp: sharp ? packageVersion('sharp') : null };
  const modulesDir = path.join(outputDir, 'modules');
  const before = new Set(
    (await fs.readdir(modulesDir).catch(() => [])).map((name) => `modules/${name}`),
  );
  const entries = cache ? await loadCache(outputDir) : new Map();

  const results = new Array(files.length);
  const keys = new Array(files.length);
  const misses = [];
  for (let i = 0; i < files.length; i++) {
    // An unreadable input has no key; building it reports the error with its name.
    keys[i] = cache ? await cacheKey(files[i], keyOptions).catch(() => null) : null;
    const entry = entries.get(keys[i]);
    if (await isHit(outputDir, entry)) {
      results[i] = {
        ...entry.result,
        outputPath: path.join(outputDir, 'modules', `${entry.result.hash}.glb`),
      };
      for (const msg of entry.warnings) onWarning?.(msg);
    } else {
      misses.push(i);
    }
  }

  const record = async (index, result, warnings) => {
    results[index] = result;
    for (const msg of warnings) onWarning?.(msg);
    if (!keys[index]) return;
    const { outputPath, deduplicated, ...stored } = result;
    const sizes = {};
    for (const rel of [result.assetPath, ...Object.values(result.lodPaths ?? {})]) {
      sizes[rel] = await fileSize(path.join(outputDir, rel));
    }
    entries.set(keys[index], { result: stored, sizes, dropped: [], warnings });
  };

  try {
    await runPool(files, misses, outputDir, options, concurrency, record);
  } finally {
    if (cache) {
      const used = new Set(keys);
      for (const [key, entry] of entries) {
        if (used.has(key)) continue;
        const rel = entry?.result?.assetPath;
        if (!rel || (await fileSize(path.join(outputDir, rel))) === null) entries.delete(key);
      }
      await saveCache(outputDir, entries);
    }
  }

  // Workers race to write, so "deduplicated" is derived in input order, as a serial run sees it.
  const seen = new Set(before);
  for (const result of results) {
    result.deduplicated = seen.has(result.assetPath);
    seen.add(result.assetPath);
    for (const rel of Object.values(result.lodPaths ?? {})) seen.add(rel);
  }

  const settle = async (referenced) => {
    const missing = [];
    for (let i = 0; i < results.length; i++) {
      for (const rel of Object.values(results[i].lodPaths ?? {})) {
        if (referenced.has(rel) && (await fileSize(path.join(outputDir, rel))) === null) {
          missing.push(i);
          break;
        }
      }
    }
    await runPool(files, missing, outputDir, options, concurrency, async () => {});

    const assets = new Set(results.map((r) => r.assetPath));
    for (const { lodPaths } of results) {
      for (const rel of Object.values(lodPaths ?? {})) {
        if (referenced.has(rel) || assets.has(rel) || before.has(rel)) continue;
        await fs.rm(path.join(outputDir, rel), { force: true });
      }
    }

    if (!cache) return;
    const stored = await loadCache(outputDir);
    for (const key of keys) {
      const entry = stored.get(key);
      if (!entry) continue;
      entry.dropped = [];
      for (const rel of Object.keys(entry.sizes)) {
        if ((await fileSize(path.join(outputDir, rel))) === null) entry.dropped.push(rel);
      }
    }
    await saveCache(outputDir, stored);
  };

  return { results, cached: files.length - misses.length, built: misses.length, settle };
}

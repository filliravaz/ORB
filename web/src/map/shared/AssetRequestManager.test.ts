import assert from 'node:assert/strict';
import test from 'node:test';
import { AssetRequestManager } from './AssetRequestManager.ts';

function makeResponse(bytes: Uint8Array): Response {
  return new Response(bytes as BodyInit, { status: 200 });
}

test('AssetRequestManager deduplicates concurrent in-flight requests for the same URL', async () => {
  let fetchCalls = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });

  const manager = new AssetRequestManager({
    fetchFn: async () => {
      fetchCalls += 1;
      await gate;
      return makeResponse(new Uint8Array([1, 2, 3, 4]));
    },
  });

  const p1 = manager.fetchArrayBuffer('https://example.test/a.bin');
  const p2 = manager.fetchArrayBuffer('https://example.test/a.bin');

  assert.equal(manager.getStats().inFlight, 1);
  release();

  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(fetchCalls, 1);
  assert.equal(r1.byteLength, 4);
  assert.equal(r2.byteLength, 4);
  assert.equal(r1, r2);
});

test('AssetRequestManager enforces concurrency cap and priority ordering', async () => {
  const started: string[] = [];
  const resolvers = new Map<string, () => void>();

  const manager = new AssetRequestManager({
    maxConcurrency: 1,
    fetchFn: (input) => {
      const url = String(input);
      started.push(url);
      return new Promise<Response>((resolve) => {
        resolvers.set(url, () => resolve(makeResponse(new Uint8Array([7]))));
      });
    },
  });

  const first = manager.fetchArrayBuffer('https://example.test/first', { priority: 'normal' });
  const low = manager.fetchArrayBuffer('https://example.test/low', { priority: 'low' });
  const high = manager.fetchArrayBuffer('https://example.test/high', { priority: 'high' });

  // Wait one microtask so the first request enters fetchFn
  await Promise.resolve();
  assert.deepEqual(started, ['https://example.test/first']);

  resolvers.get('https://example.test/first')?.();
  await first;
  await Promise.resolve();
  assert.deepEqual(started, ['https://example.test/first', 'https://example.test/high']);

  resolvers.get('https://example.test/high')?.();
  await high;
  await Promise.resolve();
  assert.deepEqual(started, [
    'https://example.test/first',
    'https://example.test/high',
    'https://example.test/low',
  ]);

  resolvers.get('https://example.test/low')?.();
  await low;
});

test('AssetRequestManager cancels underlying fetch only when all callers abort', async () => {
  let aborted = false;
  let release!: () => void;

  const manager = new AssetRequestManager({
    fetchFn: (_input, init) =>
      new Promise<Response>((resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          aborted = true;
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        });
        release = () => resolve(makeResponse(new Uint8Array([9, 8])));
      }),
  });

  const ac1 = new AbortController();
  const ac2 = new AbortController();
  const p1 = manager.fetchArrayBuffer('https://example.test/shared.bin', { signal: ac1.signal });
  const p2 = manager.fetchArrayBuffer('https://example.test/shared.bin', { signal: ac2.signal });

  await Promise.resolve();
  ac1.abort();
  await assert.rejects(p1, { name: 'AbortError' });
  assert.equal(aborted, false);

  release();
  const buf = await p2;
  assert.equal(buf.byteLength, 2);

  // Separate request where the sole caller aborts cancels the underlying fetch
  const ac3 = new AbortController();
  const p3 = manager.fetchArrayBuffer('https://example.test/cancel.bin', { signal: ac3.signal });
  await Promise.resolve();
  ac3.abort();
  await assert.rejects(p3, { name: 'AbortError' });
  assert.equal(aborted, true);
});

test('AssetRequestManager evicts least-recently-used entries when byte budget is exceeded', async () => {
  let fetchCalls = 0;

  const manager = new AssetRequestManager({
    maxCacheBytes: 10,
    fetchFn: async () => {
      fetchCalls += 1;
      return makeResponse(new Uint8Array(5));
    },
  });

  await manager.fetchArrayBuffer('https://example.test/1.bin');
  await manager.fetchArrayBuffer('https://example.test/2.bin');
  assert.equal(fetchCalls, 2);
  assert.equal(manager.getStats().cachedBytes, 10);

  // Touch 1.bin so 2.bin becomes LRU
  await manager.fetchArrayBuffer('https://example.test/1.bin');
  assert.equal(fetchCalls, 2);

  // Inserting 3.bin must evict 2.bin, keeping 1.bin cached
  await manager.fetchArrayBuffer('https://example.test/3.bin');
  assert.equal(fetchCalls, 3);
  assert.equal(manager.getStats().cachedBytes, 10);

  await manager.fetchArrayBuffer('https://example.test/1.bin');
  assert.equal(fetchCalls, 3);

  await manager.fetchArrayBuffer('https://example.test/2.bin');
  assert.equal(fetchCalls, 4);

  manager.dispose();
  assert.equal(manager.getStats().cachedBytes, 0);
  assert.equal(manager.getStats().cachedEntries, 0);
});

test('AssetRequestManager releases active slots when active fetches abort', async () => {
  const manager = new AssetRequestManager({
    maxConcurrency: 1,
    fetchFn: (_input, init) =>
      new Promise<Response>((resolve, reject) => {
        if (init?.signal?.aborted) {
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
          return;
        }
        init?.signal?.addEventListener('abort', () => {
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        });
        if (String(_input).endsWith('/after.bin')) {
          resolve(makeResponse(new Uint8Array([42])));
        }
      }),
  });

  const ac = new AbortController();
  const abortedReq = manager.fetchArrayBuffer('https://example.test/stalled.bin', {
    signal: ac.signal,
  });
  await Promise.resolve();
  ac.abort();
  await assert.rejects(abortedReq, { name: 'AbortError' });

  const next = await manager.fetchArrayBuffer('https://example.test/after.bin');
  assert.equal(next.byteLength, 1);
  assert.equal(manager.getStats().active, 0);
});

test('AssetRequestManager.dispose rejects queued requests without a signal', async () => {
  const manager = new AssetRequestManager({
    maxConcurrency: 1,
    fetchFn: (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        });
      }),
  });

  const active = manager.fetchArrayBuffer('https://example.test/active.bin');
  const queued = manager.fetchArrayBuffer('https://example.test/queued.bin');
  await Promise.resolve();

  manager.dispose();
  await assert.rejects(active, { name: 'AbortError' });
  await assert.rejects(queued, { name: 'AbortError' });
  assert.equal(manager.getStats().inFlight, 0);
  assert.equal(manager.getStats().queued, 0);
});

test('AssetRequestManager reorders its queue when the view changes, within a priority', async () => {
  const started: string[] = [];
  const finish: Array<() => void> = [];
  const manager = new AssetRequestManager({
    maxConcurrency: 1,
    fetchFn: (input) => {
      started.push(String(input));
      return new Promise<Response>((resolve) => finish.push(() => resolve(makeResponse(new Uint8Array(1)))));
    },
  });
  const rank: Record<string, number> = { a: 1, b: 2, c: 3 };
  const next = async () => {
    finish.shift()?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  void manager.fetchArrayBuffer('first');
  for (const id of ['a', 'b', 'c']) void manager.fetchArrayBuffer(id, { order: () => rank[id] });
  void manager.fetchArrayBuffer('low', { priority: 'low', order: () => 0 });
  await Promise.resolve();
  await next();
  // The camera turns: c is now ahead of b
  rank.c = 0;
  await next();
  await next();
  await next();
  assert.deepEqual(started, ['first', 'a', 'c', 'b', 'low']);
  await next();
});

test('AssetRequestManager drops an aborted queued request without fetching it', async () => {
  const started: string[] = [];
  let finish!: () => void;
  const manager = new AssetRequestManager({
    maxConcurrency: 1,
    fetchFn: (input) => {
      started.push(String(input));
      return new Promise<Response>((resolve) => {
        finish = () => resolve(makeResponse(new Uint8Array(1)));
      });
    },
  });
  const active = manager.fetchArrayBuffer('active');
  const abort = new AbortController();
  const queued = manager.fetchArrayBuffer('queued', { signal: abort.signal });
  await Promise.resolve();
  abort.abort();
  await assert.rejects(queued, { name: 'AbortError' });
  assert.equal(manager.getStats().queued, 0);
  finish();
  await active;
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(started, ['active']);
  assert.equal(manager.getStats().aborted, 1);
});

test('AssetRequestManager.getStats counts requests, bytes, cache hits and evictions', async () => {
  const manager = new AssetRequestManager({
    maxCacheBytes: 10,
    fetchFn: async (input) => (String(input) === 'j' ? new Response('{"é":1}') : makeResponse(new Uint8Array(6))),
  });
  await manager.fetchArrayBuffer('a');
  await manager.fetchArrayBuffer('a');
  await manager.fetchArrayBuffer('b');
  assert.deepEqual(await manager.fetchJson('j', { useMemoryCache: false }), { é: 1 });
  const { requests, bytesFetched, cacheHits, evictions, cachedBytes } = manager.getStats();
  assert.deepEqual(
    { requests, bytesFetched, cacheHits, evictions, cachedBytes },
    { requests: 3, bytesFetched: 20, cacheHits: 1, evictions: 1, cachedBytes: 6 },
  );
});

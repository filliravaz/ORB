export type AssetPriority = 'high' | 'normal' | 'low';

export interface AssetRequestManagerOptions {
  /** Maximum number of concurrent network fetches. Default: 6. */
  maxConcurrency?: number;
  /** Maximum in-memory LRU cache size in bytes. Default: 64 MiB. */
  maxCacheBytes?: number;
  /** Custom fetch implementation (useful for unit tests). */
  fetchFn?: typeof fetch;
}

export interface AssetRequestOptions {
  priority?: AssetPriority;
  /**
   * Rank within the priority, lowest first. Read each time a download slot frees up, so a value
   * that follows the camera reorders the queue by itself.
   */
  order?: () => number;
  signal?: AbortSignal;
  /** Passed to `fetch(..., { cache })`. */
  cache?: RequestCache;
  /** Set `false` to bypass reading/writing the in-memory LRU cache while keeping in-flight deduplication. */
  useMemoryCache?: boolean;
}

export interface AssetRequestStats {
  inFlight: number;
  queued: number;
  active: number;
  cachedEntries: number;
  cachedBytes: number;
  maxCacheBytes: number;
  /** Lifetime counters; take the difference of two readings to measure an interval. */
  requests: number;
  /** Decoded body bytes of completed downloads (not the compressed transfer size). */
  bytesFetched: number;
  cacheHits: number;
  evictions: number;
  aborted: number;
}

interface CacheEntry {
  value: ArrayBuffer | unknown;
  bytes: number;
}

interface InFlightEntry {
  key: string;
  url: string;
  kind: 'buffer' | 'json';
  priority: number;
  /** Live rank of each caller still waiting; the most urgent one counts. */
  orders: Set<() => number>;
  cacheMode?: RequestCache;
  useMemoryCache: boolean;
  controller: AbortController;
  promise: Promise<CacheEntry>;
  callers: number;
  state: 'queued' | 'active' | 'done';
  countedActive: boolean;
  start: () => void;
}

const PRIORITY_RANK: Record<AssetPriority, number> = {
  low: 0,
  normal: 1,
  high: 2,
};

const DEFAULT_MAX_CONCURRENCY = 6;
const DEFAULT_MAX_CACHE_BYTES = 64 * 1024 * 1024;

function createAbortError(signal?: AbortSignal): Error {
  if (signal?.reason instanceof Error) return signal.reason;
  const err = new Error('The operation was aborted.');
  err.name = 'AbortError';
  return err;
}

function estimateStringBytes(text: string): number {
  return text.length * 2;
}

/** Entries without a live rank go first, as they did before ranks existed. */
function orderOf(entry: InFlightEntry): number {
  let best = Infinity;
  for (const order of entry.orders) best = Math.min(best, order());
  return entry.orders.size === 0 ? -Infinity : best;
}

export class AssetRequestManager {
  private readonly maxConcurrency: number;
  private readonly maxCacheBytes: number;
  private readonly fetchFn?: typeof fetch;

  private readonly cache = new Map<string, CacheEntry>();
  private readonly inFlight = new Map<string, InFlightEntry>();
  private readonly queue: InFlightEntry[] = [];

  private cacheBytes = 0;
  private activeCount = 0;
  private readonly totals = { requests: 0, bytesFetched: 0, cacheHits: 0, evictions: 0, aborted: 0 };

  constructor(options: AssetRequestManagerOptions = {}) {
    this.maxConcurrency = Math.max(1, options.maxConcurrency ?? DEFAULT_MAX_CONCURRENCY);
    this.maxCacheBytes = Math.max(0, options.maxCacheBytes ?? DEFAULT_MAX_CACHE_BYTES);
    this.fetchFn = options.fetchFn;
  }

  fetchArrayBuffer(
    url: string,
    options: AssetRequestOptions = {},
  ): Promise<ArrayBuffer> {
    return this.request(url, 'buffer', options) as Promise<ArrayBuffer>;
  }

  fetchJson<T = unknown>(
    url: string,
    options: AssetRequestOptions = {},
  ): Promise<T> {
    return this.request(url, 'json', options) as Promise<T>;
  }

  /**
   * Returns current queue/cache diagnostics.
   */
  getStats(): AssetRequestStats {
    return {
      inFlight: this.inFlight.size,
      queued: this.queue.length,
      active: this.activeCount,
      cachedEntries: this.cache.size,
      cachedBytes: this.cacheBytes,
      maxCacheBytes: this.maxCacheBytes,
      ...this.totals,
    };
  }

  /**
   * Clears the in-memory LRU cache without aborting active requests.
   */
  clear(): void {
    this.cache.clear();
    this.cacheBytes = 0;
  }

  /**
   * Aborts all queued/active requests and clears the in-memory LRU cache.
   */
  dispose(): void {
    for (const entry of Array.from(this.inFlight.values())) {
      this.cancelEntry(entry);
    }
    this.inFlight.clear();
    this.queue.length = 0;
    this.clear();
  }

  private request(
    url: string,
    kind: 'buffer' | 'json',
    options: AssetRequestOptions,
  ): Promise<ArrayBuffer | unknown> {
    const signal = options.signal;
    if (signal?.aborted) {
      return Promise.reject(createAbortError(signal));
    }

    const key = `${kind}:${url}`;
    const useMemoryCache = options.useMemoryCache ?? true;

    if (useMemoryCache) {
      const cached = this.getCached(key);
      if (cached) {
        this.totals.cacheHits += 1;
        return Promise.resolve(cached.value);
      }
    }

    const priorityRank = PRIORITY_RANK[options.priority ?? 'normal'];
    let entry = this.inFlight.get(key);

    if (entry) {
      // Promote queued entry if the new caller needs it sooner
      entry.priority = Math.max(entry.priority, priorityRank);
    } else {
      entry = this.createEntry(key, url, kind, priorityRank, options.cache, useMemoryCache);
      this.inFlight.set(key, entry);
      this.queue.push(entry);
      this.pump();
    }

    entry.callers += 1;
    if (options.order) entry.orders.add(options.order);
    return this.attachCaller(entry, signal, options.order);
  }

  private createEntry(
    key: string,
    url: string,
    kind: 'buffer' | 'json',
    priority: number,
    cacheMode: RequestCache | undefined,
    useMemoryCache: boolean,
  ): InFlightEntry {
    const controller = new AbortController();
    let startResolve!: () => void;
    const startGate = new Promise<void>((resolve) => {
      startResolve = resolve;
    });

    const entry: InFlightEntry = {
      key,
      url,
      kind,
      priority,
      orders: new Set(),
      cacheMode,
      useMemoryCache,
      controller,
      promise: Promise.resolve({ value: undefined, bytes: 0 }),
      callers: 0,
      state: 'queued',
      countedActive: false,
      start: startResolve,
    };

    entry.promise = startGate.then(async (): Promise<CacheEntry> => {
      if (controller.signal.aborted) {
        throw createAbortError(controller.signal);
      }

      const doFetch = this.fetchFn ?? fetch;
      const init: RequestInit = { signal: controller.signal };
      if (cacheMode) {
        init.cache = cacheMode;
      }

      this.totals.requests += 1;
      const res = await doFetch(url, init);
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} loading ${url}`);
      }

      const body = await res.arrayBuffer();
      this.totals.bytesFetched += body.byteLength;
      let cacheEntry: CacheEntry;
      if (kind === 'buffer') {
        cacheEntry = { value: body, bytes: body.byteLength };
      } else {
        const text = new TextDecoder().decode(body);
        const parsed = JSON.parse(text) as unknown;
        cacheEntry = { value: parsed, bytes: estimateStringBytes(text) };
      }

      if (entry.useMemoryCache && !controller.signal.aborted) {
        this.setCached(key, cacheEntry);
      }

      return cacheEntry;
    }).finally(() => {
      entry.state = 'done';
      if (this.inFlight.get(key) === entry) {
        this.inFlight.delete(key);
      }
      if (entry.countedActive) {
        entry.countedActive = false;
        this.activeCount = Math.max(0, this.activeCount - 1);
      }
      this.pump();
    });

    return entry;
  }

  private attachCaller(
    entry: InFlightEntry,
    signal?: AbortSignal,
    order?: () => number,
  ): Promise<ArrayBuffer | unknown> {
    if (!signal) {
      return entry.promise.then((res) => res.value);
    }

    return new Promise<ArrayBuffer | unknown>((resolve, reject) => {
      let settled = false;

      const onAbort = () => {
        if (settled) return;
        settled = true;
        entry.callers = Math.max(0, entry.callers - 1);
        if (order) entry.orders.delete(order);
        if (entry.callers === 0 && entry.state !== 'done') {
          this.cancelEntry(entry);
        }
        reject(createAbortError(signal));
      };

      signal.addEventListener('abort', onAbort, { once: true });

      entry.promise.then(
        (res) => {
          signal.removeEventListener('abort', onAbort);
          if (settled) return;
          settled = true;
          resolve(res.value);
        },
        (err: unknown) => {
          signal.removeEventListener('abort', onAbort);
          if (settled) return;
          settled = true;
          reject(err);
        },
      );
    });
  }

  private cancelEntry(entry: InFlightEntry): void {
    const wasQueued = entry.state === 'queued';
    if (wasQueued) {
      const idx = this.queue.indexOf(entry);
      if (idx !== -1) {
        this.queue.splice(idx, 1);
      }
    }
    entry.state = 'done';
    this.totals.aborted += 1;
    if (this.inFlight.get(entry.key) === entry) {
      this.inFlight.delete(entry.key);
    }
    entry.controller.abort();
    // Wake queued promise gate so `.finally()` runs cleanly without unhandled rejection
    if (wasQueued) {
      entry.start();
    }
  }

  /** Removes the most urgent entry: priority, then live rank, then arrival. The queue stays short. */
  private takeNext(): InFlightEntry {
    let best = 0;
    let bestOrder = orderOf(this.queue[0]);
    for (let i = 1; i < this.queue.length; i += 1) {
      const lead = this.queue[i].priority - this.queue[best].priority;
      if (lead < 0) continue;
      const order = orderOf(this.queue[i]);
      if (lead > 0 || order < bestOrder) {
        best = i;
        bestOrder = order;
      }
    }
    return this.queue.splice(best, 1)[0];
  }

  private pump(): void {
    while (this.activeCount < this.maxConcurrency && this.queue.length > 0) {
      const next = this.takeNext();
      if (next.state !== 'queued') continue;
      next.state = 'active';
      next.countedActive = true;
      this.activeCount += 1;
      next.start();
    }
  }

  private getCached(key: string): CacheEntry | undefined {
    const entry = this.cache.get(key);
    if (!entry) return undefined;
    // Refresh insertion order to mark as most-recently-used
    this.cache.delete(key);
    this.cache.set(key, entry);
    return entry;
  }

  private setCached(key: string, entry: CacheEntry): void {
    if (this.maxCacheBytes === 0 || entry.bytes > this.maxCacheBytes) {
      return;
    }

    const existing = this.cache.get(key);
    if (existing) {
      this.cacheBytes -= existing.bytes;
      this.cache.delete(key);
    }

    while (this.cacheBytes + entry.bytes > this.maxCacheBytes && this.cache.size > 0) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.cache.get(oldestKey);
      this.cache.delete(oldestKey);
      this.totals.evictions += 1;
      if (oldest) {
        this.cacheBytes -= oldest.bytes;
      }
    }

    this.cache.set(key, entry);
    this.cacheBytes += entry.bytes;
  }
}

export const sharedAssetRequestManager = new AssetRequestManager();

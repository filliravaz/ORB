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
  signal?: AbortSignal;
  /** Passed to `fetch(..., { cache })`. */
  cache?: RequestCache;
  /** Set `false` to bypass reading/writing the in-memory LRU cache while keeping in-flight deduplication. */
  useMemoryCache?: boolean;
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

export class AssetRequestManager {
  private readonly maxConcurrency: number;
  private readonly maxCacheBytes: number;
  private readonly fetchFn?: typeof fetch;

  private readonly cache = new Map<string, CacheEntry>();
  private readonly inFlight = new Map<string, InFlightEntry>();
  private readonly queue: InFlightEntry[] = [];

  private cacheBytes = 0;
  private activeCount = 0;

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
  getStats(): {
    inFlight: number;
    queued: number;
    active: number;
    cachedEntries: number;
    cachedBytes: number;
  } {
    return {
      inFlight: this.inFlight.size,
      queued: this.queue.length,
      active: this.activeCount,
      cachedEntries: this.cache.size,
      cachedBytes: this.cacheBytes,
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
        return Promise.resolve(cached.value);
      }
    }

    const priorityRank = PRIORITY_RANK[options.priority ?? 'normal'];
    let entry = this.inFlight.get(key);

    if (entry) {
      // Promote queued entry if the new caller needs it sooner
      if (entry.state === 'queued' && priorityRank > entry.priority) {
        entry.priority = priorityRank;
        this.sortQueue();
      }
    } else {
      entry = this.createEntry(key, url, kind, priorityRank, options.cache, useMemoryCache);
      this.inFlight.set(key, entry);
      this.insertQueued(entry);
      this.pump();
    }

    entry.callers += 1;
    return this.attachCaller(entry, signal);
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

      const res = await doFetch(url, init);
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} loading ${url}`);
      }

      let cacheEntry: CacheEntry;
      if (kind === 'buffer') {
        const buffer = await res.arrayBuffer();
        cacheEntry = { value: buffer, bytes: buffer.byteLength };
      } else {
        const text = await res.text();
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
    if (this.inFlight.get(entry.key) === entry) {
      this.inFlight.delete(entry.key);
    }
    entry.controller.abort();
    // Wake queued promise gate so `.finally()` runs cleanly without unhandled rejection
    if (wasQueued) {
      entry.start();
    }
  }

  private sortQueue(): void {
    this.queue.sort((a, b) => b.priority - a.priority);
  }

  /**
   * Inserts a new entry keeping the queue ordered by descending priority, FIFO within a priority
   * (same ordering as a stable `sortQueue()`), without re-sorting the whole queue per request.
   */
  private insertQueued(entry: InFlightEntry): void {
    let idx = this.queue.length;
    while (idx > 0 && this.queue[idx - 1].priority < entry.priority) {
      idx -= 1;
    }
    this.queue.splice(idx, 0, entry);
  }

  private pump(): void {
    while (this.activeCount < this.maxConcurrency && this.queue.length > 0) {
      const next = this.queue.shift()!;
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
      if (oldest) {
        this.cacheBytes -= oldest.bytes;
      }
    }

    this.cache.set(key, entry);
    this.cacheBytes += entry.bytes;
  }
}

export const sharedAssetRequestManager = new AssetRequestManager();

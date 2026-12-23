import {
  CUBE_FACE_COUNT,
  getTileCenterDir,
  getTileOrigin,
  tileKeyId,
  type CubeFace,
  type TileKey,
  type Vec3Tuple,
} from './cubeSphere.ts';

export type TileReadyState = 'requested' | 'ready';

export interface VisibleTileEntry {
  key: TileKey;
  id: string;
  morph: number;
  sse: number;
  origin: Vec3Tuple;
}

export interface QuadtreeControllerOptions {
  radius: number;
  minLevel?: number;
  maxLevel?: number;
  sseThreshold?: number;
  /** Fraction of `sseThreshold` below which a split node is allowed to merge back. Default: 0.72. */
  mergeHysteresis?: number;
  /** Maximum number of tracked tiles before LRU eviction. Default: 256. */
  maxTiles?: number;
  /** Duration in ms to animate morph factor `1 -> 0` after refinement. Default: 250. */
  morphDurationMs?: number;
  viewportHeightPx?: number;
  fovDeg?: number;
  /** World-space geometric error at level 0. Default: `radius * 0.25`. */
  geometricErrorAtLevel0?: number;
}

export interface QuadtreeUpdateResult {
  visible: VisibleTileEntry[];
  toRequest: TileKey[];
  evicted: string[];
}

interface ManagedTile {
  key: TileKey;
  id: string;
  state: TileReadyState;
  split: boolean;
  /** Timestamp (ms) when tile became ready for morphing, or null if not yet animating. */
  morphStartMs: number | null;
  morph: number;
  lastUsedMs: number;
  lastFrame: number;
  origin: Vec3Tuple;
  centerDir: Vec3Tuple;
  /** Lazily cached child keys (static per tile) so split nodes don't reallocate them every frame. */
  childKeys: TileKey[] | null;
}

interface PendingRequest {
  key: TileKey;
  sse: number;
}

function bySseDescending(a: PendingRequest, b: PendingRequest): number {
  return b.sse - a.sse;
}

const indexBufferCache = new Map<number, Uint16Array | Uint32Array>();

/**
 * Builds (and caches) the shared triangle index buffer for an `n x n` cell tile (`(n+1)^2` vertices).
 * Uses `Uint16Array` when vertex count fits in 16 bits, otherwise `Uint32Array`.
 */
export function buildTileIndices(n: number): Uint16Array | Uint32Array {
  if (!Number.isInteger(n) || n < 1) {
    throw new Error(`Invalid tile segment count: ${n}`);
  }
  const cached = indexBufferCache.get(n);
  if (cached) return cached;

  const vertsPerSide = n + 1;
  const vertCount = vertsPerSide * vertsPerSide;
  const indexCount = n * n * 6;
  const indices =
    vertCount <= 65535 ? new Uint16Array(indexCount) : new Uint32Array(indexCount);

  let ptr = 0;
  for (let y = 0; y < n; y += 1) {
    const row0 = y * vertsPerSide;
    const row1 = row0 + vertsPerSide;
    for (let x = 0; x < n; x += 1) {
      const a = row0 + x;
      const b = a + 1;
      const c = row1 + x;
      const d = c + 1;
      // Counter-clockwise winding facing outward (right x up = +forward)
      indices[ptr++] = a;
      indices[ptr++] = b;
      indices[ptr++] = c;
      indices[ptr++] = b;
      indices[ptr++] = d;
      indices[ptr++] = c;
    }
  }

  indexBufferCache.set(n, indices);
  return indices;
}

export class QuadtreeController {
  private readonly radius: number;
  private readonly minLevel: number;
  private readonly maxLevel: number;
  private readonly sseThreshold: number;
  private readonly mergeThreshold: number;
  private readonly maxTiles: number;
  private readonly morphDurationMs: number;
  private readonly defaultViewportHeightPx: number;
  private readonly defaultFovDeg: number;
  private readonly geometricErrorAtLevel0: number;

  private readonly tiles = new Map<string, ManagedTile>();
  private frameCounter = 0;
  private rootKeys: TileKey[] = [];

  // Per-frame scratch state, reused to avoid allocating on every update
  private readonly requestMap = new Map<string, PendingRequest>();
  private readonly requestScratch: PendingRequest[] = [];
  private readonly childScratch: ManagedTile[] = [];

  constructor(options: QuadtreeControllerOptions) {
    this.radius = options.radius;
    this.minLevel = Math.max(0, options.minLevel ?? 0);
    this.maxLevel = Math.max(this.minLevel, options.maxLevel ?? 8);
    this.sseThreshold = Math.max(0.5, options.sseThreshold ?? 12);
    const hysteresis = Math.min(0.99, Math.max(0.1, options.mergeHysteresis ?? 0.72));
    this.mergeThreshold = this.sseThreshold * hysteresis;
    this.maxTiles = Math.max(CUBE_FACE_COUNT, options.maxTiles ?? 256);
    this.morphDurationMs = Math.max(1, options.morphDurationMs ?? 250);
    this.defaultViewportHeightPx = Math.max(1, options.viewportHeightPx ?? 1080);
    this.defaultFovDeg = Math.max(1, Math.min(170, options.fovDeg ?? 60));
    this.geometricErrorAtLevel0 =
      options.geometricErrorAtLevel0 ?? Math.max(1, this.radius * 0.25);

    for (let f = 0; f < CUBE_FACE_COUNT; f += 1) {
      const key: TileKey = { face: f as CubeFace, level: 0, i: 0, j: 0 };
      this.rootKeys.push(key);
    }
  }

  public getTileCount(): number {
    return this.tiles.size;
  }

  public getTileState(id: string): TileReadyState | undefined {
    return this.tiles.get(id)?.state;
  }

  public markTileReady(id: string, nowMs: number): void {
    const tile = this.tiles.get(id);
    if (!tile) return;
    if (tile.state !== 'ready') {
      tile.state = 'ready';
      tile.morph = tile.key.level > this.minLevel ? 1 : 0;
      tile.morphStartMs = tile.key.level > this.minLevel ? null : nowMs;
    }
    tile.lastUsedMs = nowMs;
  }

  public markTileFailed(id: string): void {
    const tile = this.tiles.get(id);
    if (!tile) return;
    if (tile.state === 'requested') {
      this.tiles.delete(id);
    }
  }

  public update(
    cameraPos: Vec3Tuple,
    nowMs: number,
    options?: { viewportHeightPx?: number; fovDeg?: number },
  ): QuadtreeUpdateResult {
    this.frameCounter += 1;
    const viewportHeightPx = options?.viewportHeightPx ?? this.defaultViewportHeightPx;
    const fovDeg = options?.fovDeg ?? this.defaultFovDeg;
    const fovRad = (fovDeg * Math.PI) / 180;
    const sseScale = viewportHeightPx / (2 * Math.tan(fovRad * 0.5));

    const camDistSq =
      cameraPos[0] * cameraPos[0] + cameraPos[1] * cameraPos[1] + cameraPos[2] * cameraPos[2];
    const radiusSq = this.radius * this.radius;
    const canHorizonCull = camDistSq > radiusSq * 1.02;
    const invCamDist = canHorizonCull ? 1 / Math.sqrt(camDistSq) : 0;
    const camDirX = cameraPos[0] * invCamDist;
    const camDirY = cameraPos[1] * invCamDist;
    const camDirZ = cameraPos[2] * invCamDist;

    const visible: VisibleTileEntry[] = [];
    const requestMap = this.requestMap;
    requestMap.clear();

    for (const rootKey of this.rootKeys) {
      this.visit(
        rootKey,
        cameraPos,
        canHorizonCull,
        camDirX,
        camDirY,
        camDirZ,
        nowMs,
        sseScale,
        visible,
        requestMap,
      );
    }

    const toRequest: TileKey[] = [];
    if (requestMap.size > 0) {
      const pending = this.requestScratch;
      pending.length = 0;
      for (const entry of requestMap.values()) {
        pending.push(entry);
      }
      pending.sort(bySseDescending);
      for (const entry of pending) {
        toRequest.push(entry.key);
      }
    }

    const evicted = this.evictLru();

    return { visible, toRequest, evicted };
  }

  public dispose(): void {
    this.tiles.clear();
    this.requestMap.clear();
    this.requestScratch.length = 0;
    this.childScratch.length = 0;
  }

  private getOrCreateTile(key: TileKey, nowMs: number): ManagedTile {
    const id = tileKeyId(key);
    let tile = this.tiles.get(id);
    if (!tile) {
      const origin = getTileOrigin(key.face, key.level, key.i, key.j, this.radius);
      const centerDir = getTileCenterDir(key.face, key.level, key.i, key.j);
      tile = {
        key,
        id,
        state: 'requested',
        split: false,
        morphStartMs: null,
        morph: key.level > this.minLevel ? 1 : 0,
        lastUsedMs: nowMs,
        lastFrame: this.frameCounter,
        origin,
        centerDir,
        childKeys: null,
      };
      this.tiles.set(id, tile);
    } else {
      tile.lastUsedMs = nowMs;
      tile.lastFrame = this.frameCounter;
    }
    return tile;
  }

  private computeSse(tile: ManagedTile, cameraPos: Vec3Tuple, sseScale: number): number {
    const dx = cameraPos[0] - tile.origin[0];
    const dy = cameraPos[1] - tile.origin[1];
    const dz = cameraPos[2] - tile.origin[2];
    const dist = Math.hypot(dx, dy, dz);
    // Account for tile angular half-width so large low-level tiles split smoothly
    const tileArcRadius = (Math.PI * 0.5 * this.radius) / (1 << tile.key.level) * 0.7071;
    const effectiveDist = Math.max(1, dist - tileArcRadius);
    const geomError = this.geometricErrorAtLevel0 / (1 << tile.key.level);
    return (geomError * sseScale) / effectiveDist;
  }

  private getChildKeys(key: TileKey): TileKey[] {
    const nextLevel = key.level + 1;
    const ci = key.i * 2;
    const cj = key.j * 2;
    return [
      { face: key.face, level: nextLevel, i: ci, j: cj },
      { face: key.face, level: nextLevel, i: ci + 1, j: cj },
      { face: key.face, level: nextLevel, i: ci, j: cj + 1 },
      { face: key.face, level: nextLevel, i: ci + 1, j: cj + 1 },
    ];
  }

  private visit(
    key: TileKey,
    cameraPos: Vec3Tuple,
    canHorizonCull: boolean,
    camDirX: number,
    camDirY: number,
    camDirZ: number,
    nowMs: number,
    sseScale: number,
    visible: VisibleTileEntry[],
    requestMap: Map<string, PendingRequest>,
  ): void {
    // Skip subtrees strictly behind the far-side horizon when camera is outside the surface
    if (canHorizonCull && key.level >= 2) {
      const id = tileKeyId(key);
      const existing = this.tiles.get(id);
      const centerDir = existing
        ? existing.centerDir
        : getTileCenterDir(key.face, key.level, key.i, key.j);
      const tileHalfAngle = ((Math.PI * 0.5) / (1 << key.level)) * 0.72;
      const limit = -Math.sin(tileHalfAngle + 0.15);
      const dot =
        centerDir[0] * camDirX + centerDir[1] * camDirY + centerDir[2] * camDirZ;
      if (dot < limit) {
        return;
      }
    }

    const tile = this.getOrCreateTile(key, nowMs);
    const sse = this.computeSse(tile, cameraPos, sseScale);

    if (tile.state !== 'ready') {
      requestMap.set(tile.id, { key, sse });
      return;
    }

    const canSplit = key.level < this.maxLevel;
    const mustSplit = key.level < this.minLevel;

    if (canSplit) {
      if (mustSplit) {
        tile.split = true;
      } else if (!tile.split && sse >= this.sseThreshold) {
        tile.split = true;
      } else if (tile.split && sse < this.mergeThreshold) {
        tile.split = false;
      }
    } else {
      tile.split = false;
    }

    if (tile.split) {
      const childKeys = tile.childKeys ?? (tile.childKeys = this.getChildKeys(key));
      let allChildrenReady = true;
      // Shared scratch: only read before recursing below, so nested visits may reuse it
      const children = this.childScratch;
      children.length = 0;

      for (const ck of childKeys) {
        const child = this.getOrCreateTile(ck, nowMs);
        children.push(child);
        if (child.state !== 'ready') {
          allChildrenReady = false;
          requestMap.set(child.id, { key: ck, sse });
        }
      }

      if (allChildrenReady) {
        for (const child of children) {
          if (child.morphStartMs === null) {
            child.morphStartMs = nowMs;
          }
          const elapsed = Math.max(0, nowMs - child.morphStartMs);
          child.morph = Math.max(0, 1 - elapsed / this.morphDurationMs);
        }
        for (const ck of childKeys) {
          this.visit(
            ck,
            cameraPos,
            canHorizonCull,
            camDirX,
            camDirY,
            camDirZ,
            nowMs,
            sseScale,
            visible,
            requestMap,
          );
        }
        return;
      }
    }

    // Either leaf tile, or split requested while waiting for all 4 children to be ready
    if (tile.morphStartMs !== null && tile.morph > 0) {
      const elapsed = Math.max(0, nowMs - tile.morphStartMs);
      tile.morph = Math.max(0, 1 - elapsed / this.morphDurationMs);
    } else if (key.level <= this.minLevel) {
      tile.morph = 0;
    }

    visible.push({
      key: tile.key,
      id: tile.id,
      morph: tile.morph,
      sse,
      origin: tile.origin,
    });
  }

  private evictLru(): string[] {
    if (this.tiles.size <= this.maxTiles) {
      return [];
    }
    const candidates: ManagedTile[] = [];
    for (const tile of this.tiles.values()) {
      // Never evict root tiles or tiles used on the current frame
      if (tile.key.level <= this.minLevel) continue;
      if (tile.lastFrame === this.frameCounter) continue;
      candidates.push(tile);
    }
    candidates.sort((a, b) => a.lastUsedMs - b.lastUsedMs);

    const evicted: string[] = [];
    let idx = 0;
    while (this.tiles.size > this.maxTiles && idx < candidates.length) {
      const victim = candidates[idx++];
      this.tiles.delete(victim.id);
      evicted.push(victim.id);
    }
    return evicted;
  }
}

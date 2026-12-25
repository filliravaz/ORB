/**
 * Swaps placed modules for their sharper `nearPath` model while the camera is close, and
 * back again when it leaves, so a whole city can be drawn light and still hold up nearby.
 */
import * as THREE from 'three';
import type { PoiModuleInstance } from '../../types/assets';
import type { PoiAssetLoader } from './PoiAssetLoader';
import { separateCoplanar } from '../simple/metreLogDepth.ts';
import { countDrawnTriangles } from './poiTriangleCap.ts';

export const NEAR_RANGE_METERS = 500;
/** A model already swapped in stays until this much further out, so the edge does not flicker. */
const KEEP_FACTOR = 1.3;
export const NEAR_MAX_TRIANGLES = 2_500_000;
const UPDATE_MS = 400;

export interface NearCandidate {
  id: string;
  box: THREE.Box3;
  /** Triangles of the near model, 0 until it has been loaded once. */
  triangles: number;
}

/** Ids that should be drawn sharp: closest first, within range and the triangle budget. */
export function pickNear(
  candidates: ReadonlyArray<NearCandidate>,
  camera: THREE.Vector3,
  current: ReadonlySet<string>,
  range = NEAR_RANGE_METERS,
  maxTriangles = NEAR_MAX_TRIANGLES,
): string[] {
  const inRange = candidates
    .map((c) => ({ c, d: c.box.distanceToPoint(camera) }))
    .filter(({ c, d }) => d <= (current.has(c.id) ? range * KEEP_FACTOR : range))
    .sort((a, b) => a.d - b.d);
  const picked: string[] = [];
  let used = 0;
  for (const { c } of inRange) {
    if (used + c.triangles > maxTriangles) continue;
    used += c.triangles;
    picked.push(c.id);
  }
  return picked;
}

interface Placed extends NearCandidate {
  url: string;
  setVisible: Array<(visible: boolean) => void>;
}

export interface DetailSwapperHost {
  /** Builds the near model of one placement, ready to add to the scene. */
  load(id: string, url: string, signal: AbortSignal): Promise<THREE.Group>;
  add(group: THREE.Group): void;
  /** Frees a model from `load`; it may never have been added. */
  remove(group: THREE.Group): void;
}

const HIDDEN = new THREE.Matrix4().makeScale(0, 0, 0);

export class PoiDetailSwapper {
  private readonly placed = new Map<string, Placed>();
  private readonly shown = new Map<string, THREE.Group>();
  private urls = new Map<string, string>();
  private loading: { id: string; url: string; abort: AbortController } | null = null;
  private lastUpdate = 0;
  private readonly host: DetailSwapperHost;

  constructor(host: DetailSwapperHost) {
    this.host = host;
  }

  /** Forgets everything; `urls` maps module id to near model for the next POI. */
  reset(urls: Map<string, string> = new Map()): void {
    this.loading?.abort.abort();
    this.loading = null;
    for (const group of this.shown.values()) this.host.remove(group);
    this.shown.clear();
    this.placed.clear();
    this.urls = urls;
  }

  /** Records where each module of a streamed batch ended up and how to hide it. */
  register(batch: THREE.Group): void {
    if (this.urls.size === 0) return;
    batch.updateMatrixWorld(true);
    for (const child of batch.children) {
      const ids = child.userData.__orbInstanceIds as string[] | undefined;
      if (ids && child instanceof THREE.InstancedMesh) {
        child.geometry.computeBoundingBox();
        ids.forEach((id, i) => {
          if (!this.urls.has(id)) return;
          const original = new THREE.Matrix4();
          child.getMatrixAt(i, original);
          const box = child.geometry.boundingBox!.clone().applyMatrix4(original);
          this.track(id, box, (visible) => {
            child.setMatrixAt(i, visible ? original : HIDDEN);
            child.instanceMatrix.needsUpdate = true;
          });
        });
      } else if (this.urls.has(child.name)) {
        this.track(child.name, new THREE.Box3().setFromObject(child), (visible) => {
          child.visible = visible;
        });
      }
    }
  }

  private track(id: string, box: THREE.Box3, setVisible: (visible: boolean) => void): void {
    const url = this.urls.get(id);
    if (!url || box.isEmpty()) return;
    const known = this.placed.get(id);
    if (known) {
      known.box.union(box);
      known.setVisible.push(setVisible);
    } else {
      this.placed.set(id, { id, url, box, triangles: 0, setVisible: [setVisible] });
    }
  }

  /** Triangles of the near models on screen. */
  get triangles(): number {
    let sum = 0;
    for (const id of this.shown.keys()) sum += this.placed.get(id)?.triangles ?? 0;
    return sum;
  }

  /** Near model being downloaded or parsed, if any. */
  get loadingUrl(): string | null {
    return this.loading?.url ?? null;
  }

  /** Call every frame; loads at most one model at a time and drops it when the camera leaves. */
  update(camera: THREE.Vector3, now = performance.now(), maxTriangles = NEAR_MAX_TRIANGLES): void {
    if (this.placed.size === 0 || now - this.lastUpdate < UPDATE_MS) return;
    this.lastUpdate = now;
    const wanted = pickNear(
      [...this.placed.values()],
      camera,
      new Set(this.shown.keys()),
      NEAR_RANGE_METERS,
      maxTriangles,
    );
    const keep = new Set(wanted);
    if (this.loading && !keep.has(this.loading.id)) {
      this.loading.abort.abort();
      this.loading = null;
    }
    for (const [id, group] of this.shown) {
      if (keep.has(id)) continue;
      this.host.remove(group);
      this.shown.delete(id);
      this.placed.get(id)?.setVisible.forEach((set) => set(true));
    }
    if (this.loading) return;
    const next = wanted.find((id) => !this.shown.has(id));
    const entry = next ? this.placed.get(next) : undefined;
    if (!entry) return;
    const load = { id: entry.id, url: entry.url, abort: new AbortController() };
    this.loading = load;
    this.host
      .load(entry.id, entry.url, load.abort.signal)
      .then((group) => {
        // Finished after the camera left: free it, or its GPU memory would never be released
        if (this.loading !== load) return this.host.remove(group);
        entry.triangles = countDrawnTriangles(group);
        this.host.add(group);
        this.shown.set(entry.id, group);
        entry.setVisible.forEach((set) => set(false));
      })
      .catch((error) => {
        if (load.abort.signal.aborted) return;
        console.warn(`Near model failed for ${entry.id}`, error);
        this.placed.delete(entry.id);
      })
      .finally(() => {
        if (this.loading === load) this.loading = null;
      });
  }
}

/**
 * A swapper for one streamed POI. Call `register` with each batch before it is parented, so its
 * box is in the POI's own metres; `update` then takes the camera in that same frame. Near models
 * are added inside the batch they replace, so they move with it when it is re-seated on terrain.
 */
export function streamedPoiDetail(
  loader: Pick<PoiAssetLoader, 'loadModule' | 'releaseModule'>,
  modules: ReadonlyArray<PoiModuleInstance>,
  baseUrl: string,
) {
  const near = new Map(modules.filter((m) => m.nearPath).map((m) => [m.id, m]));
  const batchOf = new Map<string, THREE.Object3D>();
  const inUse = new Map<THREE.Group, string>();
  const swapper: PoiDetailSwapper = new PoiDetailSwapper({
    load: async (id, url, signal) => {
      const group = await loader.loadModule(url, near.get(id)!, signal);
      inUse.set(group, url);
      separateCoplanar(group);
      group.userData.__orbModuleId = id;
      return group;
    },
    add: (group) => {
      batchOf.get(group.userData.__orbModuleId as string)?.add(group);
    },
    remove: (group) => {
      group.removeFromParent();
      const url = inUse.get(group)!;
      inUse.delete(group);
      if (![...inUse.values()].includes(url) && swapper.loadingUrl !== url) loader.releaseModule(url);
    },
  });
  swapper.reset(new Map([...near].map(([id, m]) => [id, `${baseUrl}/${m.nearPath}`])));
  return {
    register(batch: THREE.Group): void {
      for (const child of batch.children) {
        const ids = (child.userData.__orbInstanceIds as string[] | undefined) ?? [child.name];
        for (const id of ids) batchOf.set(id, batch);
      }
      swapper.register(batch);
    },
    update: (camera: THREE.Vector3, now?: number, maxTriangles?: number) =>
      swapper.update(camera, now, maxTriangles),
    triangles: () => swapper.triangles,
    /** Near models that must not be evicted from the loader's cache. */
    urls: () => [...inUse.values(), ...(swapper.loadingUrl ? [swapper.loadingUrl] : [])],
    reset: () => swapper.reset(),
  };
}

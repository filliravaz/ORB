/**
 * Swaps placed modules for their sharper `nearPath` model while the camera is close, and
 * back again when it leaves, so a whole city can be drawn light and still hold up nearby.
 */
import * as THREE from 'three';
import type { PoiModuleInstance } from '../../types/assets';
import type { PoiAssetLoader } from './PoiAssetLoader';
import { separateCoplanar } from '../simple/metreLogDepth.ts';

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
  load(id: string, url: string): Promise<THREE.Group>;
  add(group: THREE.Group): void;
  remove(group: THREE.Group): void;
}

const HIDDEN = new THREE.Matrix4().makeScale(0, 0, 0);

export class PoiDetailSwapper {
  private readonly placed = new Map<string, Placed>();
  private readonly shown = new Map<string, THREE.Group>();
  private urls = new Map<string, string>();
  private busy = false;
  private lastUpdate = 0;
  private generation = 0;
  private readonly host: DetailSwapperHost;

  constructor(host: DetailSwapperHost) {
    this.host = host;
  }

  /** Forgets everything; `urls` maps module id to near model for the next POI. */
  reset(urls: Map<string, string> = new Map()): void {
    this.generation += 1;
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

  /** Call every frame; loads at most one model at a time. */
  update(camera: THREE.Vector3, now = performance.now()): void {
    if (this.busy || this.placed.size === 0 || now - this.lastUpdate < UPDATE_MS) return;
    this.lastUpdate = now;
    const wanted = pickNear([...this.placed.values()], camera, new Set(this.shown.keys()));
    const keep = new Set(wanted);
    for (const [id, group] of this.shown) {
      if (keep.has(id)) continue;
      this.host.remove(group);
      this.shown.delete(id);
      this.placed.get(id)?.setVisible.forEach((set) => set(true));
    }
    const next = wanted.find((id) => !this.shown.has(id));
    const entry = next ? this.placed.get(next) : undefined;
    if (!entry) return;
    const generation = this.generation;
    this.busy = true;
    this.host
      .load(entry.id, entry.url)
      .then((group) => {
        if (generation !== this.generation) return;
        entry.triangles = countTriangles(group);
        this.host.add(group);
        this.shown.set(entry.id, group);
        entry.setVisible.forEach((set) => set(false));
      })
      .catch((error) => {
        console.warn(`Near model failed for ${entry.id}`, error);
        if (generation === this.generation) this.placed.delete(entry.id);
      })
      .finally(() => {
        this.busy = false;
      });
  }
}

function countTriangles(root: THREE.Object3D): number {
  let triangles = 0;
  root.traverse((obj) => {
    const geometry = (obj as THREE.Mesh).geometry;
    if (geometry) triangles += (geometry.getIndex()?.count ?? geometry.getAttribute('position')?.count ?? 0) / 3;
  });
  return Math.floor(triangles);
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
  const swapper = new PoiDetailSwapper({
    load: async (id, url) => {
      const group = await loader.loadModule(url, near.get(id)!);
      separateCoplanar(group);
      group.userData.__orbModuleId = id;
      group.userData.__orbModuleUrl = url;
      return group;
    },
    add: (group) => {
      inUse.set(group, group.userData.__orbModuleUrl as string);
      batchOf.get(group.userData.__orbModuleId as string)?.add(group);
    },
    remove: (group) => {
      group.removeFromParent();
      const url = inUse.get(group)!;
      inUse.delete(group);
      if (![...inUse.values()].includes(url)) loader.releaseModule(url);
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
    update: (camera: THREE.Vector3, now?: number) => swapper.update(camera, now),
    reset: () => swapper.reset(),
  };
}

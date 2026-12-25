import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { MeshoptDecoder } from 'meshoptimizer/decoder';
import { type AssetRequestManager, sharedAssetRequestManager } from './AssetRequestManager.ts';
import { parseShipIndex, shipClassKey, type ShipClassEntry } from './playerMarkers.ts';

export const SHIP_ASSET_BASE = '/map-assets/ships';
/** Length (units) a reference 30 m ship takes in the marker scene; other classes scale from it. */
export const SHIP_MARKER_LENGTH = 1.8;
const SHIP_REFERENCE_LENGTH_M = 30;
const RIM_ANGLE_DEG = 28;
/** Models kept on the GPU. Markers ask every frame, so a class unused for a while is off screen. */
export const MAX_SHIP_MODELS = 32;
const SHIP_IDLE_MS = 5_000;

export interface ShipClassAsset {
  /** Flat merged mesh: longest axis on +Y (forward), centred on its own bounds. Shared by all markers. */
  geometry: THREE.BufferGeometry;
  /** Crease edges for the rim line. Shared by all markers. */
  edges: THREE.BufferGeometry;
}

/**
 * Lazily loads ship class models from `/map-assets/ships`. A class is fetched and parsed once while
 * it stays among the `MAX_SHIP_MODELS` most recently used; geometry is shared across markers. Missing or broken assets resolve to `null` so callers can
 * fall back to the arrow marker.
 */
export class ShipModelCache {
  private readonly loader = new GLTFLoader();
  private decoderReady: Promise<void> | null = null;
  private index: Promise<Map<string, ShipClassEntry>> | null = null;
  private readonly pending = new Map<string, Promise<ShipClassAsset | null>>();
  private readonly ready = new Map<string, ShipClassAsset | null>();
  private readonly materials = new Map<number, THREE.MeshBasicMaterial>();
  private readonly rimMaterial = new THREE.LineBasicMaterial({
    color: 0xe2f3ff,
    transparent: true,
    opacity: 0.9,
    depthWrite: false,
  });
  private readonly lastUsed = new Map<string, number>();
  private readonly abort = new AbortController();
  private disposed = false;

  private readonly baseUrl: string;
  private readonly requests: AssetRequestManager;

  constructor(
    baseUrl: string = SHIP_ASSET_BASE,
    requests: AssetRequestManager = sharedAssetRequestManager,
  ) {
    this.baseUrl = baseUrl;
    this.requests = requests;
  }

  /** Synchronous lookup: the asset when loaded, `null` when unavailable, `undefined` when not yet known. */
  peek(shipClass: string): ShipClassAsset | null | undefined {
    return this.ready.get(shipClassKey(shipClass));
  }

  /** The asset when loaded, else `null`; starts the load if the class is not yet known. */
  getOrRequest(shipClass: string, now = performance.now()): ShipClassAsset | null {
    if (!shipClass) return null;
    this.lastUsed.set(shipClassKey(shipClass), now);
    const cached = this.peek(shipClass);
    if (cached !== undefined) return cached;
    void this.request(shipClass);
    return null;
  }

  /** Starts loading a class if needed and resolves once it is known. Never rejects. */
  request(shipClass: string): Promise<ShipClassAsset | null> {
    const key = shipClassKey(shipClass);
    const done = this.ready.get(key);
    if (done !== undefined) return Promise.resolve(done);
    let p = this.pending.get(key);
    if (!p) {
      p = this.loadClass(key).then((asset) => {
        this.pending.delete(key);
        if (this.disposed) {
          asset?.geometry.dispose();
          asset?.edges.dispose();
          return null;
        }
        this.ready.set(key, asset);
        this.evictIdle(key);
        return asset;
      });
      this.pending.set(key, p);
    }
    return p;
  }

  /** Frees the longest unused models over the limit; models still being drawn are never freed. */
  private evictIdle(keep: string, now = performance.now()): void {
    const loaded = [...this.ready].filter(([, asset]) => asset !== null);
    const idle = loaded
      .map(([key, asset]) => ({ key, asset, used: this.lastUsed.get(key) ?? 0 }))
      .filter(({ key, used }) => key !== keep && now - used > SHIP_IDLE_MS)
      .sort((a, b) => a.used - b.used);
    for (const { key, asset } of idle.slice(0, Math.max(0, loaded.length - MAX_SHIP_MODELS))) {
      asset?.geometry.dispose();
      asset?.edges.dispose();
      this.ready.delete(key);
      this.lastUsed.delete(key);
    }
  }

  /** Flat colour material shared by every marker of the same colour. */
  material(hex: number): THREE.MeshBasicMaterial {
    let mat = this.materials.get(hex);
    if (!mat) {
      mat = new THREE.MeshBasicMaterial({
        color: hex,
        polygonOffset: true,
        polygonOffsetFactor: 1,
        polygonOffsetUnits: 1,
      });
      this.materials.set(hex, mat);
    }
    return mat;
  }

  /** Rim/edge line material shared by all ship markers. */
  get rim(): THREE.LineBasicMaterial {
    return this.rimMaterial;
  }

  dispose(): void {
    this.disposed = true;
    this.abort.abort();
    for (const asset of this.ready.values()) {
      asset?.geometry.dispose();
      asset?.edges.dispose();
    }
    this.ready.clear();
    for (const mat of this.materials.values()) mat.dispose();
    this.materials.clear();
    this.rimMaterial.dispose();
  }

  private getIndex(): Promise<Map<string, ShipClassEntry>> {
    if (!this.index) {
      this.index = this.requests
        .fetchJson<unknown>(`${this.baseUrl}/index.json`, { priority: 'low', signal: this.abort.signal })
        .then((raw) => parseShipIndex(raw))
        .catch(() => new Map<string, ShipClassEntry>());
    }
    return this.index;
  }

  private async ensureDecoder(): Promise<void> {
    if (!this.decoderReady) {
      this.decoderReady = MeshoptDecoder.ready.then(() => {
        this.loader.setMeshoptDecoder(MeshoptDecoder);
      });
    }
    await this.decoderReady;
  }

  private async loadClass(key: string): Promise<ShipClassAsset | null> {
    const entry = (await this.getIndex()).get(key);
    if (!entry) return null;
    try {
      const buffer = await this.requests.fetchArrayBuffer(`${this.baseUrl}/${entry.file}`, {
        priority: 'low',
        signal: this.abort.signal,
      });
      await this.ensureDecoder();
      const gltf = await this.loader.parseAsync(buffer, '');
      return buildAsset(gltf.scene, entry.lengthM);
    } catch {
      return null;
    }
  }
}

/** Merges the scene's meshes into one flat geometry, normalised for the marker scene. */
export function buildAsset(scene: THREE.Object3D, lengthM: number): ShipClassAsset | null {
  scene.updateMatrixWorld(true);
  const parts: THREE.BufferGeometry[] = [];
  scene.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh || !mesh.geometry) return;
    const g = mesh.geometry.clone();
    for (const name of Object.keys(g.attributes)) {
      if (name !== 'position' && name !== 'normal') {
        g.deleteAttribute(name);
        continue;
      }
      // Packed integers would clip the metre values that the node matrix unpacks them to.
      const src = g.attributes[name];
      const out = new Float32Array(src.count * 3);
      for (let i = 0; i < src.count; i++) {
        out[i * 3] = src.getX(i);
        out[i * 3 + 1] = src.getY(i);
        out[i * 3 + 2] = src.getZ(i);
      }
      g.setAttribute(name, new THREE.BufferAttribute(out, 3));
    }
    g.applyMatrix4(mesh.matrixWorld);
    parts.push(g.index ? g.toNonIndexed() : g);
  });
  if (parts.length === 0) return null;
  const merged = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  if (!merged) return null;

  // Longest bounding-box axis becomes +Y (forward); the sign of the axis is taken as exported.
  merged.computeBoundingBox();
  const box = merged.boundingBox ?? new THREE.Box3();
  const size = box.getSize(new THREE.Vector3());
  if (size.x >= size.y && size.x >= size.z) merged.rotateZ(Math.PI / 2);
  else if (size.z >= size.y) merged.rotateX(-Math.PI / 2);

  merged.computeBoundingBox();
  const b = merged.boundingBox ?? box;
  const len = b.max.y - b.min.y;
  if (!(len > 0)) {
    merged.dispose();
    return null;
  }
  const target = Math.max(lengthM, 1) * (SHIP_MARKER_LENGTH / SHIP_REFERENCE_LENGTH_M);
  const s = target / len;
  merged.scale(s, s, s);
  merged.computeBoundingBox();
  const c = (merged.boundingBox ?? b).getCenter(new THREE.Vector3());
  merged.translate(-c.x, -c.y, -c.z);
  merged.computeBoundingSphere();

  const edges = new THREE.EdgesGeometry(merged, RIM_ANGLE_DEG);
  return { geometry: merged, edges };
}

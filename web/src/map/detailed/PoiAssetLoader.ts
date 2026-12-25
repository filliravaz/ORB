import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'meshoptimizer/decoder';
import type {
  CatalogPoiEntry,
  MapAssetCatalog,
  PoiManifest,
  PoiModuleInstance,
} from '../../types/assets';
import {
  type AssetRequestManager,
  sharedAssetRequestManager,
} from '../shared/AssetRequestManager.ts';
import type { FloorPreset } from './HeightSliceController';
import { poiTriangleCap } from './poiTriangleCap.ts';
import {
  getBoundingSphereRadius,
  type ModuleLodSelectionOptions,
  selectModuleAssetPath,
} from './PoiStreamManager.ts';

export type PoiLoadOptions = ModuleLodSelectionOptions;

export interface PoiTerrainMeta {
  path?: string;
  width?: number;
  height?: number;
  sizeMeters?: number;
  minHeight?: number;
  maxHeight?: number;
}

export type ExtendedPoiManifest = PoiManifest & {
  terrain?: PoiTerrainMeta;
};

export interface LoadedPoiResult {
  manifest: PoiManifest;
  group: THREE.Group;
  bounds: {
    minY: number;
    maxY: number;
    radius: number;
  };
  floorPresets?: FloorPreset[];
  moduleUrls?: string[];
  source: 'http' | 'local' | 'synthetic';
}

/**
 * Hard caps for one POI so no single structure set can exhaust the browser.
 * `maxTriangles` counts triangles as drawn (template triangles x instances).
 * `maxFetchBytes` caps the GLB bytes parsed for one POI. No new download starts once it is
 * reached, but files already in flight (up to `fetchConcurrency`) still arrive.
 * Modules are admitted nearest/largest first, so the cut-off drops far detail.
 */
export interface PoiStreamBudget {
  maxTriangles: number;
  maxFetchBytes: number;
}

export const DETAILED_POI_BUDGET: PoiStreamBudget = {
  maxTriangles: 6_000_000,
  maxFetchBytes: 128 * 1024 * 1024,
};

export const STARMAP_POI_BUDGET: PoiStreamBudget = {
  maxTriangles: 3_000_000,
  maxFetchBytes: 64 * 1024 * 1024,
};

export interface PoiStreamProgress {
  loaded: number;
  total: number;
}

/**
 * Receives POI geometry as it streams in. Without a sink, batches are appended
 * straight to the root group.
 */
export interface PoiStreamSink {
  /** Called once the manifest is known. `result.group` is empty and can be added to a scene. */
  onManifest?: (result: LoadedPoiResult) => void;
  /** Called with each finished batch. The sink owns adding it to `result.group`. */
  onBatch?: (batch: THREE.Group) => void;
  onProgress?: (progress: PoiStreamProgress) => void;
}

export interface PoiStreamOptions {
  budget?: PoiStreamBudget;
  sink?: PoiStreamSink;
  /** Parallel network fetches (parsing is always serialized). Default 3. */
  fetchConcurrency?: number;
  /** Live download rank of this POI against others, lowest first. */
  order?: () => number;
}

function normalizeAssetPath(path: string): string {
  return path.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+/g, '/');
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    const err = new Error('The operation was aborted.');
    err.name = 'AbortError';
    throw err;
  }
}

/** Yields to the event loop so input and rendering run between heavy steps. */
function yieldToMain(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * Normalizes a `<input type="file" webkitdirectory />` FileList into a
 * relative-path `Map<string, File>` with the shared top-level folder stripped.
 */
export function buildLocalFileMap(files: FileList | File[]): Map<string, File> {
  const list = Array.from(files);
  const map = new Map<string, File>();
  if (list.length === 0) return map;

  const rawPaths = list.map((f) => {
    const withRel = (f as File & { webkitRelativePath?: string })
      .webkitRelativePath;
    return normalizeAssetPath(withRel && withRel.length > 0 ? withRel : f.name);
  });

  // Detect if every file shares a single root folder prefix (e.g. "map-assets/...")
  const firstSlash = rawPaths[0].indexOf('/');
  const rootPrefix = firstSlash > 0 ? rawPaths[0].slice(0, firstSlash + 1) : '';
  const allShareRoot =
    rootPrefix.length > 0 && rawPaths.every((p) => p.startsWith(rootPrefix));

  for (let i = 0; i < list.length; i++) {
    const rel = allShareRoot
      ? rawPaths[i].slice(rootPrefix.length)
      : rawPaths[i];
    const normalized = normalizeAssetPath(rel);
    map.set(normalized, list[i]);
    map.set(normalized.toLowerCase(), list[i]);
  }

  return map;
}

function findLocalFile(
  fileMap: Map<string, File>,
  relativePath: string,
): File | undefined {
  const norm = normalizeAssetPath(relativePath);
  return fileMap.get(norm) ?? fileMap.get(norm.toLowerCase());
}

/**
 * Discovers a `MapAssetCatalog` from a mounted local folder. Uses `catalog.json`
 * when present, or synthesizes one by scanning `pois/<id>/manifest.json`.
 */
export async function discoverLocalCatalog(
  fileMap: Map<string, File>,
): Promise<MapAssetCatalog | null> {
  const catalogFile = findLocalFile(fileMap, 'catalog.json');
  if (catalogFile) {
    try {
      const parsed = JSON.parse(await catalogFile.text()) as MapAssetCatalog;
      if (parsed && Array.isArray(parsed.pois)) {
        return parsed;
      }
    } catch {
      // Fall through to manifest scan
    }
  }

  const seenPaths = new Set<string>();
  const pois: CatalogPoiEntry[] = [];

  for (const [key, file] of fileMap.entries()) {
    const lower = key.toLowerCase();
    if (!lower.endsWith('/manifest.json') && lower !== 'manifest.json') {
      continue;
    }
    if (seenPaths.has(lower)) continue;
    seenPaths.add(lower);

    try {
      const manifest = JSON.parse(await file.text()) as Partial<PoiManifest>;
      const fallbackId =
        key.split('/').slice(-2, -1)[0] || `local-poi-${pois.length + 1}`;
      pois.push({
        id: manifest.id || fallbackId,
        name: manifest.name || fallbackId,
        systemId: manifest.systemId || 'local',
        path: key,
        hasDetailedModel: true,
      });
    } catch {
      // Ignore malformed manifest
    }
  }

  if (pois.length === 0) return null;

  return {
    version: 'local',
    systems: [{ id: 'local', name: 'Local Folder', path: '' }],
    pois,
  };
}

function applyModuleTransform(
  obj: THREE.Object3D,
  mod: PoiModuleInstance,
): void {
  obj.name = mod.id;
  obj.userData.__orbModuleCategory = (mod.category ?? '').toLowerCase();
  obj.position.set(mod.position[0], mod.position[1], mod.position[2]);

  if (mod.rotationQuat && mod.rotationQuat.length === 4) {
    obj.quaternion.set(
      mod.rotationQuat[0],
      mod.rotationQuat[1],
      mod.rotationQuat[2],
      mod.rotationQuat[3],
    );
  } else if (mod.rotationEuler && mod.rotationEuler.length === 3) {
    obj.rotation.set(
      mod.rotationEuler[0],
      mod.rotationEuler[1],
      mod.rotationEuler[2],
    );
  }

  if (typeof mod.scale === 'number') {
    obj.scale.setScalar(mod.scale);
  } else if (Array.isArray(mod.scale) && mod.scale.length === 3) {
    obj.scale.set(mod.scale[0], mod.scale[1], mod.scale[2]);
  }
}

function markSharedAssetSubtree(root: THREE.Object3D): void {
  root.traverse((obj) => {
    if ((obj as THREE.Mesh).isMesh) {
      obj.userData.__orbSharedAsset = true;
    }
  });
}

function buildModuleMatrix(mod: PoiModuleInstance, out: THREE.Matrix4): THREE.Matrix4 {
  const pos = new THREE.Vector3(mod.position[0], mod.position[1], mod.position[2]);
  const quat = new THREE.Quaternion();
  if (mod.rotationQuat && mod.rotationQuat.length === 4) {
    quat.set(
      mod.rotationQuat[0],
      mod.rotationQuat[1],
      mod.rotationQuat[2],
      mod.rotationQuat[3],
    );
  } else if (mod.rotationEuler && mod.rotationEuler.length === 3) {
    quat.setFromEuler(
      new THREE.Euler(mod.rotationEuler[0], mod.rotationEuler[1], mod.rotationEuler[2]),
    );
  }
  const scale = new THREE.Vector3(1, 1, 1);
  if (typeof mod.scale === 'number') {
    scale.setScalar(mod.scale);
  } else if (Array.isArray(mod.scale) && mod.scale.length === 3) {
    scale.set(mod.scale[0], mod.scale[1], mod.scale[2]);
  }
  return out.compose(pos, quat, scale);
}

/**
 * Mounts all instances sharing one template `.glb` into `root`.
 * Single instances reuse the cached template's geometries/materials directly.
 * Repeated instances (e.g. New Babbage towers/clusters) are batched into
 * `THREE.InstancedMesh` per template sub-mesh to minimize draw calls and GPU uploads.
 */
function appendBatchedModuleGroup(
  root: THREE.Group,
  template: THREE.Group,
  modList: ReadonlyArray<PoiModuleInstance>,
): void {
  if (modList.length === 0) return;

  if (modList.length === 1) {
    const instance = template.clone(true);
    markSharedAssetSubtree(instance);
    applyModuleTransform(instance, modList[0]);
    root.add(instance);
    return;
  }

  template.updateMatrixWorld(true);
  const subMeshes: Array<{ mesh: THREE.Mesh; localMatrix: THREE.Matrix4 }> = [];
  template.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.isMesh && mesh.geometry) {
      subMeshes.push({ mesh, localMatrix: mesh.matrixWorld.clone() });
    }
  });

  if (subMeshes.length === 0) return;

  const modMatrices = modList.map((mod) => buildModuleMatrix(mod, new THREE.Matrix4()));
  const finalMatrix = new THREE.Matrix4();
  const baseCategory = (modList[0].category ?? '').toLowerCase();
  const instanceIds = modList.map((m) => m.id);

  for (let meshIdx = 0; meshIdx < subMeshes.length; meshIdx += 1) {
    const { mesh, localMatrix } = subMeshes[meshIdx];
    const instanced = new THREE.InstancedMesh(
      mesh.geometry,
      mesh.material,
      modList.length,
    );
    instanced.name = `instanced:${modList[0].id}:${meshIdx}`;
    instanced.userData.__orbSharedAsset = true;
    instanced.userData.__orbModuleCategory = baseCategory;
    instanced.userData.__orbInstanceIds = instanceIds;

    for (let i = 0; i < modMatrices.length; i += 1) {
      finalMatrix.multiplyMatrices(modMatrices[i], localMatrix);
      instanced.setMatrixAt(i, finalMatrix);
    }
    instanced.instanceMatrix.needsUpdate = true;
    instanced.computeBoundingBox();
    instanced.computeBoundingSphere();
    root.add(instanced);
  }
}

/** Triangle count of one template as drawn once per instance (cached on the template). */
function templateTriangleCount(template: THREE.Group): number {
  const cached = template.userData.__orbTriangles as number | undefined;
  if (cached !== undefined) return cached;
  let tris = 0;
  template.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh || !mesh.geometry) return;
    const geom = mesh.geometry;
    const count = geom.getIndex()?.count ?? geom.getAttribute('position')?.count ?? 0;
    tris += Math.floor(count / 3);
  });
  template.userData.__orbTriangles = tris;
  return tris;
}

function buildTerrainMeshFromHeightmap(
  buffer: ArrayBuffer,
  meta?: PoiTerrainMeta,
): THREE.Mesh | null {
  const heights = new Uint16Array(buffer);
  if (heights.length < 4) return null;

  const side = Math.floor(Math.sqrt(heights.length));
  const width = meta?.width ?? side;
  const height = meta?.height ?? side;
  if (width < 2 || height < 2 || width * height > heights.length) {
    return null;
  }

  const sizeMeters = meta?.sizeMeters ?? 200;
  const minH = meta?.minHeight ?? -20;
  const maxH = meta?.maxHeight ?? 20;
  const span = maxH - minH;

  const geom = new THREE.PlaneGeometry(
    sizeMeters,
    sizeMeters,
    width - 1,
    height - 1,
  );
  geom.rotateX(-Math.PI / 2);

  const posAttr = geom.attributes.position;
  for (let i = 0; i < width * height && i < posAttr.count; i++) {
    const normalized = heights[i] / 65535;
    posAttr.setY(i, minH + normalized * span);
  }
  posAttr.needsUpdate = true;
  geom.computeVertexNormals();

  const mesh = new THREE.Mesh(
    geom,
    new THREE.MeshStandardMaterial({
      color: new THREE.Color('#0c4a6e'),
      wireframe: true,
      transparent: true,
      opacity: 0.25,
    }),
  );
  mesh.name = 'orb-poi-terrain';
  mesh.userData.__orbTerrainMesh = true;
  return mesh;
}

function computeGroupBounds(
  box: THREE.Box3,
  manifest: PoiManifest,
): { minY: number; maxY: number; radius: number } {
  if (manifest.bounds) {
    const minY = manifest.bounds.min[1];
    const maxY = manifest.bounds.max[1];
    return {
      minY,
      maxY,
      radius: Math.max(12, manifest.boundingRadiusMeters || 45),
    };
  }

  if (box.isEmpty()) {
    // Nothing measured yet (streaming): span the whole POI radius so the slider is never too narrow.
    const radius = Math.max(12, manifest.boundingRadiusMeters || 45);
    return { minY: -radius, maxY: radius, radius };
  }

  const sphere = new THREE.Sphere();
  box.getBoundingSphere(sphere);
  return {
    minY: box.min.y,
    maxY: box.max.y,
    radius: Math.max(12, manifest.boundingRadiusMeters || sphere.radius),
  };
}

function stripEmbeddedLights(root: THREE.Object3D): THREE.Object3D {
  const lights: THREE.Object3D[] = [];
  root.traverse((obj) => {
    if ((obj as THREE.Light).isLight) {
      lights.push(obj);
    }
  });
  for (const light of lights) {
    light.parent?.remove(light);
  }
  return root;
}

function disposeTemplateSubtree(root: THREE.Object3D): void {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    if (mesh.geometry) geometries.add(mesh.geometry);
    const mats = Array.isArray(mesh.material)
      ? mesh.material
      : mesh.material
        ? [mesh.material]
        : [];
    for (const mat of mats) {
      materials.add(mat);
      for (const value of Object.values(mat)) {
        if (value && (value as THREE.Texture).isTexture) {
          textures.add(value as THREE.Texture);
        }
      }
    }
  });
  for (const tex of textures) tex.dispose();
  for (const mat of materials) mat.dispose();
  for (const geo of geometries) geo.dispose();
}

interface HttpModuleGroup {
  url: string;
  modList: PoiModuleInstance[];
  /** Lower is admitted first: distance from POI origin relative to module size. */
  score: number;
}

/** Groups instances by resolved GLB URL and orders groups nearest/largest first. */
function buildHttpModuleGroups(
  manifest: ExtendedPoiManifest,
  base: string,
  loadOptions?: PoiLoadOptions,
): HttpModuleGroup[] {
  const byUrl = new Map<string, HttpModuleGroup>();
  for (const mod of manifest.modules ?? []) {
    const { assetPath } = selectModuleAssetPath(mod, loadOptions);
    const url = `${base}/${normalizeAssetPath(assetPath)}`;
    const dist = Math.hypot(mod.position[0], mod.position[1], mod.position[2]);
    const radius = getBoundingSphereRadius(mod.boundingSphere, 10);
    // Spaceports sit kilometres out, so distance alone loads them last and the budget drops them.
    // Interiors are invisible from outside, so they only get what the exteriors leave of the budget.
    const interior = /-int(-|$)|-floor|medical-room|garage|persistent-hab|gateway-habs|spawncloset/i.test(mod.id);
    const score = /(^|-)sp-(ext|secondary|surface)|spaceport/i.test(mod.id)
      ? 0
      : dist / Math.max(4, radius) + (interior ? 1e6 : 0);
    const existing = byUrl.get(url);
    if (existing) {
      existing.modList.push(mod);
      existing.score = Math.min(existing.score, score);
    } else {
      byUrl.set(url, { url, modList: [mod], score });
    }
  }
  const groups = Array.from(byUrl.values());
  for (const group of groups) {
    group.modList.sort((a, b) => {
      const da = Math.hypot(a.position[0], a.position[1], a.position[2]);
      const db = Math.hypot(b.position[0], b.position[1], b.position[2]);
      return da - db;
    });
  }
  groups.sort((a, b) => a.score - b.score);
  return groups;
}

export class PoiAssetLoader {
  private readonly gltfLoader: GLTFLoader;
  private readonly requestManager: AssetRequestManager;
  private readonly moduleCache = new Map<string, Promise<THREE.Group>>();
  private decoderReadyPromise: Promise<void> | null = null;
  /** Serializes GLB parsing and batch construction so only one runs on the main thread at a time. */
  private parseChain: Promise<unknown> = Promise.resolve();

  constructor(requestManager: AssetRequestManager = sharedAssetRequestManager) {
    this.gltfLoader = new GLTFLoader();
    this.requestManager = requestManager;
  }

  private async ensureMeshoptReady(): Promise<void> {
    if (!this.decoderReadyPromise) {
      this.decoderReadyPromise = MeshoptDecoder.ready.then(() => {
        this.gltfLoader.setMeshoptDecoder(MeshoptDecoder);
      });
    }
    await this.decoderReadyPromise;
  }

  private runSerialized<T>(task: () => Promise<T>): Promise<T> {
    const run = this.parseChain.then(task);
    this.parseChain = run.catch(() => undefined);
    return run;
  }

  /**
   * Loads a POI from an HTTP / self-hosted `map-assets/` base URL.
   *
   * Streams: the manifest resolves first (`stream.sink.onManifest`), then GLBs are
   * fetched with limited concurrency, parsed one at a time with yields in between,
   * and delivered as batches. Work is capped by `stream.budget`.
   * Resolves once every admitted module has been delivered; aborting rejects with AbortError.
   */
  async loadFromHttp(
    poiId: string,
    assetBaseUrl: string,
    manifestPath?: string,
    signal?: AbortSignal,
    loadOptions?: PoiLoadOptions,
    stream: PoiStreamOptions = {},
  ): Promise<LoadedPoiResult> {
    await this.ensureMeshoptReady();
    throwIfAborted(signal);

    const budget = stream.budget ?? DETAILED_POI_BUDGET;
    const concurrency = Math.max(1, stream.fetchConcurrency ?? 3);
    const sink = stream.sink;
    const order = stream.order;

    const base = assetBaseUrl.replace(/\/+$/, '');
    const relManifest = manifestPath
      ? normalizeAssetPath(manifestPath)
      : `pois/${poiId}/manifest.json`;
    const manifestUrl = `${base}/${relManifest}`;

    const manifest = await this.requestManager.fetchJson<ExtendedPoiManifest>(
      manifestUrl,
      { priority: 'high', signal, order },
    );
    throwIfAborted(signal);

    // A city that needs more than the default to be drawn whole says so itself.
    const maxTriangles = poiTriangleCap(budget.maxTriangles, manifest.triangleBudget);

    const root = new THREE.Group();
    root.name = `poi-${manifest.id}`;
    const groups = buildHttpModuleGroups(manifest, base, loadOptions);

    const result: LoadedPoiResult = {
      manifest,
      group: root,
      bounds: computeGroupBounds(new THREE.Box3().setFromObject(root), manifest),
      moduleUrls: groups.map((g) => g.url),
      source: 'http',
    };
    sink?.onManifest?.(result);

    // Batches leave through the sink and never join `root`, so measure them here.
    const delivered = new THREE.Box3();
    const deliver = (batch: THREE.Group) => {
      delivered.expandByObject(batch);
      if (sink?.onBatch) {
        sink.onBatch(batch);
      } else {
        root.add(batch);
      }
    };

    let firstError: unknown;
    const state = { next: 0, done: 0, usedTriangles: 0, usedBytes: 0, batches: 0 };
    const total = groups.length;
    sink?.onProgress?.({ loaded: 0, total });

    const worker = async (): Promise<void> => {
      for (;;) {
        throwIfAborted(signal);
        const index = state.next;
        state.next += 1;
        if (index >= total) return;
        const group = groups[index];

        // Budget exhausted: do not download further modules at all
        if (
          !this.moduleCache.has(group.url) &&
          (state.usedBytes >= budget.maxFetchBytes ||
            state.usedTriangles >= maxTriangles)
        ) {
          state.done += 1;
          sink?.onProgress?.({ loaded: state.done, total });
          continue;
        }

        let batch: THREE.Group | null = null;
        try {
          const buffer = await this.requestManager.fetchArrayBuffer(group.url, {
            priority: 'high',
            signal,
            order,
          });

          batch = await this.runSerialized(async () => {
            throwIfAborted(signal);
            const cached = this.moduleCache.has(group.url);
            if (!cached) {
              if (state.usedBytes + buffer.byteLength > budget.maxFetchBytes) {
                return null;
              }
              state.usedBytes += buffer.byteLength;
            }
            const template = await this.getHttpTemplate(group.url, buffer);
            const triPerInstance = templateTriangleCount(template);

            const chosen: PoiModuleInstance[] = [];
            for (const mod of group.modList) {
              if (state.usedTriangles + triPerInstance > maxTriangles) break;
              state.usedTriangles += triPerInstance;
              chosen.push(mod);
            }
            if (chosen.length === 0) return null;

            const out = new THREE.Group();
            out.name = `poi-batch:${group.url}`;
            appendBatchedModuleGroup(out, template, chosen);
            return out;
          });
        } catch (error) {
          throwIfAborted(signal);
          // One missing or broken model must not take the rest of the POI with it
          console.warn(`POI model failed: ${group.url}`, error);
          firstError ??= error;
        }

        state.done += 1;
        if (batch) {
          state.batches += 1;
          deliver(batch);
        }
        sink?.onProgress?.({ loaded: state.done, total });
        await yieldToMain();
      }
    };

    const workers = Array.from({ length: Math.min(concurrency, Math.max(1, total)) }, () =>
      worker(),
    );
    await Promise.all([...workers, this.attachHttpTerrain(manifest, base, relManifest, signal, deliver)]);
    throwIfAborted(signal);
    if (firstError && state.batches === 0) throw firstError;

    result.bounds = computeGroupBounds(delivered, manifest);
    return result;
  }

  private async attachHttpTerrain(
    manifest: ExtendedPoiManifest,
    base: string,
    relManifest: string,
    signal: AbortSignal | undefined,
    deliver: (batch: THREE.Group) => void,
  ): Promise<void> {
    if (!manifest.terrain) return;
    const poiDir = relManifest.includes('/')
      ? relManifest.slice(0, relManifest.lastIndexOf('/'))
      : `pois/${manifest.id}`;
    const terrainRel = manifest.terrain.path
      ? normalizeAssetPath(manifest.terrain.path)
      : `${poiDir}/terrain.bin`;
    try {
      const buffer = await this.requestManager.fetchArrayBuffer(
        `${base}/${terrainRel}`,
        { priority: 'normal', signal },
      );
      throwIfAborted(signal);
      await this.runSerialized(async () => {
        const terrainMesh = buildTerrainMeshFromHeightmap(buffer, manifest.terrain);
        if (terrainMesh) {
          const holder = new THREE.Group();
          holder.name = 'poi-terrain';
          holder.add(terrainMesh);
          deliver(holder);
        }
      });
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        throw err;
      }
      // Optional terrain; ignore if missing
    }
  }

  /**
   * Loads a POI directly from a user-selected local folder (`Map<string, File>`)
   * with zero server hosting required.
   */
  async loadFromLocal(
    poiId: string,
    fileMap: Map<string, File>,
    manifestPath?: string,
    loadOptions?: PoiLoadOptions,
  ): Promise<LoadedPoiResult> {
    await this.ensureMeshoptReady();

    const relManifest = manifestPath
      ? normalizeAssetPath(manifestPath)
      : `pois/${poiId}/manifest.json`;
    const manifestFile = findLocalFile(fileMap, relManifest);
    if (!manifestFile) {
      throw new Error(`Manifest not found in local folder: ${relManifest}`);
    }

    const manifest = JSON.parse(
      await manifestFile.text(),
    ) as ExtendedPoiManifest;
    const root = new THREE.Group();
    root.name = `poi-local-${manifest.id}`;

    const modules = manifest.modules ?? [];
    const groupedByFile = new Map<string, { file: File; modList: PoiModuleInstance[] }>();
    for (const mod of modules) {
      const { assetPath } = selectModuleAssetPath(mod, loadOptions);
      const relPath = normalizeAssetPath(assetPath);
      const file = findLocalFile(fileMap, relPath) ?? findLocalFile(fileMap, mod.assetPath);
      if (!file) continue;
      const cacheKey = `local:${relPath.toLowerCase()}:${file.size}:${file.lastModified}`;
      const bucket = groupedByFile.get(cacheKey);
      if (bucket) {
        bucket.modList.push(mod);
      } else {
        groupedByFile.set(cacheKey, { file, modList: [mod] });
      }
    }

    await Promise.all(
      Array.from(groupedByFile.entries()).map(async ([cacheKey, { file, modList }]) => {
        const template = await this.loadCachedLocalModule(cacheKey, file);
        appendBatchedModuleGroup(root, template, modList);
      }),
    );

    // Optional terrain.bin in local folder
    const poiDir = relManifest.includes('/')
      ? relManifest.slice(0, relManifest.lastIndexOf('/'))
      : `pois/${poiId}`;
    const terrainRel = manifest.terrain?.path
      ? normalizeAssetPath(manifest.terrain.path)
      : `${poiDir}/terrain.bin`;
    const terrainFile = findLocalFile(fileMap, terrainRel);
    if (terrainFile) {
      try {
        const terrainMesh = buildTerrainMeshFromHeightmap(
          await terrainFile.arrayBuffer(),
          manifest.terrain,
        );
        if (terrainMesh) {
          root.add(terrainMesh);
        }
      } catch {
        // Optional terrain; ignore parse errors
      }
    }

    return {
      manifest,
      group: root,
      bounds: computeGroupBounds(new THREE.Box3().setFromObject(root), manifest),
      moduleUrls: Array.from(groupedByFile.keys()),
      source: 'local',
    };
  }

  /**
   * Evicts and disposes cached GLB templates whose keys are not in `keepUrls`.
   */
  evictUnusedModules(keepUrls: ReadonlySet<string>): number {
    let evicted = 0;
    for (const [key, promise] of this.moduleCache.entries()) {
      if (keepUrls.has(key)) continue;
      this.moduleCache.delete(key);
      evicted += 1;
      void promise.then(
        (group) => disposeTemplateSubtree(group),
        () => {},
      );
    }
    return evicted;
  }

  clearCache(): void {
    this.evictUnusedModules(new Set());
  }

  /** One placement of a model outside the stream, used to swap detail near the camera. */
  async loadModule(url: string, mod: PoiModuleInstance, signal?: AbortSignal): Promise<THREE.Group> {
    const buffer = this.moduleCache.has(url)
      ? new ArrayBuffer(0)
      : await this.requestManager.fetchArrayBuffer(url, { priority: 'normal', signal });
    return this.runSerialized(async () => {
      throwIfAborted(signal);
      const out = new THREE.Group();
      out.name = `poi-near:${mod.id}`;
      appendBatchedModuleGroup(out, await this.getHttpTemplate(url, buffer), [mod]);
      return out;
    });
  }

  /** Frees one cached model that nothing on screen uses any more. */
  releaseModule(url: string): void {
    const promise = this.moduleCache.get(url);
    if (!promise) return;
    this.moduleCache.delete(url);
    void promise.then(disposeTemplateSubtree).catch(() => undefined);
  }

  /** Parses a fetched GLB once and caches the template. Call inside `runSerialized`. */
  private getHttpTemplate(url: string, buffer: ArrayBuffer): Promise<THREE.Group> {
    const existing = this.moduleCache.get(url);
    if (existing) return existing;

    const baseDir = url.includes('/') ? url.slice(0, url.lastIndexOf('/') + 1) : '';
    const promise = this.gltfLoader
      .parseAsync(buffer, baseDir)
      .then((gltf) => stripEmbeddedLights(gltf.scene) as THREE.Group)
      .catch((err) => {
        this.moduleCache.delete(url);
        throw err;
      });
    this.moduleCache.set(url, promise);
    return promise;
  }

  private loadCachedLocalModule(
    cacheKey: string,
    file: File,
  ): Promise<THREE.Group> {
    const existing = this.moduleCache.get(cacheKey);
    if (existing) return existing;

    const promise = file
      .arrayBuffer()
      .then((buffer) => this.gltfLoader.parseAsync(buffer, ''))
      .then((gltf) => stripEmbeddedLights(gltf.scene) as THREE.Group)
      .catch((err) => {
        this.moduleCache.delete(cacheKey);
        throw err;
      });
    this.moduleCache.set(cacheKey, promise);
    return promise;
  }
}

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
} from '../shared/AssetRequestManager';
import type { FloorPreset } from './HeightSliceController';
import {
  type ModuleLodSelectionOptions,
  selectModuleAssetPath,
} from './PoiStreamManager';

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

function normalizeAssetPath(path: string): string {
  return path.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+/g, '/');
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
  group: THREE.Group,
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

  const box = new THREE.Box3().setFromObject(group);
  if (box.isEmpty()) {
    return {
      minY: -12,
      maxY: 12,
      radius: Math.max(12, manifest.boundingRadiusMeters || 45),
    };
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

export class PoiAssetLoader {
  private readonly gltfLoader: GLTFLoader;
  private readonly requestManager: AssetRequestManager;
  private readonly moduleCache = new Map<string, Promise<THREE.Group>>();
  private decoderReadyPromise: Promise<void> | null = null;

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

  /**
   * Loads a POI from an HTTP / self-hosted `map-assets/` base URL.
   */
  async loadFromHttp(
    poiId: string,
    assetBaseUrl: string,
    manifestPath?: string,
    signal?: AbortSignal,
    loadOptions?: PoiLoadOptions,
  ): Promise<LoadedPoiResult> {
    await this.ensureMeshoptReady();

    const base = assetBaseUrl.replace(/\/+$/, '');
    const relManifest = manifestPath
      ? normalizeAssetPath(manifestPath)
      : `pois/${poiId}/manifest.json`;
    const manifestUrl = `${base}/${relManifest}`;

    const manifest = await this.requestManager.fetchJson<ExtendedPoiManifest>(
      manifestUrl,
      { priority: 'high', signal },
    );
    const root = new THREE.Group();
    root.name = `poi-${manifest.id}`;

    const modules = manifest.modules ?? [];
    const groupedByUrl = new Map<string, PoiModuleInstance[]>();
    for (const mod of modules) {
      const { assetPath } = selectModuleAssetPath(mod, loadOptions);
      const relPath = normalizeAssetPath(assetPath);
      const url = `${base}/${relPath}`;
      const bucket = groupedByUrl.get(url);
      if (bucket) {
        bucket.push(mod);
      } else {
        groupedByUrl.set(url, [mod]);
      }
    }

    await Promise.all(
      Array.from(groupedByUrl.entries()).map(async ([url, modList]) => {
        const template = await this.loadCachedHttpModule(url, signal);
        appendBatchedModuleGroup(root, template, modList);
      }),
    );

    // Optional terrain heightmap (`terrain.bin`)
    if (manifest.terrain) {
      const poiDir = relManifest.includes('/')
        ? relManifest.slice(0, relManifest.lastIndexOf('/'))
        : `pois/${poiId}`;
      const terrainRel = manifest.terrain.path
        ? normalizeAssetPath(manifest.terrain.path)
        : `${poiDir}/terrain.bin`;
      try {
        const buffer = await this.requestManager.fetchArrayBuffer(
          `${base}/${terrainRel}`,
          { priority: 'normal', signal },
        );
        const terrainMesh = buildTerrainMeshFromHeightmap(
          buffer,
          manifest.terrain,
        );
        if (terrainMesh) {
          root.add(terrainMesh);
        }
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') {
          throw err;
        }
        // Optional terrain; ignore if missing
      }
    }

    return {
      manifest,
      group: root,
      bounds: computeGroupBounds(root, manifest),
      moduleUrls: Array.from(groupedByUrl.keys()),
      source: 'http',
    };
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
      bounds: computeGroupBounds(root, manifest),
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

  private async loadCachedHttpModule(
    url: string,
    signal?: AbortSignal,
  ): Promise<THREE.Group> {
    const existing = this.moduleCache.get(url);
    if (existing) return existing;

    const baseDir = url.includes('/') ? url.slice(0, url.lastIndexOf('/') + 1) : '';
    const buffer = await this.requestManager.fetchArrayBuffer(url, {
      priority: 'high',
      signal,
    });
    if (signal?.aborted) {
      const err = new Error('The operation was aborted.');
      err.name = 'AbortError';
      throw err;
    }

    const cachedAfterFetch = this.moduleCache.get(url);
    if (cachedAfterFetch) return cachedAfterFetch;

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

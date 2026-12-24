import * as THREE from 'three';
import {
  bodyFrameToWorld,
  rotateDirY,
  worldToBodyFrame,
  type FrameVec3,
} from './bodyFrame.ts';
import type { GraphicsMode } from '../../store/viewStore.ts';
import type {
  CatalogPoiEntry,
  TerrainBodyEntry,
  TerrainPackIndex,
} from '../../types/assets.ts';
import {
  PoiAssetLoader,
  STARMAP_POI_BUDGET,
  type LoadedPoiResult,
} from '../detailed/PoiAssetLoader.ts';
import {
  countDrawnTriangles,
  planPoiResidency,
  poiDownloadOrder,
  type PoiResidencyCandidate,
} from '../detailed/poiTriangleCap.ts';
import { NEAR_MAX_TRIANGLES, streamedPoiDetail } from '../detailed/PoiDetailSwapper.ts';
import { sharedAssetRequestManager } from '../shared/AssetRequestManager.ts';
import {
  getQualityPreset,
  graphicsModeToPresetId,
  type QualityPreset,
  type QualityPresetId,
} from '../shared/qualityPresets.ts';
import {
  buildTileIndices,
  QuadtreeController,
} from '../terrain/QuadtreeController.ts';
import {
  buildTerrainTileGeometry,
  createTerrainMaterial,
  updateTerrainMaterialUniforms,
} from '../terrain/TerrainMaterial.ts';
import {
  extractBodyExtras,
  extractHeightmapU16,
  terrainBodyColors,
  type TerrainBodyMeta,
} from '../terrain/terrainBodyData.ts';
import {
  parseTileKey,
  tileKeyId,
  type TileKey,
  type Vec3Tuple,
} from '../terrain/cubeSphere.ts';
import {
  sampleHeightmapAtDir,
  sampleModifiedTerrainHeightAtDir,
  type TerrainEcoParams,
  type TerrainEcoTileInput,
  type TerrainHeightmapInput,
  type TerrainLutInput,
  type TerrainModRect,
  type TerrainRandomOffsetInput,
  type TerrainSplatInput,
  type TerrainTileRequest,
  type TerrainTileResult,
} from '../terrain/terrainWorker.ts';
import type { CelestialBodyRecord, CelestialLayer } from './CelestialLayer.ts';
import {
  changedTerrainMods,
  computeModuleGroundShiftMeters,
  computePoiFlatteningBasin,
  outpostPad,
  computeSurfacePlacement,
  DEFAULT_POI_STREAM_RADIUS_METERS,
  matchCatalogPoi,
  type CatalogPoiQuery,
  MAX_DETAILED_POI_RENDER_RADIUS_METERS,
  resolveTerrainAssetUrl,
  shouldStreamDetailedPoi,
  shouldUseManifestRotationQuat,
  terrainModTouchesTile,
} from './groundedPoiHelpers.ts';
import {
  buildPoiTransitGroup,
  isValidPoiTransitData,
  resolvePoiTransitUrl,
} from './poiTransit.ts';
import { isPoiTooSmallOnScreen } from './poiVisibility.ts';
import type { Float64Vec3 } from './ReferenceFrameResolver.ts';


interface TerrainTileRecord {
  id: string;
  mesh: THREE.Mesh;
  material: THREE.ShaderMaterial;
  origin: Vec3Tuple;
  morphScale: number;
  /** Frame stamp of the last update in which this tile was visible. */
  visibleStamp: number;
}

interface ManagedPoiRecord {
  poiId: string;
  catalogEntry: CatalogPoiEntry;
  presetId: QualityPresetId;
  state: 'loading' | 'ready' | 'error';
  abortController: AbortController;
  /** The stream has ended: nothing left to abort. */
  complete: boolean;
  /** Triangles drawn by the streamed modules, near models excluded. */
  triangles: number;
  /** Live rank of this POI's downloads, see `poiDownloadOrder`. */
  downloadOrder: number;
  lastWantedMs: number;
  result: LoadedPoiResult | null;
  holder: THREE.Group | null;
  /** Sharp close-up models, swapped in like in the tactical view. */
  detail: ReturnType<typeof streamedPoiDetail> | null;
  transitGroup: THREE.Group | null;
  transitAbort: AbortController | null;
  surfaceNormal: THREE.Vector3;
  targetWorldPos: Float64Vec3 | null;
  groundedBodyId: string | null;
  reloadingPresetId: QualityPresetId | null;
  cachedPlacement: {
    bodyId: string | null;
    heightmap: TerrainHeightmapInput | undefined;
    mods: TerrainModRect[];
    poiX: number;
    poiY: number;
    poiZ: number;
    targetWorldPos: Float64Vec3;
    surfaceNormal: THREE.Vector3;
    quaternion: THREE.Quaternion;
    usingManifestFrame: boolean;
  } | null;
}

const TERRAIN_ENTER_RATIO = 3.5;
const TERRAIN_EXIT_RATIO = 4.2;
const MAX_PENDING_TILES = 6;
const POI_EVICT_RADIUS_METERS = 140_000;
/** Caps for all loaded POIs together. One POI alone never exceeds it: see `poiTriangleCap`. */
export const STARMAP_MAX_TRIANGLES = STARMAP_POI_BUDGET.maxTriangles * 8;
export const STARMAP_MAX_POIS = 32;
/** microTech's oceans are ice: its terrain is never below the datum. */
const FROZEN_OCEAN_BODY_ID = 'stanton4';
const Y_UP = new THREE.Vector3(0, 1, 0);
const ROOT_TILE_IDS: readonly string[] = [0, 1, 2, 3, 4, 5].map((f) => `${f}:0:0:0`);
/** POIs whose bounding sphere projects below this many pixels are hidden (selected ones stay). */
const MIN_POI_PIXEL_RADIUS = 2;

function sameTerrainMods(prev: TerrainModRect[], next: TerrainModRect[]): boolean {
  return (
    prev.length === next.length &&
    next.every((m, idx) => {
      const p = prev[idx];
      return (
        p.radius === m.radius &&
        p.targetHeight === m.targetHeight &&
        p.falloff === m.falloff &&
        p.center[0] === m.center[0] &&
        p.center[1] === m.center[1] &&
        p.center[2] === m.center[2]
      );
    })
  );
}

function findTerrainEntryInBodies(
  bodies: NonNullable<TerrainPackIndex['bodies']>,
  id: string,
  name: string,
): TerrainBodyEntry | null {
  const idKey = id.trim().toLowerCase();
  const nameKey = name.trim().toLowerCase();
  for (const [k, entry] of Object.entries(bodies)) {
    const nk = k.trim().toLowerCase();
    if (nk && (nk === idKey || nk === nameKey)) {
      return entry;
    }
  }
  return null;
}

function computeLoadedPoiMaxFootprintMeters(rec: ManagedPoiRecord | undefined): number {
  const rootGroup = rec?.result?.group;
  if (!rootGroup) return 0;
  const savedParent = rootGroup.parent;
  const savedQuat = savedParent ? savedParent.quaternion.clone() : null;
  const savedPos = savedParent ? savedParent.position.clone() : null;
  const savedScale = savedParent ? savedParent.scale.clone() : null;
  if (savedParent) {
    savedParent.quaternion.identity();
    savedParent.position.set(0, 0, 0);
    savedParent.scale.setScalar(1);
  }
  rootGroup.updateMatrixWorld(true);

  const box = new THREE.Box3();
  let maxDist = 0;
  for (const child of rootGroup.children) {
    if (child.userData.__orbTerrainMesh) continue;
    box.setFromObject(child);
    if (box.isEmpty()) continue;
    const xs = [box.min.x, box.max.x];
    const zs = [box.min.z, box.max.z];
    for (const x of xs) {
      for (const z of zs) {
        const d = Math.hypot(x, z);
        if (d > maxDist) maxDist = d;
      }
    }
  }

  if (savedParent && savedQuat && savedPos && savedScale) {
    savedParent.quaternion.copy(savedQuat);
    savedParent.position.copy(savedPos);
    savedParent.scale.copy(savedScale);
    rootGroup.updateMatrixWorld(true);
  }
  return maxDist;
}

function synthesizePoiFlatteningMods(
  bodyId: string,
  bodyWorldPos: Float64Vec3,
  bodyRadiusMeters: number,
  heightmap: TerrainHeightmapInput,
  hemi: boolean,
  hasEcoTiles: boolean,
  celestialLayer: CelestialLayer,
  catalogPois: ReadonlyArray<CatalogPoiEntry>,
  managedPois: ReadonlyMap<string, ManagedPoiRecord>,
): TerrainModRect[] {
  const mods: TerrainModRect[] = [];
  for (const poi of celestialLayer.getAllPois()) {
    if (
      poi.parentBody?.data.id !== bodyId ||
      !poi.grounded
    ) {
      continue;
    }
    const entry = matchCatalogPoi(poi.data, catalogPois);
    if (!entry) continue;

    // Mods are body-fixed: undo the spin already applied to the POI's world position.
    const local = worldToBodyFrame(
      poi.worldPos,
      bodyWorldPos,
      celestialLayer.getBodySpinAngle(bodyId),
      { x: 0, y: 0, z: 0 },
    );
    const dx = local.x - bodyWorldPos.x;
    const dy = local.y - bodyWorldPos.y;
    const dz = local.z - bodyWorldPos.z;
    const dist = Math.hypot(dx, dy, dz);
    if (dist < 1e-3) continue;

    const dir: Vec3Tuple = [dx / dist, dy / dist, dz / dist];
    const center: Vec3Tuple = [dir[0] * bodyRadiusMeters, dir[1] * bodyRadiusMeters, dir[2] * bodyRadiusMeters];

    // Real eco terrain: only loaded small places get a pad, at the altitude their model is placed.
    if (hasEcoTiles) {
      const manifest = managedPois.get(poi.data.id)?.result?.manifest;
      const pad = manifest?.origin ? outpostPad(manifest.modules) : null;
      if (manifest?.origin && pad) {
        const total = pad.radius + pad.apron;
        mods.push({
          center,
          radius: total,
          targetHeight: Math.hypot(manifest.origin.x, manifest.origin.y, manifest.origin.z) - bodyRadiusMeters,
          falloff: pad.apron / total,
        });
      }
      continue;
    }
    const targetHeight = sampleHeightmapAtDir(heightmap, dir, hemi);

    const category = entry.category ?? poi.data.category;
    const isOutpost = (category ?? '').trim().toLowerCase() === 'outpost';
    const managed = managedPois.get(poi.data.id);
    const loadedRadius = managed?.result?.manifest.boundingRadiusMeters;
    const footprintRadius = isOutpost ? computeLoadedPoiMaxFootprintMeters(managed) : 0;
    const basin = computePoiFlatteningBasin(
      category,
      loadedRadius,
      footprintRadius,
      hasEcoTiles,
    );
    if (!basin) continue;

    mods.push({
      center,
      radius: basin.totalRadius,
      targetHeight,
      falloff: basin.falloff,
    });
  }
  return mods;
}

function disposeObjectSubtree(root: THREE.Object3D): void {
  root.traverse((obj) => {
    const instanced = obj as THREE.InstancedMesh;
    if (instanced.isInstancedMesh) {
      instanced.dispose();
    }
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh || mesh.userData.__orbSharedAsset) return;
    mesh.geometry?.dispose();
    if (Array.isArray(mesh.material)) {
      for (const m of mesh.material) m.dispose();
    } else {
      mesh.material?.dispose();
    }
  });
}

export class GroundedWorldLayer {
  public readonly root = new THREE.Group();

  private readonly terrainGroup = new THREE.Group();
  private readonly poisGroup = new THREE.Group();
  private readonly poiSunLight = new THREE.DirectionalLight(0xfff6e5, 2.1);

  private readonly poiLoader = new PoiAssetLoader(sharedAssetRequestManager);
  private readonly managedPois = new Map<string, ManagedPoiRecord>();
  /** Triangles of each POI when last loaded, so one that does not fit is not downloaded again. */
  private readonly knownTriangles = new Map<string, number>();
  private readonly residency: PoiResidencyCandidate[] = [];
  private readonly orderScratch: Float64Vec3 = { x: 0, y: 0, z: 0 };
  private modulesNeedEviction = false;

  private assetBaseUrl = '/map-assets';
  private graphicsMode: GraphicsMode = 'holo';
  private catalogPois: CatalogPoiEntry[] = [];
  private readonly catalogPoiMatchCache = new Map<string, Map<string, CatalogPoiEntry | null>>();
  private starWorldPos: Float64Vec3 = { x: 0, y: 0, z: 0 };

  // Terrain index state
  private terrainIndex: TerrainPackIndex | null = null;
  private terrainIndexBaseUrl: string | null = null;
  private terrainIndexAbort: AbortController | null = null;

  // Active terrain body state
  private activeBodyId: string | null = null;
  private activeBodyRadiusMeters = 0;
  private activeBodyWorldPos: Float64Vec3 = { x: 0, y: 0, z: 0 };
  private activeBodyColors: {
    near: THREE.Color;
    mid: THREE.Color;
    far: THREE.Color;
    bedrock: THREE.Color;
  } | null = null;
  private activeHeightmap: TerrainHeightmapInput | undefined;
  private activeSplat: TerrainSplatInput | null = null;
  private activeRandomOffset: TerrainRandomOffsetInput | null = null;
  private activeEcoParams: TerrainEcoParams | null = null;
  private activeEcoTiles: Array<TerrainEcoTileInput | null> | null = null;
  private activeHasEcoTiles = false;
  private activeLuts: TerrainLutInput | null = null;
  private activeMods: TerrainModRect[] = [];
  private activeHemi = false;
  private needsModRefresh = false;
  private activeTerrainAbort: AbortController | null = null;
  private terrainDataReady = false;
  private terrainRootTilesReady = false;

  private quadtree: QuadtreeController | null = null;
  private worker: Worker | null = null;
  private readonly tiles = new Map<string, TerrainTileRecord>();
  private readonly pendingTileIds = new Set<string>();
  /** Tiles built with outdated flattening; each stays on screen until its replacement arrives. */
  private readonly staleTileIds = new Set<string>();
  private readonly sharedIndicesBySegments = new Map<number, Uint16Array | Uint32Array>();
  private activeTerrainSegments = 96;
  private sunDirScratch = new THREE.Vector3(1, 0, 0);
  // Body spin: terrain and grounded POIs are body-fixed, so they rotate with the body mesh.
  private readonly spinAxis = new THREE.Vector3(0, 1, 0);
  private readonly terrainSpinQuat = new THREE.Quaternion();
  private readonly spinQuatScratch = new THREE.Quaternion();
  private readonly frameScratch: FrameVec3 = { x: 0, y: 0, z: 0 };
  private readonly camDirScratch: FrameVec3 = { x: 0, y: 0, z: 0 };

  // Per-frame scratch / caches (avoid allocating in update paths)
  private readonly camLocalScratch: Vec3Tuple = [0, 0, 0];
  private visibleTiles: TerrainTileRecord[] = [];
  private visibleTilesScratch: TerrainTileRecord[] = [];
  private visibleStamp = 0;
  private readonly seenPoiIds = new Set<string>();
  private readonly detailCamScratch = new THREE.Vector3();
  private readonly terrainEntryCache = new Map<string, Map<string, TerrainBodyEntry | null>>();
  private terrainEntryCacheSource: TerrainPackIndex | null = null;

  // Terrain worker lifetime: kept across bodies. `terrainWorkerEpoch` tags tile requests so results
  // from a previous body/mod set are dropped; `terrainWorkerInitKey/Mods` describe the body data
  // the worker currently holds, so re-entering the same body does not re-copy the heightmap.
  private terrainWorkerEpoch = 0;
  private terrainWorkerInitKey: string | null = null;
  private terrainWorkerInitMods: TerrainModRect[] | null = null;

  private getActivePreset(): QualityPreset {
    return getQualityPreset(graphicsModeToPresetId(this.graphicsMode));
  }

  private getSharedIndices(segments: number): Uint16Array | Uint32Array {
    let indices = this.sharedIndicesBySegments.get(segments);
    if (!indices) {
      indices = buildTileIndices(segments);
      this.sharedIndicesBySegments.set(segments, indices);
    }
    return indices;
  }

  private createQuadtreeForPreset(radius: number, preset: QualityPreset): QuadtreeController {
    return new QuadtreeController({
      radius,
      minLevel: 0,
      maxLevel: preset.maxTerrainLevel,
      sseThreshold: preset.terrainSseThreshold,
      maxTiles: preset.maxTerrainTiles,
      fovDeg: 48,
    });
  }

  private rebuildTerrainForPreset(): void {
    if (!this.activeBodyId || !this.terrainDataReady) return;
    this.resetTileTree();
  }

  /** Drops every tile, including in-flight ones, and rebuilds the quadtree for the active preset. */
  private resetTileTree(): void {
    this.terrainWorkerEpoch += 1;
    for (const id of Array.from(this.tiles.keys())) {
      this.removeTileMesh(id);
    }
    this.pendingTileIds.clear();
    if (this.quadtree) {
      this.quadtree.dispose();
    }
    const preset = this.getActivePreset();
    this.activeTerrainSegments = preset.terrainSegments;
    this.quadtree = this.createQuadtreeForPreset(this.activeBodyRadiusMeters, preset);
    this.terrainRootTilesReady = false;
  }

  constructor() {
    this.root.name = 'GroundedWorldLayer';
    this.terrainGroup.name = 'GroundedTerrainTiles';
    this.poisGroup.name = 'GroundedPois';
    this.poiSunLight.position.set(1, 0.5, 0.5);
    this.poiSunLight.visible = false;
    this.root.add(this.terrainGroup);
    this.root.add(this.poisGroup);
    this.root.add(this.poiSunLight);
  }

  public setAssetBaseUrl(assetBaseUrl: string): void {
    const clean = assetBaseUrl.replace(/\/+$/, '');
    if (this.assetBaseUrl === clean) return;
    this.assetBaseUrl = clean;
    this.resetTerrainIndex();
    this.clearPois();
    this.clearActiveTerrain();
    this.disposeTerrainWorker();
  }

  public setStarWorldPos(pos: Float64Vec3): void {
    this.starWorldPos = { x: pos.x, y: pos.y, z: pos.z };
  }

  public setGraphicsMode(mode: GraphicsMode): void {
    if (this.graphicsMode === mode) return;
    this.graphicsMode = mode;
    // Another preset loads other LODs
    this.knownTriangles.clear();
    if (mode === 'holo') {
      this.clearActiveTerrain();
      this.clearPois();
    } else {
      this.ensureTerrainIndexLoaded();
      this.rebuildTerrainForPreset();
    }
  }

  public setCatalogPois(pois: ReadonlyArray<CatalogPoiEntry> | undefined): void {
    this.catalogPois = pois ? Array.from(pois) : [];
    this.catalogPoiMatchCache.clear();
    // Clear any loaded POIs that are no longer in the catalog
    for (const [poiId, rec] of this.managedPois.entries()) {
      const stillExists = this.catalogPois.some(
        (p) => p.id === rec.catalogEntry.id && p.hasDetailedModel,
      );
      if (!stillExists) {
        this.disposeManagedPoi(poiId);
      }
    }
    this.needsModRefresh = true;
  }

  public clearSystem(): void {
    this.clearActiveTerrain();
    this.clearPois();
    this.knownTriangles.clear();
  }

  private getCachedCatalogPoiMatch(poi: CatalogPoiQuery): CatalogPoiEntry | null {
    // Nested maps instead of a `${id}\0${name}` string key, so lookups don't allocate per frame
    let byName = this.catalogPoiMatchCache.get(poi.id);
    if (!byName) {
      byName = new Map();
      this.catalogPoiMatchCache.set(poi.id, byName);
    }
    const cached = byName.get(poi.name);
    if (cached !== undefined) return cached;
    const match = matchCatalogPoi(poi, this.catalogPois);
    byName.set(poi.name, match);
    return match;
  }

  public hasDetailedModelForPoi(poi: CatalogPoiQuery): boolean {
    return this.getCachedCatalogPoiMatch(poi) !== null;
  }

  /** Radius to frame a POI by: the pack's, else the loaded model's, else null. */
  public getPoiViewRadius(poi: CatalogPoiQuery): number | null {
    const fromPack = this.getCachedCatalogPoiMatch(poi)?.viewRadiusMeters;
    if (fromPack) return fromPack;
    const rec = this.managedPois.get(poi.id);
    return rec?.state === 'ready' && rec.result ? rec.result.bounds.radius : null;
  }

  public isPoiModelVisible(poiId: string): boolean {
    if (this.graphicsMode === 'holo') return false;
    const rec = this.managedPois.get(poiId);
    return Boolean(rec && rec.state === 'ready' && rec.holder?.visible);
  }

  public getPoiGroundWorldPos(poiId: string): Float64Vec3 | null {
    const rec = this.managedPois.get(poiId);
    return rec?.targetWorldPos ?? null;
  }

  /**
   * Returns the body id whose cube-sphere level-0 terrain is fully mounted and ready,
   * so `CelestialLayer` can hide the coarse orbital sphere without flashing a gap.
   */
  public getActiveTerrainBodyId(): string | null {
    if (
      this.graphicsMode === 'holo' ||
      !this.activeBodyId ||
      !this.terrainDataReady ||
      !this.terrainRootTilesReady
    ) {
      return null;
    }
    return this.activeBodyId;
  }

  public update(
    cameraOrigin: Float64Vec3,
    worldScale: number,
    nowMs: number,
    viewportHeightPx: number,
    fovDeg: number,
    celestialLayer: CelestialLayer,
    selectedKind: 'body' | 'poi' | 'pilot' | null,
    selectedId: string | null,
    poisVisible: boolean,
    /** Unit view direction in world space; without it only distance ranks downloads. */
    viewDir?: Float64Vec3,
  ): void {
    if (this.graphicsMode === 'holo') {
      this.poiSunLight.visible = false;
      return;
    }

    this.ensureTerrainIndexLoaded();
    this.updateTerrain(
      cameraOrigin,
      worldScale,
      nowMs,
      viewportHeightPx,
      fovDeg,
      celestialLayer,
    );
    // Projection scale in px per meter-at-unit-distance; used for on-screen size culling of POIs
    const fovRad = (Math.max(1, Math.min(170, fovDeg)) * Math.PI) / 180;
    const pixelScale =
      viewportHeightPx > 0 ? viewportHeightPx / (2 * Math.tan(fovRad * 0.5)) : Infinity;
    this.updatePois(
      cameraOrigin,
      worldScale,
      celestialLayer,
      selectedKind,
      selectedId,
      poisVisible,
      pixelScale,
      nowMs,
      viewDir,
    );
  }

  private updateTerrain(
    cameraOrigin: Float64Vec3,
    worldScale: number,
    nowMs: number,
    viewportHeightPx: number,
    fovDeg: number,
    celestialLayer: CelestialLayer,
  ): void {
    if (!this.terrainIndex) return;

    const candidate = this.findTerrainFocusBody(cameraOrigin, celestialLayer);
    if (!candidate) {
      if (this.activeBodyId) {
        this.clearActiveTerrain();
      }
      return;
    }

    if (this.activeBodyId !== candidate.rec.data.id) {
      this.activateTerrainBody(candidate.rec, candidate.entry, celestialLayer);
    }

    if (!this.terrainDataReady || !this.quadtree || !this.worker) {
      return;
    }

    if (this.needsModRefresh && this.activeBodyId && this.activeHeightmap) {
      this.needsModRefresh = false;
      this.refreshActiveBodyMods(celestialLayer);
    }

    // Update sun direction from star to active body
    const sx = this.starWorldPos.x - this.activeBodyWorldPos.x;
    const sy = this.starWorldPos.y - this.activeBodyWorldPos.y;
    const sz = this.starWorldPos.z - this.activeBodyWorldPos.z;
    const sLen = Math.hypot(sx, sy, sz) || 1;
    this.sunDirScratch.set(sx / sLen, sy / sLen, sz / sLen);

    // Camera position relative to active body center in meters
    const camLocal = this.camLocalScratch;
    // Quadtree selection runs in the body's spin frame, so rotate the camera offset by -spin.
    const spin = celestialLayer.getBodySpinAngle(this.activeBodyId ?? '');
    const spinC = Math.cos(spin);
    const spinS = Math.sin(spin);
    this.terrainSpinQuat.setFromAxisAngle(this.spinAxis, spin);
    rotateDirY(
      {
        x: cameraOrigin.x - this.activeBodyWorldPos.x,
        y: cameraOrigin.y - this.activeBodyWorldPos.y,
        z: cameraOrigin.z - this.activeBodyWorldPos.z,
      },
      -spin,
      this.camDirScratch,
    );
    camLocal[0] = this.camDirScratch.x;
    camLocal[1] = this.camDirScratch.y;
    camLocal[2] = this.camDirScratch.z;

    const result = this.quadtree.update(camLocal, nowMs, {
      viewportHeightPx,
      fovDeg,
    });

    // Evict removed tiles
    for (const id of result.evicted) {
      this.pendingTileIds.delete(id);
      this.removeTileMesh(id);
    }

    // Submit up to MAX_PENDING_TILES requests to the worker
    for (const key of result.toRequest) {
      if (this.pendingTileIds.size >= MAX_PENDING_TILES) break;
      const id = tileKeyId(key);
      if (this.tiles.has(id) || this.pendingTileIds.has(id)) continue;
      this.requestTile(key, id);
    }
    for (const id of this.staleTileIds) {
      if (this.pendingTileIds.size >= MAX_PENDING_TILES) break;
      if (!this.pendingTileIds.has(id)) this.requestTile(parseTileKey(id), id);
    }

    let rootReadyCount = 0;
    for (const rootId of ROOT_TILE_IDS) {
      if (this.quadtree.getTileState(rootId) === 'ready') {
        rootReadyCount += 1;
      }
    }
    this.terrainRootTilesReady = rootReadyCount === ROOT_TILE_IDS.length;

    const midDistUnits = 30_000 * worldScale;
    const farDistUnits = 250_000 * worldScale;

    // Only touch visibility where it changed: mark this frame's visible tiles with a stamp,
    // then hide just the tiles that were visible last frame but are not visible now.
    const stamp = ++this.visibleStamp;
    const prevVisible = this.visibleTiles;
    const nextVisible = this.visibleTilesScratch;
    nextVisible.length = 0;

    for (const entry of result.visible) {
      const tile = this.tiles.get(entry.id);
      if (!tile) continue;
      tile.visibleStamp = stamp;
      nextVisible.push(tile);
      tile.mesh.visible = true;
      // Tile origins are body-fixed: rotate them about the body's spin axis.
      const ox = tile.origin[0];
      const oy = tile.origin[1];
      const oz = tile.origin[2];
      tile.mesh.position.set(
        (this.activeBodyWorldPos.x - cameraOrigin.x + (ox * spinC + oz * spinS)) * worldScale,
        (this.activeBodyWorldPos.y - cameraOrigin.y + oy) * worldScale,
        (this.activeBodyWorldPos.z - cameraOrigin.z + (-ox * spinS + oz * spinC)) * worldScale,
      );
      tile.mesh.quaternion.copy(this.terrainSpinQuat);
      tile.mesh.scale.setScalar(worldScale);
      updateTerrainMaterialUniforms(tile.material, {
        morph: entry.morph,
        sunDir: this.sunDirScratch,
        midDist: midDistUnits,
        farDist: farDistUnits,
      });
    }

    for (const tile of prevVisible) {
      if (tile.visibleStamp !== stamp) {
        tile.mesh.visible = false;
      }
    }
    prevVisible.length = 0;
    this.visibleTiles = nextVisible;
    this.visibleTilesScratch = prevVisible;
  }

  private findTerrainFocusBody(
    cameraOrigin: Float64Vec3,
    celestialLayer: CelestialLayer,
  ): { rec: CelestialBodyRecord; entry: TerrainBodyEntry } | null {
    if (!this.terrainIndex?.bodies) return null;

    let best: { rec: CelestialBodyRecord; entry: TerrainBodyEntry; ratio: number } | null = null;
    for (const rec of celestialLayer.getAllBodies()) {
      if (rec.data.kind === 'star' || rec.data.kind === 'asteroidBelt') continue;
      const entry = this.findTerrainEntry(rec.data.id, rec.data.name);
      if (!entry) continue;

      const radius = Math.max(1_000, entry.radius || rec.data.radiusMeters || 1_000);
      const dist = Math.hypot(
        cameraOrigin.x - rec.worldPos.x,
        cameraOrigin.y - rec.worldPos.y,
        cameraOrigin.z - rec.worldPos.z,
      );
      const ratio = dist / radius;
      const limit = rec.data.id === this.activeBodyId ? TERRAIN_EXIT_RATIO : TERRAIN_ENTER_RATIO;
      if (ratio <= limit && (!best || ratio < best.ratio)) {
        best = { rec, entry, ratio };
      }
    }

    return best ? { rec: best.rec, entry: best.entry } : null;
  }

  private findTerrainEntry(id: string, name: string): TerrainBodyEntry | null {
    const index = this.terrainIndex;
    const bodies = index?.bodies;
    if (!index || !bodies) return null;
    // Results only depend on the loaded index, so cache them per index object
    if (this.terrainEntryCacheSource !== index) {
      this.terrainEntryCache.clear();
      this.terrainEntryCacheSource = index;
    }
    let byName = this.terrainEntryCache.get(id);
    if (!byName) {
      byName = new Map();
      this.terrainEntryCache.set(id, byName);
    }
    const cached = byName.get(name);
    if (cached !== undefined) return cached;
    const found = findTerrainEntryInBodies(bodies, id, name);
    byName.set(name, found);
    return found;
  }

  private activateTerrainBody(
    rec: CelestialBodyRecord,
    entry: TerrainBodyEntry,
    celestialLayer: CelestialLayer,
  ): void {
    this.clearActiveTerrain();

    const radius = Math.max(1_000, entry.radius || rec.data.radiusMeters || 1_000);
    const baseColor = rec.baseColor.clone();
    this.activeBodyId = rec.data.id;
    this.activeBodyRadiusMeters = radius;
    this.activeBodyWorldPos = { ...rec.worldPos };
    this.activeHemi = Boolean(entry.hemi);
    this.activeBodyColors = terrainBodyColors(rec.data.id, rec.data.name, baseColor);

    const abort = new AbortController();
    this.activeTerrainAbort = abort;

    const metaUrl = resolveTerrainAssetUrl(this.assetBaseUrl, entry.json);
    const binUrl = resolveTerrainAssetUrl(this.assetBaseUrl, entry.bin);

    Promise.all([
      sharedAssetRequestManager.fetchJson<TerrainBodyMeta>(metaUrl, {
        priority: 'high',
        signal: abort.signal,
      }),
      sharedAssetRequestManager.fetchArrayBuffer(binUrl, {
        priority: 'high',
        signal: abort.signal,
      }),
    ])
      .then(async ([meta, buffer]) => {
        if (abort.signal.aborted || this.activeTerrainAbort !== abort) return;
        this.activeHeightmap = extractHeightmapU16(meta, buffer);
        const extras = extractBodyExtras(meta, buffer);
        this.activeSplat = extras.splat;
        this.activeRandomOffset = extras.randomOffset;
        this.activeEcoParams = extras.ecoParams;
        this.activeLuts = extras.luts;
        this.activeEcoTiles = null;
        this.activeHasEcoTiles = false;

        if (meta.ecos && meta.ecos.length > 0 && extras.splat && extras.ecoParams) {
          const loaded: Array<TerrainEcoTileInput | null> = [];
          await Promise.all(
            meta.ecos.map(async (eco) => {
              try {
                const ecoUrl = resolveTerrainAssetUrl(this.assetBaseUrl, eco.file);
                const ecoBuf = await sharedAssetRequestManager.fetchArrayBuffer(ecoUrl, {
                  priority: 'low',
                  signal: abort.signal,
                });
                const expected = eco.width * eco.height * 2;
                if (ecoBuf.byteLength === expected) {
                  loaded[eco.index] = {
                    data: new Uint16Array(ecoBuf),
                    width: eco.width,
                    height: eco.height,
                  };
                }
              } catch (err) {
                if (!abort.signal.aborted) {
                  console.warn(
                    `[GroundedWorldLayer] Failed to load eco tile "${eco.file}" for ${rec.data.id}:`,
                    err,
                  );
                }
              }
            }),
          );
          if (abort.signal.aborted || this.activeTerrainAbort !== abort) return;
          this.activeEcoTiles = loaded;
          this.activeHasEcoTiles = loaded.some(Boolean);
        }

        const hasEcoTiles = this.activeHasEcoTiles;
        this.activeMods = this.activeHeightmap
          ? synthesizePoiFlatteningMods(
              rec.data.id,
              rec.worldPos,
              radius,
              this.activeHeightmap,
              this.activeHemi,
              hasEcoTiles,
              celestialLayer,
              this.catalogPois,
              this.managedPois,
            )
          : [];
        this.initTerrainWorkerAndQuadtree(
          radius,
          `${rec.data.id}|${metaUrl}|${radius}|${this.activeHemi}`,
        );
        this.needsModRefresh = false;
        this.terrainDataReady = true;
        // Placement computed while eco tiles were still loading is stale now.
        for (const poiRec of this.managedPois.values()) {
          poiRec.groundedBodyId = null;
          poiRec.cachedPlacement = null;
        }
      })
      .catch((err) => {
        if (!abort.signal.aborted) {
          console.warn(
            `[GroundedWorldLayer] Failed to load terrain for ${rec.data.id} (${metaUrl}, ${binUrl}):`,
            err,
          );
        }
        if (this.activeTerrainAbort === abort) {
          this.activeTerrainAbort = null;
        }
      });
  }

  private createTerrainWorker(): Worker {
    const worker = new Worker(
      new URL('../terrain/terrainWorker.ts', import.meta.url),
      { type: 'module' },
    );
    worker.onmessage = (event: MessageEvent<TerrainTileResult>) => {
      if (this.worker !== worker) return;
      this.handleTileResult(event.data);
    };
    worker.onerror = (event) => {
      if (this.worker === worker) {
        console.warn(
          `[GroundedWorldLayer] Terrain worker error for ${this.activeBodyId}:`,
          event.message || event,
        );
        this.disposeTerrainWorker();
        this.clearActiveTerrain();
      }
    };
    return worker;
  }

  private disposeTerrainWorker(): void {
    this.worker?.terminate();
    this.worker = null;
    this.terrainWorkerInitKey = null;
    this.terrainWorkerInitMods = null;
    this.terrainWorkerEpoch += 1;
  }

  private initTerrainWorkerAndQuadtree(radius: number, dataKey: string): void {
    const preset = this.getActivePreset();
    this.activeTerrainSegments = preset.terrainSegments;
    this.getSharedIndices(preset.terrainSegments);

    this.quadtree = this.createQuadtreeForPreset(radius, preset);

    // Reuse the worker across bodies instead of terminating/recreating it on every enter/exit
    if (!this.worker) {
      this.worker = this.createTerrainWorker();
    }

    if (!this.activeHeightmap || !this.activeBodyId) {
      this.terrainWorkerInitKey = null;
      this.terrainWorkerInitMods = null;
      return;
    }
    // Skip the heightmap copy + worker init when the worker already holds identical body data
    const alreadyLoaded =
      this.terrainWorkerInitKey === dataKey &&
      this.terrainWorkerInitMods !== null &&
      sameTerrainMods(this.terrainWorkerInitMods, this.activeMods);
    if (alreadyLoaded) return;

    this.postInitBodyToWorker(this.worker, radius);
    this.terrainWorkerInitKey = dataKey;
    this.terrainWorkerInitMods = this.activeMods;
  }

  private postInitBodyToWorker(worker: Worker, radius: number): void {
    if (!this.activeHeightmap || !this.activeBodyId) return;
    const hmCopy = this.activeHeightmap.data.slice();
    const minHeight = this.activeHeightmap.heightBias ?? 0;
    const maxHeight = minHeight + this.activeHeightmap.heightScale;
    const transfer: Transferable[] = [hmCopy.buffer];
    const msg: Record<string, unknown> = {
      t: 'initBody',
      bodyId: this.activeBodyId,
      heightmap: hmCopy,
      width: this.activeHeightmap.width,
      height: this.activeHeightmap.height,
      radius,
      minHeight,
      maxHeight,
      hemi: this.activeHemi,
      mods: this.activeMods,
      frozenOcean: this.activeBodyId === FROZEN_OCEAN_BODY_ID,
    };
    if (this.activeSplat) {
      const copy = this.activeSplat.data.slice();
      msg.splat = { ...this.activeSplat, data: copy };
      transfer.push(copy.buffer);
    }
    if (this.activeRandomOffset) {
      const copy = this.activeRandomOffset.data.slice();
      msg.randomOffset = { ...this.activeRandomOffset, data: copy };
      transfer.push(copy.buffer);
    }
    if (this.activeEcoParams) {
      msg.ecoParams = this.activeEcoParams;
    }
    if (this.activeEcoTiles) {
      const copiedTiles = this.activeEcoTiles.map((tile) => {
        if (!tile) return null;
        const copy = tile.data.slice();
        transfer.push(copy.buffer);
        return { data: copy, width: tile.width, height: tile.height };
      });
      msg.ecoTiles = copiedTiles;
    }
    if (this.activeLuts) {
      const nearCopy = this.activeLuts.nearColorGloss?.slice();
      const bedCopy = this.activeLuts.bedrockColorGloss?.slice();
      if (nearCopy) transfer.push(nearCopy.buffer);
      if (bedCopy) transfer.push(bedCopy.buffer);
      msg.luts = {
        size: this.activeLuts.size ?? 128,
        ...(nearCopy ? { nearColorGloss: nearCopy } : {}),
        ...(bedCopy ? { bedrockColorGloss: bedCopy } : {}),
      };
    }
    worker.postMessage(msg, transfer);
  }

  private refreshActiveBodyMods(celestialLayer: CelestialLayer): void {
    if (!this.activeBodyId || !this.activeHeightmap || !this.worker) return;
    const hasEcoTiles = this.activeHasEcoTiles;
    const nextMods = synthesizePoiFlatteningMods(
      this.activeBodyId,
      this.activeBodyWorldPos,
      this.activeBodyRadiusMeters,
      this.activeHeightmap,
      this.activeHemi,
      hasEcoTiles,
      celestialLayer,
      this.catalogPois,
      this.managedPois,
    );
    if (sameTerrainMods(this.activeMods, nextMods)) return;

    const changed = changedTerrainMods(this.activeMods, nextMods);
    this.activeMods = nextMods;
    this.worker.postMessage({ t: 'setMods', mods: nextMods });
    this.terrainWorkerInitMods = nextMods;
    // Drop in-flight tiles built with the previous mods; the quadtree asks for them again
    this.terrainWorkerEpoch += 1;
    this.pendingTileIds.clear();
    // Rebuild only the tiles the change reaches, so the rest of the ground never blinks
    const center = new THREE.Vector3();
    for (const tile of this.tiles.values()) {
      const sphere = tile.mesh.geometry.boundingSphere;
      if (!sphere) continue;
      center.set(...tile.origin).add(sphere.center);
      if (changed.some((m) => terrainModTouchesTile(m, this.activeBodyRadiusMeters, center, sphere.radius))) {
        this.staleTileIds.add(tile.id);
      }
    }
    for (const rec of this.managedPois.values()) {
      rec.groundedBodyId = null;
    }
  }

  private requestTile(key: TileKey, id: string): void {
    if (!this.worker || !this.activeBodyColors) return;
    this.pendingTileIds.add(id);

    const req: TerrainTileRequest = {
      // Worker echoes `id` back; tag it with the epoch so stale results can be recognised
      id: `${this.terrainWorkerEpoch}#${id}`,
      face: key.face,
      level: key.level,
      i: key.i,
      j: key.j,
      radius: this.activeBodyRadiusMeters,
      segments: this.activeTerrainSegments,
      hemi: this.activeHemi,
      includeColors: true,
      // Neutral grayscale elevation tint so TerrainMaterial does not square baseColor
      lowColor: [0.72, 0.76, 0.82],
      highColor: [1.0, 1.0, 1.0],
    };
    this.worker.postMessage(req);
  }

  private handleTileResult(result: TerrainTileResult): void {
    // Request ids are `${epoch}#${tileId}`; drop results from a previous body / mod set / preset
    const sep = result.id.indexOf('#');
    if (sep < 0 || Number(result.id.slice(0, sep)) !== this.terrainWorkerEpoch) return;
    const id = result.id.slice(sep + 1);

    this.pendingTileIds.delete(id);
    if (!this.quadtree || !this.activeBodyColors) return;
    // Evicted while in flight: a mesh added now would have no owner and block the tile's next request
    if (!this.quadtree.getTileState(id)) return;

    const sharedIndices = this.getSharedIndices(this.activeTerrainSegments);
    // Discard stale tile results produced for a different segment resolution
    const maxVertexIndex = result.posQ.length / 3;
    if (sharedIndices.length > 0 && sharedIndices[sharedIndices.length - 1] >= maxVertexIndex) {
      return;
    }

    if (this.staleTileIds.has(id)) {
      this.removeTileMesh(id);
    } else if (this.tiles.has(id)) {
      this.quadtree.markTileReady(id, performance.now());
      return;
    }

    const geometry = buildTerrainTileGeometry(
      result.posQ,
      result.octNrm,
      result.morph,
      sharedIndices,
      result.colors,
      result.boxMin,
      result.boxSize,
      result.morphScale,
    );

    const material = createTerrainMaterial({
      boxMin: result.boxMin,
      boxSize: result.boxSize,
      morph: 1,
      morphScale: result.morphScale,
      tileOrigin: result.origin,
      sunDir: this.sunDirScratch,
      nearColor: this.activeBodyColors.near,
      midColor: this.activeBodyColors.mid,
      farColor: this.activeBodyColors.far,
      bedrockColor: this.activeBodyColors.bedrock,
      useVertexColors: true,
      heightRange: this.activeHeightmap && [
        this.activeHeightmap.heightBias ?? 0,
        (this.activeHeightmap.heightBias ?? 0) + this.activeHeightmap.heightScale,
      ],
    });

    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = `terrain:${id}`;
    mesh.frustumCulled = true;
    mesh.visible = false;
    this.terrainGroup.add(mesh);

    this.tiles.set(id, {
      id,
      mesh,
      material,
      origin: result.origin,
      morphScale: result.morphScale,
      visibleStamp: 0,
    });
    this.quadtree.markTileReady(id, performance.now());
  }

  private removeTileMesh(id: string): void {
    this.staleTileIds.delete(id);
    const rec = this.tiles.get(id);
    if (!rec) return;
    this.terrainGroup.remove(rec.mesh);
    rec.mesh.geometry.dispose();
    rec.material.dispose();
    this.tiles.delete(id);
  }

  private clearActiveTerrain(): void {
    this.activeTerrainAbort?.abort();
    this.activeTerrainAbort = null;
    // The worker is intentionally kept alive (see initTerrainWorkerAndQuadtree); bumping the epoch
    // invalidates any tile results still in flight for the previous body.
    this.terrainWorkerEpoch += 1;
    if (this.quadtree) {
      this.quadtree.dispose();
      this.quadtree = null;
    }
    for (const id of Array.from(this.tiles.keys())) {
      this.removeTileMesh(id);
    }
    this.visibleTiles.length = 0;
    this.pendingTileIds.clear();
    this.activeBodyId = null;
    this.activeBodyRadiusMeters = 0;
    this.activeHeightmap = undefined;
    this.activeEcoTiles = null;
    this.activeHasEcoTiles = false;
    this.activeMods = [];
    this.needsModRefresh = false;
    this.activeBodyColors = null;
    this.terrainDataReady = false;
    this.terrainRootTilesReady = false;
  }

  private resetTerrainIndex(): void {
    this.terrainIndexAbort?.abort();
    this.terrainIndexAbort = null;
    this.terrainIndex = null;
    this.terrainIndexBaseUrl = null;
  }

  private ensureTerrainIndexLoaded(): void {
    const base = this.assetBaseUrl;
    if (this.terrainIndexBaseUrl === base) return;
    this.terrainIndexBaseUrl = base;
    this.terrainIndex = null;

    const abort = new AbortController();
    this.terrainIndexAbort = abort;

    sharedAssetRequestManager
      .fetchJson<TerrainPackIndex>(`${base}/terrain/index.json`, {
        priority: 'low',
        signal: abort.signal,
      })
      .then((index) => {
        if (abort.signal.aborted || this.terrainIndexAbort !== abort) return;
        if (index && typeof index === 'object' && index.bodies) {
          this.terrainIndex = index;
        }
      })
      .catch((err) => {
        if (!abort.signal.aborted) {
          console.warn(
            `[GroundedWorldLayer] Failed to load terrain index (${base}/terrain/index.json):`,
            err,
          );
        }
        if (this.terrainIndexAbort === abort && abort.signal.aborted) {
          this.terrainIndexBaseUrl = null;
        }
      });
  }

  private updatePois(
    cameraOrigin: Float64Vec3,
    worldScale: number,
    celestialLayer: CelestialLayer,
    selectedKind: 'body' | 'poi' | 'pilot' | null,
    selectedId: string | null,
    poisVisible: boolean,
    pixelScale: number,
    nowMs: number,
    viewDir?: Float64Vec3,
  ): void {
    if (!poisVisible || this.catalogPois.length === 0) {
      this.poiSunLight.visible = false;
      for (const rec of this.managedPois.values()) {
        if (rec.holder) rec.holder.visible = false;
        // Nothing is drawn, so stop downloading; deleting while iterating a Map is safe
        if (!rec.complete) this.disposeManagedPoi(rec.poiId);
      }
      this.evictUnusedPoiModules();
      return;
    }

    let anyReadyVisible = false;
    const seenIds = this.seenPoiIds;
    seenIds.clear();
    const activePreset = this.getActivePreset();
    const allowed = this.planPois(cameraOrigin, celestialLayer, selectedKind, selectedId, nowMs, viewDir);
    let nearTriangles = 0;
    for (const rec of this.managedPois.values()) nearTriangles += rec.detail?.triangles() ?? 0;

    for (const poi of celestialLayer.getAllPois()) {
      const entry = this.getCachedCatalogPoiMatch(poi.data);
      if (!entry) continue;

      seenIds.add(poi.data.id);
      const isSelected = selectedKind === 'poi' && selectedId === poi.data.id;
      const distMeters = Math.hypot(
        poi.worldPos.x - cameraOrigin.x,
        poi.worldPos.y - cameraOrigin.y,
        poi.worldPos.z - cameraOrigin.z,
      );

      let rec = this.managedPois.get(poi.data.id);
      if (
        shouldStreamDetailedPoi(
          distMeters,
          isSelected,
          DEFAULT_POI_STREAM_RADIUS_METERS,
          MAX_DETAILED_POI_RENDER_RADIUS_METERS,
        ) &&
        allowed.has(poi.data.id)
      ) {
        if (!rec) {
          rec = this.startLoadingPoi(poi.data.id, entry, activePreset, distMeters);
          this.rankDownloads(rec, poi.worldPos, cameraOrigin, viewDir);
          rec.lastWantedMs = nowMs;
        } else if (
          rec.presetId !== activePreset.id &&
          rec.reloadingPresetId !== activePreset.id
        ) {
          this.reloadPoiForPreset(rec, activePreset, distMeters);
        }
      }

      if (!rec || rec.state !== 'ready' || !rec.holder) continue;

      if (distMeters > MAX_DETAILED_POI_RENDER_RADIUS_METERS) {
        rec.holder.visible = false;
        continue;
      }

      // Too small on screen to be worth drawing (the selected POI always stays visible)
      if (
        !isSelected &&
        isPoiTooSmallOnScreen(
          rec.result?.bounds.radius ?? 0,
          distMeters,
          pixelScale,
          MIN_POI_PIXEL_RADIUS,
        )
      ) {
        rec.holder.visible = false;
        continue;
      }

      // Hide surface structures while their ground is still streaming in, so they never hang in space.
      if (
        poi.parentBody &&
        this.activeTerrainAbort &&
        this.activeBodyId === poi.parentBody.data.id &&
        !this.terrainRootTilesReady &&
        poi.grounded
      ) {
        rec.holder.visible = false;
        continue;
      }

      rec.holder.visible = true;
      anyReadyVisible = true;

      // Grounded placement runs in the parent body's spin frame (heightmap, manifest and cache are
      // body-fixed); the result is converted back to world space below.
      const grounded = Boolean(poi.parentBody && poi.grounded);
      const spinAngle =
        grounded && poi.parentBody ? celestialLayer.getBodySpinAngle(poi.parentBody.data.id) : 0;
      const framePos =
        grounded && poi.parentBody
          ? worldToBodyFrame(poi.worldPos, poi.parentBody.worldPos, spinAngle, this.frameScratch)
          : poi.worldPos;
      let targetPos = framePos;
      if (
        poi.parentBody &&
        grounded
      ) {
        const cache = rec.cachedPlacement;
        // Tolerance absorbs float noise from the spin round trip; the body-frame position is stable.
        const cacheValid =
          cache !== null &&
          cache.bodyId === this.activeBodyId &&
          cache.heightmap === this.activeHeightmap &&
          cache.mods === this.activeMods &&
          Math.abs(cache.poiX - framePos.x) < 0.05 &&
          Math.abs(cache.poiY - framePos.y) < 0.05 &&
          Math.abs(cache.poiZ - framePos.z) < 0.05;
        let usingManifestFrame: boolean;
        if (cacheValid) {
          targetPos = cache.targetWorldPos;
          rec.surfaceNormal.copy(cache.surfaceNormal);
          rec.holder.quaternion.copy(cache.quaternion);
          usingManifestFrame = cache.usingManifestFrame;
        } else {
          const basePlacement = computeSurfacePlacement(
            framePos,
            poi.parentBody.worldPos,
            poi.parentBody.data.radiusMeters,
          );
          const manifestQuat = rec.result?.manifest.rotationQuat;
          usingManifestFrame = Boolean(
            manifestQuat &&
            shouldUseManifestRotationQuat(manifestQuat, basePlacement.radialDir),
          );
          const manifestOrigin = rec.result?.manifest.origin;
          const originAltitude = this.usesManifestAltitude(poi.parentBody.data.id);
          // Seat it on the drawn ground, whatever altitude the universe file gives it: adding the
          // ground height to that altitude would count the relief twice.
          const groundRadius =
            originAltitude && manifestOrigin
              ? Math.hypot(manifestOrigin.x, manifestOrigin.y, manifestOrigin.z)
              : this.activeBodyId === poi.parentBody.data.id && this.activeHeightmap
                ? this.sampleGroundRadius(this.activeHeightmap, [
                    basePlacement.radialDir.x,
                    basePlacement.radialDir.y,
                    basePlacement.radialDir.z,
                  ])
                : basePlacement.distanceFromCenterMeters;
          const groundOffsetMeters = groundRadius - basePlacement.distanceFromCenterMeters;
          const placement =
            groundOffsetMeters !== 0
              ? computeSurfacePlacement(
                  framePos,
                  poi.parentBody.worldPos,
                  poi.parentBody.data.radiusMeters,
                  groundOffsetMeters,
                )
              : basePlacement;
          targetPos = placement.surfacePos;
          rec.surfaceNormal.set(
            placement.radialDir.x,
            placement.radialDir.y,
            placement.radialDir.z,
          );
          if (usingManifestFrame && manifestQuat) {
            rec.holder.quaternion.set(
              manifestQuat[0],
              manifestQuat[1],
              manifestQuat[2],
              manifestQuat[3],
            );
          } else {
            rec.holder.quaternion.setFromUnitVectors(Y_UP, rec.surfaceNormal);
          }
          rec.cachedPlacement = {
            bodyId: this.activeBodyId,
            heightmap: this.activeHeightmap,
            mods: this.activeMods,
            poiX: framePos.x,
            poiY: framePos.y,
            poiZ: framePos.z,
            targetWorldPos: targetPos,
            surfaceNormal: rec.surfaceNormal.clone(),
            quaternion: rec.holder.quaternion.clone(),
            usingManifestFrame,
          };
        }

        // Only a single-module POI is seated by its own bottom. Streamed batches hold every
        // instance of one model, so shifting them one by one would pull roofs down to the ground.
        const preserveRigidFrame = (rec.result?.manifest.modules?.length ?? 0) > 1;
        if (
          !preserveRigidFrame &&
          !(rec.result?.manifest.origin && this.usesManifestAltitude(poi.parentBody.data.id)) &&
          this.activeBodyId === poi.parentBody.data.id &&
          this.activeHeightmap &&
          rec.groundedBodyId !== this.activeBodyId &&
          rec.result
        ) {
          this.groundPoiModulesToTerrain(
            rec,
            targetPos,
            poi.parentBody.worldPos,
          );
          rec.groundedBodyId = this.activeBodyId;
        }
      } else {
        rec.holder.quaternion.identity();
      }
      if (grounded && poi.parentBody) {
        // Body frame -> world: spin the holder and its target about the body centre.
        if (spinAngle !== 0) {
          rec.holder.quaternion.premultiply(this.spinQuatScratch.setFromAxisAngle(this.spinAxis, spinAngle));
        }
        if (!rec.targetWorldPos || rec.targetWorldPos === poi.worldPos) {
          rec.targetWorldPos = { x: 0, y: 0, z: 0 };
        }
        bodyFrameToWorld(targetPos, poi.parentBody.worldPos, spinAngle, rec.targetWorldPos);
        targetPos = rec.targetWorldPos;
      } else {
        rec.targetWorldPos = targetPos;
      }

      rec.holder.position.set(
        (targetPos.x - cameraOrigin.x) * worldScale,
        (targetPos.y - cameraOrigin.y) * worldScale,
        (targetPos.z - cameraOrigin.z) * worldScale,
      );
      rec.holder.scale.setScalar(worldScale);
      if (rec.detail && rec.result) {
        // The star map camera sits at the origin; the swapper wants it in the POI's metres.
        rec.holder.updateMatrixWorld(true);
        rec.detail.update(
          rec.result.group.worldToLocal(this.detailCamScratch.set(0, 0, 0)),
          nowMs,
          // Near models share one budget: what the other POIs already show is taken off
          NEAR_MAX_TRIANGLES - nearTriangles + rec.detail.triangles(),
        );
      }

      const sx = this.starWorldPos.x - targetPos.x;
      const sy = this.starWorldPos.y - targetPos.y;
      const sz = this.starWorldPos.z - targetPos.z;
      const sLen = Math.hypot(sx, sy, sz) || 1;
      this.poiSunLight.position.set(sx / sLen, sy / sLen, sz / sLen);
    }

    // Remove POIs from previous systems
    // Deleting the current entry while iterating a Map is safe
    for (const poiId of this.managedPois.keys()) {
      if (!seenIds.has(poiId)) {
        this.disposeManagedPoi(poiId);
      }
    }

    this.evictUnusedPoiModules();
    this.poiSunLight.visible = anyReadyVisible;
  }

  /**
   * The manifest origin is the game's own altitude for a structure. It is used unless the body's
   * terrain has no real eco tiles (synthetic flattening), where the sampled ground wins. Modules
   * then keep their rigid layout: re-seating by bounding box would lift anything with shafts below.
   */
  private usesManifestAltitude(bodyId: string): boolean {
    return this.activeBodyId !== bodyId || !this.terrainDataReady || this.activeHasEcoTiles;
  }

  /**
   * Distance from the body centre to the drawn ground. Uses the terrain pack's radius, like the
   * tiles do: the universe file's radius differs by up to 800 m on some moons.
   */
  private sampleGroundRadius(heightmap: TerrainHeightmapInput, dir: Vec3Tuple): number {
    const height = sampleModifiedTerrainHeightAtDir(
      heightmap,
      dir,
      this.activeBodyRadiusMeters,
      this.activeHemi,
      this.activeMods,
      this.activeSplat,
      this.activeRandomOffset,
      this.activeEcoTiles,
      this.activeEcoParams,
    );
    const frozen = this.activeBodyId === FROZEN_OCEAN_BODY_ID;
    return this.activeBodyRadiusMeters + (frozen ? Math.max(0, height) : height);
  }

  private groundPoiModulesToTerrain(
    rec: ManagedPoiRecord,
    poiSurfacePos: Float64Vec3,
    bodyWorldPos: Float64Vec3,
  ): void {
    if (!rec.holder || !rec.result || !this.activeHeightmap) return;
    const rootGroup = rec.result.group;
    const q = rec.holder.quaternion;
    const relOriginX = poiSurfacePos.x - bodyWorldPos.x;
    const relOriginY = poiSurfacePos.y - bodyWorldPos.y;
    const relOriginZ = poiSurfacePos.z - bodyWorldPos.z;
    const tmpBox = new THREE.Box3();
    const tmpWorld = new THREE.Vector3();

    for (const child of rootGroup.children) {
      if (child.userData.__orbTerrainMesh) continue;

      let basePos = child.userData.__orbBasePos as THREE.Vector3 | undefined;
      if (!basePos) {
        basePos = child.position.clone();
        child.userData.__orbBasePos = basePos;
      }
      child.position.copy(basePos);
      child.updateMatrixWorld(true);

      let pivotAboveBottom = child.userData.__orbPivotAboveBottom as number | undefined;
      if (pivotAboveBottom === undefined) {
        const savedParent = child.parent;
        if (savedParent) {
          // Compute local-space bottom relative to rootGroup (identity transform)
          const savedQuat = rec.holder.quaternion.clone();
          const savedPos = rec.holder.position.clone();
          const savedScale = rec.holder.scale.clone();
          rec.holder.quaternion.identity();
          rec.holder.position.set(0, 0, 0);
          rec.holder.scale.setScalar(1);
          child.updateMatrixWorld(true);
          tmpBox.setFromObject(child);
          rec.holder.quaternion.copy(savedQuat);
          rec.holder.position.copy(savedPos);
          rec.holder.scale.copy(savedScale);
          pivotAboveBottom = tmpBox.isEmpty() ? 0 : child.position.y - tmpBox.min.y;
        } else {
          pivotAboveBottom = 0;
        }
        child.userData.__orbPivotAboveBottom = pivotAboveBottom;
      }

      tmpWorld.copy(basePos).applyQuaternion(q);
      const px = relOriginX + tmpWorld.x;
      const py = relOriginY + tmpWorld.y;
      const pz = relOriginZ + tmpWorld.z;
      const dist = Math.hypot(px, py, pz) || 1;
      const groundRadius = this.sampleGroundRadius(this.activeHeightmap, [px / dist, py / dist, pz / dist]);
      const shift = computeModuleGroundShiftMeters(dist, groundRadius, 0, pivotAboveBottom);
      child.position.y = basePos.y + shift;
      child.updateMatrixWorld(true);
    }
  }

  private rankDownloads(
    rec: ManagedPoiRecord,
    worldPos: Float64Vec3,
    cameraOrigin: Float64Vec3,
    viewDir?: Float64Vec3,
  ): void {
    this.orderScratch.x = worldPos.x - cameraOrigin.x;
    this.orderScratch.y = worldPos.y - cameraOrigin.y;
    this.orderScratch.z = worldPos.z - cameraOrigin.z;
    rec.downloadOrder = poiDownloadOrder(this.orderScratch, viewDir);
  }

  /**
   * Applies the caps shared by all POIs: aborts downloads that went out of drawing range, drops
   * what does not fit, and returns the ids that may be loaded.
   */
  private planPois(
    cameraOrigin: Float64Vec3,
    celestialLayer: CelestialLayer,
    selectedKind: 'body' | 'poi' | 'pilot' | null,
    selectedId: string | null,
    nowMs: number,
    viewDir?: Float64Vec3,
  ): Set<string> {
    const candidates = this.residency;
    candidates.length = 0;
    for (const poi of celestialLayer.getAllPois()) {
      const id = poi.data.id;
      const distanceMeters = Math.hypot(
        poi.worldPos.x - cameraOrigin.x,
        poi.worldPos.y - cameraOrigin.y,
        poi.worldPos.z - cameraOrigin.z,
      );
      const rec = this.managedPois.get(id);
      const wanted = distanceMeters <= MAX_DETAILED_POI_RENDER_RADIUS_METERS;
      if (!wanted && !rec) continue;
      if (!this.getCachedCatalogPoiMatch(poi.data)) continue;
      if (rec) {
        if (!wanted && (!rec.complete || distanceMeters > POI_EVICT_RADIUS_METERS)) {
          this.disposeManagedPoi(id);
          continue;
        }
        if (wanted) rec.lastWantedMs = nowMs;
        this.rankDownloads(rec, poi.worldPos, cameraOrigin, viewDir);
      }
      candidates.push({
        id,
        wanted,
        selected: selectedKind === 'poi' && selectedId === id,
        loaded: rec !== undefined,
        distanceMeters,
        lastWantedMs: rec?.lastWantedMs ?? nowMs,
        triangles: Math.max(rec?.triangles ?? 0, this.knownTriangles.get(id) ?? 0),
      });
    }
    const allowed = planPoiResidency(candidates, STARMAP_MAX_TRIANGLES, STARMAP_MAX_POIS);
    for (const c of candidates) {
      if (c.loaded && !allowed.has(c.id)) this.disposeManagedPoi(c.id);
    }
    return allowed;
  }

  private buildPoiLoadOptions(preset: QualityPreset, distMeters: number) {
    return {
      poiLodBias: preset.poiLodBias,
      cameraDistanceMeters: distMeters,
      disallowFullLod: preset.id === 'low',
    };
  }

  private startLoadingPoi(
    poiId: string,
    entry: CatalogPoiEntry,
    preset: QualityPreset,
    distMeters: number,
  ): ManagedPoiRecord {
    const abortController = new AbortController();
    const transitAbort = new AbortController();
    const rec: ManagedPoiRecord = {
      poiId,
      catalogEntry: entry,
      presetId: preset.id,
      state: 'loading',
      abortController,
      complete: false,
      triangles: 0,
      downloadOrder: 0,
      lastWantedMs: 0,
      result: null,
      holder: null,
      detail: null,
      transitGroup: null,
      transitAbort,
      surfaceNormal: new THREE.Vector3(0, 1, 0),
      targetWorldPos: null,
      groundedBodyId: null,
      reloadingPresetId: null,
      cachedPlacement: null,
    };
    this.managedPois.set(poiId, rec);

    const transitUrl = resolvePoiTransitUrl(this.assetBaseUrl, entry.path);
    sharedAssetRequestManager
      .fetchJson<unknown>(transitUrl, {
        priority: 'low',
        signal: transitAbort.signal,
        order: () => rec.downloadOrder,
      })
      .then((raw) => {
        if (transitAbort.signal.aborted || this.managedPois.get(poiId) !== rec) return;
        if (!isValidPoiTransitData(raw)) return;
        const transitGroup = buildPoiTransitGroup(raw);
        rec.transitGroup = transitGroup;
        if (rec.holder) {
          rec.holder.add(transitGroup);
        }
      })
      .catch(() => {
        // Optional transit overlay; ignore missing (404) or aborted requests.
      });

    this.poiLoader
      .loadFromHttp(
        entry.id,
        this.assetBaseUrl,
        entry.path,
        abortController.signal,
        this.buildPoiLoadOptions(preset, distMeters),
        {
          budget: STARMAP_POI_BUDGET,
          order: () => rec.downloadOrder,
          sink: {
            // The POI shows as soon as its manifest is known; modules are appended as they stream in
            onManifest: (partial) => {
              if (
                abortController.signal.aborted ||
                this.managedPois.get(poiId) !== rec
              ) {
                return;
              }
              const holder = new THREE.Group();
              holder.name = `grounded-poi:${poiId}`;
              holder.add(partial.group);
              if (rec.transitGroup) {
                holder.add(rec.transitGroup);
              }
              this.poisGroup.add(holder);
              rec.result = partial;
              rec.holder = holder;
              rec.detail = this.createDetail(partial);
              rec.state = 'ready';
              // Its footprint is known now, so the ground under it can be levelled
              this.needsModRefresh = true;
            },
            onBatch: (batch) => {
              if (
                abortController.signal.aborted ||
                this.managedPois.get(poiId) !== rec ||
                !rec.result
              ) {
                disposeObjectSubtree(batch);
                return;
              }
              rec.triangles += countDrawnTriangles(batch);
              this.knownTriangles.set(poiId, Math.max(rec.triangles, this.knownTriangles.get(poiId) ?? 0));
              rec.detail?.register(batch);
              rec.result.group.add(batch);
              // New modules need grounding against the terrain too
              rec.groundedBodyId = null;
            },
          },
        },
      )
      .then(
        () => this.finishPoiStream(rec, abortController),
        () => {
          if (!rec.holder) rec.state = 'error';
          this.finishPoiStream(rec, abortController);
        },
      );

    return rec;
  }

  private finishPoiStream(rec: ManagedPoiRecord, abortController: AbortController): void {
    // Dropped, or being reloaded for another preset
    if (this.managedPois.get(rec.poiId) !== rec || rec.abortController !== abortController) return;
    rec.complete = true;
    // The measured footprint of an outpost only settles once all of it has arrived
    this.needsModRefresh = true;
  }

  /** Null without near models, so the frame loop skips the matrix walk for that POI. */
  private createDetail(poi: LoadedPoiResult) {
    const modules = poi.manifest.modules ?? [];
    if (!modules.some((m) => m.nearPath)) return null;
    return streamedPoiDetail(this.poiLoader, modules, this.assetBaseUrl);
  }

  private reloadPoiForPreset(
    rec: ManagedPoiRecord,
    preset: QualityPreset,
    distMeters: number,
  ): void {
    rec.abortController.abort();
    const abortController = new AbortController();
    rec.abortController = abortController;
    rec.reloadingPresetId = preset.id;
    rec.complete = false;

    this.poiLoader
      .loadFromHttp(
        rec.catalogEntry.id,
        this.assetBaseUrl,
        rec.catalogEntry.path,
        abortController.signal,
        this.buildPoiLoadOptions(preset, distMeters),
        { budget: STARMAP_POI_BUDGET, order: () => rec.downloadOrder },
      )
      .then((loaded) => {
        if (
          abortController.signal.aborted ||
          this.managedPois.get(rec.poiId) !== rec ||
          rec.abortController !== abortController
        ) {
          disposeObjectSubtree(loaded.group);
          return;
        }
        rec.detail?.reset();
        rec.detail = this.createDetail(loaded);
        rec.triangles = countDrawnTriangles(loaded.group);
        this.knownTriangles.set(rec.poiId, rec.triangles);
        for (const batch of [...loaded.group.children] as THREE.Group[]) {
          // Boxes must be in the POI's metres, so register before it goes under the scaled holder.
          rec.detail?.register(batch);
        }
        const oldHolder = rec.holder;
        const holder = new THREE.Group();
        holder.name = `grounded-poi:${rec.poiId}`;
        holder.add(loaded.group);
        if (rec.transitGroup) {
          holder.add(rec.transitGroup);
        }
        if (oldHolder) {
          holder.position.copy(oldHolder.position);
          holder.quaternion.copy(oldHolder.quaternion);
          holder.scale.copy(oldHolder.scale);
          holder.visible = oldHolder.visible;
          this.poisGroup.remove(oldHolder);
          disposeObjectSubtree(oldHolder);
        }
        this.poisGroup.add(holder);
        rec.result = loaded;
        rec.holder = holder;
        rec.presetId = preset.id;
        rec.reloadingPresetId = null;
        rec.groundedBodyId = null;
        rec.cachedPlacement = null;
        rec.state = 'ready';
        this.finishPoiStream(rec, abortController);
        this.modulesNeedEviction = true;
      })
      .catch(() => {
        if (
          this.managedPois.get(rec.poiId) === rec &&
          rec.abortController === abortController
        ) {
          // Keep the old model and do not retry every frame
          rec.presetId = preset.id;
          rec.reloadingPresetId = null;
          rec.complete = true;
        }
      });
  }

  /** Frees models no POI uses. Waits while a manifest is on its way: it may need some of them. */
  private evictUnusedPoiModules(): void {
    if (!this.modulesNeedEviction) return;
    const keepUrls = new Set<string>();
    for (const rec of this.managedPois.values()) {
      if (rec.state === 'loading' || rec.reloadingPresetId !== null) {
        return;
      }
      if (rec.result?.moduleUrls) {
        for (const url of rec.result.moduleUrls) {
          keepUrls.add(url);
        }
      }
      for (const url of rec.detail?.urls() ?? []) keepUrls.add(url);
    }
    this.modulesNeedEviction = false;
    this.poiLoader.evictUnusedModules(keepUrls);
  }

  private disposeManagedPoi(poiId: string): void {
    const rec = this.managedPois.get(poiId);
    if (!rec) return;
    rec.abortController.abort();
    rec.detail?.reset();
    rec.detail = null;
    rec.transitAbort?.abort();
    rec.transitAbort = null;
    if (rec.holder) {
      this.poisGroup.remove(rec.holder);
      disposeObjectSubtree(rec.holder);
      rec.holder = null;
      rec.transitGroup = null;
    } else if (rec.transitGroup) {
      disposeObjectSubtree(rec.transitGroup);
      rec.transitGroup = null;
    }
    this.managedPois.delete(poiId);
    this.modulesNeedEviction = true;
  }

  private clearPois(): void {
    for (const poiId of Array.from(this.managedPois.keys())) {
      this.disposeManagedPoi(poiId);
    }
    this.poiLoader.clearCache();
    this.poiSunLight.visible = false;
  }

  public dispose(): void {
    this.resetTerrainIndex();
    this.clearActiveTerrain();
    this.disposeTerrainWorker();
    this.clearPois();
    this.poiLoader.clearCache();
  }
}

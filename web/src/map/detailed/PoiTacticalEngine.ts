import * as THREE from 'three';
import { TrackballControls } from 'three/examples/jsm/controls/TrackballControls.js';
import { useFleetStore } from '../../store/fleetStore';
import { useViewStore } from '../../store/viewStore';
import type { PoiManifest, PoiModuleInstance } from '../../types/assets';
import { detectFloorPresets } from './detectFloorPresets';
import { OrbitKeyboard } from '../shared/orbitKeyboard';
import { freeMoveDirection, freeMoveSpeed } from '../shared/freeOrbit';
import {
  HeightSliceController,
  type HeightSliceState,
} from './HeightSliceController';
import {
  DETAILED_POI_BUDGET,
  PoiAssetLoader,
  type LoadedPoiResult,
  type PoiLoadOptions,
} from './PoiAssetLoader';

/** Milliseconds per frame spent adding streamed POI batches to the scene. */
const BATCH_FRAME_BUDGET_MS = 4;
import { PoiDetailSwapper } from './PoiDetailSwapper';
import { SquadOverlayLayer } from './SquadOverlayLayer';
import { GroundPatchLayer } from './GroundPatchLayer';
import {
  TacticalOverlayLayer,
  type OverlayKind,
  type OverlaySummary,
} from './TacticalOverlayLayer';
import {
  EMPTY_OVERLAY_DATA,
  parseOverlayData,
  type TacticalOverlayData,
} from './tacticalOverlayModel';
import { buildSyntheticTacticalBunker } from './syntheticPoi';

/** How often kill-zone occupancy is re-evaluated, in seconds. */
const OVERLAY_CHECK_INTERVAL_S = 0.2;
import {
  applyTacticalMaterials,
  createTacticalMaterials,
  type DeferredEdgeJob,
  disposeTacticalRoot,
  runDeferredEdgeJob,
  type TacticalLook,
  type TacticalMaterialBundle,
} from './TacticalMaterials';

export type CameraPresetMode = '3d' | 'top' | 'follow';

export interface RendererSettings {
  fogEnabled: boolean;
  fogDensity: number;
  exposure: number;
  gridVisible: boolean;
  groundVisible: boolean;
}

export const DEFAULT_RENDERER_SETTINGS: RendererSettings = {
  fogEnabled: false,
  fogDensity: 0.002,
  exposure: 1.05,
  gridVisible: true,
  groundVisible: true,
};

export interface PoiEngineCallbacks {
  onPoiLoaded?: (info: {
    manifest: PoiManifest;
    source: 'http' | 'local' | 'synthetic';
    sliceState: HeightSliceState;
  }) => void;
  onSliceChange?: (sliceState: HeightSliceState) => void;
  onCameraModeChange?: (mode: CameraPresetMode) => void;
  onSelectPilot?: (pilotId: string) => void;
  onLoadingChange?: (loading: boolean) => void;
  /** Streaming progress: modules delivered so far out of the admitted total. `null` when idle. */
  onLoadProgress?: (progress: { loaded: number; total: number } | null) => void;
  onError?: (message: string | null) => void;
  /** Lift/zone counts, toggle state and pilots currently inside kill zones. */
  onOverlayState?: (summary: OverlaySummary) => void;
}

export class PoiTacticalEngine {
  private readonly container: HTMLElement;
  private readonly callbacks: PoiEngineCallbacks;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly tacticalAmbient = new THREE.AmbientLight('#b8d4f0', 0.72);
  private tintLights: () => void = () => {};
  private readonly tacticalHemi = new THREE.HemisphereLight('#7dd3fc', '#0f172a', 0.6);
  private unsubNightVision: (() => void) | null = null;
  private readonly onNightKey = (e: KeyboardEvent): void => {
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'n' || e.key === 'N') useViewStore.getState().toggleNightVision();
  };
  private readonly camera: THREE.PerspectiveCamera;
  private readonly controls: TrackballControls;
  private readonly orbitKeys = new OrbitKeyboard();
  private readonly tmpMoveDir = new THREE.Vector3();
  private readonly heightSlice: HeightSliceController;
  private readonly materials: TacticalMaterialBundle;
  private readonly assetLoader: PoiAssetLoader;
  private readonly squadLayer: SquadOverlayLayer;
  private readonly overlayLayer: TacticalOverlayLayer;
  private readonly groundGrid: THREE.GridHelper;
  private readonly ground: GroundPatchLayer;
  /** Base URL of the asset host; overlays live under `<base>/overlays/<systemId>.json`. */
  private overlayBaseUrl = '/map-assets';
  private readonly overlayCache = new Map<string, Promise<TacticalOverlayData>>();
  private overlayToken = 0;
  private overlayCheckAccum = 0;

  private activePoiGroup: THREE.Group | null = null;
  private activeRadius = 52;
  private currentLook: TacticalLook = 'textured';
  private xrayEnabled = false;
  private cameraMode: CameraPresetMode = '3d';
  private rendererSettings: RendererSettings = { ...DEFAULT_RENDERER_SETTINGS };

  // Camera smooth transition state (cancelled on user drag)
  private transitionPos: THREE.Vector3 | null = null;
  private transitionTarget: THREE.Vector3 | null = null;
  private readonly followOffset = new THREE.Vector3(14, 16, 14);
  private readonly tmpPrevTarget = new THREE.Vector3();
  private readonly tmpFollowDelta = new THREE.Vector3();
  private readonly tmpRollAxis = new THREE.Vector3();

  private rafId: number | null = null;
  private lastFrameMs = 0;
  private disposed = false;
  private loadGeneration = 0;
  private loadAbort: AbortController | null = null;
  /** Batches that finished loading and still need materials + scene insertion (per-frame budget). */
  private pendingBatches: THREE.Group[] = [];
  /** Edge overlays postponed from streamed batches (built under the same frame budget). */
  private pendingEdgeJobs: DeferredEdgeJob[] = [];
  /** Set when a streamed POI finished downloading; floor detection runs once batches drain. */
  private streamedResult: LoadedPoiResult | null = null;

  constructor(
    container: HTMLElement,
    labelContainer: HTMLElement | null,
    callbacks: PoiEngineCallbacks = {},
  ) {
    this.container = container;
    this.callbacks = callbacks;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#050a12');
    this.scene.fog = this.rendererSettings.fogEnabled
      ? new THREE.FogExp2('#050a12', this.rendererSettings.fogDensity)
      : null;

    const width = Math.max(1, container.clientWidth);
    const height = Math.max(1, container.clientHeight);
    this.camera = new THREE.PerspectiveCamera(46, width / height, 0.25, 2500);
    this.camera.position.set(54, 46, 54);

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(width, height);
    this.renderer.localClippingEnabled = true;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    container.appendChild(this.renderer.domElement);

    // Tactical lighting rig
    const ambient = this.tacticalAmbient;
    const hemi = this.tacticalHemi;
    const keyLight = new THREE.DirectionalLight('#e2f1ff', 1.15);
    keyLight.position.set(55, 85, 45);
    const rimLight = new THREE.DirectionalLight('#38bdf8', 0.45);
    rimLight.position.set(-60, 35, -50);
    this.scene.add(ambient, hemi, keyLight, rimLight);
    // Holo and clay keep the blue rig; textured surfaces are lit neutrally so they read as themselves.
    this.tintLights = () => {
      const plain = this.currentLook === 'textured';
      ambient.color.set(plain ? '#e4e7ec' : '#b8d4f0');
      hemi.color.set(plain ? '#f4f6fa' : '#7dd3fc');
      hemi.groundColor.set(plain ? '#55585e' : '#0f172a');
      keyLight.color.set(plain ? '#fff6ea' : '#e2f1ff');
      keyLight.intensity = plain ? 2.2 : 1.15;
      rimLight.color.set(plain ? '#c4cedb' : '#38bdf8');
    };
    this.tintLights();

    // Subtle meter-scale tactical floor grid at y = 0
    this.groundGrid = new THREE.GridHelper(160, 32, '#1e4a6b', '#0d2236');
    this.groundGrid.position.y = -0.02;
    const gridMats = Array.isArray(this.groundGrid.material)
      ? this.groundGrid.material
      : [this.groundGrid.material];
    for (const mat of gridMats) {
      mat.transparent = true;
      mat.opacity = 0.42;
      mat.depthWrite = false;
    }
    this.scene.add(this.groundGrid);

    this.heightSlice = new HeightSliceController();
    this.scene.add(this.heightSlice.ringGroup);

    this.ground = new GroundPatchLayer(this.heightSlice.slicePlane, () => this.syncGrid());
    this.scene.add(this.ground.rootGroup);

    this.materials = createTacticalMaterials(this.heightSlice.slicePlane);
    this.assetLoader = new PoiAssetLoader();

    this.squadLayer = new SquadOverlayLayer(labelContainer, (pilotId) => {
      useFleetStore.getState().selectPilot(pilotId);
      this.callbacks.onSelectPilot?.(pilotId);
    });
    this.scene.add(this.squadLayer.rootGroup);

    this.overlayLayer = new TacticalOverlayLayer(this.heightSlice.slicePlane);
    this.scene.add(this.overlayLayer.rootGroup);

    // Trackball orbit: no polar clamp, so the view can go over the top and
    // beneath the ground. Inertia is off so mode presets can reset camera.up
    // without residual spin fighting the transition.
    this.controls = new TrackballControls(this.camera, this.renderer.domElement);
    this.controls.staticMoving = true;
    this.controls.minDistance = 4;
    this.controls.maxDistance = 420;
    this.controls.target.set(0, 0, 0);
    this.orbitKeys.attach(window);
    window.addEventListener('keydown', this.onNightKey);
    const applyNight = (on: boolean) => {
      this.tacticalAmbient.intensity = on ? 1.35 : 0.72;
      this.tacticalHemi.intensity = on ? 1.0 : 0.6;
    };
    applyNight(useViewStore.getState().nightVision);
    this.unsubNightVision = useViewStore.subscribe((st, prev) => {
      if (st.nightVision !== prev.nightVision) applyNight(st.nightVision);
    });
    // Trackball's built-in A/S/D rotate keys would fight free movement
    this.controls.keys = ['', '', ''];

    // Cancel automatic camera transition when the user manually orbits/pans
    this.controls.addEventListener('start', () => {
      this.transitionPos = null;
      this.transitionTarget = null;
    });

    this.lastFrameMs = performance.now();
    this.animate(this.lastFrameMs);
  }

  loadSyntheticBunker(): void {
    this.cancelLoad();
    this.callbacks.onError?.(null);
    this.callbacks.onLoadingChange?.(false);
    const result = buildSyntheticTacticalBunker();
    this.mountLoadedPoi(result);
  }

  /** LOD inputs for POI asset loads: camera distance to the POI origin (world origin). */
  private buildLoadOptions(): PoiLoadOptions {
    const origin = new THREE.Vector3();
    if (this.activePoiGroup) this.activePoiGroup.getWorldPosition(origin);
    return { cameraDistanceMeters: this.camera.position.distanceTo(origin) };
  }

  /**
   * Streams a self-hosted POI. The manifest is shown immediately, then modules
   * arrive as batches that are added to the scene under a per-frame time budget,
   * nearest/largest first. Switching POI or unmounting aborts the download and
   * frees the previous POI's GPU resources.
   */
  async loadPoiFromHttp(
    poiId: string,
    assetBaseUrl: string,
    manifestPath?: string,
  ): Promise<void> {
    this.overlayBaseUrl = assetBaseUrl;
    const gen = this.beginLoad();
    const signal = this.loadAbort?.signal;

    try {
      const result = await this.assetLoader.loadFromHttp(
        poiId,
        assetBaseUrl,
        manifestPath,
        signal,
        this.buildLoadOptions(),
        {
          budget: DETAILED_POI_BUDGET,
          sink: {
            onManifest: (partial) => {
              if (this.isStale(gen)) return;
              this.beginStreamedPoi(partial);
            },
            onBatch: (batch) => {
              if (this.isStale(gen)) {
                disposeTacticalRoot(batch);
                return;
              }
              this.pendingBatches.push(batch);
            },
            onProgress: (progress) => {
              if (this.isStale(gen)) return;
              this.callbacks.onLoadProgress?.(progress);
            },
          },
        },
      );
      if (this.isStale(gen)) return;
      this.streamedResult = result;
    } catch (err) {
      if (this.isStale(gen)) return;
      const msg =
        err instanceof Error ? err.message : 'Failed to load POI assets.';
      if (err instanceof Error && err.name === 'AbortError') return;
      this.callbacks.onError?.(msg);
    } finally {
      if (!this.isStale(gen)) {
        this.callbacks.onLoadProgress?.(null);
        this.callbacks.onLoadingChange?.(false);
      }
    }
  }

  /** Aborts any in-flight POI load and drops queued batches. */
  private cancelLoad(): void {
    this.loadGeneration += 1;
    this.loadAbort?.abort();
    this.loadAbort = null;
    for (const batch of this.pendingBatches.splice(0)) disposeTacticalRoot(batch);
    this.pendingEdgeJobs.length = 0;
    this.streamedResult = null;
  }

  /** Starts a new load: cancels the previous one and frees its scene resources. */
  private beginLoad(): number {
    this.cancelLoad();
    this.loadAbort = new AbortController();
    this.clearActivePoi();
    this.callbacks.onError?.(null);
    this.callbacks.onLoadingChange?.(true);
    this.callbacks.onLoadProgress?.({ loaded: 0, total: 0 });
    return this.loadGeneration;
  }

  private isStale(gen: number): boolean {
    return this.disposed || gen !== this.loadGeneration;
  }

  private clearActivePoi(): void {
    this.detail.reset();
    this.nearModules.clear();
    if (this.activePoiGroup) {
      this.scene.remove(this.activePoiGroup);
      disposeTacticalRoot(this.activePoiGroup);
      this.activePoiGroup = null;
    }
    this.streamedResult = null;
    this.ground.clear();
    this.syncGrid();
    this.overlayToken += 1;
    this.overlayLayer.setPoi(null, null);
  }

  /** Loads the system's lift/zone file (cached) and shows the entries of one POI. */
  private attachOverlays(systemId: string, poiId: string): void {
    const token = ++this.overlayToken;
    this.overlayLayer.setPoi(poiId, null);
    this.emitOverlayState();
    void this.loadSystemOverlays(systemId).then((data) => {
      if (this.disposed || token !== this.overlayToken) return;
      this.overlayLayer.setPoi(poiId, data);
      this.emitOverlayState();
    });
  }

  private loadSystemOverlays(systemId: string): Promise<TacticalOverlayData> {
    const cached = this.overlayCache.get(systemId);
    if (cached) return cached;
    const url = `${this.overlayBaseUrl}/overlays/${encodeURIComponent(systemId)}.json`;
    const pending = fetch(url)
      .then((res) => (res.ok ? (res.json() as Promise<unknown>) : null))
      .then((json) => parseOverlayData(json))
      .catch(() => EMPTY_OVERLAY_DATA)
      .then((data) => {
        // Empty results are not cached so a later fetch can pick up newly filled data
        if (data.lifts.length === 0 && data.zones.length === 0) {
          this.overlayCache.delete(systemId);
        }
        return data;
      });
    this.overlayCache.set(systemId, pending);
    return pending;
  }

  private emitOverlayState(): void {
    this.callbacks.onOverlayState?.(this.overlayLayer.getSummary());
  }

  setOverlayVisible(kind: OverlayKind, visible: boolean): void {
    this.overlayLayer.setVisible(kind, visible);
    this.emitOverlayState();
  }

  /** Throttled kill-zone check: which squad members stand inside a kill zone. */
  private evaluateOverlayWarnings(): void {
    const samples: { id: string; position: { x: number; y: number; z: number } }[] = [];
    for (const pilotId of Object.keys(useFleetStore.getState().pilots)) {
      const pos = this.squadLayer.getPilotWorldPosition(pilotId);
      if (pos) samples.push({ id: pilotId, position: { x: pos.x, y: pos.y, z: pos.z } });
    }
    if (this.overlayLayer.evaluatePoints(samples)) this.emitOverlayState();
  }

  /** Shows a streamed POI as soon as its manifest is known; geometry follows in batches. */
  private beginStreamedPoi(partial: LoadedPoiResult): void {
    this.activePoiGroup = partial.group;
    this.activeRadius = Math.max(16, partial.bounds.radius);
    this.scene.add(partial.group);
    this.attachOverlays(partial.manifest.systemId, partial.manifest.id);
    this.ground.setPoi(partial.manifest, this.overlayBaseUrl);
    const base = this.overlayBaseUrl.replace(/\/+$/, '');
    for (const mod of partial.manifest.modules ?? []) {
      if (mod.nearPath) this.nearModules.set(mod.id, { mod, url: `${base}/${mod.nearPath}` });
    }
    this.detail.reset(new Map([...this.nearModules].map(([id, m]) => [id, m.url])));
    // Release cached templates of the previous POI that this one does not use
    this.assetLoader.evictUnusedModules(new Set(partial.moduleUrls ?? []));

    this.heightSlice.configureBounds(
      partial.bounds.minY,
      partial.bounds.maxY,
      this.activeRadius,
    );
    this.squadLayer.setPoiOrigin(partial.manifest.origin ?? { x: 0, y: 0, z: 0 });
    this.controls.maxDistance = Math.max(220, this.activeRadius * 5.5);
    this.setCameraMode(this.cameraMode === 'follow' ? '3d' : this.cameraMode);

    this.callbacks.onPoiLoaded?.({
      manifest: partial.manifest,
      source: partial.source,
      sliceState: this.heightSlice.getState(),
    });
  }

  private readonly nearModules = new Map<string, { mod: PoiModuleInstance; url: string }>();
  private readonly detail = new PoiDetailSwapper({
    load: async (id, url) => {
      const group = await this.assetLoader.loadModule(url, this.nearModules.get(id)!.mod);
      group.userData.__orbModuleUrl = url;
      // Parts without a texture keep their own colour instead of the clay fallback.
      group.traverse((obj) => {
        obj.userData.__orbKeepMaterial = true;
      });
      return group;
    },
    add: (group) => {
      applyTacticalMaterials(group, this.materials, this.currentLook, this.xrayEnabled, this.pendingEdgeJobs);
      this.activePoiGroup?.add(group);
      void this.renderer.compileAsync(group, this.camera, this.scene);
    },
    remove: (group) => {
      group.removeFromParent();
      disposeTacticalRoot(group);
      const url = group.userData.__orbModuleUrl as string;
      const stillUsed = this.activePoiGroup?.children.some((c) => c.userData.__orbModuleUrl === url);
      if (!stillUsed) this.assetLoader.releaseModule(url);
    },
  });

  /** Adds queued batches to the scene, stopping at the per-frame time budget. */
  private processPendingBatches(budgetMs: number): void {
    if (this.pendingBatches.length === 0 || !this.activePoiGroup) return;
    const start = performance.now();
    while (this.pendingBatches.length > 0) {
      const batch = this.pendingBatches.shift() as THREE.Group;
      applyTacticalMaterials(
        batch,
        this.materials,
        this.currentLook,
        this.xrayEnabled,
        this.pendingEdgeJobs,
      );
      this.activePoiGroup.add(batch);
      this.detail.register(batch);
      // Compile shaders asynchronously (KHR_parallel_shader_compile where available)
      void this.renderer.compileAsync(batch, this.camera, this.scene);
      if (performance.now() - start >= budgetMs) break;
    }
  }

  /** Builds deferred edge overlays (EdgesGeometry) within the frame budget. */
  private processPendingEdges(budgetMs: number): void {
    if (this.pendingEdgeJobs.length === 0) return;
    const start = performance.now();
    while (this.pendingEdgeJobs.length > 0) {
      const job = this.pendingEdgeJobs.shift() as DeferredEdgeJob;
      runDeferredEdgeJob(job);
      if (performance.now() - start >= budgetMs) break;
    }
  }

  /** Once a streamed POI has fully arrived, detect floors on the complete geometry. */
  private finalizeStreamedPoi(): void {
    const result = this.streamedResult;
    if (!result || this.pendingBatches.length > 0 || !this.activePoiGroup) return;
    this.streamedResult = null;
    const floorPresets =
      result.floorPresets ?? detectFloorPresets(this.activePoiGroup, result.bounds);
    this.heightSlice.configureBounds(
      result.bounds.minY,
      result.bounds.maxY,
      this.activeRadius,
      floorPresets,
    );
    this.callbacks.onSliceChange?.(this.heightSlice.getState());
  }

  async loadPoiFromLocal(
    poiId: string,
    fileMap: Map<string, File>,
    manifestPath?: string,
  ): Promise<void> {
    const gen = this.beginLoad();

    try {
      const result = await this.assetLoader.loadFromLocal(
        poiId,
        fileMap,
        manifestPath,
        this.buildLoadOptions(),
      );
      if (this.disposed || gen !== this.loadGeneration) {
        disposeTacticalRoot(result.group);
        return;
      }
      this.mountLoadedPoi(result);
    } catch (err) {
      if (this.disposed || gen !== this.loadGeneration) return;
      const msg =
        err instanceof Error
          ? err.message
          : 'Failed to load POI from local folder.';
      this.callbacks.onError?.(msg);
    } finally {
      if (!this.disposed && gen === this.loadGeneration) {
        this.callbacks.onLoadingChange?.(false);
      }
    }
  }

  setLook(look: TacticalLook): void {
    this.currentLook = look;
    this.tintLights();
    if (this.activePoiGroup) {
      applyTacticalMaterials(
        this.activePoiGroup,
        this.materials,
        this.currentLook,
        this.xrayEnabled,
      );
    }
  }

  setXray(enabled: boolean): void {
    this.xrayEnabled = enabled;
    if (this.activePoiGroup) {
      applyTacticalMaterials(
        this.activePoiGroup,
        this.materials,
        this.currentLook,
        this.xrayEnabled,
      );
    }
  }

  setSliceEnabled(enabled: boolean): void {
    this.heightSlice.setEnabled(enabled);
    this.callbacks.onSliceChange?.(this.heightSlice.getState());
  }

  setSliceHeight(height: number): void {
    this.heightSlice.setHeight(height);
    this.callbacks.onSliceChange?.(this.heightSlice.getState());
  }

  applyFloorPreset(presetId: string): void {
    this.heightSlice.applyPreset(presetId);
    this.callbacks.onSliceChange?.(this.heightSlice.getState());
  }

  getRendererSettings(): RendererSettings {
    return { ...this.rendererSettings };
  }

  setRendererSettings(partial: Partial<RendererSettings>): void {
    this.rendererSettings = {
      ...this.rendererSettings,
      ...partial,
    };
    this.scene.fog = this.rendererSettings.fogEnabled
      ? new THREE.FogExp2('#050a12', this.rendererSettings.fogDensity)
      : null;
    this.renderer.toneMappingExposure = this.rendererSettings.exposure;
    this.ground.setVisible(this.rendererSettings.groundVisible);
    this.syncGrid();
  }

  /** The flat reference grid would cut through real ground, so the ground replaces it. */
  private syncGrid(): void {
    this.groundGrid.visible = this.rendererSettings.gridVisible && !this.ground.ready;
  }

  /** Depth range follows the zoom: POIs span metres to tens of kilometres. */
  private updateClipRange(): void {
    const dist = this.camera.position.distanceTo(this.controls.target);
    const near = Math.min(20, Math.max(0.25, dist * 0.002));
    const far = Math.max(2500, dist * 3 + Math.max(this.activeRadius, this.ground.halfSize) * 3);
    if (near === this.camera.near && far === this.camera.far) return;
    this.camera.near = near;
    this.camera.far = far;
    this.camera.updateProjectionMatrix();
  }

  setCameraMode(mode: CameraPresetMode): void {
    this.cameraMode = mode;
    this.callbacks.onCameraModeChange?.(mode);

    if (mode === '3d' || mode === 'top') {
      // Presets restore an upright view after any free rotation
      this.camera.up.set(0, 1, 0);
    }

    if (mode === '3d') {
      const dist = Math.max(24, this.activeRadius * 1.45);
      this.transitionTarget = new THREE.Vector3(0, 0, 0);
      this.transitionPos = new THREE.Vector3(
        dist * 0.82,
        dist * 0.72,
        dist * 0.82,
      );
    } else if (mode === 'top') {
      const dist = Math.max(30, this.activeRadius * 2.1);
      this.transitionTarget = new THREE.Vector3(0, 0, 0);
      // Tiny +Z offset keeps lookAt well-defined when the eye sits on the +Y axis
      this.transitionPos = new THREE.Vector3(0, dist, 0.01);
    } else if (mode === 'follow') {
      this.transitionPos = null;
      this.transitionTarget = null;
    }
  }

  focusPilot(pilotId: string, enableFollow = true): void {
    useFleetStore.getState().selectPilot(pilotId);
    if (enableFollow) {
      this.setCameraMode('follow');
    } else {
      const pos = this.squadLayer.getPilotWorldPosition(pilotId);
      if (pos) {
        this.camera.up.set(0, 1, 0);
        this.transitionTarget = pos.clone();
        this.transitionPos = pos.clone().add(this.followOffset);
      }
    }
  }

  resize(): void {
    if (this.disposed) return;
    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height);
    this.controls.handleResize();
  }

  dispose(): void {
    this.disposed = true;
    this.unsubNightVision?.();
    this.unsubNightVision = null;
    window.removeEventListener('keydown', this.onNightKey);
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }

    this.cancelLoad();
    this.clearActivePoi();

    this.squadLayer.dispose();
    this.ground.clear();
    this.overlayLayer.dispose();
    this.overlayCache.clear();
    this.heightSlice.dispose();
    this.materials.dispose();
    this.assetLoader.clearCache();
    this.controls.dispose();
    this.orbitKeys.detach();

    this.groundGrid.geometry.dispose();
    const gridMats = Array.isArray(this.groundGrid.material)
      ? this.groundGrid.material
      : [this.groundGrid.material];
    for (const mat of gridMats) {
      mat.dispose();
    }

    this.renderer.dispose();
    if (this.renderer.domElement.parentElement === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }

  private mountLoadedPoi(result: LoadedPoiResult): void {
    if (this.activePoiGroup) {
      this.scene.remove(this.activePoiGroup);
      disposeTacticalRoot(this.activePoiGroup);
      this.activePoiGroup = null;
    }

    this.activePoiGroup = result.group;
    this.activeRadius = Math.max(16, result.bounds.radius);
    this.scene.add(result.group);
    this.attachOverlays(result.manifest.systemId, result.manifest.id);
    this.ground.setPoi(result.source === 'synthetic' ? null : result.manifest, this.overlayBaseUrl);
    this.syncGrid();

    applyTacticalMaterials(
      result.group,
      this.materials,
      this.currentLook,
      this.xrayEnabled,
    );

    const floorPresets =
      result.floorPresets ?? detectFloorPresets(result.group, result.bounds);

    this.heightSlice.configureBounds(
      result.bounds.minY,
      result.bounds.maxY,
      this.activeRadius,
      floorPresets,
    );

    this.squadLayer.setPoiOrigin(result.manifest.origin ?? { x: 0, y: 0, z: 0 });
    this.controls.maxDistance = Math.max(220, this.activeRadius * 5.5);

    this.setCameraMode(this.cameraMode === 'follow' ? '3d' : this.cameraMode);

    this.callbacks.onPoiLoaded?.({
      manifest: result.manifest,
      source: result.source,
      sliceState: this.heightSlice.getState(),
    });
  }

  private animate = (nowMs: number): void => {
    if (this.disposed) return;
    this.rafId = requestAnimationFrame(this.animate);

    const dt = Math.min(0.1, Math.max(0.001, (nowMs - this.lastFrameMs) / 1000));
    this.lastFrameMs = nowMs;

    // Stream POI geometry in under a fixed per-frame budget, then detect floors
    this.processPendingBatches(BATCH_FRAME_BUDGET_MS);
    this.processPendingEdges(BATCH_FRAME_BUDGET_MS);
    this.finalizeStreamedPoi();

    if (this.overlayLayer.hasKillZones()) {
      this.overlayCheckAccum += dt;
      if (this.overlayCheckAccum >= OVERLAY_CHECK_INTERVAL_S) {
        this.overlayCheckAccum = 0;
        this.evaluateOverlayWarnings();
      }
    }

    // Hold Q/E to roll about the view axis: turn screen-up around the eye direction
    const rollAngle = this.orbitKeys.rollAngleFor(dt);
    if (rollAngle !== 0) {
      this.tmpRollAxis.subVectors(this.camera.position, this.controls.target);
      if (this.tmpRollAxis.lengthSq() > 1e-12) {
        this.tmpRollAxis.normalize();
        this.camera.up.applyAxisAngle(this.tmpRollAxis, rollAngle).normalize();
      }
    }

    // Hold WASD/Space/Ctrl to fly. The first frame of movement cancels
    // preset transitions and follow mode, then moves camera and target together.
    const move = this.orbitKeys.moveIntent();
    if (move.active) {
      if (this.cameraMode === 'follow') {
        this.cameraMode = '3d';
        this.callbacks.onCameraModeChange?.('3d');
      }
      this.transitionPos = null;
      this.transitionTarget = null;
      const dist = this.camera.position.distanceTo(this.controls.target);
      freeMoveDirection(this.camera.quaternion, move, this.tmpMoveDir);
      const step = freeMoveSpeed(dist, 1.5, move.fast) * dt;
      this.tmpMoveDir.multiplyScalar(step);
      this.camera.position.add(this.tmpMoveDir);
      this.controls.target.add(this.tmpMoveDir);
    }

    // Smooth preset transition
    if (this.transitionPos && this.transitionTarget) {
      const alpha = 1 - Math.exp(-8 * dt);
      this.camera.position.lerp(this.transitionPos, alpha);
      this.controls.target.lerp(this.transitionTarget, alpha);
      if (
        this.camera.position.distanceToSquared(this.transitionPos) < 0.04 &&
        this.controls.target.distanceToSquared(this.transitionTarget) < 0.04
      ) {
        this.camera.position.copy(this.transitionPos);
        this.controls.target.copy(this.transitionTarget);
        this.transitionPos = null;
        this.transitionTarget = null;
      }
    }

    // Follow camera tracks selected pilot
    if (this.cameraMode === 'follow') {
      const selectedId = useFleetStore.getState().selectedPilotId;
      if (selectedId) {
        const pilotPos = this.squadLayer.getPilotWorldPosition(selectedId);
        if (pilotPos) {
          const alpha = 1 - Math.exp(-7 * dt);
          this.tmpPrevTarget.copy(this.controls.target);
          this.controls.target.lerp(pilotPos, alpha);
          this.tmpFollowDelta.subVectors(this.controls.target, this.tmpPrevTarget);
          this.camera.position.add(this.tmpFollowDelta);
        }
      }
    }

    this.controls.update();
    this.detail.update(this.camera.position);
    this.updateClipRange();
    const slice = this.heightSlice.getState();
    this.ground.applySlice(slice.enabled, slice.sliceHeight);

    const width = this.container.clientWidth;
    const height = this.container.clientHeight;
    this.squadLayer.update(dt, this.camera, width, height);

    this.renderer.render(this.scene, this.camera);
  };
}

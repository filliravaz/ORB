import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { useFleetStore } from '../../store/fleetStore';
import type { PoiManifest } from '../../types/assets';
import { detectFloorPresets } from './detectFloorPresets';
import {
  HeightSliceController,
  type HeightSliceState,
} from './HeightSliceController';
import { PoiAssetLoader, type LoadedPoiResult } from './PoiAssetLoader';
import { SquadOverlayLayer } from './SquadOverlayLayer';
import { buildSyntheticTacticalBunker } from './syntheticPoi';
import {
  applyTacticalMaterials,
  createTacticalMaterials,
  disposeTacticalRoot,
  type TacticalLook,
  type TacticalMaterialBundle,
} from './TacticalMaterials';

export type CameraPresetMode = '3d' | 'top' | 'follow';

export interface RendererSettings {
  fogEnabled: boolean;
  fogDensity: number;
  exposure: number;
  gridVisible: boolean;
}

export const DEFAULT_RENDERER_SETTINGS: RendererSettings = {
  fogEnabled: false,
  fogDensity: 0.002,
  exposure: 1.05,
  gridVisible: true,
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
  onError?: (message: string | null) => void;
}

export class PoiTacticalEngine {
  private readonly container: HTMLElement;
  private readonly callbacks: PoiEngineCallbacks;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly controls: OrbitControls;
  private readonly heightSlice: HeightSliceController;
  private readonly materials: TacticalMaterialBundle;
  private readonly assetLoader: PoiAssetLoader;
  private readonly squadLayer: SquadOverlayLayer;
  private readonly groundGrid: THREE.GridHelper;

  private activePoiGroup: THREE.Group | null = null;
  private activeRadius = 52;
  private currentLook: TacticalLook = 'holo';
  private xrayEnabled = false;
  private cameraMode: CameraPresetMode = '3d';
  private rendererSettings: RendererSettings = { ...DEFAULT_RENDERER_SETTINGS };

  // Camera smooth transition state (cancelled on user drag)
  private transitionPos: THREE.Vector3 | null = null;
  private transitionTarget: THREE.Vector3 | null = null;
  private readonly followOffset = new THREE.Vector3(14, 16, 14);
  private readonly tmpPrevTarget = new THREE.Vector3();
  private readonly tmpFollowDelta = new THREE.Vector3();

  private rafId: number | null = null;
  private lastFrameMs = 0;
  private disposed = false;
  private loadGeneration = 0;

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
    const ambient = new THREE.AmbientLight('#b8d4f0', 0.72);
    const hemi = new THREE.HemisphereLight('#7dd3fc', '#0f172a', 0.6);
    const keyLight = new THREE.DirectionalLight('#e2f1ff', 1.15);
    keyLight.position.set(55, 85, 45);
    const rimLight = new THREE.DirectionalLight('#38bdf8', 0.45);
    rimLight.position.set(-60, 35, -50);
    this.scene.add(ambient, hemi, keyLight, rimLight);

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

    this.materials = createTacticalMaterials(this.heightSlice.slicePlane);
    this.assetLoader = new PoiAssetLoader();

    this.squadLayer = new SquadOverlayLayer(labelContainer, (pilotId) => {
      useFleetStore.getState().selectPilot(pilotId);
      this.callbacks.onSelectPilot?.(pilotId);
    });
    this.scene.add(this.squadLayer.rootGroup);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.minDistance = 4;
    this.controls.maxDistance = 420;
    this.controls.maxPolarAngle = Math.PI * 0.495;
    this.controls.screenSpacePanning = true;
    this.controls.target.set(0, 0, 0);

    // Cancel automatic camera transition when the user manually orbits/pans
    this.controls.addEventListener('start', () => {
      this.transitionPos = null;
      this.transitionTarget = null;
    });

    this.lastFrameMs = performance.now();
    this.animate(this.lastFrameMs);
  }

  loadSyntheticBunker(): void {
    this.loadGeneration += 1;
    this.callbacks.onError?.(null);
    this.callbacks.onLoadingChange?.(false);
    const result = buildSyntheticTacticalBunker();
    this.mountLoadedPoi(result);
  }

  async loadPoiFromHttp(
    poiId: string,
    assetBaseUrl: string,
    manifestPath?: string,
  ): Promise<void> {
    const gen = ++this.loadGeneration;
    this.callbacks.onError?.(null);
    this.callbacks.onLoadingChange?.(true);

    try {
      const result = await this.assetLoader.loadFromHttp(
        poiId,
        assetBaseUrl,
        manifestPath,
      );
      if (this.disposed || gen !== this.loadGeneration) {
        disposeTacticalRoot(result.group);
        return;
      }
      this.mountLoadedPoi(result);
    } catch (err) {
      if (this.disposed || gen !== this.loadGeneration) return;
      const msg =
        err instanceof Error ? err.message : 'Failed to load POI assets.';
      this.callbacks.onError?.(msg);
    } finally {
      if (!this.disposed && gen === this.loadGeneration) {
        this.callbacks.onLoadingChange?.(false);
      }
    }
  }

  async loadPoiFromLocal(
    poiId: string,
    fileMap: Map<string, File>,
    manifestPath?: string,
  ): Promise<void> {
    const gen = ++this.loadGeneration;
    this.callbacks.onError?.(null);
    this.callbacks.onLoadingChange?.(true);

    try {
      const result = await this.assetLoader.loadFromLocal(
        poiId,
        fileMap,
        manifestPath,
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
    this.groundGrid.visible = this.rendererSettings.gridVisible;
  }

  setCameraMode(mode: CameraPresetMode): void {
    this.cameraMode = mode;
    this.callbacks.onCameraModeChange?.(mode);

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
      // Tiny +Z offset prevents OrbitControls gimbal lock straight on +Y axis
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
  }

  dispose(): void {
    this.disposed = true;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }

    if (this.activePoiGroup) {
      this.scene.remove(this.activePoiGroup);
      disposeTacticalRoot(this.activePoiGroup);
      this.activePoiGroup = null;
    }

    this.squadLayer.dispose();
    this.heightSlice.dispose();
    this.materials.dispose();
    this.assetLoader.clearCache();
    this.controls.dispose();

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

    const width = this.container.clientWidth;
    const height = this.container.clientHeight;
    this.squadLayer.update(dt, this.camera, width, height);

    this.renderer.render(this.scene, this.camera);
  };
}

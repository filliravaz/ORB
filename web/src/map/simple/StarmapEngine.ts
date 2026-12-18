import * as THREE from 'three';
import type { GraphicsMode } from '../../store/viewStore';
import type { UniverseSystemData } from '../../types/assets';
import { CelestialLayer } from './CelestialLayer';
import {
  FleetStarmapLayer,
  type ProjectedLabel,
} from './FleetStarmapLayer';
import {
  ReferenceFrameResolver,
  type Float64Vec3,
} from './ReferenceFrameResolver';

export interface StarmapSelection {
  kind: 'body' | 'poi' | 'pilot';
  id: string;
}

export interface StarmapLayerToggles {
  orbits: boolean;
  pois: boolean;
  labels: boolean;
  trails: boolean;
  zones: boolean;
}

export interface StarmapHudStats {
  fps: number;
  cameraDistanceMeters: number;
  targetLabel: string;
  followingPilotId: string | null;
}

export interface StarmapEngineCallbacks {
  onSelect?: (selection: StarmapSelection | null) => void;
  onLabelsFrame?: (labels: ProjectedLabel[]) => void;
  onHudStats?: (stats: StarmapHudStats) => void;
  onFollowChange?: (pilotId: string | null) => void;
}

interface CameraBookmark {
  target: Float64Vec3;
  distanceMeters: number;
  theta: number;
  phi: number;
  label: string;
}

const WORLD_SCALE = 1e-6; // 1 Three.js unit = 1,000 km (1e6 m)
const MIN_DISTANCE_METERS = 5_000;
const MAX_DISTANCE_METERS = 250_000_000_000;
const MIN_PHI = 0.08;
const MAX_PHI = Math.PI - 0.08;

function createStarfield(): THREE.Points {
  const count = 2600;
  const positions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);

  let seed = 42091;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  const skyRadius = 900_000;
  for (let i = 0; i < count; i++) {
    const u = rand();
    const v = rand();
    const theta = u * 2 * Math.PI;
    const phi = Math.acos(2 * v - 1);
    positions[i * 3] = skyRadius * Math.sin(phi) * Math.cos(theta);
    positions[i * 3 + 1] = skyRadius * Math.cos(phi);
    positions[i * 3 + 2] = skyRadius * Math.sin(phi) * Math.sin(theta);

    const tint = rand();
    const brightness = 0.45 + rand() * 0.55;
    if (tint < 0.25) {
      // Cool blue-white
      colors[i * 3] = 0.72 * brightness;
      colors[i * 3 + 1] = 0.86 * brightness;
      colors[i * 3 + 2] = 1.0 * brightness;
    } else if (tint > 0.85) {
      // Warm pale amber
      colors[i * 3] = 1.0 * brightness;
      colors[i * 3 + 1] = 0.88 * brightness;
      colors[i * 3 + 2] = 0.72 * brightness;
    } else {
      colors[i * 3] = 0.9 * brightness;
      colors[i * 3 + 1] = 0.93 * brightness;
      colors[i * 3 + 2] = 0.98 * brightness;
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));

  const mat = new THREE.PointsMaterial({
    size: 1.5,
    sizeAttenuation: false,
    vertexColors: true,
    transparent: true,
    opacity: 0.72,
    depthWrite: false,
  });

  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  points.name = 'BackgroundStarfield';
  return points;
}

export class StarmapEngine {
  private container: HTMLElement;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private starfield: THREE.Points;
  private resolver: ReferenceFrameResolver;
  private celestialLayer: CelestialLayer;
  private fleetLayer: FleetStarmapLayer;
  private callbacks: StarmapEngineCallbacks;

  private layers: StarmapLayerToggles = {
    orbits: true,
    pois: true,
    labels: true,
    trails: true,
    zones: true,
  };
  private graphicsMode: GraphicsMode = 'holo';
  private selection: StarmapSelection | null = null;
  private systemName = 'No System';

  // Double-precision Float64 floating-origin spherical camera state
  private target: Float64Vec3 = { x: 0, y: 0, z: 0 };
  private desiredTarget: Float64Vec3 = { x: 0, y: 0, z: 0 };
  private cameraOrigin: Float64Vec3 = { x: 0, y: 0, z: 0 };
  private theta = Math.PI * 0.25;
  private desiredTheta = Math.PI * 0.25;
  private phi = Math.PI * 0.34;
  private desiredPhi = Math.PI * 0.34;
  private distanceMeters = 45_000_000_000;
  private desiredDistanceMeters = 45_000_000_000;
  private targetLabel = 'System Origin';
  private followingPilotId: string | null = null;
  private history: CameraBookmark[] = [];

  // Pointer interaction state
  private pointerMode: 'none' | 'orbit' | 'pan' = 'none';
  private pointerDownX = 0;
  private pointerDownY = 0;
  private lastPointerX = 0;
  private lastPointerY = 0;
  private pointerMoved = false;

  // Raycaster & scratch vectors
  private raycaster = new THREE.Raycaster();
  private ndc = new THREE.Vector2();
  private camRight = new THREE.Vector3();
  private camUp = new THREE.Vector3();
  private camForward = new THREE.Vector3();

  // Lifecycle & perf stats
  private rafId = 0;
  private disposed = false;
  private startPerfMs = performance.now();
  private lastFrameMs = performance.now();
  private fpsAccumFrames = 0;
  private fpsAccumMs = 0;
  private lastHudEmitMs = 0;
  private currentFps = 60;
  private viewportWidth = 1;
  private viewportHeight = 1;
  private resizeObserver: ResizeObserver;

  constructor(container: HTMLElement, callbacks: StarmapEngineCallbacks = {}) {
    this.container = container;
    this.callbacks = callbacks;

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      logarithmicDepthBuffer: true,
      powerPreference: 'high-performance',
      alpha: false,
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setClearColor(0x040811, 1);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.add(new THREE.AmbientLight(0x88b4d8, 0.32));

    this.camera = new THREE.PerspectiveCamera(48, 1, 0.0005, 5_000_000);
    this.camera.position.set(0, 0, 0);

    this.starfield = createStarfield();
    this.scene.add(this.starfield);

    this.resolver = new ReferenceFrameResolver(null);
    this.celestialLayer = new CelestialLayer();
    this.fleetLayer = new FleetStarmapLayer(this.resolver);

    this.scene.add(this.celestialLayer.root);
    this.scene.add(this.fleetLayer.root);

    this.bindEvents();
    this.resize();

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(this.container);

    this.rafId = requestAnimationFrame(this.tick);
  }

  public setSystem(
    system: UniverseSystemData | null,
    assetBaseUrl: string,
  ): void {
    this.systemName = system?.name || system?.id || 'No System';
    this.resolver.setSystem(system);
    this.celestialLayer.setSystem(system, assetBaseUrl, this.graphicsMode);
    this.celestialLayer.setVisibility({
      orbits: this.layers.orbits,
      pois: this.layers.pois,
      zones: this.layers.zones,
    });
    this.history = [];
    this.followPilot(null);
    this.resetCamera();
  }

  public setGraphicsMode(mode: GraphicsMode): void {
    this.graphicsMode = mode;
    this.celestialLayer.setGraphicsMode(mode);
  }

  public setLayerVisibility(next: Partial<StarmapLayerToggles>): void {
    this.layers = { ...this.layers, ...next };
    this.celestialLayer.setVisibility({
      orbits: this.layers.orbits,
      pois: this.layers.pois,
      zones: this.layers.zones,
    });
    this.fleetLayer.setTrailsVisible(this.layers.trails);
  }

  public setSelection(selection: StarmapSelection | null): void {
    this.selection = selection;
  }

  public flyTo(
    targetFloat64: Float64Vec3,
    distanceMeters: number,
    label?: string,
    pushHistory = true,
  ): void {
    if (pushHistory) {
      this.pushCameraHistory();
    }
    this.desiredTarget = {
      x: targetFloat64.x,
      y: targetFloat64.y,
      z: targetFloat64.z,
    };
    this.desiredDistanceMeters = Math.min(
      Math.max(distanceMeters, MIN_DISTANCE_METERS),
      MAX_DISTANCE_METERS,
    );
    if (label) {
      this.targetLabel = label;
    }
  }

  public followPilot(pilotId: string | null): void {
    if (this.followingPilotId === pilotId) return;
    this.followingPilotId = pilotId;
    this.callbacks.onFollowChange?.(pilotId);

    if (pilotId) {
      const pos = this.fleetLayer.getPilotWorldPosition(pilotId);
      if (pos) {
        this.flyTo(pos, Math.min(this.desiredDistanceMeters, 8_000_000), `Pilot`, true);
      }
    }
  }

  public focusOverview(): void {
    this.followPilot(null);
    const bounds = this.celestialLayer.getSystemBoundsRadiusMeters();
    this.flyTo({ x: 0, y: 0, z: 0 }, bounds * 1.9, `${this.systemName} Overview`, true);
  }

  public resetCamera(): void {
    this.followPilot(null);
    const bounds = this.celestialLayer.getSystemBoundsRadiusMeters();
    this.desiredTheta = Math.PI * 0.25;
    this.desiredPhi = Math.PI * 0.34;
    this.flyTo({ x: 0, y: 0, z: 0 }, bounds * 1.85, `${this.systemName} Overview`, false);
  }

  public focusPrevious(): void {
    const prev = this.history.pop();
    if (!prev) return;
    this.followPilot(null);
    this.desiredTarget = { ...prev.target };
    this.desiredDistanceMeters = prev.distanceMeters;
    this.desiredTheta = prev.theta;
    this.desiredPhi = prev.phi;
    this.targetLabel = prev.label;
  }

  public focusSelection(): void {
    if (!this.selection) {
      this.focusOverview();
      return;
    }
    if (this.selection.kind === 'body') {
      this.flyToBody(this.selection.id);
    } else if (this.selection.kind === 'poi') {
      this.flyToPoi(this.selection.id);
    } else {
      this.focusPilot(this.selection.id);
    }
  }

  public focusBody(id: string): void {
    const rec = this.celestialLayer.getBodyRecord(id);
    if (!rec) return;
    this.followPilot(null);
    const viewDist = Math.max(
      rec.data.radiusMeters * (rec.data.kind === 'star' ? 9 : 14),
      20_000_000,
    );
    this.flyTo(rec.worldPos, Math.min(this.desiredDistanceMeters, viewDist * 4), rec.data.name, true);
  }

  public flyToBody(id: string): void {
    const rec = this.celestialLayer.getBodyRecord(id);
    if (!rec) return;
    this.followPilot(null);
    const viewDist = Math.max(
      rec.data.radiusMeters * (rec.data.kind === 'star' ? 7 : 8),
      8_000_000,
    );
    this.flyTo(rec.worldPos, viewDist, rec.data.name, true);
  }

  public focusPoi(id: string): void {
    const poi = this.celestialLayer.getPoiRecord(id);
    if (!poi) return;
    this.followPilot(null);
    this.flyTo(poi.worldPos, Math.min(this.desiredDistanceMeters, 45_000_000), poi.data.name, true);
  }

  public flyToPoi(id: string): void {
    const poi = this.celestialLayer.getPoiRecord(id);
    if (!poi) return;
    this.followPilot(null);
    this.flyTo(poi.worldPos, 4_000_000, poi.data.name, true);
  }

  public focusPilot(pilotId: string, label?: string): void {
    const pos = this.fleetLayer.getPilotWorldPosition(pilotId);
    if (!pos) return;
    this.flyTo(pos, Math.min(this.desiredDistanceMeters, 12_000_000), label || 'Pilot', true);
  }

  public resize(): void {
    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    this.viewportWidth = width;
    this.viewportHeight = height;
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height, false);
  }

  private pushCameraHistory(): void {
    this.history.push({
      target: { ...this.desiredTarget },
      distanceMeters: this.desiredDistanceMeters,
      theta: this.desiredTheta,
      phi: this.desiredPhi,
      label: this.targetLabel,
    });
    if (this.history.length > 20) {
      this.history.shift();
    }
  }

  private tick = (nowMs: number): void => {
    if (this.disposed) return;
    this.rafId = requestAnimationFrame(this.tick);

    const dtMs = Math.min(Math.max(nowMs - this.lastFrameMs, 1), 100);
    this.lastFrameMs = nowMs;
    const dtSec = dtMs / 1000;
    const elapsedSec = (nowMs - this.startPerfMs) / 1000;

    // Track FPS
    this.fpsAccumFrames += 1;
    this.fpsAccumMs += dtMs;
    if (this.fpsAccumMs >= 500) {
      this.currentFps = Math.round((this.fpsAccumFrames * 1000) / this.fpsAccumMs);
      this.fpsAccumFrames = 0;
      this.fpsAccumMs = 0;
    }

    // If following a pilot, continuously track their interpolated Float64 position
    if (this.followingPilotId) {
      const pilotPos = this.fleetLayer.getPilotWorldPosition(this.followingPilotId);
      if (pilotPos) {
        this.desiredTarget.x = pilotPos.x;
        this.desiredTarget.y = pilotPos.y;
        this.desiredTarget.z = pilotPos.z;
      }
    }

    // Exponentially damped spherical orbit/pan/zoom camera
    const damp = 1 - Math.exp(-9.5 * dtSec);
    this.target.x += (this.desiredTarget.x - this.target.x) * damp;
    this.target.y += (this.desiredTarget.y - this.target.y) * damp;
    this.target.z += (this.desiredTarget.z - this.target.z) * damp;
    this.theta += (this.desiredTheta - this.theta) * damp;
    this.phi += (this.desiredPhi - this.phi) * damp;
    this.distanceMeters += (this.desiredDistanceMeters - this.distanceMeters) * damp;

    // Compute Double-Precision Float64 camera origin in system-space meters
    const sinPhi = Math.sin(this.phi);
    const offsetX = this.distanceMeters * sinPhi * Math.sin(this.theta);
    const offsetY = this.distanceMeters * Math.cos(this.phi);
    const offsetZ = this.distanceMeters * sinPhi * Math.cos(this.theta);

    this.cameraOrigin.x = this.target.x + offsetX;
    this.cameraOrigin.y = this.target.y + offsetY;
    this.cameraOrigin.z = this.target.z + offsetZ;

    // Keep Three.js camera pinned at (0,0,0) and look at relative target vector
    this.camera.position.set(0, 0, 0);
    this.camera.lookAt(
      -offsetX * WORLD_SCALE,
      -offsetY * WORLD_SCALE,
      -offsetZ * WORLD_SCALE,
    );
    this.camera.updateMatrixWorld();

    // Update celestial bodies & fleet markers relative to Float64 cameraOrigin
    const selKind = this.selection?.kind ?? null;
    const selId = this.selection?.id ?? null;

    this.celestialLayer.update(
      this.cameraOrigin,
      WORLD_SCALE,
      elapsedSec,
      selKind,
      selId,
    );
    this.fleetLayer.update(
      this.cameraOrigin,
      WORLD_SCALE,
      elapsedSec,
      nowMs,
      selKind,
      selId,
    );

    this.renderer.render(this.scene, this.camera);

    // Project 2D screen labels for overlay
    if (this.callbacks.onLabelsFrame) {
      const labels = this.fleetLayer.projectLabels(
        this.camera,
        this.viewportWidth,
        this.viewportHeight,
        this.cameraOrigin,
        WORLD_SCALE,
        this.celestialLayer,
        this.layers.labels,
        this.layers.pois,
        selKind,
        selId,
      );
      this.callbacks.onLabelsFrame(labels);
    }

    // Throttled HUD telemetry (~4 Hz)
    if (this.callbacks.onHudStats && nowMs - this.lastHudEmitMs >= 250) {
      this.lastHudEmitMs = nowMs;
      this.callbacks.onHudStats({
        fps: this.currentFps,
        cameraDistanceMeters: this.distanceMeters,
        targetLabel: this.targetLabel,
        followingPilotId: this.followingPilotId,
      });
    }
  };

  private pickAtClientPoint(clientX: number, clientY: number): StarmapSelection | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;

    this.ndc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    this.ndc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.ndc, this.camera);

    // Check pilots first, then POIs & celestial bodies
    const pilotHits = this.raycaster.intersectObjects(
      this.fleetLayer.getPickables(),
      false,
    );
    if (pilotHits.length > 0) {
      const ud = pilotHits[0].object.userData as { kind?: string; id?: string };
      if (ud.kind === 'pilot' && ud.id) {
        return { kind: 'pilot', id: ud.id };
      }
    }

    const celestialHits = this.raycaster.intersectObjects(
      this.celestialLayer.getPickables(),
      false,
    );
    if (celestialHits.length > 0) {
      const ud = celestialHits[0].object.userData as { kind?: string; id?: string };
      if ((ud.kind === 'body' || ud.kind === 'poi') && ud.id) {
        return { kind: ud.kind, id: ud.id };
      }
    }

    return null;
  }

  private onPointerDown = (e: PointerEvent): void => {
    this.pointerDownX = e.clientX;
    this.pointerDownY = e.clientY;
    this.lastPointerX = e.clientX;
    this.lastPointerY = e.clientY;
    this.pointerMoved = false;

    if (e.button === 2 || e.button === 1 || (e.button === 0 && e.shiftKey)) {
      this.pointerMode = 'pan';
    } else if (e.button === 0) {
      this.pointerMode = 'orbit';
    } else {
      this.pointerMode = 'none';
    }

    if (this.pointerMode !== 'none') {
      this.renderer.domElement.setPointerCapture(e.pointerId);
    }
  };

  private onPointerMove = (e: PointerEvent): void => {
    if (this.pointerMode === 'none') return;

    const dx = e.clientX - this.lastPointerX;
    const dy = e.clientY - this.lastPointerY;
    this.lastPointerX = e.clientX;
    this.lastPointerY = e.clientY;

    if (
      !this.pointerMoved &&
      Math.hypot(e.clientX - this.pointerDownX, e.clientY - this.pointerDownY) > 4
    ) {
      this.pointerMoved = true;
    }

    if (this.pointerMode === 'orbit') {
      this.desiredTheta -= dx * 0.0055;
      this.desiredPhi = Math.min(
        Math.max(this.desiredPhi - dy * 0.0055, MIN_PHI),
        MAX_PHI,
      );
    } else if (this.pointerMode === 'pan') {
      this.followPilot(null);
      const panSpeed =
        (this.desiredDistanceMeters * 2 * Math.tan((this.camera.fov * Math.PI) / 360)) /
        Math.max(this.viewportHeight, 1);

      this.camera.getWorldDirection(this.camForward);
      this.camRight.crossVectors(this.camForward, this.camera.up).normalize();
      this.camUp.crossVectors(this.camRight, this.camForward).normalize();

      this.desiredTarget.x +=
        (-this.camRight.x * dx + this.camUp.x * dy) * panSpeed;
      this.desiredTarget.y +=
        (-this.camRight.y * dx + this.camUp.y * dy) * panSpeed;
      this.desiredTarget.z +=
        (-this.camRight.z * dx + this.camUp.z * dy) * panSpeed;
      this.targetLabel = 'Free Camera';
    }
  };

  private onPointerUp = (e: PointerEvent): void => {
    const wasOrbit = this.pointerMode === 'orbit';
    this.pointerMode = 'none';
    if (this.renderer.domElement.hasPointerCapture(e.pointerId)) {
      this.renderer.domElement.releasePointerCapture(e.pointerId);
    }

    if (wasOrbit && !this.pointerMoved) {
      const picked = this.pickAtClientPoint(e.clientX, e.clientY);
      this.selection = picked;
      this.callbacks.onSelect?.(picked);
    }
  };

  private onDoubleClick = (e: MouseEvent): void => {
    const picked = this.pickAtClientPoint(e.clientX, e.clientY);
    if (!picked) return;
    this.selection = picked;
    this.callbacks.onSelect?.(picked);
    this.focusSelection();
  };

  private onWheel = (e: WheelEvent): void => {
    e.preventDefault();
    const factor = Math.exp(e.deltaY * 0.0012);
    this.desiredDistanceMeters = Math.min(
      Math.max(this.desiredDistanceMeters * factor, MIN_DISTANCE_METERS),
      MAX_DISTANCE_METERS,
    );
  };

  private onContextMenu = (e: MouseEvent): void => {
    e.preventDefault();
  };

  private onKeyDown = (e: KeyboardEvent): void => {
    const target = e.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable)
    ) {
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return;

    switch (e.key) {
      case '1':
        this.focusOverview();
        break;
      case '3':
        this.focusSelection();
        break;
      case '4':
        this.focusPrevious();
        break;
      case '5':
        this.resetCamera();
        break;
      default:
        break;
    }
  };

  private bindEvents(): void {
    const el = this.renderer.domElement;
    el.addEventListener('pointerdown', this.onPointerDown);
    el.addEventListener('pointermove', this.onPointerMove);
    el.addEventListener('pointerup', this.onPointerUp);
    el.addEventListener('pointercancel', this.onPointerUp);
    el.addEventListener('dblclick', this.onDoubleClick);
    el.addEventListener('wheel', this.onWheel, { passive: false });
    el.addEventListener('contextmenu', this.onContextMenu);
    window.addEventListener('keydown', this.onKeyDown);
  }

  private unbindEvents(): void {
    const el = this.renderer.domElement;
    el.removeEventListener('pointerdown', this.onPointerDown);
    el.removeEventListener('pointermove', this.onPointerMove);
    el.removeEventListener('pointerup', this.onPointerUp);
    el.removeEventListener('pointercancel', this.onPointerUp);
    el.removeEventListener('dblclick', this.onDoubleClick);
    el.removeEventListener('wheel', this.onWheel);
    el.removeEventListener('contextmenu', this.onContextMenu);
    window.removeEventListener('keydown', this.onKeyDown);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    cancelAnimationFrame(this.rafId);
    this.resizeObserver.disconnect();
    this.unbindEvents();

    this.celestialLayer.dispose();
    this.fleetLayer.dispose();
    this.starfield.geometry.dispose();
    (this.starfield.material as THREE.Material).dispose();
    this.renderer.dispose();

    if (this.renderer.domElement.parentNode === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}

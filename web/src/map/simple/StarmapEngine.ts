import * as THREE from 'three';
import { useViewStore, type GraphicsMode, watchNightVision } from '../../store/viewStore';
import {
  defaultOrbitOrientation,
  orbitOrientation,
  freeMoveDirection,
  freeMoveSpeed,
  rollOrientation,
  withPolarAngle,
} from '../shared/freeOrbit';
import { OrbitKeyboard, isTextEntryTarget } from '../shared/orbitKeyboard';
import type { CatalogPoiEntry, UniverseSystemData } from '../../types/assets';
import { CelestialLayer } from './CelestialLayer';
import {
  FleetStarmapLayer,
  type ProjectedLabel,
} from './FleetStarmapLayer';
import { computePoiFlyDistanceMeters } from './groundedPoiHelpers';
import { bodyFrameToWorld, isSpinningBodyKind } from './bodyFrame';
import { GroundedWorldLayer } from './GroundedWorldLayer';
import { FrameStats } from './frameStats';
import { pickNearestMarker } from './markerPicking';
import { enableMetreLogDepth } from './metreLogDepth';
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
  surfacePois: boolean;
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

export interface StarmapRenderStats {
  fps: number;
  /** CPU time of one engine tick, over the last few seconds of frames. */
  frameCpuMs: { p50: number; p95: number };
  drawCalls: number;
  triangles: number;
  /** Live GPU objects; WebGL does not report bytes. */
  geometries: number;
  textures: number;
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
  orientation: THREE.Quaternion;
  up: Float64Vec3;
  surfaceFrameActive: boolean;
  label: string;
}

const WORLD_SCALE = 1e-6; // 1 Three.js unit = 1,000 km (1e6 m)
const MIN_DISTANCE_METERS = 150;
const MAX_DISTANCE_METERS = 250_000_000_000;
/** A click this close to a marker's centre hits it; markers are about 9 px in radius at 1080p. */
const MARKER_PICK_TOLERANCE_PX = 12;
const HOVER_PICK_INTERVAL_MS = 80;
const DOUBLE_CLICK_MS = 400;
const SURFACE_FLY_PHI = Math.PI * 0.28; // ~40° elevation tilt above local horizon
const GLOBAL_Y_UP = new THREE.Vector3(0, 1, 0);

const SKY_SPHERE_RADIUS = 2_000_000;
const STAR_SHELL_RADIUS = 900_000;

// Deterministic value noise over 3D directions (seamless on a sphere).
function hash3(x: number, y: number, z: number, seed: number): number {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(z, 1274126177) ^ Math.imul(seed, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967295;
}

function valueNoise3(x: number, y: number, z: number, seed: number): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const zi = Math.floor(z);
  const xf = x - xi;
  const yf = y - yi;
  const zf = z - zi;
  const u = xf * xf * (3 - 2 * xf);
  const v = yf * yf * (3 - 2 * yf);
  const w = zf * zf * (3 - 2 * zf);
  let acc = 0;
  for (let dz = 0; dz < 2; dz++) {
    const wz = dz ? w : 1 - w;
    for (let dy = 0; dy < 2; dy++) {
      const wy = dy ? v : 1 - v;
      for (let dx = 0; dx < 2; dx++) {
        const wx = dx ? u : 1 - u;
        acc += wx * wy * wz * hash3(xi + dx, yi + dy, zi + dz, seed);
      }
    }
  }
  return acc;
}

function fbm3(x: number, y: number, z: number, seed: number, octaves: number): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let f = 1;
  for (let o = 0; o < octaves; o++) {
    sum += amp * valueNoise3(x * f, y * f, z * f, seed + o * 17);
    norm += amp;
    amp *= 0.5;
    f *= 2.03;
  }
  return sum / norm;
}

function smoothstep01(edge0: number, edge1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

const SKY_W = 512;
const SKY_H = 256;
let nebulaPixels: Uint8Array<ArrayBuffer> | null = null;

/** The sky is deterministic and slow to bake, so engines share the pixels and own only a texture. */
function createNebulaSkyTexture(): THREE.DataTexture {
  nebulaPixels ??= bakeNebulaPixels();
  const tex = new THREE.DataTexture(nebulaPixels, SKY_W, SKY_H, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Bakes a soft nebula + faint galactic band into an equirect texture once.
 * Runs once per page load; no per-frame cost.
 */
function bakeNebulaPixels(): Uint8Array<ArrayBuffer> {
  const w = SKY_W;
  const h = SKY_H;
  const data = new Uint8Array(w * h * 4);
  // Palette (sRGB 0..1): deep space base, violet and teal nebula tints
  const baseR = 0.012, baseG = 0.024, baseB = 0.05;
  const violetR = 0.36, violetG = 0.16, violetB = 0.58;
  const tealR = 0.06, tealG = 0.36, tealB = 0.44;

  for (let y = 0; y < h; y++) {
    const lat = (0.5 - (y + 0.5) / h) * Math.PI;
    const cl = Math.cos(lat);
    const sl = Math.sin(lat);
    for (let x = 0; x < w; x++) {
      const lon = ((x + 0.5) / w) * Math.PI * 2;
      const dx = cl * Math.cos(lon);
      const dy = sl;
      const dz = cl * Math.sin(lon);

      // Domain-warped density for organic cloud shapes
      const wx = fbm3(dx * 1.6, dy * 1.6, dz * 1.6, 3, 3) - 0.5;
      const wy = fbm3(dx * 1.6 + 5.2, dy * 1.6, dz * 1.6, 7, 3) - 0.5;
      const density = fbm3(
        dx * 2.4 + wx * 1.4,
        dy * 2.4 + wy * 1.4,
        dz * 2.4,
        11,
        5,
      );
      const cloud = Math.pow(smoothstep01(0.44, 0.8, density), 1.7) * 0.55;
      const tint = smoothstep01(0.35, 0.65, fbm3(dx * 1.1, dy * 1.1, dz * 1.1, 23, 3));

      // Faint galactic band concentrated around the equator of the sky
      const band = Math.exp(-(dy * dy) / 0.02) * 0.07;

      const nr = violetR * (1 - tint) + tealR * tint;
      const ng = violetG * (1 - tint) + tealG * tint;
      const nb = violetB * (1 - tint) + tealB * tint;
      const r = baseR + nr * cloud + 0.05 * band;
      const g = baseG + ng * cloud + 0.07 * band;
      const b = baseB + nb * cloud + 0.1 * band;

      const o = (y * w + x) * 4;
      data[o] = Math.round(Math.min(1, r) * 255);
      data[o + 1] = Math.round(Math.min(1, g) * 255);
      data[o + 2] = Math.round(Math.min(1, b) * 255);
      data[o + 3] = 255;
    }
  }

  return data;
}

function createStarBucket(
  rand: () => number,
  count: number,
  sizePx: number,
  opacity: number,
  gain: number,
): THREE.Points {
  const positions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);

  for (let i = 0; i < count; i++) {
    const theta = rand() * 2 * Math.PI;
    // ~35% of stars concentrate toward the galactic band (equator)
    let yUnit = 2 * rand() - 1;
    if (rand() < 0.35) yUnit *= 0.3;
    const phi = Math.acos(yUnit);
    positions[i * 3] = STAR_SHELL_RADIUS * Math.sin(phi) * Math.cos(theta);
    positions[i * 3 + 1] = STAR_SHELL_RADIUS * Math.cos(phi);
    positions[i * 3 + 2] = STAR_SHELL_RADIUS * Math.sin(phi) * Math.sin(theta);

    // Heavy-tailed brightness: most stars dim, a few clearly bright
    const r = rand();
    const brightness = gain * (0.22 + 0.78 * r * r * r);
    const tint = rand();
    let cr = 0.9;
    let cg = 0.93;
    let cb = 0.98;
    if (tint < 0.25) {
      cr = 0.72; cg = 0.86; cb = 1.0; // cool blue-white
    } else if (tint > 0.85) {
      cr = 1.0; cg = 0.88; cb = 0.72; // warm pale amber
    }
    colors[i * 3] = Math.min(1, cr * brightness);
    colors[i * 3 + 1] = Math.min(1, cg * brightness);
    colors[i * 3 + 2] = Math.min(1, cb * brightness);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));

  const mat = new THREE.PointsMaterial({
    size: sizePx,
    sizeAttenuation: false,
    vertexColors: true,
    transparent: true,
    opacity,
    depthWrite: false,
  });
  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  points.renderOrder = -1;
  return points;
}

/** Background: baked nebula sky sphere plus three star brightness/size buckets. Built once. */
function createStarfield(): THREE.Group {
  const group = new THREE.Group();
  group.name = 'BackgroundStarfield';

  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(SKY_SPHERE_RADIUS, 48, 32),
    new THREE.MeshBasicMaterial({
      map: createNebulaSkyTexture(),
      side: THREE.BackSide,
      depthWrite: false,
      depthTest: false,
    }),
  );
  sky.name = 'NebulaSky';
  sky.frustumCulled = false;
  sky.renderOrder = -2;
  group.add(sky);

  let seed = 42091;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  group.add(createStarBucket(rand, 2200, 1.0, 0.55, 0.8));
  group.add(createStarBucket(rand, 420, 1.7, 0.85, 1.0));
  group.add(createStarBucket(rand, 36, 2.8, 1.0, 1.15));
  return group;
}

function disposeBackdrop(root: THREE.Object3D): void {
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.geometry) mesh.geometry.dispose();
    const mat = mesh.material as THREE.Material & { map?: THREE.Texture | null };
    if (mat) {
      mat.map?.dispose();
      mat.dispose();
    }
  });
}

export class StarmapEngine {
  private container: HTMLElement;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private starfield: THREE.Group;
  private resolver: ReferenceFrameResolver;
  private celestialLayer: CelestialLayer;
  private groundedWorldLayer: GroundedWorldLayer;
  private fleetLayer: FleetStarmapLayer;
  private callbacks: StarmapEngineCallbacks;

  private layers: StarmapLayerToggles = {
    orbits: true,
    pois: true,
    surfacePois: true,
    labels: true,
    trails: true,
    zones: true,
  };
  private graphicsMode: GraphicsMode = 'standard';
  private readonly orbitKeys = new OrbitKeyboard();
  private freeMoving = false;
  private readonly freeMoveDir = new THREE.Vector3();
  private selection: StarmapSelection | null = null;
  private systemName = 'No System';

  // Double-precision Float64 floating-origin spherical camera state
  private target: Float64Vec3 = { x: 0, y: 0, z: 0 };
  private desiredTarget: Float64Vec3 = { x: 0, y: 0, z: 0 };
  private cameraOrigin: Float64Vec3 = { x: 0, y: 0, z: 0 };
  // Unrestricted trackball orientation (camera relative to the local-up frame)
  private orient = defaultOrbitOrientation();
  private desiredOrient = defaultOrbitOrientation();
  private camQuat = new THREE.Quaternion();
  private readonly rideSpin = new THREE.Quaternion();
  private readonly rideOldFrame = new THREE.Quaternion();
  private readonly rideCarry = new THREE.Quaternion();
  private distanceMeters = 45_000_000_000;
  private desiredDistanceMeters = 45_000_000_000;
  private currentUp = new THREE.Vector3(0, 1, 0);
  private desiredUp = new THREE.Vector3(0, 1, 0);
  private surfaceFrameActive = false;
  private frameQuat = new THREE.Quaternion();
  private localOffset = new THREE.Vector3();
  private targetLabel = 'System Origin';
  private followingPilotId: string | null = null;
  private riddenSpin: { id: string; angle: number } | null = null;
  private history: CameraBookmark[] = [];

  // Pointer interaction state
  private pointerMode: 'none' | 'orbit' | 'pan' = 'none';
  private pointerDownX = 0;
  private pointerDownY = 0;
  private lastPointerX = 0;
  private lastPointerY = 0;
  private pointerMoved = false;
  /** Last mouse position over the canvas, null when it is elsewhere. */
  private hoverPoint: { x: number; y: number } | null = null;
  private hovered: StarmapSelection | null = null;
  private lastHoverPickMs = 0;
  private lastClick: { atMs: number; x: number; y: number; picked: StarmapSelection | null } | null =
    null;

  // Raycaster & scratch vectors
  private raycaster = new THREE.Raycaster();
  private ndc = new THREE.Vector2();
  private viewProjection = new THREE.Matrix4();
  private camRight = new THREE.Vector3();
  private camUp = new THREE.Vector3();
  private camForward = new THREE.Vector3();
  private readonly viewDir = new THREE.Vector3();

  // Lifecycle & perf stats
  private rafId = 0;
  private disposed = false;
  private startPerfMs = performance.now();
  private lastFrameMs = performance.now();
  private fpsAccumFrames = 0;
  private fpsAccumMs = 0;
  private lastHudEmitMs = 0;
  private currentFps = 60;
  private readonly frameStats = new FrameStats();
  private viewportWidth = 1;
  private viewportHeight = 1;
  private resizeObserver: ResizeObserver;

  constructor(container: HTMLElement, callbacks: StarmapEngineCallbacks = {}) {
    this.container = container;
    this.callbacks = callbacks;

    enableMetreLogDepth();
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
    this.scene.add(this.ambientLight);

    this.camera = new THREE.PerspectiveCamera(48, 1, 0.00001, 5_000_000);
    this.camera.position.set(0, 0, 0);

    this.starfield = createStarfield();
    this.scene.add(this.starfield);

    this.resolver = new ReferenceFrameResolver(null);
    this.celestialLayer = new CelestialLayer();
    this.groundedWorldLayer = new GroundedWorldLayer();
    this.fleetLayer = new FleetStarmapLayer(this.resolver);
    this.fleetLayer.setSpinSource((id) => this.celestialLayer.getBodySpinAngle(id));

    this.scene.add(this.celestialLayer.root);
    this.scene.add(this.groundedWorldLayer.root);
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
    knownSystems?: readonly string[],
  ): void {
    this.systemName = system?.name || system?.id || 'No System';
    this.resolver.setSystem(system, knownSystems);
    this.fleetLayer.reset();
    this.groundedWorldLayer.setAssetBaseUrl(assetBaseUrl);
    this.groundedWorldLayer.clearSystem();
    this.groundedWorldLayer.setStarWorldPos(
      system?.star?.position ?? { x: 0, y: 0, z: 0 },
    );
    this.celestialLayer.setSystem(system, assetBaseUrl, this.graphicsMode);
    this.celestialLayer.setVisibility({
      orbits: this.layers.orbits,
      pois: this.layers.pois,
      surfacePois: this.layers.surfacePois,
      zones: this.layers.zones,
    });
    this.history = [];
    this.lastClick = null;
    this.setHovered(null);
    this.followPilot(null);
    this.resetCamera();
  }

  public setGraphicsMode(mode: GraphicsMode): void {
    this.graphicsMode = mode;
    this.celestialLayer.setGraphicsMode(mode);
    this.groundedWorldLayer.setGraphicsMode(mode);
  }

  public setCatalogPois(pois: ReadonlyArray<CatalogPoiEntry> | undefined): void {
    this.groundedWorldLayer.setCatalogPois(pois);
  }

  public setLayerVisibility(next: Partial<StarmapLayerToggles>): void {
    this.layers = { ...this.layers, ...next };
    this.celestialLayer.setVisibility({
      orbits: this.layers.orbits,
      pois: this.layers.pois,
      surfacePois: this.layers.surfacePois,
      zones: this.layers.zones,
    });
    this.fleetLayer.setTrailsVisible(this.layers.trails);
  }

  /**
   * null = default progressive disclosure. A set = only those POI ids, from any distance; ground
   * POIs on the far side stay hidden and the selected POI always shows. setSystem clears it.
   */
  public setPoiFilter(poiIds: ReadonlySet<string> | null): void {
    this.celestialLayer.setPoiFilter(poiIds);
  }

  /** Numbers of the last rendered frame plus rolling CPU percentiles, for benchmarks. */
  public getRenderStats(): StarmapRenderStats {
    const { calls, triangles } = this.renderer.info.render;
    return {
      fps: this.currentFps,
      frameCpuMs: this.frameStats.percentiles(),
      drawCalls: calls,
      triangles,
      geometries: this.renderer.info.memory.geometries,
      textures: this.renderer.info.memory.textures,
    };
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
    this.setGlobalUpFrame();
    const bounds = this.celestialLayer.getSystemBoundsRadiusMeters();
    this.flyTo({ x: 0, y: 0, z: 0 }, bounds * 1.9, `${this.systemName} Overview`, true);
  }

  public resetCamera(): void {
    this.followPilot(null);
    this.setGlobalUpFrame();
    const bounds = this.celestialLayer.getSystemBoundsRadiusMeters();
    defaultOrbitOrientation(undefined, undefined, this.desiredOrient);
    this.flyTo({ x: 0, y: 0, z: 0 }, bounds * 1.85, `${this.systemName} Overview`, false);
  }

  public focusPrevious(): void {
    const prev = this.history.pop();
    if (!prev) return;
    this.followPilot(null);
    this.desiredTarget = { ...prev.target };
    this.desiredDistanceMeters = prev.distanceMeters;
    this.desiredOrient.copy(prev.orientation);
    this.desiredUp.set(prev.up.x, prev.up.y, prev.up.z).normalize();
    this.surfaceFrameActive = prev.surfaceFrameActive;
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
    this.setGlobalUpFrame();
    let maxChildOrbit = 0;
    for (const body of this.celestialLayer.getAllBodies()) {
      if (body.data.parentId === id) {
        const dx = body.worldPos.x - rec.worldPos.x;
        const dy = body.worldPos.y - rec.worldPos.y;
        const dz = body.worldPos.z - rec.worldPos.z;
        const dist = Math.max(body.data.orbitRadiusMeters ?? 0, Math.hypot(dx, dy, dz));
        if (dist > maxChildOrbit) maxChildOrbit = dist;
      }
    }
    const baseDist = Math.max(
      rec.data.radiusMeters * (rec.data.kind === 'star' ? 9 : 14),
      20_000_000,
    );
    const frameDist = maxChildOrbit > 0 ? Math.max(baseDist * 4, maxChildOrbit * 2.8) : baseDist * 4;
    this.flyTo(rec.worldPos, frameDist, rec.data.name, true);
  }

  public flyToBody(id: string): void {
    const rec = this.celestialLayer.getBodyRecord(id);
    if (!rec) return;
    this.followPilot(null);
    this.setGlobalUpFrame();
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
    const hasDetailed =
      this.graphicsMode !== 'holo' &&
      this.groundedWorldLayer.hasDetailedModelForPoi(poi.data);
    const dist = computePoiFlyDistanceMeters(
      hasDetailed,
      this.groundedWorldLayer.getPoiViewRadius(poi.data),
      poi.data.category,
    );
    const isBodySurfacePoi =
      poi.parentBody !== null &&
      (hasDetailed || poi.grounded);
    if (isBodySurfacePoi && poi.parentBody) {
      const targetPos =
        this.groundedWorldLayer.getPoiGroundWorldPos(id) ?? poi.worldPos;
      const dx = targetPos.x - poi.parentBody.worldPos.x;
      const dy = targetPos.y - poi.parentBody.worldPos.y;
      const dz = targetPos.z - poi.parentBody.worldPos.z;
      const len = Math.hypot(dx, dy, dz);
      if (len > 1e-3) {
        this.desiredUp.set(dx / len, dy / len, dz / len);
      } else {
        this.desiredUp.copy(GLOBAL_Y_UP);
      }
      this.surfaceFrameActive = true;
      withPolarAngle(this.desiredOrient, SURFACE_FLY_PHI, this.desiredOrient);
      this.flyTo(targetPos, dist, poi.data.name, true);
    } else {
      this.setGlobalUpFrame();
      this.flyTo(poi.worldPos, dist, poi.data.name, true);
    }
  }

  public focusPilot(pilotId: string, label?: string): void {
    const pos = this.fleetLayer.getPilotWorldPosition(pilotId);
    if (!pos) return;
    if (this.followingPilotId !== pilotId) this.followPilot(null);
    this.setGlobalUpFrame();
    this.flyTo(pos, Math.min(this.desiredDistanceMeters, 12_000_000), label || 'Pilot', true);
  }

  private setGlobalUpFrame(): void {
    this.surfaceFrameActive = false;
    this.desiredUp.copy(GLOBAL_Y_UP);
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
      orientation: this.desiredOrient.clone(),
      up: { x: this.desiredUp.x, y: this.desiredUp.y, z: this.desiredUp.z },
      surfaceFrameActive: this.surfaceFrameActive,
      label: this.targetLabel,
    });
    if (this.history.length > 20) {
      this.history.shift();
    }
  }

  /**
   * While the camera works close to a spinning body's surface, it rides with that body so the
   * ground (buildings, markers) stays put on screen instead of sliding away underneath.
   */
  private rideBodySpin(epochMs: number): void {
    let ride: { id: string; center: Float64Vec3; angle: number } | null = null;
    for (const rec of this.celestialLayer.getAllBodies()) {
      if (!isSpinningBodyKind(rec.data.kind)) continue;
      const radius = rec.data.radiusMeters;
      const altitude = Math.hypot(
        this.desiredTarget.x - rec.worldPos.x,
        this.desiredTarget.y - rec.worldPos.y,
        this.desiredTarget.z - rec.worldPos.z,
      ) - radius;
      if (Math.abs(altitude) < radius * 0.1 && this.desiredDistanceMeters < radius * 0.5) {
        const id = rec.data.id;
        ride = { id, center: rec.worldPos, angle: this.celestialLayer.spinAngleNow(id, epochMs) };
        break;
      }
    }
    const last = this.riddenSpin;
    this.riddenSpin = ride ? { id: ride.id, angle: ride.angle } : null;
    if (!ride || last?.id !== ride.id) return;
    const delta = ride.angle - last.angle;
    if (delta === 0) return;

    bodyFrameToWorld(this.target, ride.center, delta, this.target);
    bodyFrameToWorld(this.desiredTarget, ride.center, delta, this.desiredTarget);
    const spin = this.rideSpin.setFromAxisAngle(GLOBAL_Y_UP, delta);
    // Rotate the whole camera frame: up vectors and the orientation expressed relative to them.
    const oldFrame = this.rideOldFrame.setFromUnitVectors(GLOBAL_Y_UP, this.currentUp);
    this.currentUp.applyQuaternion(spin);
    this.desiredUp.applyQuaternion(spin);
    const newFrame = this.rideCarry.setFromUnitVectors(GLOBAL_Y_UP, this.currentUp);
    const carry = newFrame.invert().multiply(spin).multiply(oldFrame);
    this.orient.premultiply(carry);
    this.desiredOrient.premultiply(carry);
  }

  private tick = (nowMs: number): void => {
    if (this.disposed) return;
    this.rafId = requestAnimationFrame(this.tick);
    const cpuStartMs = performance.now();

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

    // One wall-clock sample per frame: camera and ground must use the identical spin angle, or
    // the surface (hundreds of m/s) shakes against the camera by the gap between two samples.
    const epochMs = Date.now();
    this.rideBodySpin(epochMs);

    // If following a pilot, continuously track their interpolated Float64 position
    if (this.followingPilotId) {
      const pilotPos = this.fleetLayer.getPilotWorldPosition(this.followingPilotId);
      if (pilotPos) {
        this.desiredTarget.x = pilotPos.x;
        this.desiredTarget.y = pilotPos.y;
        this.desiredTarget.z = pilotPos.z;
      }
    }

    // Hold Q/E to roll about the view axis (frame-rate independent)
    const rollAngle = this.orbitKeys.rollAngleFor(dtSec);
    if (rollAngle !== 0) {
      rollOrientation(this.desiredOrient, rollAngle, this.desiredOrient);
    }

    // Hold WASD/Space/Ctrl to fly the camera. The first frame of movement
    // cancels follow-pilot and any fly-to still in progress.
    const move = this.orbitKeys.moveIntent();
    if (move.active) {
      if (!this.freeMoving) {
        this.freeMoving = true;
        this.followPilot(null);
        this.desiredTarget = { ...this.target };
        this.desiredDistanceMeters = this.distanceMeters;
        this.targetLabel = 'Free Camera';
      }
      freeMoveDirection(this.camQuat, move, this.freeMoveDir);
      const step = freeMoveSpeed(this.distanceMeters, 50, move.fast) * dtSec;
      this.desiredTarget.x += this.freeMoveDir.x * step;
      this.desiredTarget.y += this.freeMoveDir.y * step;
      this.desiredTarget.z += this.freeMoveDir.z * step;
    } else {
      this.freeMoving = false;
    }

    // Exponentially damped spherical orbit/pan/zoom camera
    const damp = 1 - Math.exp(-9.5 * dtSec);
    this.target.x += (this.desiredTarget.x - this.target.x) * damp;
    this.target.y += (this.desiredTarget.y - this.target.y) * damp;
    this.target.z += (this.desiredTarget.z - this.target.z) * damp;
    this.orient.slerp(this.desiredOrient, damp).normalize();
    this.distanceMeters += (this.desiredDistanceMeters - this.distanceMeters) * damp;
    this.currentUp.lerp(this.desiredUp, damp);
    if (this.currentUp.lengthSq() < 1e-6) {
      this.currentUp.copy(GLOBAL_Y_UP);
    } else {
      this.currentUp.normalize();
    }

    // Compute Double-Precision Float64 camera origin in local-up frame
    this.localOffset.set(0, 0, this.distanceMeters).applyQuaternion(this.orient);
    this.frameQuat.setFromUnitVectors(GLOBAL_Y_UP, this.currentUp);
    this.localOffset.applyQuaternion(this.frameQuat);
    const offsetX = this.localOffset.x;
    const offsetY = this.localOffset.y;
    const offsetZ = this.localOffset.z;

    this.cameraOrigin.x = this.target.x + offsetX;
    this.cameraOrigin.y = this.target.y + offsetY;
    this.cameraOrigin.z = this.target.z + offsetZ;

    // Keep Three.js camera pinned at (0,0,0). Orientation is composed directly
    // from the frame and the free-orbit quaternion, so there is no lookAt pole.
    this.camQuat.multiplyQuaternions(this.frameQuat, this.orient);
    this.camera.quaternion.copy(this.camQuat);
    this.camera.up.set(0, 1, 0).applyQuaternion(this.camQuat);
    this.camera.position.set(0, 0, 0);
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
      epochMs,
    );
    this.groundedWorldLayer.update(
      this.cameraOrigin,
      WORLD_SCALE,
      nowMs,
      this.viewportHeight,
      this.camera.fov,
      this.celestialLayer,
      selKind,
      selId,
      this.layers.pois,
      this.viewDir.set(0, 0, -1).applyQuaternion(this.camQuat),
    );
    const activeTerrainBodyId = this.groundedWorldLayer.getActiveTerrainBodyId();
    for (const rec of this.celestialLayer.getAllBodies()) {
      if (rec.pickMesh) {
        rec.pickMesh.visible = rec.data.id !== activeTerrainBodyId;
      }
    }
    this.celestialLayer.drawPoiMarkers(
      elapsedSec,
      this.camQuat,
      selKind === 'poi' ? selId : null,
      this.hovered?.kind === 'poi' ? this.hovered.id : null,
      this.hasVisibleModel,
    );
    this.fleetLayer.update(
      this.cameraOrigin,
      WORLD_SCALE,
      elapsedSec,
      nowMs,
      selKind,
      selId,
    );

    this.updateHover(nowMs);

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
        this.hovered,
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
    this.frameStats.record(performance.now() - cpuStartMs);
  };

  private readonly hasVisibleModel = (poiId: string): boolean =>
    this.groundedWorldLayer.isPoiModelVisible(poiId);

  /** Re-picks on a timer rather than on pointer events: the camera moves things under a still mouse. */
  private updateHover(nowMs: number): void {
    if (this.pointerMode !== 'none' || nowMs - this.lastHoverPickMs < HOVER_PICK_INTERVAL_MS) return;
    this.lastHoverPickMs = nowMs;
    const point = this.hoverPoint;
    this.setHovered(point ? this.pickAtClientPoint(point.x, point.y) : null);
  }

  private setHovered(hovered: StarmapSelection | null): void {
    this.hovered = hovered;
    const cursor = hovered ? 'pointer' : '';
    const { style } = this.renderer.domElement;
    if (style.cursor !== cursor) style.cursor = cursor;
  }

  private pickAtClientPoint(clientX: number, clientY: number): StarmapSelection | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;

    this.ndc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    this.ndc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.ndc, this.camera);

    // Pilots first, then POI markers (nearest on screen), then celestial bodies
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

    this.viewProjection.multiplyMatrices(
      this.camera.projectionMatrix,
      this.camera.matrixWorldInverse,
    );
    const poi = pickNearestMarker(
      this.celestialLayer.getVisiblePois(),
      this.viewProjection,
      rect.width,
      rect.height,
      clientX - rect.left,
      clientY - rect.top,
      MARKER_PICK_TOLERANCE_PX,
      this.celestialLayer.getOccluders(),
    );
    if (poi) return { kind: 'poi', id: poi.data.id };

    const celestialHits = this.raycaster.intersectObjects(
      this.celestialLayer.getPickables(),
      false,
    );
    if (celestialHits.length > 0) {
      const ud = celestialHits[0].object.userData as { kind?: string; id?: string };
      if (ud.kind === 'body' && ud.id) {
        return { kind: 'body', id: ud.id };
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
    // Touch has no hover: a tap would leave the last spot highlighted.
    if (e.pointerType !== 'touch') this.hoverPoint = { x: e.clientX, y: e.clientY };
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
      orbitOrientation(this.desiredOrient, dx, dy, this.desiredOrient);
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

  private onPointerLeave = (): void => {
    this.hoverPoint = null;
  };

  private onPointerUp = (e: PointerEvent): void => {
    const wasOrbit = this.pointerMode === 'orbit';
    this.pointerMode = 'none';
    if (this.renderer.domElement.hasPointerCapture(e.pointerId)) {
      this.renderer.domElement.releasePointerCapture(e.pointerId);
    }

    if (wasOrbit && !this.pointerMoved) {
      // Selecting a body can reveal markers on top of it. The second click of a double click
      // must still mean what the first one hit.
      const last = this.lastClick;
      const repeated =
        last !== null &&
        performance.now() - last.atMs < DOUBLE_CLICK_MS &&
        Math.hypot(e.clientX - last.x, e.clientY - last.y) <= 4;
      const picked = repeated ? last.picked : this.pickAtClientPoint(e.clientX, e.clientY);
      this.lastClick = { atMs: performance.now(), x: e.clientX, y: e.clientY, picked };
      this.selection = picked;
      this.callbacks.onSelect?.(picked);
    }
  };

  private onDoubleClick = (e: MouseEvent): void => {
    const picked = this.lastClick?.picked ?? this.pickAtClientPoint(e.clientX, e.clientY);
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

  // Night vision lifts structure/ambient lighting; shader materials use the shared uniform.
  private readonly ambientLight = new THREE.AmbientLight(0x88b4d8, 0.32);
  private unsubNightVision: (() => void) | null = null;

  private onKeyDown = (e: KeyboardEvent): void => {
    if (isTextEntryTarget(e.target)) return;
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
      case 'n':
      case 'N':
        useViewStore.getState().toggleNightVision();
        break;
      default:
        break;
    }
  };

  private bindEvents(): void {
    const el = this.renderer.domElement;
    el.addEventListener('pointerdown', this.onPointerDown);
    el.addEventListener('pointermove', this.onPointerMove);
    el.addEventListener('pointerleave', this.onPointerLeave);
    el.addEventListener('pointerup', this.onPointerUp);
    el.addEventListener('pointercancel', this.onPointerUp);
    el.addEventListener('dblclick', this.onDoubleClick);
    el.addEventListener('wheel', this.onWheel, { passive: false });
    el.addEventListener('contextmenu', this.onContextMenu);
    window.addEventListener('keydown', this.onKeyDown);
    this.orbitKeys.attach(window);
    this.unsubNightVision = watchNightVision((on) => {
      this.ambientLight.intensity = on ? 0.9 : 0.32;
    });
  }

  private unbindEvents(): void {
    const el = this.renderer.domElement;
    el.removeEventListener('pointerdown', this.onPointerDown);
    el.removeEventListener('pointermove', this.onPointerMove);
    el.removeEventListener('pointerleave', this.onPointerLeave);
    el.removeEventListener('pointerup', this.onPointerUp);
    el.removeEventListener('pointercancel', this.onPointerUp);
    el.removeEventListener('dblclick', this.onDoubleClick);
    el.removeEventListener('wheel', this.onWheel);
    el.removeEventListener('contextmenu', this.onContextMenu);
    window.removeEventListener('keydown', this.onKeyDown);
    this.orbitKeys.detach();
    this.unsubNightVision?.();
    this.unsubNightVision = null;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    cancelAnimationFrame(this.rafId);
    this.resizeObserver.disconnect();
    this.unbindEvents();

    this.groundedWorldLayer.dispose();
    this.celestialLayer.dispose();
    this.fleetLayer.dispose();
    disposeBackdrop(this.starfield);
    this.renderer.dispose();

    if (this.renderer.domElement.parentNode === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}

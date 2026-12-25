import * as THREE from 'three';
import type { GraphicsMode } from '../../store/viewStore';
import { nightVisionUniform } from '../shared/nightVision.ts';
import type {
  PlanetAtmoConfig,
  PlanetAtmoEntry,
  PoiType,
  TerrainBodyEntry,
  TerrainOceanConfig,
  TerrainPackIndex,
  UniverseSystemData,
} from '../../types/assets';
import { sharedAssetRequestManager } from '../shared/AssetRequestManager';
import {
  getQualityPreset,
  graphicsModeToPresetId,
} from '../shared/qualityPresets';
import { AtmosphereLayer } from '../terrain/AtmosphereLayer';
import { OceanLayer } from '../terrain/OceanLayer';
import { POI_TYPE_INFO, poiTypeOf } from '../shared/poiTaxonomy';
import { CircleBatch } from './circleBatch';
import {
  isGroundedPoi,
  isPoiDisclosed,
  shouldShowSurfacePoi,
  type PoiDisclosureInput,
} from './poiVisibility';
import { GATE_COLORS, PoiMarkerLayer, gateLookOf, type PoiMarker } from './PoiMarkerLayer';
import type { OccluderSphere } from './markerPicking';
import { resolveTerrainAssetUrl } from './groundedPoiHelpers';
import { bodyFixedToWorld, isSpinningBodyKind, type BodyFixedRef } from './bodyFrame';
import { bodyRotationAngle } from './bodyRotation';
import {
  clearSolarBodies,
  correctionForName,
  registerSolarBody,
  spinAngleDeg,
  sunPositionForSystem,
} from './solarTime';
import {
  parseSystemOverlay,
  resolveDayHours,
  type SystemOverlay,
} from './bodyOverlays';
import type {
  ExtendedCelestialBody,
  ExtendedPoiSummary,
  Float64Vec3,
} from './ReferenceFrameResolver';

export interface CelestialLayerVisibility {
  orbits: boolean;
  pois: boolean;
  surfacePois: boolean;
  zones: boolean;
}

export interface CelestialBodyRecord {
  data: ExtendedCelestialBody;
  worldPos: Float64Vec3;
  group: THREE.Group;
  pickMesh: THREE.Mesh | null;
  shaderMat: THREE.ShaderMaterial | null;
  atmoLayer: AtmosphereLayer | null;
  oceanLayer: OceanLayer | null;
  baseColor: THREE.Color;
  atmoColor: THREE.Color;
  textureLoadedUrl: string | null;
  lastFinalRadius: number;
  /** Distance to the camera in metres at the last update. */
  cameraDistance: number;
}

export interface PoiRecord extends PoiMarker {
  data: ExtendedPoiSummary;
  type: PoiType;
  worldPos: Float64Vec3;
  /** Fixed to the ground of its planet or moon and turning with it. The one answer for everyone. */
  grounded: boolean;
  /** Grounded and minor: hidden from orbit and on the far side. Landing zones stay visible. */
  isSurface: boolean;
  parentBody: CelestialBodyRecord | null;
  /** The marker was drawn this frame. */
  visibleNow: boolean;
  /** `color` as CSS, for labels. */
  cssColor: string;
  major: boolean;
  /** Offset from the parent body in its spin frame; null unless grounded. */
  bodyFixed: BodyFixedRef | null;
  parentDistance: number;
}

interface OrbitRecord {
  parentWorldPos: Float64Vec3;
  color: THREE.Color;
  opacity: number;
  radiusMeters: number;
  yOffsetMeters: number;
  /** Direction of the body on its orbit, where the circle starts. */
  startCos: number;
  startSin: number;
}

export interface BeltRecord {
  id: string;
  name: string;
  /** Parent body id (null when the belt orbits the star / has no body parent). */
  parentId: string | null;
  worldPos: Float64Vec3;
  points: THREE.Points;
  outerRadiusM: number;
}

const HOLO_VERTEX = /* glsl */ `
  #include <common>
  #include <logdepthbuf_pars_vertex>

  varying vec3 vNormal;
  varying vec3 vViewDir;
  varying vec2 vUv;

  void main() {
    vUv = uv;
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    vNormal = normalize(normalMatrix * normal);
    vViewDir = normalize(-mvPos.xyz);
    gl_Position = projectionMatrix * mvPos;
    #include <logdepthbuf_vertex>
  }
`;

const HOLO_FRAGMENT = /* glsl */ `
  #include <common>
  #include <logdepthbuf_pars_fragment>

  uniform vec3 uColor;
  uniform vec3 uAtmoColor;
  uniform float uTime;
  uniform float uSelected;

  varying vec3 vNormal;
  varying vec3 vViewDir;
  varying vec2 vUv;

  void main() {
    float ndotv = clamp(dot(normalize(vNormal), normalize(vViewDir)), 0.0, 1.0);
    float fresnel = pow(1.0 - ndotv, 2.2);

    // Latitude / longitude grid lines
    float latLines = abs(fract(vUv.y * 12.0 - 0.5) - 0.5) / fwidth(vUv.y * 12.0);
    float lonLines = abs(fract(vUv.x * 24.0 - 0.5) - 0.5) / fwidth(vUv.x * 24.0);
    float grid = 1.0 - min(min(latLines, lonLines), 1.0);

    // Subtle moving scanline
    float scan = 0.5 + 0.5 * sin(vUv.y * 90.0 - uTime * 2.2);
    float coreAlpha = 0.16 + grid * 0.45 + fresnel * 0.72 + scan * 0.04;

    vec3 col = mix(uColor * 0.45, uAtmoColor, fresnel * 0.8 + grid * 0.35);
    col += vec3(0.18, 0.32, 0.45) * uSelected * (0.4 + fresnel * 0.6);

    gl_FragColor = vec4(col, clamp(coreAlpha, 0.14, 0.94));
    #include <colorspace_fragment>
    #include <logdepthbuf_fragment>
  }
`;

const SURFACE_VERTEX = /* glsl */ `
  #include <common>
  #include <logdepthbuf_pars_vertex>

  varying vec3 vWorldNormal;
  varying vec3 vViewDir;
  varying vec2 vUv;

  void main() {
    vUv = uv;
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    vWorldNormal = normalize(mat3(modelMatrix) * normal);
    // World-space view direction so it matches vWorldNormal (a view-space V gave a wrong N·V,
    // which clamped the rim term to 1 across the far hemisphere and painted a flat band).
    vViewDir = normalize(cameraPosition - (modelMatrix * vec4(position, 1.0)).xyz);
    gl_Position = projectionMatrix * mvPos;
    #include <logdepthbuf_vertex>
  }
`;

const SURFACE_FRAGMENT = /* glsl */ `
  #include <common>
  #include <logdepthbuf_pars_fragment>

  uniform vec3 uColor;
  uniform vec3 uAtmoColor;
  uniform vec3 uSunDir;
  uniform float uNightVision;
  uniform sampler2D uMap;
  uniform float uHasMap;
  uniform float uSelected;

  varying vec3 vWorldNormal;
  varying vec3 vViewDir;
  varying vec2 vUv;

  float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  float valueNoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    float a = hash21(i);
    float b = hash21(i + vec2(1.0, 0.0));
    float c = hash21(i + vec2(0.0, 1.0));
    float d = hash21(i + vec2(1.0, 1.0));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
  }

  void main() {
    vec3 n = normalize(vWorldNormal);
    vec3 L = normalize(uSunDir);
    float ndotl = dot(n, L);

    // Soft terminator: wrapped falloff across the day/night line (no hard cut)
    float wrapL = clamp((ndotl + 0.2) / 1.2, 0.0, 1.0);
    float term = wrapL * wrapL * (3.0 - 2.0 * wrapL);
    float dayAmt = 0.55 * term + 0.45 * max(ndotl, 0.0);
    dayAmt = mix(dayAmt, max(dayAmt, 0.62), uNightVision);

    // Procedural fallback: banded, mottled surface when no texture is loaded
    float band = 0.5 + 0.5 * sin(vUv.y * 18.0 + sin(vUv.x * 12.0) * 0.65);
    float mottle = valueNoise(vUv * vec2(64.0, 32.0)) * 0.6 + valueNoise(vUv * vec2(160.0, 80.0)) * 0.4;
    vec3 procColor = uColor * mix(0.6, 1.1, band) * mix(0.85, 1.12, mottle);
    vec3 texColor = texture2D(uMap, vUv).rgb;
    vec3 albedo = mix(procColor, texColor, uHasMap);

    // Dim cool nightside keeps the planet readable without a flat ambient wash
    vec3 nightLight = albedo * vec3(0.42, 0.56, 0.86) * 0.05;
    vec3 lit = nightLight + albedo * dayAmt * 0.95;

    // Subtle atmospheric rim: brighter on the sunlit limb, nearly absent at night
    float ndotv = clamp(dot(n, normalize(vViewDir)), 0.0, 1.0);
    float rim = pow(1.0 - ndotv, 3.2);
    vec3 atmo = uAtmoColor * rim * (0.05 + 0.28 * smoothstep(-0.1, 0.6, ndotl));

    // Subtle selection highlight rim
    vec3 selRim = vec3(0.22, 0.74, 0.97) * rim * uSelected * 0.85;

    gl_FragColor = vec4(lit + atmo + selRim, 1.0);
    #include <colorspace_fragment>
    #include <logdepthbuf_fragment>
  }
`;

const STAR_VERTEX = /* glsl */ `
  #include <common>
  #include <logdepthbuf_pars_vertex>

  varying vec3 vNormal;
  varying vec3 vViewDir;
  varying vec2 vUv;

  void main() {
    vUv = uv;
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    vNormal = normalize(normalMatrix * normal);
    vViewDir = normalize(-mvPos.xyz);
    gl_Position = projectionMatrix * mvPos;
    #include <logdepthbuf_vertex>
  }
`;

const STAR_FRAGMENT = /* glsl */ `
  #include <common>
  #include <logdepthbuf_pars_fragment>

  uniform vec3 uColor;
  uniform vec3 uCoronaColor;
  uniform float uTime;

  varying vec3 vNormal;
  varying vec3 vViewDir;
  varying vec2 vUv;

  void main() {
    float ndotv = clamp(dot(normalize(vNormal), normalize(vViewDir)), 0.0, 1.0);
    float pulse = 0.94 + 0.06 * sin(uTime * 1.8 + vUv.y * 24.0);
    vec3 core = mix(uCoronaColor, vec3(1.0, 0.98, 0.90), pow(ndotv, 0.7));
    vec3 col = mix(uColor, core, 0.75) * pulse;
    gl_FragColor = vec4(col, 1.0);
    #include <colorspace_fragment>
    #include <logdepthbuf_fragment>
  }
`;

interface TerrainBodyMeta {
  bodyId?: string;
  scaleH?: number;
  minTerrainHeightKm?: number;
  maxTerrainHeightKm?: number;
  heightmap?: {
    format?: string;
    width: number;
    height: number;
    byteOffset: number;
    byteLength: number;
  };
  splatMap?: {
    format?: string;
    width: number;
    height: number;
    byteOffset: number;
    byteLength: number;
  };
}

function buildTerrainDataTexture(
  meta: TerrainBodyMeta,
  buffer: ArrayBuffer,
  body: ExtendedCelestialBody,
  ocean: TerrainOceanConfig | undefined,
  baseColor: THREE.Color,
): THREE.DataTexture | null {
  const hm = meta.heightmap;
  if (!hm || hm.width < 2 || hm.height < 2) return null;
  if (hm.byteOffset + hm.byteLength > buffer.byteLength) return null;

  const srcW = hm.width;
  const srcH = hm.height;
  const stride = Math.max(1, Math.floor(Math.max(srcW, srcH) / 512));
  const dstW = Math.max(2, Math.floor(srcW / stride));
  const dstH = Math.max(2, Math.floor(srcH / stride));

  const hmView = new DataView(buffer, hm.byteOffset, hm.byteLength);
  const heights = new Float32Array(dstW * dstH);

  let minH = 1;
  let maxH = 0;
  for (let y = 0; y < dstH; y++) {
    const sy = Math.min(srcH - 1, y * stride);
    for (let x = 0; x < dstW; x++) {
      const sx = Math.min(srcW - 1, x * stride);
      const v = hmView.getUint16((sy * srcW + sx) * 2, true) / 65535;
      heights[y * dstW + x] = v;
      if (v < minH) minH = v;
      if (v > maxH) maxH = v;
    }
  }
  const hSpan = Math.max(0.001, maxH - minH);

  const sp = meta.splatMap;
  const hasSplat =
    sp != null &&
    sp.width === srcW &&
    sp.height === srcH &&
    sp.byteOffset + sp.byteLength <= buffer.byteLength;
  const splatBytes = hasSplat ? new Uint8Array(buffer, sp.byteOffset, sp.byteLength) : null;

  const minKm = Number.isFinite(meta.minTerrainHeightKm) ? (meta.minTerrainHeightKm as number) : 0;
  const maxKm = Number.isFinite(meta.maxTerrainHeightKm) ? (meta.maxTerrainHeightKm as number) : 4;
  const kmSpan = Math.max(0.001, maxKm - minKm);
  const hasOcean = ocean != null;
  const oceanFrozen = Boolean(ocean?.frozen);
  const oceanThreshold = hasOcean
    ? Math.min(0.6, Math.max(0.05, ((ocean?.level ?? 0) - minKm) / kmSpan))
    : -1;

  const idLower = (body.id ?? '').toLowerCase();
  const isGasGiant = idLower === 'stanton2';
  const isArid = idLower === 'stanton1' || idLower.startsWith('pyro');
  const isUrban = idLower === 'stanton3';
  const isFrozenWorld = idLower === 'stanton4' || idLower === 'stanton4c' || oceanFrozen;

  const rgba = new Uint8Array(dstW * dstH * 4);
  const br = baseColor.r;
  const bg = baseColor.g;
  const bb = baseColor.b;

  for (let y = 0; y < dstH; y++) {
    const yUp = Math.max(0, y - 1);
    const yDn = Math.min(dstH - 1, y + 1);
    for (let x = 0; x < dstW; x++) {
      const idx = y * dstW + x;
      const hNorm = (heights[idx] - minH) / hSpan;

      // Central-difference hillshade for crisp continents, ridges & craters
      const xL = (x - 1 + dstW) % dstW;
      const xR = (x + 1) % dstW;
      const dx = (heights[y * dstW + xR] - heights[y * dstW + xL]) / hSpan;
      const dy = (heights[yDn * dstW + x] - heights[yUp * dstW + x]) / hSpan;
      const shade = Math.min(1.14, Math.max(0.74, 0.96 + (-dx * 0.55 - dy * 0.45) * 3.0));

      let splatFactor = 0.5;
      if (splatBytes) {
        const sy = Math.min(srcH - 1, y * stride);
        const sx = Math.min(srcW - 1, x * stride);
        splatFactor = splatBytes[(sy * srcW + sx) * 4 + 2] / 255;
      }

      let r = br;
      let g = bg;
      let b = bb;

      if (isGasGiant) {
        const latBand = 0.5 + 0.5 * Math.sin((y / dstH) * Math.PI * 10 + hNorm * 3.5);
        r = 0.72 * latBand + 0.46 * (1 - latBand);
        g = 0.62 * latBand + 0.49 * (1 - latBand);
        b = 0.56 * latBand + 0.58 * (1 - latBand);
      } else if (hasOcean && hNorm <= oceanThreshold) {
        const depth = Math.max(0, Math.min(1, hNorm / Math.max(0.01, oceanThreshold)));
        if (oceanFrozen) {
          r = 0.58 + depth * 0.24;
          g = 0.72 + depth * 0.20;
          b = 0.84 + depth * 0.14;
        } else {
          r = 0.05 + depth * 0.10;
          g = 0.16 + depth * 0.24;
          b = 0.30 + depth * 0.28;
        }
      } else {
        const landT = hasOcean
          ? Math.max(0, Math.min(1, (hNorm - oceanThreshold) / Math.max(0.01, 1 - oceanThreshold)))
          : hNorm;
        const bio = (splatFactor - 0.5) * 0.22;

        if (isFrozenWorld) {
          // Slate lowlands blending into bright snow/ice peaks
          r = 0.30 + landT * 0.62 + bio * 0.5;
          g = 0.38 + landT * 0.56 + bio * 0.5;
          b = 0.46 + landT * 0.50 + bio * 0.4;
        } else if (isUrban) {
          // Industrial slate/amber terrain
          r = 0.30 + landT * 0.34 + Math.max(0, bio) * 0.8;
          g = 0.28 + landT * 0.24 + bio * 0.3;
          b = 0.28 + landT * 0.18 - bio * 0.2;
        } else if (isArid) {
          // Warm ochre/rust/olive highlands
          r = 0.34 + landT * 0.42 + bio * 0.6;
          g = 0.26 + landT * 0.30 + bio * 0.4;
          b = 0.18 + landT * 0.20 + bio * 0.2;
        } else {
          // Rocky cratered moon regolith tinted toward body color
          const lum = 0.34 + landT * 0.52 + bio * 0.5;
          r = br * 0.55 + lum * 0.55;
          g = bg * 0.55 + lum * 0.55;
          b = bb * 0.55 + lum * 0.55;
        }
      }

      const o = idx * 4;
      rgba[o] = Math.round(Math.min(1, Math.max(0, r * shade)) * 255);
      rgba[o + 1] = Math.round(Math.min(1, Math.max(0, g * shade)) * 255);
      rgba[o + 2] = Math.round(Math.min(1, Math.max(0, b * shade)) * 255);
      rgba[o + 3] = 255;
    }
  }

  const tex = new THREE.DataTexture(rgba, dstW, dstH, THREE.RGBAFormat);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = TEXTURE_ANISOTROPY;
  tex.needsUpdate = true;
  return tex;
}

function createStarGlowTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const half = size / 2;
    const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
    grad.addColorStop(0.0, 'rgba(255, 250, 225, 1.0)');
    grad.addColorStop(0.22, 'rgba(251, 191, 36, 0.78)');
    grad.addColorStop(0.55, 'rgba(245, 158, 11, 0.22)');
    grad.addColorStop(1.0, 'rgba(245, 158, 11, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

function seededRandom(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

// Requested anisotropy; three.js clamps it to the GPU maximum.
const TEXTURE_ANISOTROPY = 8;
const ATMO_VISIBLE_DIST_MULT = 28;
const OCEAN_VISIBLE_DIST_MULT = 16;
/** Radar zone circle around a planet or moon, in displayed radii. */
const ZONE_RADII = 2.15;

export class CelestialLayer {
  public readonly root = new THREE.Group();

  private bodies = new Map<string, CelestialBodyRecord>();
  private pois = new Map<string, PoiRecord>();
  private allBodiesCache: CelestialBodyRecord[] | null = null;
  private allPoisCache: PoiRecord[] | null = null;
  private orbits: OrbitRecord[] = [];
  private orbitLines: CircleBatch | null = null;
  private zoneBodies: CelestialBodyRecord[] = [];
  private zoneLines: CircleBatch | null = null;
  private poiMarkers: PoiMarkerLayer | null = null;
  private poiFilter: ReadonlySet<string> | null = null;
  /** POIs passing every visibility rule this frame; array reused between frames. */
  private readonly visiblePois: PoiRecord[] = [];
  private readonly disclosure: PoiDisclosureInput = {
    major: false,
    selected: false,
    inFilter: null,
    parentSelected: false,
    bodyRadiusMeters: 0,
    bodyDistanceMeters: 0,
    poiDistanceMeters: 0,
    systemRadiusMeters: 0,
  };
  private belts: BeltRecord[] = [];
  private systemId = '';
  private overlay: SystemOverlay | null = null;
  private dayHoursByBody = new Map<string, number>();
  private bodyAngles = new Map<string, number>();
  // Sphere poles are local +Y, which is game +Z (north) in the Y-up frame; bodies spin about +Y.
  // Body meshes: local +Y is the north pole and it stays on world +Y (game +Z), so no extra tilt.
  // Game spin axis (SC +Z) in the builder's Y-up frame.
  private readonly gameZAxis = new THREE.Vector3(0, 1, 0);
  private starWorldPos: Float64Vec3 = { x: 0, y: 0, z: 0 };
  private starGlowSprite: THREE.Sprite | null = null;
  private starGlowTexture: THREE.CanvasTexture | null = null;

  private sharedSphereGeo = new THREE.SphereGeometry(1, 48, 32);
  private fallbackTexture = new THREE.DataTexture(
    new Uint8Array([128, 160, 192, 255]),
    1,
    1,
  );

  private textureLoader = new THREE.TextureLoader().setCrossOrigin('anonymous');
  private textureCache = new Map<string, THREE.Texture>();
  private textureAbortController = new AbortController();
  private atmoConfig: PlanetAtmoConfig | null = null;
  private atmoConfigBaseUrl: string | null = null;
  private atmoConfigPending = false;
  private terrainIndex: TerrainPackIndex | null = null;
  private terrainIndexBaseUrl: string | null = null;
  private terrainIndexPending = false;
  private sunDirScratch = new THREE.Vector3(1, 0, 0);
  private sunPosScratch = { x: 0, y: 0, z: 0 };

  private assetBaseUrl = '/map-assets';
  private graphicsMode: GraphicsMode = 'standard';
  private visibility: CelestialLayerVisibility = {
    orbits: true,
    pois: true,
    surfacePois: true,
    zones: true,
  };
  private systemBoundsRadiusMeters = 25_000_000_000;

  constructor() {
    this.root.name = 'CelestialLayer';
    this.fallbackTexture.colorSpace = THREE.SRGBColorSpace;
    this.fallbackTexture.needsUpdate = true;
  }

  public setSystem(
    system: UniverseSystemData | null,
    assetBaseUrl: string,
    graphicsMode: GraphicsMode,
  ): void {
    this.clearSystemObjects();
    this.assetBaseUrl = assetBaseUrl.replace(/\/+$/, '');
    this.graphicsMode = graphicsMode;
    this.starWorldPos = { x: 0, y: 0, z: 0 };
    this.systemBoundsRadiusMeters = 25_000_000_000;
    this.systemId = system?.id ?? '';
    this.overlay = null;

    if (!system) return;

    const allBodies: ExtendedCelestialBody[] = [];
    if (system.star) {
      allBodies.push(system.star as ExtendedCelestialBody);
    }
    for (const b of system.bodies) {
      allBodies.push(b as ExtendedCelestialBody);
    }

    const bodyPosMap = new Map<string, Float64Vec3>();
    for (const b of allBodies) {
      const pos: Float64Vec3 = {
        x: Number(b.position?.x ?? 0),
        y: Number(b.position?.y ?? 0),
        z: Number(b.position?.z ?? 0),
      };
      bodyPosMap.set(b.id, pos);
      if (b.kind === 'star') {
        this.starWorldPos = pos;
      }
      const dist = Math.hypot(pos.x, pos.y, pos.z) + (b.orbitRadiusMeters ?? 0);
      if (dist > this.systemBoundsRadiusMeters) {
        this.systemBoundsRadiusMeters = dist;
      }
    }

    for (const body of allBodies) {
      if (body.kind === 'asteroidBelt') {
        this.addAsteroidBelt(body, bodyPosMap);
      } else if (body.kind === 'star') {
        this.addStar(body);
      } else {
        this.addPlanetOrMoon(body, bodyPosMap);
      }
    }

    const pois = (system.pois ?? []) as ExtendedPoiSummary[];
    for (const poi of pois) {
      this.addPoi(poi);
    }

    this.buildBatches();
    this.applyVisibility();
    this.refreshDayHours();
    this.ensureOverlayLoaded(system.id, this.assetBaseUrl);

    if (this.graphicsMode !== 'holo') {
      const preset = getQualityPreset(graphicsModeToPresetId(this.graphicsMode));
      if (preset.atmoEnabled) {
        this.ensureAtmoConfigLoaded();
        this.attachAtmoLayersForAllBodies();
      }
      if (this.hasBodyNeedingTerrainTexture()) {
        this.ensureTerrainIndexLoaded();
        this.loadTerrainTexturesForAllBodies();
      }
    }
  }

  public setGraphicsMode(mode: GraphicsMode): void {
    if (this.graphicsMode === mode) return;
    const prevMode = this.graphicsMode;
    this.graphicsMode = mode;
    const preset = getQualityPreset(graphicsModeToPresetId(mode));
    const surfaceModeChanged = (prevMode === 'holo') !== (mode === 'holo');

    for (const rec of this.bodies.values()) {
      if (rec.data.kind === 'star' || !rec.pickMesh) continue;

      if (surfaceModeChanged) {
        const oldMat = rec.shaderMat;
        const newMat = this.createBodyMaterial(rec.data, rec.baseColor, rec.atmoColor);
        rec.pickMesh.material = newMat;
        rec.shaderMat = newMat;
        rec.textureLoadedUrl = null;
        if (oldMat) oldMat.dispose();
      }

      if (mode === 'holo') {
        this.disposeBodyLayers(rec);
      } else {
        this.maybeLoadBodyTexture(rec);
        if (preset.atmoEnabled) {
          this.maybeAttachOceanLayer(rec);
        } else {
          this.disposeBodyLayers(rec);
        }
      }
    }

    if (mode !== 'holo') {
      if (preset.atmoEnabled) {
        this.ensureAtmoConfigLoaded();
        this.attachAtmoLayersForAllBodies();
      }
      if (this.hasBodyNeedingTerrainTexture()) {
        this.ensureTerrainIndexLoaded();
        this.loadTerrainTexturesForAllBodies();
      }
    }
  }

  public setVisibility(vis: Partial<CelestialLayerVisibility>): void {
    this.visibility = { ...this.visibility, ...vis };
    this.applyVisibility();
  }

  private applyVisibility(): void {
    if (this.orbitLines) this.orbitLines.line.visible = this.visibility.orbits;
    if (this.zoneLines) this.zoneLines.line.visible = this.visibility.zones;
    for (const belt of this.belts) {
      belt.points.visible = this.visibility.orbits;
    }
    // POIs re-read the toggles on every update.
  }

  /**
   * null = default progressive disclosure. A set = only those POI ids, from any distance.
   * Cleared by setSystem.
   */
  public setPoiFilter(poiIds: ReadonlySet<string> | null): void {
    this.poiFilter = poiIds;
  }

  /** Everything that is drawn with one call per kind, sized once per system. */
  private buildBatches(): void {
    if (this.orbits.length > 0) {
      this.orbitLines = new CircleBatch(this.orbits);
      this.root.add(this.orbitLines.line);
    }
    if (this.zoneBodies.length > 0) {
      this.zoneLines = new CircleBatch(
        this.zoneBodies.map((rec) => ({
          color: rec.atmoColor,
          opacity: rec.data.kind === 'moon' ? 0.24 : 0.34,
        })),
      );
      this.root.add(this.zoneLines.line);
    }
    if (this.pois.size > 0) {
      const gates = this.getAllPois().filter((poi) => poi.gate !== null).length;
      this.poiMarkers = new PoiMarkerLayer(this.pois.size, gates);
      this.root.add(this.poiMarkers.root);
    }
  }

  private addStar(body: ExtendedCelestialBody): void {
    const worldPos: Float64Vec3 = {
      x: Number(body.position?.x ?? 0),
      y: Number(body.position?.y ?? 0),
      z: Number(body.position?.z ?? 0),
    };
    const baseColor = new THREE.Color(body.color ?? '#fbbf24');
    const atmoColor = new THREE.Color(body.atmosphereColor ?? '#f59e0b');

    const group = new THREE.Group();
    group.name = `star:${body.id}`;

    const starMat = new THREE.ShaderMaterial({
      vertexShader: STAR_VERTEX,
      fragmentShader: STAR_FRAGMENT,
      uniforms: {
        uColor: { value: baseColor },
        uCoronaColor: { value: atmoColor },
        uTime: { value: 0 },
      },
    });

    const mesh = new THREE.Mesh(this.sharedSphereGeo, starMat);
    mesh.userData = { kind: 'body', id: body.id, name: body.name };
    group.add(mesh);

    if (!this.starGlowTexture) {
      this.starGlowTexture = createStarGlowTexture();
    }
    const spriteMat = new THREE.SpriteMaterial({
      map: this.starGlowTexture,
      color: atmoColor,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const sprite = new THREE.Sprite(spriteMat);
    sprite.scale.set(5.2, 5.2, 1);
    group.add(sprite);
    this.starGlowSprite = sprite;

    const light = new THREE.PointLight(0xfff5dc, 2.2, 0, 0);
    group.add(light);

    this.root.add(group);
    this.bodies.set(body.id, {
      data: body,
      worldPos,
      group,
      pickMesh: mesh,
      shaderMat: starMat,
      atmoLayer: null,
      oceanLayer: null,
      baseColor,
      atmoColor,
      textureLoadedUrl: null,
      lastFinalRadius: 1,
      cameraDistance: Infinity,
    });
    this.allBodiesCache = null;
  }

  private addPlanetOrMoon(
    body: ExtendedCelestialBody,
    bodyPosMap: Map<string, Float64Vec3>,
  ): void {
    const worldPos: Float64Vec3 = {
      x: Number(body.position?.x ?? 0),
      y: Number(body.position?.y ?? 0),
      z: Number(body.position?.z ?? 0),
    };
    const baseColor = new THREE.Color(
      body.color ?? (body.kind === 'moon' ? '#94a3b8' : '#38bdf8'),
    );
    const atmoColor = new THREE.Color(body.atmosphereColor ?? '#38bdf8');

    const group = new THREE.Group();
    group.name = `body:${body.id}`;

    const mat = this.createBodyMaterial(body, baseColor, atmoColor);
    const mesh = new THREE.Mesh(this.sharedSphereGeo, mat);
    mesh.userData = { kind: 'body', id: body.id, name: body.name };
    group.add(mesh);

    this.root.add(group);

    const rec: CelestialBodyRecord = {
      data: body,
      worldPos,
      group,
      pickMesh: mesh,
      shaderMat: mat,
      atmoLayer: null,
      oceanLayer: null,
      baseColor,
      atmoColor,
      textureLoadedUrl: null,
      lastFinalRadius: 1,
      cameraDistance: Infinity,
    };
    this.bodies.set(body.id, rec);
    this.zoneBodies.push(rec);
    this.allBodiesCache = null;

    if (this.graphicsMode !== 'holo') {
      this.maybeLoadBodyTexture(rec);
      if (getQualityPreset(graphicsModeToPresetId(this.graphicsMode)).atmoEnabled) {
        this.maybeAttachOceanLayer(rec);
      }
    }

    // Orbital ring around parent body (or star)
    const parentPos =
      (body.parentId ? bodyPosMap.get(body.parentId) : undefined) ??
      this.starWorldPos;
    const dx = worldPos.x - parentPos.x;
    const dz = worldPos.z - parentPos.z;
    const orbitRadius =
      body.orbitRadiusMeters && body.orbitRadiusMeters > 0
        ? body.orbitRadiusMeters
        : Math.hypot(dx, dz);

    if (orbitRadius > 0) {
      const flatDist = Math.hypot(dx, dz);
      this.orbits.push({
        parentWorldPos: parentPos,
        color: new THREE.Color(body.kind === 'moon' ? 0x94a3b8 : 0x7dd3fc),
        opacity: body.kind === 'moon' ? 0.12 : 0.17,
        radiusMeters: orbitRadius,
        yOffsetMeters: worldPos.y - parentPos.y,
        startCos: flatDist > 0 ? dx / flatDist : 1,
        startSin: flatDist > 0 ? dz / flatDist : 0,
      });
    }
  }

  private addAsteroidBelt(
    body: ExtendedCelestialBody,
    bodyPosMap: Map<string, Float64Vec3>,
  ): void {
    const parentPos =
      (body.parentId ? bodyPosMap.get(body.parentId) : undefined) ??
      this.starWorldPos;
    const centerRadius = body.orbitRadiusMeters ?? 15_000_000_000;
    const halfWidth = (body.radiusMeters || centerRadius * 0.08) * 0.5;
    const innerR = body.innerRadiusMeters ?? Math.max(1_000_000, centerRadius - halfWidth);
    const outerR = body.outerRadiusMeters ?? centerRadius + halfWidth;
    this.addBelt(
      body.id,
      body.name || body.id,
      parentPos,
      innerR,
      outerR,
      (outerR - innerR) * 0.12,
      1,
      body.color ?? '#94a3b8',
      body.parentId ?? null,
    );
  }

  /** One Points draw call per belt. Positions are metres relative to the parent body centre. */
  private addBelt(
    id: string,
    name: string,
    parentPos: Float64Vec3,
    innerR: number,
    outerR: number,
    heightM: number,
    density: number,
    colorHex: string,
    parentId: string | null,
  ): void {
    const count = Math.round(Math.min(8000, Math.max(400, 2400 * density)));
    const positions = new Float32Array(count * 3);
    const colors = new Float32Array(count * 3);
    const rand = seededRandom(
      id.split('').reduce((acc, ch) => acc * 31 + ch.charCodeAt(0), 17),
    );
    const baseCol = new THREE.Color(colorHex);
    const inner2 = innerR * innerR;
    const span2 = outerR * outerR - inner2;

    for (let i = 0; i < count; i++) {
      const angle = rand() * Math.PI * 2;
      // sqrt keeps the particle density uniform across the annulus
      const r = Math.sqrt(inner2 + span2 * rand());
      positions[i * 3] = Math.cos(angle) * r;
      positions[i * 3 + 1] = (rand() - 0.5) * heightM;
      positions[i * 3 + 2] = Math.sin(angle) * r;

      const shade = 0.6 + rand() * 0.6;
      colors[i * 3] = Math.min(1, baseCol.r * shade);
      colors[i * 3 + 1] = Math.min(1, baseCol.g * shade);
      colors[i * 3 + 2] = Math.min(1, baseCol.b * shade);
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));

    const mat = new THREE.PointsMaterial({
      size: 2.2,
      sizeAttenuation: false,
      vertexColors: true,
      transparent: true,
      opacity: 0.58,
      depthWrite: false,
    });

    const points = new THREE.Points(geo, mat);
    points.name = `belt:${id}`;
    this.root.add(points);

    this.belts.push({
      id,
      name,
      parentId,
      worldPos: parentPos,
      points,
      outerRadiusM: outerR,
    });
  }

  private disposeBelt(belt: BeltRecord): void {
    belt.points.geometry.dispose();
    (belt.points.material as THREE.Material).dispose();
    this.root.remove(belt.points);
  }

  private addPoi(poi: ExtendedPoiSummary): void {
    const worldPos: Float64Vec3 = {
      x: Number(poi.position?.x ?? 0),
      y: Number(poi.position?.y ?? 0),
      z: Number(poi.position?.z ?? 0),
    };
    const type = poiTypeOf(poi);
    const { color: typeColor, major } = POI_TYPE_INFO[type];
    const gate = type === 'jumpGate' ? gateLookOf(poi) : null;
    const cssColor = gate && gate !== 'unknown' ? GATE_COLORS[gate] : typeColor;

    const parentBody = poi.parentBodyId
      ? (this.bodies.get(poi.parentBodyId) ?? null)
      : null;
    const grounded = isGroundedPoi(poi, parentBody?.data);
    const offset = {
      x: worldPos.x - (parentBody?.worldPos.x ?? 0),
      y: worldPos.y - (parentBody?.worldPos.y ?? 0),
      z: worldPos.z - (parentBody?.worldPos.z ?? 0),
    };

    this.pois.set(poi.id, {
      data: poi,
      type,
      worldPos,
      grounded,
      isSurface: grounded && !major,
      parentBody,
      visibleNow: false,
      color: new THREE.Color(cssColor),
      cssColor,
      major,
      gate,
      exitDir: gate && poi.gateTargetSystemId ? this.outwardDir(worldPos) : null,
      bodyFixed:
        grounded && parentBody
          ? { bodyId: parentBody.data.id, center: parentBody.worldPos, local: offset }
          : null,
      parentDistance: parentBody ? Math.hypot(offset.x, offset.y, offset.z) : 0,
      view: { x: 0, y: 0, z: 0 },
      viewDist: 0,
    });
    this.allPoisCache = null;
  }

  /** Away from the star. Packs do not say where other systems lie, so "out" stands for the exit. */
  private outwardDir(worldPos: Float64Vec3): Float64Vec3 | null {
    const x = worldPos.x - this.starWorldPos.x;
    const y = worldPos.y - this.starWorldPos.y;
    const z = worldPos.z - this.starWorldPos.z;
    const len = Math.hypot(x, y, z);
    return len > 0 ? { x: x / len, y: y / len, z: z / len } : null;
  }

  private createBodyMaterial(
    _body: ExtendedCelestialBody,
    baseColor: THREE.Color,
    atmoColor: THREE.Color,
  ): THREE.ShaderMaterial {
    if (this.graphicsMode === 'holo') {
      return new THREE.ShaderMaterial({
        vertexShader: HOLO_VERTEX,
        fragmentShader: HOLO_FRAGMENT,
        transparent: true,
        depthWrite: true,
        uniforms: {
          uColor: { value: baseColor.clone() },
          uAtmoColor: { value: atmoColor.clone() },
          uTime: { value: 0 },
          uSelected: { value: 0 },
        },
      });
    }

    return new THREE.ShaderMaterial({
      vertexShader: SURFACE_VERTEX,
      fragmentShader: SURFACE_FRAGMENT,
      uniforms: {
        uColor: { value: baseColor.clone() },
        uAtmoColor: { value: atmoColor.clone() },
        uSunDir: { value: new THREE.Vector3(1, 0, 0) },
        uNightVision: nightVisionUniform,
        uMap: { value: this.fallbackTexture },
        uHasMap: { value: 0 },
        uSelected: { value: 0 },
      },
    });
  }

  private resolveTexturePath(body: ExtendedCelestialBody): string | null {
    const raw =
      this.graphicsMode === 'low-res'
        ? (body.textures?.lowRes ?? body.texturePath ?? body.textureUrl)
        : (body.textures?.standard ?? body.texturePath ?? body.textureUrl);

    if (!raw || typeof raw !== 'string' || !raw.trim()) return null;
    const trimmed = raw.trim();
    if (trimmed.startsWith('http://') || trimmed.startsWith('https://') || trimmed.startsWith('/')) {
      return trimmed;
    }
    return `${this.assetBaseUrl}/${trimmed.replace(/^\/+/, '')}`;
  }

  private maybeLoadBodyTexture(rec: CelestialBodyRecord): void {
    const url = this.resolveTexturePath(rec.data);
    if (!url || rec.textureLoadedUrl === url || !rec.shaderMat) return;
    rec.textureLoadedUrl = url;

    const cached = this.textureCache.get(url);
    if (cached) {
      if (rec.shaderMat.uniforms.uMap) {
        rec.shaderMat.uniforms.uMap.value = cached;
        rec.shaderMat.uniforms.uHasMap.value = 1;
      }
      return;
    }

    // Single request: TextureLoader fetches the image directly (no ArrayBuffer/Blob round trip).
    // Results are cached per URL; a result that arrives after a system change is cached but not applied.
    const signal = this.textureAbortController.signal;
    this.textureLoader.load(
      url,
      (tex) => {
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.wrapS = THREE.RepeatWrapping;
        tex.wrapT = THREE.ClampToEdgeWrapping;
        tex.generateMipmaps = true;
        tex.minFilter = THREE.LinearMipmapLinearFilter;
        tex.magFilter = THREE.LinearFilter;
        tex.anisotropy = TEXTURE_ANISOTROPY;
        tex.needsUpdate = true;
        this.textureCache.set(url, tex);
        if (
          !signal.aborted &&
          this.graphicsMode !== 'holo' &&
          rec.shaderMat &&
          rec.shaderMat.uniforms.uMap
        ) {
          rec.shaderMat.uniforms.uMap.value = tex;
          rec.shaderMat.uniforms.uHasMap.value = 1;
        }
      },
      undefined,
      () => {
        // Missing texture falls back cleanly to the procedural surface shader
      },
    );
  }

  private disposeBodyLayers(rec: CelestialBodyRecord): void {
    if (rec.atmoLayer) {
      rec.group.remove(rec.atmoLayer.mesh);
      rec.atmoLayer.dispose();
      rec.atmoLayer = null;
    }
    if (rec.oceanLayer) {
      rec.group.remove(rec.oceanLayer.mesh);
      rec.oceanLayer.dispose();
      rec.oceanLayer = null;
    }
  }

  private normalizeBodyKey(value: string | undefined): string {
    return (value ?? '').trim().toLowerCase();
  }

  private findAtmoEntry(body: ExtendedCelestialBody): PlanetAtmoEntry | null {
    const map = this.atmoConfig?.bodies;
    if (!map) return null;
    const idKey = this.normalizeBodyKey(body.id);
    const nameKey = this.normalizeBodyKey(body.name);
    for (const [k, entry] of Object.entries(map)) {
      const nk = this.normalizeBodyKey(k);
      if (nk && (nk === idKey || nk === nameKey)) {
        return entry;
      }
    }
    return null;
  }

  private computeOceanRadiusUnits(
    rec: CelestialBodyRecord,
    ocean: TerrainOceanConfig,
    planetRadiusUnits: number,
  ): number {
    const levelMeters = Number.isFinite(ocean.level) ? ocean.level : 0;
    const bodyRadiusMeters = Math.max(1, rec.data.radiusMeters || 1);
    return Math.max(0.001, planetRadiusUnits * (1 + levelMeters / bodyRadiusMeters));
  }

  private maybeAttachAtmoLayer(rec: CelestialBodyRecord): void {
    const preset = getQualityPreset(graphicsModeToPresetId(this.graphicsMode));
    if (!preset.atmoEnabled || rec.data.kind === 'star' || rec.atmoLayer) {
      return;
    }
    const entry = this.findAtmoEntry(rec.data);
    if (!entry) return;
    const resolvedEntry: PlanetAtmoEntry = {
      ...entry,
      radiusKm: entry.radiusKm ?? Math.max(1, rec.data.radiusMeters / 1000),
    };
    const layer = new AtmosphereLayer(resolvedEntry, Math.max(0.001, rec.lastFinalRadius));
    layer.mesh.visible = false;
    rec.group.add(layer.mesh);
    rec.atmoLayer = layer;
  }

  private hasBodyNeedingTerrainTexture(): boolean {
    for (const rec of this.bodies.values()) {
      if (rec.data.kind === 'star' || rec.data.kind === 'asteroidBelt') continue;
      if (!this.resolveTexturePath(rec.data)) return true;
    }
    return false;
  }

  private maybeAttachOceanLayer(rec: CelestialBodyRecord): void {
    const preset = getQualityPreset(graphicsModeToPresetId(this.graphicsMode));
    if (!preset.atmoEnabled || rec.data.kind === 'star' || rec.oceanLayer) {
      return;
    }
    if (this.resolveTexturePath(rec.data)) return;
    const ocean = (rec.data as ExtendedCelestialBody & { ocean?: TerrainOceanConfig }).ocean;
    if (!ocean) return;
    const planetRadius = Math.max(0.001, rec.lastFinalRadius);
    const oceanRadius = this.computeOceanRadiusUnits(rec, ocean, planetRadius);
    const layer = new OceanLayer(ocean, planetRadius, oceanRadius);
    layer.mesh.visible = false;
    rec.group.add(layer.mesh);
    rec.oceanLayer = layer;
  }

  private findTerrainEntry(body: ExtendedCelestialBody): TerrainBodyEntry | null {
    const map = this.terrainIndex?.bodies;
    if (!map) return null;
    const idKey = this.normalizeBodyKey(body.id);
    const nameKey = this.normalizeBodyKey(body.name);
    for (const [k, entry] of Object.entries(map)) {
      const nk = this.normalizeBodyKey(k);
      if (nk && (nk === idKey || nk === nameKey)) {
        return entry;
      }
    }
    return null;
  }

  private loadTerrainTexturesForAllBodies(): void {
    if (!this.terrainIndex || this.graphicsMode === 'holo') return;
    for (const rec of this.bodies.values()) {
      this.maybeLoadBodyTerrainTexture(rec);
    }
  }

  private maybeLoadBodyTerrainTexture(rec: CelestialBodyRecord): void {
    if (this.graphicsMode === 'holo' || rec.data.kind === 'star' || !rec.shaderMat) {
      return;
    }
    if (this.resolveTexturePath(rec.data)) return;

    const entry = this.findTerrainEntry(rec.data);
    if (!entry) return;
    const base = this.assetBaseUrl;
    const metaUrl = resolveTerrainAssetUrl(base, entry.json);
    const binUrl = resolveTerrainAssetUrl(base, entry.bin);
    const cacheKey = `terrain:${binUrl}`;
    if (rec.textureLoadedUrl === cacheKey) return;
    rec.textureLoadedUrl = cacheKey;

    const cached = this.textureCache.get(cacheKey);
    if (cached) {
      if (rec.shaderMat.uniforms.uMap) {
        rec.shaderMat.uniforms.uMap.value = cached;
        rec.shaderMat.uniforms.uHasMap.value = 1;
      }
      return;
    }

    const signal = this.textureAbortController.signal;

    Promise.all([
      sharedAssetRequestManager.fetchJson<TerrainBodyMeta>(metaUrl, { priority: 'low', signal }),
      sharedAssetRequestManager.fetchArrayBuffer(binUrl, { priority: 'low', signal }),
    ])
      .then(([meta, buffer]) => {
        if (signal.aborted || this.graphicsMode === 'holo' || !rec.shaderMat) return;
        const tex = buildTerrainDataTexture(meta, buffer, rec.data, entry.ocean, rec.baseColor);
        if (!tex) return;
        this.textureCache.set(cacheKey, tex);
        if (rec.shaderMat.uniforms.uMap) {
          rec.shaderMat.uniforms.uMap.value = tex;
          rec.shaderMat.uniforms.uHasMap.value = 1;
        }
      })
      .catch((err) => {
        if (signal.aborted && rec.textureLoadedUrl === cacheKey) {
          rec.textureLoadedUrl = null;
        } else if (!signal.aborted) {
          console.warn(
            `[CelestialLayer] Failed to load terrain texture for ${rec.data.id} (${metaUrl}, ${binUrl}):`,
            err,
          );
        }
        // Optional terrain heightmap; fall back cleanly to procedural terminator shader
      });
  }

  private ensureTerrainIndexLoaded(): void {
    const base = this.assetBaseUrl;
    if (this.terrainIndexBaseUrl === base) {
      return;
    }
    if (this.terrainIndexPending) return;
    this.terrainIndexBaseUrl = base;
    this.terrainIndex = null;
    this.terrainIndexPending = true;

    const signal = this.textureAbortController.signal;
    sharedAssetRequestManager
      .fetchJson<TerrainPackIndex>(`${base}/terrain/index.json`, {
        priority: 'low',
        signal,
      })
      .then((index) => {
        if (
          this.textureAbortController.signal !== signal ||
          signal.aborted ||
          this.terrainIndexBaseUrl !== base
        ) {
          return;
        }
        if (index && typeof index === 'object' && index.bodies) {
          this.terrainIndex = index;
          this.loadTerrainTexturesForAllBodies();
        }
      })
      .catch((err) => {
        if (
          this.textureAbortController.signal === signal &&
          signal.aborted &&
          this.terrainIndexBaseUrl === base
        ) {
          this.terrainIndexBaseUrl = null;
        } else if (!signal.aborted) {
          console.warn(
            `[CelestialLayer] Failed to load terrain index (${base}/terrain/index.json):`,
            err,
          );
        }
        // Optional terrain/index.json; fall back cleanly to procedural shader on 404/error
      })
      .finally(() => {
        if (this.textureAbortController.signal === signal) {
          this.terrainIndexPending = false;
        }
      });
  }

  private attachAtmoLayersForAllBodies(): void {
    const preset = getQualityPreset(graphicsModeToPresetId(this.graphicsMode));
    if (!this.atmoConfig || !preset.atmoEnabled) return;
    for (const rec of this.bodies.values()) {
      this.maybeAttachAtmoLayer(rec);
    }
  }

  private ensureAtmoConfigLoaded(): void {
    const base = this.assetBaseUrl;
    if (this.atmoConfigBaseUrl === base) {
      return;
    }
    if (this.atmoConfigPending) return;
    this.atmoConfigBaseUrl = base;
    this.atmoConfig = null;
    this.atmoConfigPending = true;

    const signal = this.textureAbortController.signal;
    sharedAssetRequestManager
      .fetchJson<PlanetAtmoConfig>(`${base}/planets/atmo.json`, {
        priority: 'low',
        signal,
      })
      .then((config) => {
        if (this.textureAbortController.signal !== signal || signal.aborted || this.atmoConfigBaseUrl !== base) {
          return;
        }
        if (config && typeof config === 'object' && config.bodies) {
          this.atmoConfig = config;
          this.attachAtmoLayersForAllBodies();
        }
      })
      .catch(() => {
        if (this.textureAbortController.signal === signal && signal.aborted && this.atmoConfigBaseUrl === base) {
          this.atmoConfigBaseUrl = null;
        }
        // Optional atmo.json; fall back cleanly to procedural shader on 404/error
      })
      .finally(() => {
        if (this.textureAbortController.signal === signal) {
          this.atmoConfigPending = false;
        }
      });
  }

  public update(
    cameraOrigin: Float64Vec3,
    worldScale: number,
    elapsedSec: number,
    selectedKind: 'body' | 'poi' | 'pilot' | null,
    selectedId: string | null,
    nowMs = Date.now(),
  ): void {
    for (const rec of this.bodies.values()) {
      const dx = rec.worldPos.x - cameraOrigin.x;
      const dy = rec.worldPos.y - cameraOrigin.y;
      const dz = rec.worldPos.z - cameraOrigin.z;
      const distMeters = Math.hypot(dx, dy, dz);
      rec.cameraDistance = distMeters;

      rec.group.position.set(dx * worldScale, dy * worldScale, dz * worldScale);

      const trueVisualRadius = Math.max(rec.data.radiusMeters, 1_000) * worldScale;
      const isStar = rec.data.kind === 'star';
      const minAngularFraction = isStar ? 0.026 : rec.data.kind === 'moon' ? 0.0085 : 0.014;
      const adaptiveMinRadius = distMeters * worldScale * minAngularFraction;
      const finalRadius = Math.max(trueVisualRadius, adaptiveMinRadius);
      rec.lastFinalRadius = finalRadius;

      if (rec.pickMesh) {
        rec.pickMesh.scale.setScalar(finalRadius);
        this.applyBodyOrientation(rec, nowMs);
      }

      if (isStar && this.starGlowSprite) {
        this.starGlowSprite.scale.set(finalRadius * 4.8, finalRadius * 4.8, 1);
      }

      // Lighting uses the sun position (Stanton: offset from the star centre); orbits do not.
      const sunPos = this.sunPos(this.sunPosScratch);
      const sx = sunPos.x - rec.worldPos.x;
      const sy = sunPos.y - rec.worldPos.y;
      const sz = sunPos.z - rec.worldPos.z;
      const sLen = Math.hypot(sx, sy, sz) || 1;
      this.sunDirScratch.set(sx / sLen, sy / sLen, sz / sLen);

      const camDist = distMeters * worldScale;
      if (rec.atmoLayer) {
        const showAtmo = camDist <= finalRadius * ATMO_VISIBLE_DIST_MULT;
        if (rec.atmoLayer.mesh.visible !== showAtmo) {
          rec.atmoLayer.mesh.visible = showAtmo;
        }
        if (showAtmo) {
          rec.atmoLayer.update(this.sunDirScratch, finalRadius);
        }
      }
      if (rec.oceanLayer) {
        const showOcean = camDist < finalRadius * OCEAN_VISIBLE_DIST_MULT;
        if (rec.oceanLayer.mesh.visible !== showOcean) {
          rec.oceanLayer.mesh.visible = showOcean;
        }
        if (showOcean) {
          const ocean = (rec.data as ExtendedCelestialBody & { ocean?: TerrainOceanConfig }).ocean;
          const oceanRadius = ocean
            ? this.computeOceanRadiusUnits(rec, ocean, finalRadius)
            : finalRadius;
          rec.oceanLayer.update(this.sunDirScratch, finalRadius, oceanRadius);
        }
      }

      if (rec.shaderMat) {
        if (rec.shaderMat.uniforms.uTime) {
          rec.shaderMat.uniforms.uTime.value = elapsedSec;
        }
        if (rec.shaderMat.uniforms.uSelected) {
          rec.shaderMat.uniforms.uSelected.value =
            selectedKind === 'body' && selectedId === rec.data.id ? 1 : 0;
        }
        if (rec.shaderMat.uniforms.uSunDir) {
          (rec.shaderMat.uniforms.uSunDir.value as THREE.Vector3).copy(this.sunDirScratch);
        }
      }
    }

    if (this.orbitLines?.line.visible) {
      this.orbits.forEach((orbit, i) => {
        this.orbitLines?.setCircle(
          i,
          (orbit.parentWorldPos.x - cameraOrigin.x) * worldScale,
          (orbit.parentWorldPos.y + orbit.yOffsetMeters - cameraOrigin.y) * worldScale,
          (orbit.parentWorldPos.z - cameraOrigin.z) * worldScale,
          orbit.radiusMeters * worldScale,
          orbit.startCos,
          orbit.startSin,
        );
      });
      this.orbitLines.commit();
    }

    if (this.zoneLines?.line.visible) {
      this.zoneBodies.forEach((rec, i) => {
        const { x, y, z } = rec.group.position;
        this.zoneLines?.setCircle(i, x, y, z, rec.lastFinalRadius * ZONE_RADII);
      });
      this.zoneLines.commit();
    }

    for (const belt of this.belts) {
      belt.points.position.set(
        (belt.worldPos.x - cameraOrigin.x) * worldScale,
        (belt.worldPos.y - cameraOrigin.y) * worldScale,
        (belt.worldPos.z - cameraOrigin.z) * worldScale,
      );
      belt.points.scale.setScalar(worldScale);
    }

    this.updatePois(cameraOrigin, worldScale, selectedKind, selectedId);
  }

  /** Moves the grounded POIs with their bodies and collects those to show. Does not allocate. */
  private updatePois(
    cameraOrigin: Float64Vec3,
    worldScale: number,
    selectedKind: 'body' | 'poi' | 'pilot' | null,
    selectedId: string | null,
  ): void {
    const { pois: showPois, surfacePois: showSurface } = this.visibility;
    const filter = this.poiFilter;
    const rule = this.disclosure;
    rule.systemRadiusMeters = this.systemBoundsRadiusMeters;
    this.visiblePois.length = 0;

    for (const poi of this.getAllPois()) {
      const { parentBody: parent, worldPos } = poi;
      if (poi.bodyFixed) {
        bodyFixedToWorld(poi.bodyFixed, this.getBodySpinAngle(poi.bodyFixed.bodyId), worldPos);
      }
      poi.visibleNow = false;
      if (!showPois || (poi.isSurface && !showSurface)) continue;

      let dx = worldPos.x - cameraOrigin.x;
      let dy = worldPos.y - cameraOrigin.y;
      let dz = worldPos.z - cameraOrigin.z;

      rule.major = poi.major;
      rule.selected = selectedKind === 'poi' && selectedId === poi.data.id;
      rule.inFilter = filter ? filter.has(poi.data.id) : null;
      rule.parentSelected =
        parent !== null && selectedKind === 'body' && selectedId === parent.data.id;
      rule.bodyRadiusMeters =
        parent && isSpinningBodyKind(parent.data.kind) ? parent.data.radiusMeters : 0;
      rule.bodyDistanceMeters = parent ? parent.cameraDistance : 0;
      // Math.hypot is several times slower, and this runs for every POI on every frame.
      rule.poiDistanceMeters = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (!isPoiDisclosed(rule)) continue;

      if (parent) {
        // From afar bodies are drawn larger than they are and swallow the POIs close to them.
        const shownRadius = Math.max(
          parent.data.radiusMeters,
          worldScale > 0 ? parent.lastFinalRadius / worldScale : 0,
        );
        if (
          poi.isSurface &&
          !rule.selected &&
          !shouldShowSurfacePoi(
            worldPos,
            parent.worldPos,
            shownRadius,
            cameraOrigin,
            rule.inFilter || rule.parentSelected ? Infinity : undefined,
          )
        ) {
          continue;
        }
        const swallowed =
          shownRadius > parent.data.radiusMeters * 1.001 && poi.parentDistance < shownRadius;
        if (swallowed && (rule.selected || rule.inFilter)) {
          // Asked for by name: lift the marker onto the drawn surface.
          const lift = (shownRadius * 1.02) / Math.max(poi.parentDistance, 1) - 1;
          dx += (worldPos.x - parent.worldPos.x) * lift;
          dy += (worldPos.y - parent.worldPos.y) * lift;
          dz += (worldPos.z - parent.worldPos.z) * lift;
        } else if (swallowed && !poi.major) {
          continue; // Nothing to see, and its label would point at nothing.
        }
      }

      poi.view.x = dx * worldScale;
      poi.view.y = dy * worldScale;
      poi.view.z = dz * worldScale;
      poi.viewDist = Math.sqrt(dx * dx + dy * dy + dz * dz) * worldScale;
      poi.visibleNow = true;
      this.visiblePois.push(poi);
    }
  }

  /**
   * Writes the marker instances. Runs after the 3D models are updated, because a POI shown as a
   * model (`hasModel`) loses its marker.
   */
  public drawPoiMarkers(
    elapsedSec: number,
    cameraQuaternion: THREE.Quaternion,
    selectedPoiId: string | null,
    hoveredPoiId: string | null,
    hasModel: (poiId: string) => boolean,
  ): void {
    if (!this.poiMarkers) return;
    this.poiMarkers.begin(elapsedSec, cameraQuaternion);
    let kept = 0;
    for (const poi of this.visiblePois) {
      const { id } = poi.data;
      if (hasModel(id)) {
        poi.visibleNow = false;
        continue;
      }
      this.visiblePois[kept++] = poi;
      this.poiMarkers.add(poi, id === selectedPoiId, id === hoveredPoiId);
    }
    this.visiblePois.length = kept;
    this.poiMarkers.end();
  }

  /** Spin angle (radians) applied to a body at the last update; 0 for bodies that do not spin. */
  public getBodySpinAngle(bodyId: string): number {
    return this.bodyAngles.get(bodyId) ?? 0;
  }

  /** Spin angle (radians) at `nowMs`, independent of the last update. */
  public spinAngleNow(bodyId: string, nowMs: number): number {
    const rec = this.bodies.get(bodyId);
    return rec ? this.spinAngleAt(rec, nowMs) : 0;
  }

  private spinAngleAt(rec: CelestialBodyRecord, nowMs: number): number {
    const hours = this.dayHoursByBody.get(rec.data.id);
    const correction = correctionForName(rec.data.name);
    if (hours === undefined) return 0;
    return correction !== undefined
      ? (spinAngleDeg(hours, correction, nowMs) * Math.PI) / 180
      : bodyRotationAngle(rec.data.radiusMeters, hours, nowMs);
  }

  private applyBodyOrientation(rec: CelestialBodyRecord, nowMs: number): void {
    if (!rec.pickMesh) return;
    const angle = this.spinAngleAt(rec, nowMs);
    this.bodyAngles.set(rec.data.id, angle);
    rec.pickMesh.quaternion.setFromAxisAngle(this.gameZAxis, angle);
  }

  /** Sun position for lighting and local time (orbit geometry keeps using the star). */
  private sunPos(out: Float64Vec3 = { x: 0, y: 0, z: 0 }): Float64Vec3 {
    const s = sunPositionForSystem(this.systemId);
    out.x = this.starWorldPos.x + s.x;
    out.y = this.starWorldPos.y + s.y;
    out.z = this.starWorldPos.z + s.z;
    return out;
  }

  private refreshDayHours(): void {
    this.dayHoursByBody.clear();
    clearSolarBodies();
    for (const rec of this.bodies.values()) {
      if (rec.data.kind === 'star') continue;
      const hours = resolveDayHours(this.overlay, rec.data.id, rec.data.name || rec.data.id);
      if (hours !== null) {
        this.dayHoursByBody.set(rec.data.id, hours);
        registerSolarBody(rec.data.id, {
          name: rec.data.name || rec.data.id,
          position: rec.data.position,
          radiusMeters: rec.data.radiusMeters,
          dayHours: hours,
          correctionDeg: correctionForName(rec.data.name) ?? 0,
          sunPosition: this.sunPos(),
        });
      }
    }
  }

  /** Optional overlay (rotation + belts). Missing file is fine: built-in defaults remain. */
  private ensureOverlayLoaded(systemId: string, base: string): void {
    if (!systemId) return;
    const signal = this.textureAbortController.signal;
    sharedAssetRequestManager
      .fetchJson<unknown>(`${base}/overlays/${encodeURIComponent(systemId)}.json`, {
        priority: 'low',
        signal,
      })
      .then((raw) => {
        if (signal.aborted || this.systemId !== systemId) return;
        this.applyOverlay(parseSystemOverlay(raw));
      })
      .catch(() => {
        // Optional asset: keep fallback rotation and universe belts
      });
  }

  private applyOverlay(overlay: SystemOverlay): void {
    this.overlay = overlay;
    this.refreshDayHours();
    if (overlay.belts.length === 0) return;
    for (const belt of this.belts) this.disposeBelt(belt);
    this.belts = [];
    for (const spec of overlay.belts) {
      const parent = this.bodies.get(spec.parentBodyId)?.worldPos ?? this.starWorldPos;
      this.addBelt(
        spec.id,
        spec.name,
        parent,
        spec.innerRadiusM,
        spec.outerRadiusM,
        spec.heightM,
        spec.density,
        '#8b8178',
        spec.parentBodyId || null,
      );
    }
    this.applyVisibility();
  }

  /** Body meshes only: markers are instanced and picked on screen (see markerPicking). */
  public getPickables(): THREE.Object3D[] {
    const out: THREE.Object3D[] = [];
    for (const rec of this.bodies.values()) {
      if (rec.pickMesh) out.push(rec.pickMesh);
    }
    return out;
  }

  /** POIs whose marker was drawn this frame. The array is reused: do not keep it. */
  public getVisiblePois(): readonly PoiRecord[] {
    return this.visiblePois;
  }

  /** Bodies as drawn, slightly shrunk so POIs a little below the mean radius are not hidden. */
  public getOccluders(): OccluderSphere[] {
    return this.getAllBodies().map(({ group, lastFinalRadius }) => ({
      x: group.position.x,
      y: group.position.y,
      z: group.position.z,
      radius: lastFinalRadius * 0.98,
    }));
  }

  public getBodyRecord(id: string): CelestialBodyRecord | undefined {
    return this.bodies.get(id);
  }

  public getPoiRecord(id: string): PoiRecord | undefined {
    return this.pois.get(id);
  }

  /** Belt records for screen labels (visibility is read via areOrbitsVisible). */
  public getBelts(): readonly BeltRecord[] {
    return this.belts;
  }

  public areOrbitsVisible(): boolean {
    return this.visibility.orbits;
  }

  public getAllBodies(): CelestialBodyRecord[] {
    if (!this.allBodiesCache) {
      this.allBodiesCache = Array.from(this.bodies.values());
    }
    return this.allBodiesCache;
  }

  public getAllPois(): PoiRecord[] {
    if (!this.allPoisCache) {
      this.allPoisCache = Array.from(this.pois.values());
    }
    return this.allPoisCache;
  }

  public getSystemBoundsRadiusMeters(): number {
    return this.systemBoundsRadiusMeters;
  }

  private clearSystemObjects(): void {
    this.textureAbortController.abort();
    this.textureAbortController = new AbortController();
    if (this.atmoConfigPending) {
      this.atmoConfigPending = false;
      if (!this.atmoConfig) {
        this.atmoConfigBaseUrl = null;
      }
    }
    if (this.terrainIndexPending) {
      this.terrainIndexPending = false;
      if (!this.terrainIndex) {
        this.terrainIndexBaseUrl = null;
      }
    }
    for (const rec of this.bodies.values()) {
      this.disposeBodyLayers(rec);
      if (rec.shaderMat) rec.shaderMat.dispose();
      this.root.remove(rec.group);
    }
    for (const [key, tex] of this.textureCache.entries()) {
      if (key.startsWith('terrain:')) {
        tex.dispose();
        this.textureCache.delete(key);
      }
    }
    this.bodies.clear();
    this.allBodiesCache = null;

    if (this.starGlowSprite) {
      (this.starGlowSprite.material as THREE.Material).dispose();
      this.starGlowSprite = null;
    }

    for (const batch of [this.orbitLines, this.zoneLines]) {
      if (!batch) continue;
      this.root.remove(batch.line);
      batch.dispose();
    }
    this.orbitLines = null;
    this.zoneLines = null;
    this.orbits = [];
    this.zoneBodies = [];

    for (const belt of this.belts) {
      this.disposeBelt(belt);
    }
    this.belts = [];
    this.dayHoursByBody.clear();
    this.bodyAngles.clear();
    this.overlay = null;

    if (this.poiMarkers) {
      this.root.remove(this.poiMarkers.root);
      this.poiMarkers.dispose();
      this.poiMarkers = null;
    }
    this.poiFilter = null;
    this.visiblePois.length = 0;
    this.pois.clear();
    this.allPoisCache = null;
  }

  public dispose(): void {
    this.clearSystemObjects();
    this.sharedSphereGeo.dispose();
    this.fallbackTexture.dispose();
    if (this.starGlowTexture) {
      this.starGlowTexture.dispose();
      this.starGlowTexture = null;
    }
    for (const tex of this.textureCache.values()) {
      tex.dispose();
    }
    this.textureCache.clear();
  }
}

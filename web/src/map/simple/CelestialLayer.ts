import * as THREE from 'three';
import type { GraphicsMode } from '../../store/viewStore';
import type { UniverseSystemData } from '../../types/assets';
import type {
  ExtendedCelestialBody,
  ExtendedPoiSummary,
  Float64Vec3,
} from './ReferenceFrameResolver';

export interface CelestialLayerVisibility {
  orbits: boolean;
  pois: boolean;
  zones: boolean;
}

export interface CelestialBodyRecord {
  data: ExtendedCelestialBody;
  worldPos: Float64Vec3;
  group: THREE.Group;
  pickMesh: THREE.Mesh | null;
  shaderMat: THREE.ShaderMaterial | null;
  atmoMesh: THREE.Mesh | null;
  zoneMesh: THREE.LineLoop | null;
  baseColor: THREE.Color;
  atmoColor: THREE.Color;
  textureLoadedUrl: string | null;
}

export interface PoiRecord {
  data: ExtendedPoiSummary;
  worldPos: Float64Vec3;
  group: THREE.Group;
  pickMesh: THREE.Mesh;
  ringMesh: THREE.Mesh;
  color: THREE.Color;
}

interface OrbitRecord {
  parentWorldPos: Float64Vec3;
  line: THREE.LineLoop;
  radiusMeters: number;
  yOffsetMeters: number;
}

interface BeltRecord {
  data: ExtendedCelestialBody;
  worldPos: Float64Vec3;
  points: THREE.Points;
}

const HOLO_VERTEX = /* glsl */ `
  varying vec3 vNormal;
  varying vec3 vViewDir;
  varying vec2 vUv;

  void main() {
    vUv = uv;
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    vNormal = normalize(normalMatrix * normal);
    vViewDir = normalize(-mvPos.xyz);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const HOLO_FRAGMENT = /* glsl */ `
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
  }
`;

const SURFACE_VERTEX = /* glsl */ `
  varying vec3 vWorldNormal;
  varying vec3 vViewDir;
  varying vec2 vUv;

  void main() {
    vUv = uv;
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    vWorldNormal = normalize(mat3(modelMatrix) * normal);
    vViewDir = normalize(-mvPos.xyz);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const SURFACE_FRAGMENT = /* glsl */ `
  uniform vec3 uColor;
  uniform vec3 uAtmoColor;
  uniform vec3 uSunDir;
  uniform sampler2D uMap;
  uniform float uHasMap;
  uniform float uSelected;

  varying vec3 vWorldNormal;
  varying vec3 vViewDir;
  varying vec2 vUv;

  void main() {
    vec3 n = normalize(vWorldNormal);
    float ndotl = dot(n, normalize(uSunDir));
    float dayFactor = smoothstep(-0.18, 0.28, ndotl);
    float diffuse = max(ndotl, 0.0);

    // Procedural fallback bands when no external texture is loaded
    float band = 0.5 + 0.5 * sin(vUv.y * 18.0 + sin(vUv.x * 12.0) * 0.65);
    vec3 procColor = mix(uColor * 0.65, uColor * 1.15, band);
    vec3 texColor = texture2D(uMap, vUv).rgb;
    vec3 albedo = mix(procColor, texColor, uHasMap);

    // Day/night terminator with soft ambient nightside
    vec3 lit = albedo * (0.09 + diffuse * 0.96);

    // Fresnel atmosphere rim strongest on lit side
    float ndotv = clamp(dot(n, normalize(vViewDir)), 0.0, 1.0);
    float fresnel = pow(1.0 - ndotv, 3.0);
    vec3 atmo = uAtmoColor * fresnel * (0.22 + 0.78 * dayFactor);

    // Subtle selection highlight rim
    vec3 selRim = vec3(0.22, 0.74, 0.97) * fresnel * uSelected * 0.85;

    gl_FragColor = vec4(lit + atmo + selRim, 1.0);
  }
`;

const STAR_VERTEX = /* glsl */ `
  varying vec3 vNormal;
  varying vec3 vViewDir;
  varying vec2 vUv;

  void main() {
    vUv = uv;
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    vNormal = normalize(normalMatrix * normal);
    vViewDir = normalize(-mvPos.xyz);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const STAR_FRAGMENT = /* glsl */ `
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
  }
`;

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

function createCirclePoints(segments: number): THREE.Vector3[] {
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i < segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    pts.push(new THREE.Vector3(Math.cos(a), 0, Math.sin(a)));
  }
  return pts;
}

function seededRandom(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function poiCategoryColor(category: string): number {
  const c = category.toLowerCase();
  if (c.includes('jump')) return 0xf59e0b;
  if (c.includes('outpost') || c.includes('settlement')) return 0x10b981;
  if (c.includes('station') || c.includes('relay')) return 0x38bdf8;
  return 0x7dd3fc;
}

export class CelestialLayer {
  public readonly root = new THREE.Group();

  private bodies = new Map<string, CelestialBodyRecord>();
  private pois = new Map<string, PoiRecord>();
  private orbits: OrbitRecord[] = [];
  private belts: BeltRecord[] = [];
  private starWorldPos: Float64Vec3 = { x: 0, y: 0, z: 0 };
  private starGlowSprite: THREE.Sprite | null = null;
  private starGlowTexture: THREE.CanvasTexture | null = null;

  private sharedSphereGeo = new THREE.SphereGeometry(1, 48, 32);
  private sharedPoiGeo = new THREE.OctahedronGeometry(1, 0);
  private sharedPoiRingGeo = new THREE.RingGeometry(1.35, 1.65, 24);
  private sharedCircleGeo = new THREE.BufferGeometry().setFromPoints(
    createCirclePoints(128),
  );
  private fallbackTexture = new THREE.DataTexture(
    new Uint8Array([128, 160, 192, 255]),
    1,
    1,
  );

  private textureLoader = new THREE.TextureLoader();
  private textureCache = new Map<string, THREE.Texture>();

  private assetBaseUrl = '/map-assets';
  private graphicsMode: GraphicsMode = 'holo';
  private visibility: CelestialLayerVisibility = {
    orbits: true,
    pois: true,
    zones: true,
  };
  private systemBoundsRadiusMeters = 25_000_000_000;

  constructor() {
    this.root.name = 'CelestialLayer';
    this.fallbackTexture.needsUpdate = true;
    this.sharedPoiRingGeo.rotateX(-Math.PI / 2);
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

    this.applyVisibility();
  }

  public setGraphicsMode(mode: GraphicsMode): void {
    if (this.graphicsMode === mode) return;
    this.graphicsMode = mode;

    for (const rec of this.bodies.values()) {
      if (rec.data.kind === 'star' || !rec.pickMesh) continue;

      const oldMat = rec.shaderMat;
      const newMat = this.createBodyMaterial(rec.data, rec.baseColor, rec.atmoColor);
      rec.pickMesh.material = newMat;
      rec.shaderMat = newMat;
      rec.textureLoadedUrl = null;
      if (oldMat) oldMat.dispose();

      if (mode !== 'holo') {
        this.maybeLoadBodyTexture(rec);
      }
    }
  }

  public setVisibility(vis: Partial<CelestialLayerVisibility>): void {
    this.visibility = { ...this.visibility, ...vis };
    this.applyVisibility();
  }

  private applyVisibility(): void {
    for (const orbit of this.orbits) {
      orbit.line.visible = this.visibility.orbits;
    }
    for (const poi of this.pois.values()) {
      poi.group.visible = this.visibility.pois;
    }
    for (const rec of this.bodies.values()) {
      if (rec.zoneMesh) {
        rec.zoneMesh.visible = this.visibility.zones;
      }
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
      atmoMesh: null,
      zoneMesh: null,
      baseColor,
      atmoColor,
      textureLoadedUrl: null,
    });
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

    // Subtle tactical radar zone ring around planets/moons
    const zoneMat = new THREE.LineBasicMaterial({
      color: atmoColor,
      transparent: true,
      opacity: body.kind === 'moon' ? 0.24 : 0.34,
      depthWrite: false,
    });
    const zoneMesh = new THREE.LineLoop(this.sharedCircleGeo, zoneMat);
    zoneMesh.scale.setScalar(2.2);
    group.add(zoneMesh);

    this.root.add(group);

    const rec: CelestialBodyRecord = {
      data: body,
      worldPos,
      group,
      pickMesh: mesh,
      shaderMat: mat,
      atmoMesh: null,
      zoneMesh,
      baseColor,
      atmoColor,
      textureLoadedUrl: null,
    };
    this.bodies.set(body.id, rec);

    if (this.graphicsMode !== 'holo') {
      this.maybeLoadBodyTexture(rec);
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
      const orbitMat = new THREE.LineBasicMaterial({
        color: body.kind === 'moon' ? 0x64748b : 0x38bdf8,
        transparent: true,
        opacity: body.kind === 'moon' ? 0.22 : 0.28,
        depthWrite: false,
      });
      const orbitLine = new THREE.LineLoop(this.sharedCircleGeo, orbitMat);
      this.root.add(orbitLine);
      this.orbits.push({
        parentWorldPos: parentPos,
        line: orbitLine,
        radiusMeters: orbitRadius,
        yOffsetMeters: worldPos.y - parentPos.y,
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

    const count = 2400;
    const positions = new Float32Array(count * 3);
    const colors = new Float32Array(count * 3);
    const rand = seededRandom(
      body.id.split('').reduce((acc, ch) => acc * 31 + ch.charCodeAt(0), 17),
    );
    const baseCol = new THREE.Color(body.color ?? '#94a3b8');

    for (let i = 0; i < count; i++) {
      const angle = rand() * Math.PI * 2;
      const r = innerR + (outerR - innerR) * (0.15 + 0.7 * rand() + 0.15 * rand());
      const ySpread = (rand() - 0.5) * (outerR - innerR) * 0.12;
      // Store normalized to centerRadius = 1; scaled by worldScale in update()
      positions[i * 3] = Math.cos(angle) * r;
      positions[i * 3 + 1] = ySpread;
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
    points.name = `belt:${body.id}`;
    this.root.add(points);

    this.belts.push({
      data: body,
      worldPos: parentPos,
      points,
    });
  }

  private addPoi(poi: ExtendedPoiSummary): void {
    const worldPos: Float64Vec3 = {
      x: Number(poi.position?.x ?? 0),
      y: Number(poi.position?.y ?? 0),
      z: Number(poi.position?.z ?? 0),
    };
    const color = new THREE.Color(poiCategoryColor(poi.category));

    const group = new THREE.Group();
    group.name = `poi:${poi.id}`;

    const mat = new THREE.MeshBasicMaterial({
      color,
      wireframe: false,
      transparent: true,
      opacity: 0.92,
    });
    const pickMesh = new THREE.Mesh(this.sharedPoiGeo, mat);
    pickMesh.userData = { kind: 'poi', id: poi.id, name: poi.name };
    group.add(pickMesh);

    const ringMat = new THREE.MeshBasicMaterial({
      color,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.48,
      depthWrite: false,
    });
    const ringMesh = new THREE.Mesh(this.sharedPoiRingGeo, ringMat);
    group.add(ringMesh);

    this.root.add(group);
    this.pois.set(poi.id, {
      data: poi,
      worldPos,
      group,
      pickMesh,
      ringMesh,
      color,
    });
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

    this.textureLoader.load(
      url,
      (tex) => {
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.wrapS = THREE.RepeatWrapping;
        tex.wrapT = THREE.ClampToEdgeWrapping;
        this.textureCache.set(url, tex);
        if (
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
        // Missing texture falls back cleanly to procedural terminator shader
      },
    );
  }

  public update(
    cameraOrigin: Float64Vec3,
    worldScale: number,
    elapsedSec: number,
    selectedKind: 'body' | 'poi' | 'pilot' | null,
    selectedId: string | null,
  ): void {
    for (const rec of this.bodies.values()) {
      const dx = rec.worldPos.x - cameraOrigin.x;
      const dy = rec.worldPos.y - cameraOrigin.y;
      const dz = rec.worldPos.z - cameraOrigin.z;
      const distMeters = Math.hypot(dx, dy, dz);

      rec.group.position.set(dx * worldScale, dy * worldScale, dz * worldScale);

      const trueVisualRadius = Math.max(rec.data.radiusMeters, 1_000) * worldScale;
      const isStar = rec.data.kind === 'star';
      const minAngularFraction = isStar ? 0.026 : rec.data.kind === 'moon' ? 0.0085 : 0.014;
      const adaptiveMinRadius = distMeters * worldScale * minAngularFraction;
      const finalRadius = Math.max(trueVisualRadius, adaptiveMinRadius);

      if (rec.pickMesh) {
        rec.pickMesh.scale.setScalar(finalRadius);
        rec.pickMesh.rotation.y = elapsedSec * (isStar ? 0.04 : 0.08);
      }

      if (isStar && this.starGlowSprite) {
        this.starGlowSprite.scale.set(finalRadius * 4.8, finalRadius * 4.8, 1);
      }

      if (rec.zoneMesh) {
        rec.zoneMesh.scale.setScalar(finalRadius * 2.15);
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
          const sx = this.starWorldPos.x - rec.worldPos.x;
          const sy = this.starWorldPos.y - rec.worldPos.y;
          const sz = this.starWorldPos.z - rec.worldPos.z;
          const sLen = Math.hypot(sx, sy, sz) || 1;
          (rec.shaderMat.uniforms.uSunDir.value as THREE.Vector3).set(
            sx / sLen,
            sy / sLen,
            sz / sLen,
          );
        }
      }
    }

    for (const orbit of this.orbits) {
      const ox = (orbit.parentWorldPos.x - cameraOrigin.x) * worldScale;
      const oy =
        (orbit.parentWorldPos.y + orbit.yOffsetMeters - cameraOrigin.y) * worldScale;
      const oz = (orbit.parentWorldPos.z - cameraOrigin.z) * worldScale;
      orbit.line.position.set(ox, oy, oz);
      orbit.line.scale.setScalar(orbit.radiusMeters * worldScale);
    }

    for (const belt of this.belts) {
      belt.points.position.set(
        (belt.worldPos.x - cameraOrigin.x) * worldScale,
        (belt.worldPos.y - cameraOrigin.y) * worldScale,
        (belt.worldPos.z - cameraOrigin.z) * worldScale,
      );
      belt.points.scale.setScalar(worldScale);
      belt.points.rotation.y = elapsedSec * 0.004;
    }

    for (const poi of this.pois.values()) {
      const dx = poi.worldPos.x - cameraOrigin.x;
      const dy = poi.worldPos.y - cameraOrigin.y;
      const dz = poi.worldPos.z - cameraOrigin.z;
      const distMeters = Math.hypot(dx, dy, dz);

      poi.group.position.set(dx * worldScale, dy * worldScale, dz * worldScale);
      const isSelected = selectedKind === 'poi' && selectedId === poi.data.id;
      const markerSize = Math.max(
        distMeters * worldScale * (isSelected ? 0.011 : 0.0075),
        0.02,
      );
      poi.pickMesh.scale.setScalar(markerSize);
      poi.pickMesh.rotation.y = elapsedSec * 0.9;
      poi.ringMesh.scale.setScalar(
        markerSize * (1.2 + 0.15 * Math.sin(elapsedSec * 3.0)),
      );
    }
  }

  public getPickables(): THREE.Object3D[] {
    const out: THREE.Object3D[] = [];
    for (const rec of this.bodies.values()) {
      if (rec.pickMesh) out.push(rec.pickMesh);
    }
    if (this.visibility.pois) {
      for (const poi of this.pois.values()) {
        out.push(poi.pickMesh);
      }
    }
    return out;
  }

  public getBodyRecord(id: string): CelestialBodyRecord | undefined {
    return this.bodies.get(id);
  }

  public getPoiRecord(id: string): PoiRecord | undefined {
    return this.pois.get(id);
  }

  public getAllBodies(): CelestialBodyRecord[] {
    return Array.from(this.bodies.values());
  }

  public getAllPois(): PoiRecord[] {
    return Array.from(this.pois.values());
  }

  public getSystemBoundsRadiusMeters(): number {
    return this.systemBoundsRadiusMeters;
  }

  private clearSystemObjects(): void {
    for (const rec of this.bodies.values()) {
      if (rec.shaderMat) rec.shaderMat.dispose();
      if (rec.zoneMesh) (rec.zoneMesh.material as THREE.Material).dispose();
      this.root.remove(rec.group);
    }
    this.bodies.clear();

    if (this.starGlowSprite) {
      (this.starGlowSprite.material as THREE.Material).dispose();
      this.starGlowSprite = null;
    }

    for (const orbit of this.orbits) {
      (orbit.line.material as THREE.Material).dispose();
      this.root.remove(orbit.line);
    }
    this.orbits = [];

    for (const belt of this.belts) {
      belt.points.geometry.dispose();
      (belt.points.material as THREE.Material).dispose();
      this.root.remove(belt.points);
    }
    this.belts = [];

    for (const poi of this.pois.values()) {
      (poi.pickMesh.material as THREE.Material).dispose();
      (poi.ringMesh.material as THREE.Material).dispose();
      this.root.remove(poi.group);
    }
    this.pois.clear();
  }

  public dispose(): void {
    this.clearSystemObjects();
    this.sharedSphereGeo.dispose();
    this.sharedPoiGeo.dispose();
    this.sharedPoiRingGeo.dispose();
    this.sharedCircleGeo.dispose();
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

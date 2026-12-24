import * as THREE from 'three';
import type { PlanetAtmoEntry } from '../../types/assets.ts';

function normalizeAtmoHeightKm(
  value: number | undefined,
  atmoHeightKm: number,
  fallbackKm: number,
): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return fallbackKm;
  }
  // atmo.json exports scale heights & absorption layers in meters while atmoHeightKm is in km
  return value > atmoHeightKm * 2 ? value / 1000 : value;
}

function betaToTuple(value: number | [number, number, number] | undefined, fallback: number): [number, number, number] {
  if (Array.isArray(value) && value.length >= 3) {
    return [Number(value[0]) || 0, Number(value[1]) || 0, Number(value[2]) || 0];
  }
  const scalar = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  return [scalar, scalar, scalar];
}

function opticalDepthAt(
  rKm: number,
  cosTheta: number,
  planetRadiusKm: number,
  atmoRadiusKm: number,
  hR: number,
  hM: number,
  absLayerHeight: number,
  absLayerThickness: number,
  steps = 8,
): [number, number, number] {
  const b = 2 * rKm * cosTheta;
  const c = rKm * rKm - atmoRadiusKm * atmoRadiusKm;
  const disc = b * b - 4 * c;
  if (disc <= 0) return [0, 0, 0];

  const tMax = Math.max(0, (-b + Math.sqrt(disc)) * 0.5);
  if (tMax <= 0) return [0, 0, 0];

  const dt = tMax / steps;
  let odR = 0;
  let odM = 0;
  let odA = 0;

  for (let i = 0; i < steps; i += 1) {
    const t = (i + 0.5) * dt;
    const sampleR = Math.sqrt(Math.max(0, rKm * rKm + t * t + 2 * rKm * t * cosTheta));
    const h = Math.max(0, sampleR - planetRadiusKm);

    odR += Math.exp(-h / Math.max(0.001, hR)) * dt;
    odM += Math.exp(-h / Math.max(0.001, hM)) * dt;
    if (absLayerThickness > 0) {
      const a = Math.max(0, 1 - Math.abs(h - absLayerHeight) / absLayerThickness);
      odA += a * dt;
    }
  }

  return [odR, odM, odA];
}

/**
 * Computes a tiny sun-transmittance LUT (`RGBA Float32Array`, all values finite in `[0, 1]`).
 * - X axis (`u`): `cosZenith` mapped from `[-1, 1]`
 * - Y axis (`v`): normalized altitude `[0, 1]` from surface to `atmoHeightKm`
 */
export function buildTransmittanceLutData(
  entry: PlanetAtmoEntry,
  width = 64,
  height = 32,
): Float32Array {
  const w = Math.max(2, Math.floor(width));
  const h = Math.max(2, Math.floor(height));
  const data = new Float32Array(w * h * 4);

  const planetRadiusKm = Math.max(1, entry.radiusKm ?? 500);
  const atmoHeightKm = Math.max(0.1, entry.atmoHeightKm);
  const atmoRadiusKm = planetRadiusKm + atmoHeightKm;

  const hR = Math.max(
    0.05,
    normalizeAtmoHeightKm(entry.rayleigh.heightScale, atmoHeightKm, atmoHeightKm * 0.25),
  );
  const hM = Math.max(
    0.05,
    normalizeAtmoHeightKm(entry.mie.heightScale, atmoHeightKm, atmoHeightKm * 0.12),
  );
  const betaR = betaToTuple(entry.rayleigh.beta, 0.005);
  const betaM = betaToTuple(entry.mie.beta, 0.002);
  const betaA = betaToTuple(entry.absorption?.beta, 0);
  const absH = normalizeAtmoHeightKm(
    entry.absorption?.layerHeight,
    atmoHeightKm,
    atmoHeightKm * 0.5,
  );
  const absThick =
    typeof entry.absorption?.layerThickness === 'number' && entry.absorption.layerThickness > 0
      ? normalizeAtmoHeightKm(entry.absorption.layerThickness, atmoHeightKm, 0)
      : 0;

  for (let y = 0; y < h; y += 1) {
    const v = y / (h - 1);
    const rKm = planetRadiusKm + v * atmoHeightKm;
    for (let x = 0; x < w; x += 1) {
      const u = x / (w - 1);
      const cosTheta = u * 2 - 1;

      const [odR, odM, odA] = opticalDepthAt(
        rKm,
        cosTheta,
        planetRadiusKm,
        atmoRadiusKm,
        hR,
        hM,
        absH,
        absThick,
      );

      const tauR = betaR[0] * odR + betaM[0] * odM + betaA[0] * odA;
      const tauG = betaR[1] * odR + betaM[1] * odM + betaA[1] * odA;
      const tauB = betaR[2] * odR + betaM[2] * odM + betaA[2] * odA;

      const tr = Number.isFinite(tauR) ? Math.min(1, Math.max(0, Math.exp(-Math.max(0, tauR)))) : 1;
      const tg = Number.isFinite(tauG) ? Math.min(1, Math.max(0, Math.exp(-Math.max(0, tauG)))) : 1;
      const tb = Number.isFinite(tauB) ? Math.min(1, Math.max(0, Math.exp(-Math.max(0, tauB)))) : 1;

      const idx = (y * w + x) * 4;
      data[idx] = tr;
      data[idx + 1] = tg;
      data[idx + 2] = tb;
      data[idx + 3] = 1;
    }
  }

  return data;
}

const SHARED_ATMO_GEO = new THREE.SphereGeometry(1, 32, 24);
const lutBytesCache = new Map<string, Uint8Array>();

function buildLutCacheKey(entry: PlanetAtmoEntry, width: number, height: number): string {
  const betaStr = (v: number | [number, number, number] | undefined) =>
    Array.isArray(v) ? v.join(',') : String(v ?? '');
  return [
    width,
    height,
    entry.radiusKm ?? 500,
    entry.atmoHeightKm,
    entry.rayleigh.heightScale ?? '',
    betaStr(entry.rayleigh.beta),
    entry.mie.heightScale ?? '',
    betaStr(entry.mie.beta),
    entry.absorption?.layerHeight ?? '',
    entry.absorption?.layerThickness ?? '',
    betaStr(entry.absorption?.beta),
  ].join('|');
}

const ATMO_VERTEX = /* glsl */ `
  #include <common>
  #include <logdepthbuf_pars_vertex>

  varying vec3 vWorldPos;
  varying vec3 vCenter;

  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    vCenter = (modelMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
    #include <logdepthbuf_vertex>
  }
`;

// 3-step Rayleigh + Mie + absorption raymarch on back-face sphere shell
const ATMO_FRAGMENT = /* glsl */ `
  #include <common>
  #include <logdepthbuf_pars_fragment>

  uniform sampler2D uTransmittanceLut;
  uniform vec3 uSunDir;
  uniform float uPlanetRadius;
  uniform float uAtmoRadius;
  uniform float uRayleighH;
  uniform float uMieH;
  uniform float uMieG;
  uniform vec3 uBetaR;
  uniform vec3 uBetaM;
  uniform vec3 uBetaA;
  uniform float uAbsHeight;
  uniform float uAbsThickness;
  uniform vec3 uSunColor;
  uniform vec3 uNightSky;

  varying vec3 vWorldPos;
  varying vec3 vCenter;

  vec2 raySphere(vec3 ro, vec3 rd, float radius) {
    float b = dot(ro, rd);
    float c = dot(ro, ro) - radius * radius;
    float d = b * b - c;
    if (d < 0.0) return vec2(1.0, -1.0);
    float s = sqrt(d);
    return vec2(-b - s, -b + s);
  }

  vec3 sampleTransmittance(float r, float cosSun) {
    float v = clamp((r - uPlanetRadius) / max(1e-3, uAtmoRadius - uPlanetRadius), 0.0, 1.0);
    float u = clamp(cosSun * 0.5 + 0.5, 0.0, 1.0);
    return texture2D(uTransmittanceLut, vec2(u, v)).rgb;
  }

  void main() {
    vec3 ro = cameraPosition - vCenter;
    vec3 rd = normalize(vWorldPos - cameraPosition);

    vec2 atmoHit = raySphere(ro, rd, uAtmoRadius);
    if (atmoHit.x > atmoHit.y) discard;

    float tStart = max(0.0, atmoHit.x);
    float tEnd = atmoHit.y;

    vec2 planetHit = raySphere(ro, rd, uPlanetRadius);
    if (planetHit.x > 0.0) {
      tEnd = min(tEnd, planetHit.x);
    }
    if (tEnd <= tStart) discard;

    vec3 sunDir = normalize(uSunDir);
    float mu = dot(rd, sunDir);
    float phaseR = 0.05968310366 * (1.0 + mu * mu);
    float g2 = uMieG * uMieG;
    float phaseM = 0.07957747155 * (1.0 - g2) / pow(max(0.001, 1.0 + g2 - 2.0 * uMieG * mu), 1.5);

    const int STEPS = 8;
    float dt = (tEnd - tStart) / float(STEPS);
    vec3 accum = vec3(0.0);
    vec3 optDepth = vec3(0.0);
    float atmoThick = max(1e-3, uAtmoRadius - uPlanetRadius);

    for (int i = 0; i < STEPS; i++) {
      float t = tStart + (float(i) + 0.5) * dt;
      vec3 p = ro + rd * t;
      float r = length(p);
      float h = max(0.0, r - uPlanetRadius);
      float hNorm = h / atmoThick;

      float dR = exp(-hNorm * (atmoThick / max(0.001, uRayleighH))) * dt;
      float dM = exp(-hNorm * (atmoThick / max(0.001, uMieH))) * dt;
      float dA = uAbsThickness > 0.0
        ? max(0.0, 1.0 - abs(hNorm - uAbsHeight) / uAbsThickness) * dt
        : 0.0;

      optDepth += uBetaR * dR + uBetaM * dM + uBetaA * dA;
      vec3 viewTr = exp(-optDepth);
      float cosSun = dot(normalize(p), sunDir);
      vec3 sunTr = sampleTransmittance(r, cosSun);

      vec3 scatter = (uBetaR * phaseR * dR + uBetaM * phaseM * dM);
      accum += scatter * viewTr * sunTr;
    }

    float dayWeight = smoothstep(-0.25, 0.35, dot(normalize(ro + rd * tStart), sunDir));
    float camAlt = max(0.0, length(ro) - uPlanetRadius);
    float insideFade = pow(smoothstep(atmoThick * 0.04, atmoThick * 0.9, camAlt), 1.6);
    vec3 color = (accum * uSunColor * 0.45 + uNightSky * (1.0 - dayWeight) * 0.12) * insideFade;
    // Soft highlight rolloff instead of a hard clamp (keeps bright limb glow from banding)
    color = vec3(1.0) - exp(-color * 1.6);
    gl_FragColor = vec4(color, 1.0);
    #include <colorspace_fragment>
    #include <logdepthbuf_fragment>
  }
`;

export class AtmosphereLayer {
  public readonly mesh: THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial>;
  public readonly lutTexture: THREE.DataTexture;

  private readonly material: THREE.ShaderMaterial;
  private readonly planetRadiusKm: number;
  private readonly atmoHeightKm: number;
  private readonly rayleighHKm: number;
  private readonly mieHKm: number;
  private readonly betaRKm: [number, number, number];
  private readonly betaMKm: [number, number, number];
  private readonly betaAKm: [number, number, number];

  constructor(entry: PlanetAtmoEntry, planetRadiusUnits: number, lutWidth = 64, lutHeight = 32) {
    this.planetRadiusKm = Math.max(1, entry.radiusKm ?? 500);
    this.atmoHeightKm = Math.max(0.1, entry.atmoHeightKm);

    const lutKey = buildLutCacheKey(entry, lutWidth, lutHeight);
    let lutBytes = lutBytesCache.get(lutKey);
    if (!lutBytes) {
      const lutFloat = buildTransmittanceLutData(entry, lutWidth, lutHeight);
      lutBytes = new Uint8Array(lutFloat.length);
      for (let i = 0; i < lutFloat.length; i += 1) {
        lutBytes[i] = Math.min(255, Math.max(0, Math.round(lutFloat[i] * 255)));
      }
      lutBytesCache.set(lutKey, lutBytes);
    }
    this.lutTexture = new THREE.DataTexture(
      lutBytes,
      lutWidth,
      lutHeight,
      THREE.RGBAFormat,
      THREE.UnsignedByteType,
    );
    this.lutTexture.minFilter = THREE.LinearFilter;
    this.lutTexture.magFilter = THREE.LinearFilter;
    this.lutTexture.wrapS = THREE.ClampToEdgeWrapping;
    this.lutTexture.wrapT = THREE.ClampToEdgeWrapping;
    this.lutTexture.needsUpdate = true;

    const unitScale = planetRadiusUnits / this.planetRadiusKm;
    const invUnitScale = 1 / Math.max(1e-7, unitScale);
    const atmoRadiusUnits = planetRadiusUnits + this.atmoHeightKm * unitScale;

    this.rayleighHKm = Math.max(
      0.05,
      normalizeAtmoHeightKm(entry.rayleigh.heightScale, this.atmoHeightKm, this.atmoHeightKm * 0.25),
    );
    this.mieHKm = Math.max(
      0.05,
      normalizeAtmoHeightKm(entry.mie.heightScale, this.atmoHeightKm, this.atmoHeightKm * 0.12),
    );
    const absHeightKm = normalizeAtmoHeightKm(
      entry.absorption?.layerHeight,
      this.atmoHeightKm,
      this.atmoHeightKm * 0.5,
    );
    const absThickKm =
      typeof entry.absorption?.layerThickness === 'number' && entry.absorption.layerThickness > 0
        ? normalizeAtmoHeightKm(entry.absorption.layerThickness, this.atmoHeightKm, 0)
        : 0;
    this.betaRKm = betaToTuple(entry.rayleigh.beta, 0.005);
    this.betaMKm = betaToTuple(entry.mie.beta, 0.002);
    this.betaAKm = betaToTuple(entry.absorption?.beta, 0);
    const sunLin = betaToTuple(entry.sunLin, 1.0);
    const nightRaw =
      typeof entry.nightSky === 'number' || Array.isArray(entry.nightSky)
        ? (entry.nightSky as number | [number, number, number])
        : 0.01;
    const nightSky = betaToTuple(nightRaw, 0.01);

    this.material = new THREE.ShaderMaterial({
      vertexShader: ATMO_VERTEX,
      fragmentShader: ATMO_FRAGMENT,
      side: THREE.BackSide,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uTransmittanceLut: { value: this.lutTexture },
        uSunDir: { value: new THREE.Vector3(1, 0, 0) },
        uPlanetRadius: { value: planetRadiusUnits },
        uAtmoRadius: { value: atmoRadiusUnits },
        uRayleighH: { value: this.rayleighHKm * unitScale },
        uMieH: { value: this.mieHKm * unitScale },
        uMieG: { value: Math.min(0.99, Math.max(-0.99, entry.mie.g ?? 0.76)) },
        uBetaR: { value: new THREE.Vector3(this.betaRKm[0], this.betaRKm[1], this.betaRKm[2]).multiplyScalar(invUnitScale) },
        uBetaM: { value: new THREE.Vector3(this.betaMKm[0], this.betaMKm[1], this.betaMKm[2]).multiplyScalar(invUnitScale) },
        uBetaA: { value: new THREE.Vector3(this.betaAKm[0], this.betaAKm[1], this.betaAKm[2]).multiplyScalar(invUnitScale) },
        uAbsHeight: { value: absHeightKm / this.atmoHeightKm },
        uAbsThickness: { value: absThickKm / this.atmoHeightKm },
        uSunColor: { value: new THREE.Vector3(sunLin[0], sunLin[1], sunLin[2]) },
        uNightSky: { value: new THREE.Vector3(nightSky[0], nightSky[1], nightSky[2]) },
      },
    });

    this.mesh = new THREE.Mesh(SHARED_ATMO_GEO, this.material);
    this.mesh.name = 'AtmosphereShell';
    this.mesh.scale.setScalar(atmoRadiusUnits);
  }

  public update(sunDir: [number, number, number] | THREE.Vector3, planetRadiusUnits?: number): void {
    const u = this.material.uniforms;
    if (sunDir instanceof THREE.Vector3) {
      (u.uSunDir.value as THREE.Vector3).copy(sunDir).normalize();
    } else {
      (u.uSunDir.value as THREE.Vector3).set(sunDir[0], sunDir[1], sunDir[2]).normalize();
    }

    if (planetRadiusUnits !== undefined) {
      const unitScale = planetRadiusUnits / this.planetRadiusKm;
      const invUnitScale = 1 / Math.max(1e-7, unitScale);
      const atmoRadiusUnits = planetRadiusUnits + this.atmoHeightKm * unitScale;
      u.uPlanetRadius.value = planetRadiusUnits;
      u.uAtmoRadius.value = atmoRadiusUnits;
      u.uRayleighH.value = this.rayleighHKm * unitScale;
      u.uMieH.value = this.mieHKm * unitScale;
      (u.uBetaR.value as THREE.Vector3).set(
        this.betaRKm[0] * invUnitScale,
        this.betaRKm[1] * invUnitScale,
        this.betaRKm[2] * invUnitScale,
      );
      (u.uBetaM.value as THREE.Vector3).set(
        this.betaMKm[0] * invUnitScale,
        this.betaMKm[1] * invUnitScale,
        this.betaMKm[2] * invUnitScale,
      );
      (u.uBetaA.value as THREE.Vector3).set(
        this.betaAKm[0] * invUnitScale,
        this.betaAKm[1] * invUnitScale,
        this.betaAKm[2] * invUnitScale,
      );
      this.mesh.scale.setScalar(atmoRadiusUnits);
    }
  }

  public dispose(): void {
    this.material.dispose();
    this.lutTexture.dispose();
  }
}

import * as THREE from 'three';
import { nightVisionUniform } from '../shared/nightVision.ts';
import type { TerrainOceanConfig } from '../../types/assets.ts';

function parseColor(
  value: string | [number, number, number] | [number, number, number, number] | undefined,
  fallbackHex: string,
): THREE.Color {
  if (!value) return new THREE.Color(fallbackHex);
  if (typeof value === 'string') return new THREE.Color(value);
  return new THREE.Color(value[0] ?? 0, value[1] ?? 0, value[2] ?? 0);
}

function parseFogDensity(fog: TerrainOceanConfig['fog']): number {
  if (typeof fog === 'number' && Number.isFinite(fog)) return Math.max(0, fog);
  if (Array.isArray(fog) && typeof fog[0] === 'number') return Math.max(0, fog[0]);
  return 0.18;
}

const SHARED_OCEAN_GEO = new THREE.SphereGeometry(1, 32, 24);

const OCEAN_VERTEX = /* glsl */ `
  #include <common>
  #include <logdepthbuf_pars_vertex>

  varying vec3 vWorldNormal;
  varying vec3 vViewDir;

  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldNormal = normalize(mat3(modelMatrix) * normal);
    vViewDir = normalize(cameraPosition - wp.xyz);
    gl_Position = projectionMatrix * viewMatrix * wp;
    #include <logdepthbuf_vertex>
  }
`;

const OCEAN_FRAGMENT = /* glsl */ `
  #include <common>
  #include <logdepthbuf_pars_fragment>

  uniform vec3 uColor;
  uniform vec3 uShoreColor;
  uniform float uShoreFalloff;
  uniform float uFogDensity;
  uniform float uFrozen;
  uniform vec3 uSunDir;
  uniform float uNightVision;

  varying vec3 vWorldNormal;
  varying vec3 vViewDir;

  void main() {
    vec3 n = normalize(vWorldNormal);
    vec3 v = normalize(vViewDir);
    vec3 l = normalize(uSunDir);

    float ndotl = dot(n, l);
    float diffuse = max(ndotl, 0.0);
    float dayFactor = smoothstep(-0.15, 0.25, ndotl);
    float ndotv = clamp(dot(n, v), 0.0, 1.0);

    // Schlick Fresnel reflection
    float f0 = uFrozen > 0.5 ? 0.04 : 0.02;
    float fresnel = f0 + (1.0 - f0) * pow(1.0 - ndotv, 5.0);

    vec3 h = normalize(l + v);
    float specPower = uFrozen > 0.5 ? 36.0 : 96.0;
    float specStrength = uFrozen > 0.5 ? 0.45 : 0.85;
    float spec = pow(max(dot(n, h), 0.0), specPower) * specStrength * dayFactor;

    vec3 baseWater = mix(uColor, uShoreColor, clamp(uShoreFalloff * (1.0 - ndotv), 0.0, 1.0));
    vec3 iceColor = mix(vec3(0.76, 0.87, 0.94), uColor, 0.35);
    vec3 surface = mix(baseWater, iceColor, step(0.5, uFrozen));

    // Depth fog tint toward darker deep color near grazing angles
    vec3 fogged = mix(surface, uColor * 0.55, clamp(uFogDensity * (1.0 - ndotv), 0.0, 0.65));

    vec3 skyReflect = mix(vec3(0.05, 0.09, 0.16), vec3(0.42, 0.64, 0.92), dayFactor);
    vec3 lit = fogged * (0.06 + diffuse * 0.92) + skyReflect * fresnel * 0.55 + vec3(1.0, 0.97, 0.9) * spec;
    lit = mix(lit, max(lit, fogged * 0.6 + vec3(0.02, 0.05, 0.07)), uNightVision);

    float alpha = uFrozen > 0.5 ? 0.96 : clamp(0.76 + fresnel * 0.24, 0.72, 0.98);
    gl_FragColor = vec4(lit, alpha);
    #include <colorspace_fragment>
    #include <logdepthbuf_fragment>
  }
`;

export class OceanLayer {
  public readonly mesh: THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial>;

  private readonly material: THREE.ShaderMaterial;
  private readonly levelOffset: number;

  constructor(
    config: TerrainOceanConfig,
    planetRadiusUnits: number,
    oceanRadiusUnits?: number,
  ) {
    this.levelOffset = Number.isFinite(config.level) ? config.level : 0;

    const deepColor = parseColor(config.color, '#0e3b5c');
    const shoreColor = parseColor(config.shoreColor, '#1f6f8b');
    const shoreFalloff =
      typeof config.shoreFalloff === 'number' && Number.isFinite(config.shoreFalloff)
        ? Math.max(0, config.shoreFalloff)
        : 0.45;
    const fogDensity = parseFogDensity(config.fog);
    const frozen = config.frozen ? 1 : 0;

    this.material = new THREE.ShaderMaterial({
      vertexShader: OCEAN_VERTEX,
      fragmentShader: OCEAN_FRAGMENT,
      transparent: true,
      depthWrite: true,
      uniforms: {
        uColor: { value: deepColor },
        uShoreColor: { value: shoreColor },
        uShoreFalloff: { value: shoreFalloff },
        uFogDensity: { value: fogDensity },
        uFrozen: { value: frozen },
        uSunDir: { value: new THREE.Vector3(1, 0, 0) },
        uNightVision: nightVisionUniform,
      },
    });

    this.mesh = new THREE.Mesh(SHARED_OCEAN_GEO, this.material);
    this.mesh.name = config.frozen ? 'OceanShellFrozen' : 'OceanShell';
    const initialRadius = oceanRadiusUnits ?? planetRadiusUnits + this.levelOffset;
    this.mesh.scale.setScalar(Math.max(0.001, initialRadius));
  }

  public update(
    sunDir: [number, number, number] | THREE.Vector3,
    planetRadiusUnits?: number,
    oceanRadiusUnits?: number,
  ): void {
    const u = this.material.uniforms;
    if (sunDir instanceof THREE.Vector3) {
      (u.uSunDir.value as THREE.Vector3).copy(sunDir).normalize();
    } else {
      (u.uSunDir.value as THREE.Vector3).set(sunDir[0], sunDir[1], sunDir[2]).normalize();
    }

    if (oceanRadiusUnits !== undefined) {
      this.mesh.scale.setScalar(Math.max(0.001, oceanRadiusUnits));
    } else if (planetRadiusUnits !== undefined) {
      this.mesh.scale.setScalar(Math.max(0.001, planetRadiusUnits + this.levelOffset));
    }
  }

  public dispose(): void {
    this.material.dispose();
  }
}

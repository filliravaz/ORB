import * as THREE from 'three';
import { nightVisionUniform } from '../shared/nightVision.ts';
import {
  HEIGHT_RAMP,
  SLOPE_RAMP,
  surveyModeUniform,
  type RampStop,
} from '../shared/surveyMode.ts';

export const MAX_TERRAIN_HOLES = 32;

export interface TerrainMaterialUniformPatch {
  boxMin?: [number, number, number];
  boxSize?: [number, number, number];
  morph?: number;
  morphScale?: number;
  sunDir?: [number, number, number] | THREE.Vector3;
  tileOrigin?: [number, number, number] | THREE.Vector3;
  nearColor?: THREE.ColorRepresentation;
  midColor?: THREE.ColorRepresentation;
  farColor?: THREE.ColorRepresentation;
  bedrockColor?: THREE.ColorRepresentation;
  midDist?: number;
  farDist?: number;
  humidity?: number;
  useVertexColors?: boolean;
  holes?: ReadonlyArray<readonly [number, number, number, number]>;
  /** Altitude of `tileOrigin` above the body radius, in metres. */
  originAltitude?: number;
  /** Lowest and highest altitude of the body in metres, for the height survey ramp. */
  heightRange?: readonly [number, number];
}

const glslFloat = (x: number): string => x.toFixed(5);

/** GLSL function mapping a value to linear RGB through the ramp stops. */
function glslRamp(name: string, stops: readonly RampStop[]): string {
  const rgb = (hex: string): string => {
    const c = new THREE.Color(hex);
    return `vec3(${glslFloat(c.r)}, ${glslFloat(c.g)}, ${glslFloat(c.b)})`;
  };
  const steps = stops.slice(1).map((stop, i) => {
    const from = glslFloat(stops[i].at);
    const span = glslFloat(stop.at - stops[i].at);
    return `    c = mix(c, ${rgb(stop.color)}, clamp((x - (${from})) / ${span}, 0.0, 1.0));`;
  });
  return `vec3 ${name}(float x) {\n    vec3 c = ${rgb(stops[0].color)};\n${steps.join('\n')}\n    return c;\n  }`;
}

const TERRAIN_VERTEX = /* glsl */ `
  #include <common>
  #include <logdepthbuf_pars_vertex>
  #include <clipping_planes_pars_vertex>

  attribute vec3 aPosQ;
  attribute vec2 aOctNrm;
  attribute vec4 aMorph;
  attribute vec4 aColor;

  uniform vec3 uBoxMin;
  uniform vec3 uBoxSize;
  uniform float uMorph;
  uniform float uMorphScale;
  uniform vec3 uTileOrigin;
  uniform float uOriginAltitude;

  varying vec3 vWorldNormal;
  varying vec3 vTilePos;
  varying float vAltitude;
  varying float vCameraDistM;
  varying vec3 vRadialUp;
  varying vec4 vVertColor;
  varying float vCameraDist;

  vec3 octDecode(vec2 enc) {
    vec2 f = enc * 2.0 - 1.0;
    vec3 n = vec3(f.x, f.y, 1.0 - abs(f.x) - abs(f.y));
    float t = clamp(-n.z, 0.0, 1.0);
    n.x += (n.x >= 0.0) ? -t : t;
    n.y += (n.y >= 0.0) ? -t : t;
    return normalize(n);
  }

  void main() {
    vec3 localPos = uBoxMin + aPosQ * uBoxSize;
    vec3 nrm = octDecode(aOctNrm);

    // Unpack morph bytes: (b0 + b1 * 256) / 65535 = radial delta, (b2, b3) = parent oct normal
    float rawDelta = (aMorph.x * 255.0 + aMorph.y * 65280.0) / 65535.0;
    float radialDelta = (rawDelta * 2.0 - 1.0) * uMorphScale;
    vec3 parentNrm = octDecode(aMorph.zw);

    vec3 morphedPos = localPos + nrm * (radialDelta * uMorph);
    vec3 finalNrm = normalize(mix(nrm, parentNrm, uMorph));

    vec4 mvPos = modelViewMatrix * vec4(morphedPos, 1.0);
    vCameraDist = length(mvPos.xyz);
    vWorldNormal = normalize(mat3(modelMatrix) * finalNrm);
    // Tile meshes are scaled uniformly from metres to scene units.
    vCameraDistM = vCameraDist / length(modelMatrix[0].xyz);
    vTilePos = morphedPos;
    // Same space as vWorldNormal: the tile mesh is rotated by the body's spin.
    vRadialUp = mat3(modelMatrix) * (uTileOrigin + morphedPos);

    // Altitude = |origin + p| - radius. Subtracting two ~1e6 m lengths leaves 0.1 m steps in
    // float32, so expand it around the origin, whose altitude is computed on the CPU.
    float originLen = max(length(uTileOrigin), 1.0);
    vec3 originDir = uTileOrigin / originLen;
    vAltitude = uOriginAltitude
      + (2.0 * dot(originDir, morphedPos) + dot(morphedPos, morphedPos) / originLen)
      / (length(originDir + morphedPos / originLen) + 1.0);

    vVertColor = aColor;

    gl_Position = projectionMatrix * mvPos;
    vec4 mvPosition = mvPos;
    #include <clipping_planes_vertex>
    #include <logdepthbuf_vertex>
  }
`;

const TERRAIN_FRAGMENT = /* glsl */ `
  #include <logdepthbuf_pars_fragment>
  #include <clipping_planes_pars_fragment>

  uniform vec3 uSunDir;
  uniform float uNightVision;
  uniform vec3 uNearColor;
  uniform vec3 uMidColor;
  uniform vec3 uFarColor;
  uniform vec3 uBedrockColor;
  uniform float uMidDist;
  uniform float uFarDist;
  uniform float uHumidity;
  uniform float uUseVertexColors;
  // Hole loop is always compiled (count 0 = no-op) so every tile shares one program.
  uniform int uHoleCount;
  uniform vec4 uHoles[${MAX_TERRAIN_HOLES}];
  uniform vec3 uTileOrigin;
  // 0 natural, 1 slope, 2 contour, 3 height (order of SURVEY_MODES)
  uniform int uSurveyMode;
  uniform vec2 uHeightRange;

  varying vec3 vWorldNormal;
  varying vec3 vTilePos;
  varying float vAltitude;
  varying float vCameraDistM;
  varying vec3 vRadialUp;
  varying vec4 vVertColor;
  varying float vCameraDist;

  ${glslRamp('slopeRamp', SLOPE_RAMP)}

  ${glslRamp('heightRamp', HEIGHT_RAMP)}

  // Line at every multiple of interval, about 2 px wide. grad = altitude change per pixel.
  float contourLine(float interval, float grad) {
    float offset = abs(fract(vAltitude / interval - 0.5) - 0.5) * interval;
    float line = 1.0 - smoothstep(0.6, 1.4, offset / grad);
    // Lines closer than a few pixels would merge into a solid fill
    return line * smoothstep(2.0, 5.0, interval / grad);
  }

  vec3 surveyColor(vec3 n, vec3 radialUp) {
    // Fixed light instead of the sun, so the night side can be surveyed too
    vec3 light = normalize(radialUp + vec3(0.5, 0.35, 0.2));
    float shade = 0.55 + 0.45 * clamp(dot(n, light), 0.0, 1.0);

    if (uSurveyMode == 1) {
      return slopeRamp(degrees(acos(clamp(dot(n, radialUp), -1.0, 1.0)))) * shade;
    }

    // Each side of the datum has its own scale, so 0 is always the body radius
    float h = vAltitude < 0.0
      ? vAltitude / max(-uHeightRange.x, 500.0)
      : vAltitude / max(uHeightRange.y, 500.0);
    if (uSurveyMode == 3) return heightRamp(h) * shade;

    float grad = max(fwidth(vAltitude), 1e-5);
    float metersPerPixel = max(length(dFdx(vTilePos)), length(dFdy(vTilePos)));
    // Level ground lying exactly on a contour would be filled by its line
    float sloped = smoothstep(0.002, 0.006, grad / max(metersPerPixel, 1e-6));
    // Intervals 10, 50, 250 and 1250 m; the finer one fades out as the camera moves away
    float lod = clamp(log(max(vCameraDistM, 1.0) / 1000.0) / log(5.0), 0.0, 2.0);
    float interval = 10.0 * pow(5.0, floor(lod));
    float line = max(
      contourLine(interval, grad) * (1.0 - fract(lod)),
      contourLine(interval * 5.0, grad)
    );
    vec3 base = mix(vec3(0.030, 0.036, 0.046), vec3(0.110, 0.120, 0.135), clamp(0.5 + 0.5 * h, 0.0, 1.0));
    return mix(base * shade, vec3(0.85, 0.62, 0.22), line * sloped * 0.85);
  }

  void main() {
    #include <clipping_planes_fragment>
    // Cave/underground cutout spheres in planet-local meters
    for (int i = 0; i < ${MAX_TERRAIN_HOLES}; i++) {
      if (i >= uHoleCount) break;
      vec4 hole = uHoles[i];
      if (hole.w > 0.0 && distance(uTileOrigin + vTilePos, hole.xyz) < hole.w) {
        discard;
      }
    }

    vec3 n = normalize(vWorldNormal);
    vec3 radialUp = normalize(vRadialUp);
    float slope = 1.0 - clamp(dot(n, radialUp), 0.0, 1.0);

    // Distance-blended color stages (near -> mid -> far)
    float midT = smoothstep(uMidDist * 0.45, uMidDist, vCameraDist);
    float farT = smoothstep(uFarDist * 0.45, uFarDist, vCameraDist);
    vec3 distColor = mix(uNearColor, uMidColor, midT);
    distColor = mix(distColor, uFarColor, farT);

    // Slope + humidity drive bedrock exposure (crisp snow flats vs dark slate slopes)
    float bedrockMask = smoothstep(0.06 + uHumidity * 0.06, 0.24, slope);
    vec3 albedo = mix(distColor, uBedrockColor, bedrockMask);
    albedo = mix(albedo, albedo * vVertColor.rgb, uUseVertexColors);

    // Soft day/night terminator: wrapped lambert blended with a smoothed falloff,
    // then a dim cool night side that keeps relief readable without a hard cut.
    float ndotl = dot(n, normalize(uSunDir));
    float diffuse = max(ndotl, 0.0);
    float wrapL = clamp((ndotl + 0.2) / 1.2, 0.0, 1.0);
    float term = wrapL * wrapL * (3.0 - 2.0 * wrapL);
    float dayAmt = 0.55 * term + 0.45 * diffuse;
    dayAmt = mix(dayAmt, max(dayAmt, 0.62), uNightVision);
    float hemiFill = 0.5 + 0.5 * dot(n, radialUp);
    vec3 nightTint = vec3(0.42, 0.56, 0.86);
    vec3 nightLight = albedo * nightTint * mix(0.035, 0.09, hemiFill);
    vec3 lit = nightLight + albedo * dayAmt * 0.95;
    // Night vision needs a floor: dark rock lit by a factor alone still reads as black.
    vec3 nvLit = (albedo * 0.6 + vec3(0.07, 0.09, 0.09)) * (1.0 - 0.6 * smoothstep(0.0, 0.3, slope));
    lit = mix(lit, max(lit, nvLit), uNightVision);
    if (uSurveyMode != 0) lit = surveyColor(n, radialUp);

    gl_FragColor = vec4(lit, 1.0);
    #include <colorspace_fragment>
    #include <logdepthbuf_fragment>
  }
`;

// Read-only placeholder shared by every tile that has no holes (count = 0 means it is never read).
// Replaced by a private array the first time a tile actually receives holes.
const SHARED_EMPTY_HOLES: THREE.Vector4[] = Array.from(
  { length: MAX_TERRAIN_HOLES },
  () => new THREE.Vector4(0, 0, 0, 0),
);

export function createTerrainMaterial(
  initial: TerrainMaterialUniformPatch = {},
): THREE.ShaderMaterial {
  const material = new THREE.ShaderMaterial({
    vertexShader: TERRAIN_VERTEX,
    fragmentShader: TERRAIN_FRAGMENT,
    uniforms: {
      uBoxMin: { value: new THREE.Vector3(0, 0, 0) },
      uBoxSize: { value: new THREE.Vector3(1, 1, 1) },
      uMorph: { value: 0 },
      uMorphScale: { value: 1 },
      uTileOrigin: { value: new THREE.Vector3(0, 0, 0) },
      uSunDir: { value: new THREE.Vector3(1, 0, 0) },
      uNightVision: nightVisionUniform,
      uSurveyMode: surveyModeUniform,
      uOriginAltitude: { value: 0 },
      uHeightRange: { value: new THREE.Vector2(-1000, 4000) },
      uNearColor: { value: new THREE.Color('#64748b') },
      uMidColor: { value: new THREE.Color('#475569') },
      uFarColor: { value: new THREE.Color('#334155') },
      uBedrockColor: { value: new THREE.Color('#1e293b') },
      uMidDist: { value: 30_000 },
      uFarDist: { value: 250_000 },
      uHumidity: { value: 0.35 },
      uUseVertexColors: { value: 0 },
      uHoleCount: { value: 0 },
      uHoles: { value: SHARED_EMPTY_HOLES },
    },
  });

  updateTerrainMaterialUniforms(material, initial);
  return material;
}

/**
 * Updates `TerrainMaterial` uniforms in place with zero allocations.
 */
export function updateTerrainMaterialUniforms(
  material: THREE.ShaderMaterial,
  patch: TerrainMaterialUniformPatch,
): void {
  const u = material.uniforms;
  if (patch.boxMin) {
    (u.uBoxMin.value as THREE.Vector3).set(patch.boxMin[0], patch.boxMin[1], patch.boxMin[2]);
  }
  if (patch.boxSize) {
    (u.uBoxSize.value as THREE.Vector3).set(patch.boxSize[0], patch.boxSize[1], patch.boxSize[2]);
  }
  if (patch.morph !== undefined) {
    u.uMorph.value = patch.morph;
  }
  if (patch.morphScale !== undefined) {
    u.uMorphScale.value = patch.morphScale;
  }
  if (patch.tileOrigin) {
    if (patch.tileOrigin instanceof THREE.Vector3) {
      (u.uTileOrigin.value as THREE.Vector3).copy(patch.tileOrigin);
    } else {
      (u.uTileOrigin.value as THREE.Vector3).set(
        patch.tileOrigin[0],
        patch.tileOrigin[1],
        patch.tileOrigin[2],
      );
    }
  }
  if (patch.sunDir) {
    if (patch.sunDir instanceof THREE.Vector3) {
      (u.uSunDir.value as THREE.Vector3).copy(patch.sunDir);
    } else {
      (u.uSunDir.value as THREE.Vector3).set(patch.sunDir[0], patch.sunDir[1], patch.sunDir[2]);
    }
  }
  if (patch.nearColor !== undefined) {
    (u.uNearColor.value as THREE.Color).set(patch.nearColor);
  }
  if (patch.midColor !== undefined) {
    (u.uMidColor.value as THREE.Color).set(patch.midColor);
  }
  if (patch.farColor !== undefined) {
    (u.uFarColor.value as THREE.Color).set(patch.farColor);
  }
  if (patch.bedrockColor !== undefined) {
    (u.uBedrockColor.value as THREE.Color).set(patch.bedrockColor);
  }
  if (patch.midDist !== undefined) {
    u.uMidDist.value = patch.midDist;
  }
  if (patch.farDist !== undefined) {
    u.uFarDist.value = patch.farDist;
  }
  if (patch.originAltitude !== undefined) {
    u.uOriginAltitude.value = patch.originAltitude;
  }
  if (patch.heightRange) {
    (u.uHeightRange.value as THREE.Vector2).set(patch.heightRange[0], patch.heightRange[1]);
  }
  if (patch.humidity !== undefined) {
    u.uHumidity.value = patch.humidity;
  }
  if (patch.useVertexColors !== undefined) {
    u.uUseVertexColors.value = patch.useVertexColors ? 1 : 0;
  }
  if (patch.holes !== undefined) {
    const count = Math.min(MAX_TERRAIN_HOLES, patch.holes.length);
    u.uHoleCount.value = count;
    if (count > 0) {
      // Allocate the private hole array only for tiles that really have holes.
      if (u.uHoles.value === SHARED_EMPTY_HOLES) {
        u.uHoles.value = Array.from(
          { length: MAX_TERRAIN_HOLES },
          () => new THREE.Vector4(0, 0, 0, 0),
        );
      }
      const target = u.uHoles.value as THREE.Vector4[];
      for (let i = 0; i < count; i += 1) {
        const h = patch.holes[i];
        target[i].set(h[0], h[1], h[2], h[3]);
      }
    }
  }
}

/**
 * Helper to build a Three.js `BufferGeometry` from packed terrain worker output.
 * Uses normalized `Uint16`/`Uint8` attributes for exact precision and minimal VRAM.
 */
export function buildTerrainTileGeometry(
  posQ: Uint16Array,
  octNrm: Uint8Array,
  morph: Uint32Array,
  indices: Uint16Array | Uint32Array,
  colors?: Uint8Array,
  boxMin?: readonly [number, number, number],
  boxSize?: readonly [number, number, number],
  morphScale = 0,
): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('aPosQ', new THREE.BufferAttribute(posQ, 3, true));
  geometry.setAttribute('aOctNrm', new THREE.BufferAttribute(octNrm, 2, true));
  const morphBytes = new Uint8Array(morph.buffer, morph.byteOffset, morph.byteLength);
  geometry.setAttribute('aMorph', new THREE.BufferAttribute(morphBytes, 4, true));
  const colorBytes = colors ?? new Uint8Array(morph.length * 4).fill(255);
  geometry.setAttribute('aColor', new THREE.BufferAttribute(colorBytes, 4, true));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  if (boxMin && boxSize) {
    const cx = boxMin[0] + boxSize[0] * 0.5;
    const cy = boxMin[1] + boxSize[1] * 0.5;
    const cz = boxMin[2] + boxSize[2] * 0.5;
    const radius = 0.5 * Math.hypot(boxSize[0], boxSize[1], boxSize[2]) + Math.max(0, morphScale);
    geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(cx, cy, cz), radius);
    geometry.boundingBox = new THREE.Box3(
      new THREE.Vector3(boxMin[0], boxMin[1], boxMin[2]),
      new THREE.Vector3(boxMin[0] + boxSize[0], boxMin[1] + boxSize[1], boxMin[2] + boxSize[2]),
    );
  }
  return geometry;
}

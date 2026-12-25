import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applySurveyMode,
  HEIGHT_RAMP,
  persistSurveyMode,
  readPersistedSurveyMode,
  SLOPE_RAMP,
  SURVEY_MODES,
  surveyModeUniform,
} from '../shared/surveyMode.ts';
import { getTileOrigin } from './cubeSphere.ts';
import { createTerrainMaterial } from './TerrainMaterial.ts';
import {
  generateTerrainTile,
  sampleModifiedTerrainHeightAtDir,
  type TerrainHeightmapInput,
  type TerrainModRect,
} from './terrainWorker.ts';

test('switching the survey mode changes one shared number and no material', () => {
  const a = createTerrainMaterial();
  const b = createTerrainMaterial();
  const before = [a.version, a.fragmentShader, a.customProgramCacheKey()];
  assert.equal(a.uniforms.uSurveyMode, surveyModeUniform);
  assert.equal(b.uniforms.uSurveyMode, surveyModeUniform);
  for (const [i, mode] of SURVEY_MODES.entries()) {
    applySurveyMode(mode);
    assert.equal(a.uniforms.uSurveyMode.value, i);
  }
  applySurveyMode('natural');
  assert.deepEqual([a.version, a.fragmentShader, a.customProgramCacheKey()], before);
});

test('the survey mode is persisted and an unknown stored value falls back to natural', () => {
  const store = new Map<string, string>();
  const had = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) },
  });
  try {
    persistSurveyMode('contour');
    assert.equal(readPersistedSurveyMode(), 'contour');
    for (const key of store.keys()) store.set(key, 'nonsense');
    assert.equal(readPersistedSurveyMode(), 'natural');
  } finally {
    if (had) Object.defineProperty(globalThis, 'localStorage', had);
    else delete (globalThis as { localStorage?: unknown }).localStorage;
  }
});

test('survey ramps have ascending stops', () => {
  for (const ramp of [SLOPE_RAMP, HEIGHT_RAMP]) {
    for (let i = 1; i < ramp.length; i += 1) assert.ok(ramp[i].at > ramp[i - 1].at);
  }
});

const f = Math.fround;
/** The vertex shader's altitude, with every step rounded to float32. */
function shaderAltitude(origin: number[], p: number[]): number {
  const dot = (a: number[], b: number[]) =>
    f(f(f(f(a[0]) * f(b[0])) + f(f(a[1]) * f(b[1]))) + f(f(a[2]) * f(b[2])));
  const len = f(Math.sqrt(dot(origin, origin)));
  const dir = origin.map((v) => f(f(v) / len));
  const q = dir.map((v, i) => f(v + f(f(p[i]) / len)));
  const top = f(f(2 * dot(dir, p)) + f(dot(p, p) / len));
  return f(top / f(f(Math.sqrt(dot(q, q))) + 1));
}

test('shader altitude stays within 5 cm in float32 on a 1,000 km body', () => {
  const R = 1_000_000;
  for (const [level, i, j] of [[8, 100, 37], [6, 12, 50], [4, 3, 9]] as const) {
    const origin = getTileOrigin(4, level, i, j, R);
    const half = (Math.PI * R) / 4 / 2 ** level;
    for (const [dx, dy, height] of [[0, 0, 0], [half, -half, 812.5], [-half, half * 0.3, -140.25]]) {
      const x = origin[0] + dx;
      const y = origin[1] + dy;
      const z = Math.sqrt((R + height) ** 2 - x * x - y * y);
      const p = [dx, dy, z - origin[2]];
      assert.ok(Math.abs(shaderAltitude(origin, p) - height) < 0.05, `level ${level}: ${shaderAltitude(origin, p)} vs ${height}`);
    }
  }
});

test('POIs and tiles agree on the ground height where a small and a large flattened area overlap', () => {
  const R = 1_000_000;
  const hm: TerrainHeightmapInput = { data: new Uint16Array(16), width: 4, height: 4, heightScale: 1_000, heightBias: 0 };
  const dir = getTileOrigin(4, 8, 128, 128, 1);
  const center = dir.map((v) => v * R) as [number, number, number];
  // The large one is outside the worker's grid, so it is blended last whatever the list order
  const mods: TerrainModRect[] = [
    { center: [center[0] + 9_000, center[1], center[2]], radius: 15_500, targetHeight: 900, falloff: 0.9 },
    { center: [center[0] + 1_500, center[1], center[2]], radius: 3_100, targetHeight: 100, falloff: 0.9 },
  ];
  const tile = generateTerrainTile({ id: 't', face: 4, level: 8, i: 128, j: 128, radius: R, segments: 2, heightmap: hm, mods });
  const mid = 4 * 3; // centre vertex of a 3 x 3 tile
  const p = [0, 1, 2].map((a) => tile.origin[a] + tile.boxMin[a] + (tile.posQ[mid + a] / 65535) * tile.boxSize[a]);
  const drawn = Math.hypot(p[0], p[1], p[2]) - R;
  const sampled = sampleModifiedTerrainHeightAtDir(hm, dir, R, false, mods);
  assert.ok(drawn > 10, 'the test point must be inside the blend');
  assert.ok(Math.abs(drawn - sampled) < 0.5, `drawn ${drawn}, sampled ${sampled}`);
});

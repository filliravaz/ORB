import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import {
  CUBE_FACE_COUNT,
  cubeFaceUvToUnitDir,
  decodeSignedRadialDelta,
  dequantizePos16,
  dirToHemiUv,
  dirToSphericalUv,
  encodeSignedRadialDelta,
  octDecode,
  octEncode,
  packMorphUint32,
  quantizePos16,
  unpackMorphUint32,
  type CubeFace,
  type Vec3Tuple,
} from './cubeSphere.ts';
import { buildTileIndices, QuadtreeController } from './QuadtreeController.ts';
import {
  generateTerrainTile,
  getCachedWorkerBodyId,
  initWorkerBody,
  sampleBicubicHeightmap,
  sampleEcoHeight,
  sampleHeightmapAtDir,
  sampleModifiedTerrainHeightAtDir,
} from './terrainWorker.ts';
import { buildTerrainTileGeometry, createTerrainMaterial } from './TerrainMaterial.ts';
import { AtmosphereLayer, buildTransmittanceLutData } from './AtmosphereLayer.ts';

function dist3(a: Vec3Tuple, b: Vec3Tuple): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

test('cubeFaceUvToUnitDir returns unit vectors across all 6 faces', () => {
  for (let f = 0; f < CUBE_FACE_COUNT; f += 1) {
    for (const u of [0, 0.25, 0.5, 0.75, 1]) {
      for (const v of [0, 0.25, 0.5, 0.75, 1]) {
        const d = cubeFaceUvToUnitDir(f as CubeFace, u, v);
        const len = Math.hypot(d[0], d[1], d[2]);
        assert.ok(Math.abs(len - 1) < 1e-12, `expected unit length on face ${f}, got ${len}`);
      }
    }
  }
});

test('cubeFaceUvToUnitDir is continuous across adjacent cube face seams', () => {
  const samples = [0, 0.1, 0.33, 0.5, 0.72, 1];
  for (const t of samples) {
    // +Z (4) right edge (u=1) meets +X (0) left edge (u=0)
    const a = cubeFaceUvToUnitDir(4, 1, t);
    const b = cubeFaceUvToUnitDir(0, 0, t);
    assert.ok(dist3(a, b) < 1e-12, `seam mismatch (+Z/+X) at t=${t}`);

    // +X (0) right edge (u=1) meets -Z (5) left edge (u=0)
    const c = cubeFaceUvToUnitDir(0, 1, t);
    const d = cubeFaceUvToUnitDir(5, 0, t);
    assert.ok(dist3(c, d) < 1e-12, `seam mismatch (+X/-Z) at t=${t}`);

    // -Z (5) right edge (u=1) meets -X (1) left edge (u=0)
    const e = cubeFaceUvToUnitDir(5, 1, t);
    const f = cubeFaceUvToUnitDir(1, 0, t);
    assert.ok(dist3(e, f) < 1e-12, `seam mismatch (-Z/-X) at t=${t}`);

    // -X (1) right edge (u=1) meets +Z (4) left edge (u=0)
    const g = cubeFaceUvToUnitDir(1, 1, t);
    const h = cubeFaceUvToUnitDir(4, 0, t);
    assert.ok(dist3(g, h) < 1e-12, `seam mismatch (-X/+Z) at t=${t}`);

    // +Z (4) top edge (v=1) meets +Y (2) bottom edge (v=0)
    const i = cubeFaceUvToUnitDir(4, t, 1);
    const j = cubeFaceUvToUnitDir(2, t, 0);
    assert.ok(dist3(i, j) < 1e-12, `seam mismatch (+Z/+Y) at t=${t}`);

    // +Z (4) bottom edge (v=0) meets -Y (3) top edge (v=1)
    const k = cubeFaceUvToUnitDir(4, t, 0);
    const l = cubeFaceUvToUnitDir(3, t, 1);
    assert.ok(dist3(k, l) < 1e-12, `seam mismatch (+Z/-Y) at t=${t}`);
  }
});

test('spherical and hemi UVs stay finite and within [0, 1]', () => {
  for (let f = 0; f < CUBE_FACE_COUNT; f += 1) {
    for (const u of [0, 0.5, 1]) {
      for (const v of [0, 0.5, 1]) {
        const d = cubeFaceUvToUnitDir(f as CubeFace, u, v);
        const [su, sv] = dirToSphericalUv(d[0], d[1], d[2]);
        const [hu, hv] = dirToHemiUv(d[0], d[1], d[2]);
        assert.ok(su >= 0 && su <= 1 && sv >= 0 && sv <= 1);
        assert.ok(hu >= 0 && hu <= 1 && hv >= 0 && hv <= 1);
      }
    }
  }
});

test('octEncode / octDecode round-trip preserves normals within uint8 precision', () => {
  let maxErr = 0;
  for (let f = 0; f < CUBE_FACE_COUNT; f += 1) {
    for (let u = 0; u <= 1; u += 0.2) {
      for (let v = 0; v <= 1; v += 0.2) {
        const d = cubeFaceUvToUnitDir(f as CubeFace, u, v);
        const [qx, qy] = octEncode(d[0], d[1], d[2]);
        assert.ok(qx >= 0 && qx <= 255 && qy >= 0 && qy <= 255);
        const dec = octDecode(qx, qy);
        const err = dist3(d, dec);
        if (err > maxErr) maxErr = err;
        assert.ok(Math.abs(Math.hypot(dec[0], dec[1], dec[2]) - 1) < 1e-12);
      }
    }
  }
  assert.ok(maxErr < 0.025, `max oct round-trip error too high: ${maxErr}`);
});

test('quantizePos16 and packMorphUint32 round-trip accurately', () => {
  const boxMin: Vec3Tuple = [-500, -120, -400];
  const boxSize: Vec3Tuple = [1000, 240, 800];
  const sample: Vec3Tuple = [123.4, -45.6, 210.9];
  const [qx, qy, qz] = quantizePos16(sample[0], sample[1], sample[2], boxMin, boxSize);
  const back = dequantizePos16(qx, qy, qz, boxMin, boxSize);
  assert.ok(dist3(sample, back) < 0.05);

  const deltaQ = encodeSignedRadialDelta(-18.5, 50);
  const packed = packMorphUint32(deltaQ, 77, 203);
  const unpacked = unpackMorphUint32(packed);
  assert.equal(unpacked.deltaQ16, deltaQ);
  assert.equal(unpacked.parentOctX, 77);
  assert.equal(unpacked.parentOctY, 203);
  assert.ok(Math.abs(decodeSignedRadialDelta(unpacked.deltaQ16, 50) - -18.5) < 0.01);
});

test('generateTerrainTile emits origin-relative packed buffers and applies mods', () => {
  const radius = 1_000_000;
  const segments = 16;
  const hmData = new Float32Array(16 * 16);
  hmData.fill(0.5);

  const centerDir = cubeFaceUvToUnitDir(4, 0.5, 0.5);
  const modCenter: Vec3Tuple = [
    centerDir[0] * radius,
    centerDir[1] * radius,
    centerDir[2] * radius,
  ];

  const tile = generateTerrainTile({
    id: '4:0:0:0',
    face: 4,
    level: 0,
    i: 0,
    j: 0,
    radius,
    segments,
    heightmap: {
      data: hmData,
      width: 16,
      height: 16,
      heightScale: 1000,
    },
    mods: [
      {
        center: modCenter,
        radius: 150_000,
        targetHeight: 1200,
        falloff: 0.25,
      },
    ],
    modCellSizeMeters: 50_000,
    includeColors: true,
  });

  const vertCount = (segments + 1) * (segments + 1);
  assert.equal(tile.posQ.length, vertCount * 3);
  assert.equal(tile.octNrm.length, vertCount * 2);
  assert.equal(tile.morph.length, vertCount);
  assert.equal(tile.colors?.length, vertCount * 4);
  assert.ok(tile.hMin <= 500.1 && tile.hMax >= 1190, `unexpected hMin/hMax: ${tile.hMin}/${tile.hMax}`);
  assert.ok(Math.abs(tile.origin[2] - radius) < 1e-6);
});

test('buildTileIndices returns valid bounded indices for small n and Uint32 for 256', () => {
  const small = buildTileIndices(4);
  assert.ok(small instanceof Uint16Array);
  assert.equal(small.length, 4 * 4 * 6);
  const maxVert = 5 * 5 - 1;
  for (let k = 0; k < small.length; k += 1) {
    assert.ok(small[k] >= 0 && small[k] <= maxVert);
  }
  assert.equal(buildTileIndices(4), small, 'expected cached index buffer reuse');

  const full = buildTileIndices(256);
  assert.ok(full instanceof Uint32Array);
  assert.equal(full.length, 256 * 256 * 6);
});

test('QuadtreeController handles SSE hysteresis, parent-until-4-children-ready, morph, and LRU eviction', () => {
  const radius = 500_000;
  const qt = new QuadtreeController({
    radius,
    minLevel: 0,
    maxLevel: 2,
    sseThreshold: 100,
    mergeHysteresis: 0.7,
    maxTiles: 10,
    morphDurationMs: 250,
    viewportHeightPx: 1000,
    fovDeg: 60,
  });

  // Initial update requests all 6 root cube faces
  const r0 = qt.update([0, 0, radius * 1.4], 0);
  assert.equal(r0.toRequest.length, 6);
  assert.equal(r0.visible.length, 0);

  for (const k of r0.toRequest) {
    qt.markTileReady(`${k.face}:${k.level}:${k.i}:${k.j}`, 0);
  }

  // Close camera splits face +Z (4:0:0:0); parent stays visible until all 4 children are ready
  const r1 = qt.update([0, 0, radius * 1.05], 10);
  const face4Children = r1.toRequest.filter((k) => k.face === 4 && k.level === 1);
  assert.equal(face4Children.length, 4);
  assert.ok(r1.visible.some((v) => v.id === '4:0:0:0'), 'parent must stay visible until 4 children ready');

  // Mark only 3 children ready -> parent must STILL stay visible
  for (let i = 0; i < 3; i += 1) {
    const k = face4Children[i];
    qt.markTileReady(`${k.face}:${k.level}:${k.i}:${k.j}`, 20);
  }
  const r2 = qt.update([0, 0, radius * 1.05], 30);
  assert.ok(r2.visible.some((v) => v.id === '4:0:0:0'), 'parent must stay visible with only 3/4 children ready');

  // Mark 4th child ready -> children replace parent starting at morph = 1
  const last = face4Children[3];
  qt.markTileReady(`${last.face}:${last.level}:${last.i}:${last.j}`, 40);
  const r3 = qt.update([0, 0, radius * 1.05], 50);
  assert.ok(!r3.visible.some((v) => v.id === '4:0:0:0'), 'parent should be replaced once all 4 children are ready');
  const child0 = r3.visible.find((v) => v.id === '4:1:0:0');
  assert.ok(child0 && child0.morph === 1, `expected initial morph 1, got ${child0?.morph}`);

  // Halfway through morphDurationMs (250 ms)
  const r4 = qt.update([0, 0, radius * 1.05], 175);
  const childMid = r4.visible.find((v) => v.id === '4:1:0:0');
  assert.ok(childMid && childMid.morph > 0 && childMid.morph < 1, `expected mid morph, got ${childMid?.morph}`);

  // After morph completes -> morph = 0
  const r5 = qt.update([0, 0, radius * 1.05], 320);
  const childEnd = r5.visible.find((v) => v.id === '4:1:0:0');
  assert.ok(childEnd && childEnd.morph === 0, `expected completed morph 0, got ${childEnd?.morph}`);

  // Move far away so hysteresis merges back to root, then verify LRU eviction caps total tiles
  const rFar = qt.update([0, 0, radius * 25], 400);
  assert.ok(rFar.visible.some((v) => v.id === '4:0:0:0'), 'expected merge back to root when far');
  assert.ok(qt.getTileCount() <= 10, `expected LRU cap <= 10, got ${qt.getTileCount()}`);

  qt.dispose();
  assert.equal(qt.getTileCount(), 0);
});

test('buildTransmittanceLutData produces finite values in [0, 1]', () => {
  const lut = buildTransmittanceLutData(
    {
      radiusKm: 1000,
      atmoHeightKm: 80,
      rayleigh: { heightScale: 8, beta: [0.0058, 0.0135, 0.0331] },
      mie: { heightScale: 1.8, beta: [0.004, 0.004, 0.004], g: 0.76 },
      absorption: { layerHeight: 25, layerThickness: 15, beta: [0.00065, 0.00188, 0.00008] },
      sunLin: [1, 0.98, 0.95],
    },
    32,
    16,
  );

  assert.equal(lut.length, 32 * 16 * 4);
  for (let i = 0; i < lut.length; i += 1) {
    assert.ok(Number.isFinite(lut[i]), `non-finite value at ${i}: ${lut[i]}`);
    assert.ok(lut[i] >= 0 && lut[i] <= 1, `out-of-range value at ${i}: ${lut[i]}`);
  }

  // At surface (y=0), zenith (u=1) transmits more blue/red light than horizon (u=0.5)
  const horizonIdx = 16 * 4;
  const zenithIdx = 31 * 4;
  assert.ok(lut[zenithIdx] > lut[horizonIdx], 'zenith transmittance should exceed horizon transmittance');
});

test('buildTerrainTileGeometry binds aPosQ, aOctNrm, aMorph, and aColor attributes', () => {
  const segments = 4;
  const vertCount = (segments + 1) * (segments + 1);
  const posQ = new Uint16Array(vertCount * 3);
  const octNrm = new Uint8Array(vertCount * 2);
  const morph = new Uint32Array(vertCount);
  const indices = buildTileIndices(segments);

  // Without explicit colors -> defaults to white RGBA Uint8Array
  const geoDefault = buildTerrainTileGeometry(posQ, octNrm, morph, indices);
  assert.equal(geoDefault.getAttribute('aPosQ')?.count, vertCount);
  assert.equal(geoDefault.getAttribute('aOctNrm')?.count, vertCount);
  assert.equal(geoDefault.getAttribute('aMorph')?.count, vertCount);
  assert.equal(geoDefault.getAttribute('aColor')?.count, vertCount);
  assert.equal(geoDefault.getAttribute('aColor')?.itemSize, 4);
  assert.equal(geoDefault.getAttribute('aColor')?.array[0], 255);
  assert.equal(geoDefault.getAttribute('color'), undefined);
  geoDefault.dispose();

  // With explicit colors -> uses provided buffer
  const customColors = new Uint8Array(vertCount * 4).fill(128);
  const geoColored = buildTerrainTileGeometry(posQ, octNrm, morph, indices, customColors);
  assert.equal(geoColored.getAttribute('aColor')?.count, vertCount);
  assert.equal(geoColored.getAttribute('aColor')?.array[0], 128);
  geoColored.dispose();
});

test('AtmosphereLayer uses UnsignedByteType LUT and rescales uniforms on radius change', () => {
  const layer = new AtmosphereLayer(
    {
      radiusKm: 1000,
      atmoHeightKm: 80,
      rayleigh: { heightScale: 8, beta: [0.0058, 0.0135, 0.0331] },
      mie: { heightScale: 2, beta: [0.004, 0.003, 0.002], g: 0.76 },
      absorption: { layerHeight: 25, layerThickness: 15, beta: [0.001, 0.002, 0.0005] },
      sunLin: [1, 0.98, 0.95],
    },
    100,
    16,
    8,
  );

  assert.equal(layer.lutTexture.type, THREE.UnsignedByteType);
  assert.equal(layer.lutTexture.minFilter, THREE.LinearFilter);

  const mat = layer.mesh.material as THREE.ShaderMaterial;
  assert.doesNotMatch(mat.fragmentShader, /\b(modelMatrix|modelViewMatrix|projectionMatrix|normalMatrix)\b/);
  assert.match(mat.vertexShader, /varying\s+vec3\s+vCenter\s*;/);
  assert.match(mat.fragmentShader, /varying\s+vec3\s+vCenter\s*;/);

  const uniforms = mat.uniforms;
  const rH1 = uniforms.uRayleighH.value as number;
  const mH1 = uniforms.uMieH.value as number;
  const bR1 = (uniforms.uBetaR.value as THREE.Vector3).x;
  const bM1 = (uniforms.uBetaM.value as THREE.Vector3).x;
  const bA1 = (uniforms.uBetaA.value as THREE.Vector3).x;

  // Double the planet radius -> scale heights double, extinction betas halve
  layer.update([0, 1, 0], 200);

  assert.ok(Math.abs((uniforms.uRayleighH.value as number) - rH1 * 2) < 1e-6);
  assert.ok(Math.abs((uniforms.uMieH.value as number) - mH1 * 2) < 1e-6);
  assert.ok(Math.abs((uniforms.uBetaR.value as THREE.Vector3).x - bR1 * 0.5) < 1e-6);
  assert.ok(Math.abs((uniforms.uBetaM.value as THREE.Vector3).x - bM1 * 0.5) < 1e-6);
  assert.ok(Math.abs((uniforms.uBetaA.value as THREE.Vector3).x - bA1 * 0.5) < 1e-6);
  assert.ok(Math.abs(layer.mesh.scale.x - 216) < 1e-6);

  layer.dispose();
});

test('generateTerrainTile applies oversized mods that exceed the spatial grid cell cap', () => {
  const radius = 1_000_000;
  const centerDir = cubeFaceUvToUnitDir(4, 0.5, 0.5);
  const tile = generateTerrainTile({
    id: '4:0:0:0',
    face: 4,
    level: 0,
    i: 0,
    j: 0,
    radius,
    segments: 8,
    mods: [
      {
        center: [centerDir[0] * radius, centerDir[1] * radius, centerDir[2] * radius],
        radius: 100_000,
        targetHeight: 900,
        falloff: 0.2,
      },
    ],
    // Small cell size guarantees (> 512 cells) so it routes through oversized fallback
    modCellSizeMeters: 5_000,
  });

  assert.ok(tile.hMax >= 890, `expected oversized mod to apply, got hMax=${tile.hMax}`);
});

test('buildTileIndices winds every triangle counter-clockwise facing outward on all 6 cube faces', () => {
  const n = 2;
  const stride = n + 1;
  const indices = buildTileIndices(n);
  for (let f = 0; f < CUBE_FACE_COUNT; f += 1) {
    const verts: Vec3Tuple[] = [];
    for (let y = 0; y < stride; y += 1) {
      for (let x = 0; x < stride; x += 1) {
        verts.push(cubeFaceUvToUnitDir(f as CubeFace, x / n, y / n));
      }
    }
    for (let k = 0; k < indices.length; k += 3) {
      const p0 = verts[indices[k]];
      const p1 = verts[indices[k + 1]];
      const p2 = verts[indices[k + 2]];
      const e1x = p1[0] - p0[0];
      const e1y = p1[1] - p0[1];
      const e1z = p1[2] - p0[2];
      const e2x = p2[0] - p0[0];
      const e2y = p2[1] - p0[1];
      const e2z = p2[2] - p0[2];
      const nx = e1y * e2z - e1z * e2y;
      const ny = e1z * e2x - e1x * e2z;
      const nz = e1x * e2y - e1y * e2x;
      const dot = nx * p0[0] + ny * p0[1] + nz * p0[2];
      assert.ok(dot > 0, `face ${f} tri ${k / 3} wound inward (dot=${dot})`);
    }
  }
});

test('AtmosphereLayer normalizes meter-valued heightScale/absorption entries and fades inside atmosphere', () => {
  const layer = new AtmosphereLayer(
    {
      radiusKm: 1000,
      atmoHeightKm: 106,
      rayleigh: { heightScale: 8750, beta: [0.00000638, 0.00001485, 0.00003641] },
      mie: { heightScale: 1575, beta: 0.0000231, g: 0.76 },
      absorption: { layerHeight: 37100, layerThickness: 23320, beta: [7.15e-7, 0.000002068, 9.35e-8] },
    },
    1,
    16,
    8,
  );
  const mat = layer.mesh.material as THREE.ShaderMaterial;
  const u = mat.uniforms;
  // unitScale = 1 / 1000, so 8.75 km -> 0.00875 units (NOT 8.75 units)
  assert.ok(Math.abs((u.uRayleighH.value as number) - 0.00875) < 1e-6);
  assert.ok(Math.abs((u.uMieH.value as number) - 0.001575) < 1e-6);
  assert.ok(Math.abs((u.uAbsHeight.value as number) - 37.1 / 106) < 1e-6);
  assert.ok(Math.abs((u.uAbsThickness.value as number) - 23.32 / 106) < 1e-6);
  assert.match(mat.fragmentShader, /camAlt/);
  assert.match(mat.fragmentShader, /insideFade/);
  assert.match(mat.fragmentShader, /pow\(\s*smoothstep\(/);
  layer.dispose();
});

test('buildTerrainTileGeometry sets local-meter bounds and createTerrainMaterial supports log depth buffer', () => {
  const segments = 4;
  const vertCount = (segments + 1) * (segments + 1);
  const posQ = new Uint16Array(vertCount * 3);
  const octNrm = new Uint8Array(vertCount * 2);
  const morph = new Uint32Array(vertCount);
  const indices = buildTileIndices(segments);
  const boxMin: Vec3Tuple = [-500, -100, -400];
  const boxSize: Vec3Tuple = [1000, 200, 800];

  const geo = buildTerrainTileGeometry(posQ, octNrm, morph, indices, undefined, boxMin, boxSize);
  assert.ok(geo.boundingSphere, 'expected boundingSphere to be populated from boxMin/boxSize');
  assert.ok(Math.abs(geo.boundingSphere.center.x - 0) < 1e-6);
  assert.ok(Math.abs(geo.boundingSphere.center.y - 0) < 1e-6);
  assert.ok(Math.abs(geo.boundingSphere.center.z - 0) < 1e-6);
  const expectedRadius = 0.5 * Math.hypot(boxSize[0], boxSize[1], boxSize[2]);
  assert.ok(Math.abs(geo.boundingSphere.radius - expectedRadius) < 1e-6);
  assert.ok(geo.boundingBox);
  assert.equal(geo.boundingBox.min.x, -500);
  assert.equal(geo.boundingBox.max.z, 400);
  geo.dispose();

  const mat = createTerrainMaterial({ boxMin, boxSize });
  assert.match(mat.vertexShader, /#include <logdepthbuf_pars_vertex>/);
  assert.match(mat.vertexShader, /#include <logdepthbuf_vertex>/);
  assert.match(mat.fragmentShader, /#include <logdepthbuf_pars_fragment>/);
  assert.match(mat.fragmentShader, /#include <logdepthbuf_fragment>/);
  mat.dispose();
});

test('sampleHeightmapAtDir matches generateTerrainTile elevation at tile center', () => {
  const radius = 1_000_000;
  const hmData = new Uint16Array(16 * 16);
  for (let y = 0; y < 16; y += 1) {
    for (let x = 0; x < 16; x += 1) {
      hmData[y * 16 + x] = Math.round(((x + y) / 30) * 65535);
    }
  }
  const hm = {
    data: hmData,
    width: 16,
    height: 16,
    heightScale: 4000,
    heightBias: 0,
  };
  const dir = cubeFaceUvToUnitDir(4, 0.5, 0.5);
  const sampled = sampleHeightmapAtDir(hm, dir, false);
  assert.ok(sampled > 0 && sampled < 4000, `expected valid elevation, got ${sampled}`);

  const tile = generateTerrainTile({
    id: '4:0:0:0',
    face: 4,
    level: 0,
    i: 0,
    j: 0,
    radius,
    segments: 8,
    heightmap: hm,
    hemi: false,
  });
  const cIdx = 4 * 9 + 4;
  const lp = dequantizePos16(
    tile.posQ[cIdx * 3],
    tile.posQ[cIdx * 3 + 1],
    tile.posQ[cIdx * 3 + 2],
    tile.boxMin,
    tile.boxSize,
  );
  const tileCenterRadius = Math.hypot(
    tile.origin[0] + lp[0],
    tile.origin[1] + lp[1],
    tile.origin[2] + lp[2],
  );
  const expectedRadius = radius + sampled;
  assert.ok(
    Math.abs(tileCenterRadius - expectedRadius) < 15,
    `center height mismatch: tile=${tileCenterRadius}, sampled=${expectedRadius}`,
  );
});

test('initWorkerBody caches heightmap for subsequent tile requests without inline payload', () => {
  const width = 8;
  const height = 8;
  const data = new Uint16Array(width * height);
  data.fill(32768);
  const radius = 1_000_000;

  try {
    initWorkerBody({
      t: 'initBody',
      bodyId: 'stanton4',
      heightmap: data,
      width,
      height,
      radius,
      minHeight: 0,
      maxHeight: 2000,
      hemi: false,
    });
    assert.equal(getCachedWorkerBodyId(), 'stanton4');

    const tile = generateTerrainTile({
      id: '4:0:0:0',
      face: 4,
      level: 0,
      i: 0,
      j: 0,
      radius,
      segments: 8,
    });
    assert.ok(
      Math.abs(tile.hMin - 1000) < 2 && Math.abs(tile.hMax - 1000) < 2,
      `expected cached ~1000m elevation, got [${tile.hMin}, ${tile.hMax}]`,
    );
  } finally {
    initWorkerBody(null);
    assert.equal(getCachedWorkerBodyId(), null);
  }
});

test('sampleBicubicHeightmap is smooth, finite at poles, and continuous across u wrap seam', () => {
  const w = 8;
  const h = 8;
  const data = new Uint16Array(w * h);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      // Smoothly varying wave that wraps horizontally
      const wave = 0.5 + 0.35 * Math.sin((x / w) * Math.PI * 2) * Math.cos((y / (h - 1)) * Math.PI);
      data[y * w + x] = Math.round(wave * 65535);
    }
  }
  const hm = { data, width: w, height: h, heightScale: 4000, heightBias: 0 };

  // Continuous across u=0 / u=1 seam
  for (const v of [0, 0.25, 0.5, 0.75, 1]) {
    const a = sampleBicubicHeightmap(hm, 0, v);
    const b = sampleBicubicHeightmap(hm, 1, v);
    assert.ok(Number.isFinite(a) && Number.isFinite(b));
    assert.ok(Math.abs(a - b) < 1e-6, `u wrap mismatch at v=${v}: ${a} vs ${b}`);
  }

  // Finite and clamped within [bias, bias + scale] at poles and interior
  for (let vi = 0; vi <= 20; vi += 1) {
    for (let ui = 0; ui <= 20; ui += 1) {
      const val = sampleBicubicHeightmap(hm, ui / 20, vi / 20);
      assert.ok(Number.isFinite(val), `non-finite bicubic sample at (${ui / 20}, ${vi / 20})`);
      assert.ok(val >= 0 && val <= 4000, `out-of-range bicubic sample: ${val}`);
    }
  }

  // Verify C1 smoothness (second differences small compared to step discontinuity)
  const stepHm = {
    data: new Float32Array([0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1]),
    width: 4,
    height: 4,
    heightScale: 1000,
    heightBias: 0,
  };
  const s0 = sampleBicubicHeightmap(stepHm, 0.3, 0.5);
  const s1 = sampleBicubicHeightmap(stepHm, 0.35, 0.5);
  const s2 = sampleBicubicHeightmap(stepHm, 0.4, 0.5);
  assert.ok(Number.isFinite(s0) && Number.isFinite(s1) && Number.isFinite(s2));
  assert.ok(Math.abs((s2 - s1) - (s1 - s0)) < 150, 'expected smooth bicubic transition');
});

test('initWorkerBody caches mods and flattens basin while attenuating micro-relief to 0', () => {
  const w = 16;
  const h = 16;
  const data = new Uint16Array(w * h);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      data[y * w + x] = Math.round(((x + y) / (w + h - 2)) * 65535);
    }
  }
  const radius = 1_000_000;
  const centerDir = cubeFaceUvToUnitDir(4, 0.5, 0.5);
  const targetHeight = 1234;
  const mods = [
    {
      center: [centerDir[0] * radius, centerDir[1] * radius, centerDir[2] * radius] as Vec3Tuple,
      radius: 120_000,
      targetHeight,
      falloff: 0.5, // dead-flat core out to 60 km
    },
  ];
  const hm = { data, width: w, height: h, heightScale: 4000, heightBias: 0 };

  try {
    initWorkerBody({
      t: 'initBody',
      bodyId: 'stanton4',
      heightmap: data,
      width: w,
      height: h,
      radius,
      minHeight: 0,
      maxHeight: 4000,
      hemi: false,
      mods,
    });

    // High-LOD tile completely inside the dead-flat 60 km core
    const innerTile = generateTerrainTile({
      id: '4:6:32:32',
      face: 4,
      level: 6,
      i: 32,
      j: 32,
      radius,
      segments: 8,
    });
    assert.ok(
      Math.abs(innerTile.hMin - targetHeight) < 0.01 &&
        Math.abs(innerTile.hMax - targetHeight) < 0.01,
      `expected dead-flat basin at ${targetHeight}m, got [${innerTile.hMin}, ${innerTile.hMax}]`,
    );

    // sampleModifiedTerrainHeightAtDir matches dead-flat basin elevation
    const sampledInside = sampleModifiedTerrainHeightAtDir(
      hm,
      centerDir,
      radius,
      false,
      mods,
    );
    assert.ok(Math.abs(sampledInside - targetHeight) < 1e-6);

    // Far outside the basin, NO fake procedural noise is added!
    const farDir = cubeFaceUvToUnitDir(0, 0.5, 0.5);
    const baseFar = sampleHeightmapAtDir(hm, farDir, false);
    const modFar = sampleModifiedTerrainHeightAtDir(hm, farDir, radius, false, mods);
    assert.ok(Math.abs(modFar - baseFar) < 1e-6, `expected exact heightmap with no fake noise, got diff ${modFar - baseFar}`);

    // Real eco blending with quintic 4-cell splat lookup & randomOffset works deterministically
    const splat = { data: new Uint8Array(4 * 4 * 4), width: 4, height: 4, stride: 4, channelOffset: 2 };
    for (let i = 2; i < splat.data.length; i += 4) splat.data[i] = 1 << 4;
    const ro = { data: new Uint8Array(4 * 4).fill(64), width: 4, height: 4, channels: 1 as const };
    const ecoTile = { data: new Uint16Array(8 * 8).fill(65535), width: 8, height: 8 };
    const ecoParams = { scaleH: 4000, scaleG: 1, fractalScale: 2, negOff: 0.25, offsets2d: false, bedrockSlopeCutoff: 0.293 };
    const ecoH = sampleEcoHeight(farDir, 0.5, 0.5, splat, ro, [null, ecoTile], ecoParams);
    assert.ok(Math.abs(ecoH - 1000) < 1e-6, `expected exact ECO_H*0.5 = 1000m for max-height tile, got ${ecoH}`);
  } finally {
    initWorkerBody(null);
  }
});

test('sampleEcoHeight matches ground_gen.js formula (ECO_H=2000, tile=H/fractalScale, ro=b/256, polar blend)', () => {
  // 4x4 splat filled with eco 0 in channel 2 high nibble
  const splat = { data: new Uint8Array(4 * 4 * 4), width: 4, height: 4, stride: 4, channelOffset: 2 };
  // 4x4 randomOffset with b=64 -> 64/256 = 0.25
  const ro = { data: new Uint8Array(4 * 4).fill(64), width: 4, height: 4, channels: 1 as const };
  // 4x4 eco tile where value varies linearly with x: [0, 21845, 43690, 65535]
  const ecoData = new Uint16Array(4 * 4);
  for (let y = 0; y < 4; y += 1) {
    for (let x = 0; x < 4; x += 1) {
      ecoData[y * 4 + x] = Math.round((x / 3) * 65535);
    }
  }
  const ecoTile = { data: ecoData, width: 4, height: 4 };
  const ecoParams = {
    scaleH: 4000,
    scaleG: 1,
    fractalScale: 2,
    negOff: 0.25,
    offsets2d: false,
    bedrockSlopeCutoff: 0.293,
  };

  // Equatorial point (Three.js Y=0 -> SC Z=0 -> blend=0)
  // u = 0.5, v = 0.5, tile = 4 / 2 = 2
  // eqU = 0.5 * 2 * 2 = 2.0; + ro(0.25) = 2.25; x = 2.25 * 4 = 9.0 -> mod 4 = 1 -> ecoData[1] = 21845
  // expected = (21845 / 65535 - 0.5) * 2000 * 1
  const eqH = sampleEcoHeight([1, 0, 0], 0.5, 0.5, splat, ro, [ecoTile], ecoParams);
  const expectedEq = (ecoData[1] / 65535 - 0.5) * 2000;
  assert.ok(
    Math.abs(eqH - expectedEq) < 1e-4,
    `equatorial mismatch: got ${eqH}, expected ${expectedEq}`,
  );

  // Polar point (Three.js Y=1 -> SC Z=1 -> blend=1)
  // scX=0, scY=0, scZ=1 -> denom=2 -> sx=0.5, sy=0.5 -> polarU = 0.5 * 2 * 1.0 = 1.0; + ro(0.25) = 1.25 -> x=5 -> mod 4 = 1
  const polH = sampleEcoHeight([0, 1, 0], 0.0, 0.0, splat, ro, [ecoTile], ecoParams);
  assert.ok(
    Math.abs(polH - expectedEq) < 1e-4,
    `polar mismatch: got ${polH}, expected ${expectedEq}`,
  );

  // Verify missing eco tile contributes 0 without renormalizing other cells
  const halfSplat = { data: new Uint8Array(4 * 4 * 4), width: 4, height: 4, stride: 4, channelOffset: 2 };
  // Set x=0 to eco 0 (present, max height = +1000m), x=1 to eco 1 (missing = 0m)
  for (let y = 0; y < 4; y += 1) {
    halfSplat.data[(y * 4 + 1) * 4 + 2] = 1 << 4;
  }
  const maxTile = { data: new Uint16Array(4 * 4).fill(65535), width: 4, height: 4 };
  // u = 0.125 -> px = 0.5 -> wx = 0.5 -> 50% eco0 (+1000m) + 50% eco1 (0m) = +500m (NOT +1000m)
  const mixedH = sampleEcoHeight([1, 0, 0], 0.125, 0.5, halfSplat, ro, [maxTile, null], ecoParams);
  assert.ok(
    Math.abs(mixedH - 500) < 1e-4,
    `expected unnormalized blend 500m, got ${mixedH}`,
  );
});

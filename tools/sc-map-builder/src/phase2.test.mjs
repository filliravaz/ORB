import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Document, NodeIO } from '@gltf-transform/core';
import { buildPack, initTemplate, validatePack } from './build-pack.mjs';
import {
  countDocumentTriangles,
  isProxyMaterial,
  optimizeGlbFile,
  stripProxyPrimitives,
} from './optimize-glb.mjs';
import {
  validatePlanetAtmo,
  validatePoiManifest,
  validateTerrainIndex,
} from './schemas.mjs';

function makeGridGlbDoc(segs = 14) {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const positions = [];
  const indices = [];

  for (let z = 0; z <= segs; z++) {
    for (let x = 0; x <= segs; x++) {
      positions.push(x, Math.sin(x * 0.4) * Math.cos(z * 0.4), z);
    }
  }
  const stride = segs + 1;
  for (let z = 0; z < segs; z++) {
    for (let x = 0; x < segs; x++) {
      const a = z * stride + x;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }

  const posAcc = doc.createAccessor().setType('VEC3').setArray(new Float32Array(positions)).setBuffer(buffer);
  const idxAcc = doc.createAccessor().setType('SCALAR').setArray(new Uint16Array(indices)).setBuffer(buffer);
  const mat = doc.createMaterial('hull_metal').setBaseColorFactor([0.6, 0.65, 0.7, 1]);
  const prim = doc.createPrimitive().setAttribute('POSITION', posAcc).setIndices(idxAcc).setMaterial(mat);
  const mesh = doc.createMesh('grid').addPrimitive(prim);
  const node = doc.createNode('grid_node').setMesh(mesh);
  doc.createScene('scene').addChild(node);
  return doc;
}

test('isProxyMaterial and stripProxyPrimitives remove shadow/physics proxies only', () => {
  const doc = new Document();
  const buf = doc.createBuffer();
  const pos = doc.createAccessor().setType('VEC3').setArray(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])).setBuffer(buf);
  const mesh = doc.createMesh('test');

  const tex = doc.createTexture('albedo').setImage(new Uint8Array([137, 80, 78, 71])).setMimeType('image/png');

  const mats = [
    doc.createMaterial('shadow_proxy').setBaseColorFactor([0.5, 0.5, 0.5, 1]),
    doc.createMaterial('green_phys').setBaseColorFactor([0, 1, 0, 1]).setAlphaMode('OPAQUE'),
    doc.createMaterial('blue_phys').setBaseColorFactor([0, 0, 1, 1]).setAlphaMode('OPAQUE'),
    doc.createMaterial('red_mask').setBaseColorFactor([1, 0, 0, 1]).setAlphaMode('MASK'),
    doc.createMaterial('red_blend').setBaseColorFactor([1, 0, 0, 0.5]).setAlphaMode('BLEND'),
    // Keep: textured green, opaque red, regular hull
    doc.createMaterial('green_painted').setBaseColorFactor([0, 1, 0, 1]).setBaseColorTexture(tex).setAlphaMode('OPAQUE'),
    doc.createMaterial('red_opaque').setBaseColorFactor([1, 0, 0, 1]).setAlphaMode('OPAQUE'),
    doc.createMaterial('hull').setBaseColorFactor([0.4, 0.45, 0.5, 1]),
  ];

  assert.equal(isProxyMaterial(mats[0]), true);
  assert.equal(isProxyMaterial(mats[1]), true);
  assert.equal(isProxyMaterial(mats[2]), true);
  assert.equal(isProxyMaterial(mats[3]), true);
  assert.equal(isProxyMaterial(mats[4]), true);
  assert.equal(isProxyMaterial(mats[5]), false);
  assert.equal(isProxyMaterial(mats[6]), false);
  assert.equal(isProxyMaterial(mats[7]), false);

  for (const m of mats) {
    mesh.addPrimitive(doc.createPrimitive().setAttribute('POSITION', pos).setMaterial(m));
  }

  const stripped = stripProxyPrimitives(doc);
  assert.equal(stripped, 5);
  assert.equal(mesh.listPrimitives().length, 3);
});

test('optimizeGlbFile generates simplified mid/far LODs when requested and above threshold', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'orb-lod-test-'));
  try {
    const io = new NodeIO();
    const srcGlb = path.join(tmpDir, 'source.glb');
    const outDir = path.join(tmpDir, 'out');
    const doc = makeGridGlbDoc(14); // 14*14*2 = 392 tris
    assert.equal(countDocumentTriangles(doc), 392);
    await io.write(srcGlb, doc);

    const resNoLod = await optimizeGlbFile(srcGlb, outDir, { textures: 'none', lods: false });
    assert.equal(resNoLod.lodPaths, undefined);

    const resLod = await optimizeGlbFile(srcGlb, outDir, {
      textures: 'none',
      lods: true,
      lodMinTriangles: 100,
    });
    assert.ok(resLod.lodPaths);
    assert.ok(resLod.lodPaths.full.startsWith('modules/'));
    assert.ok(resLod.lodPaths.mid.startsWith('modules/'));
    assert.ok(resLod.lodPaths.far.startsWith('modules/'));

    // Verify all LOD files exist
    for (const rel of Object.values(resLod.lodPaths)) {
      await fs.access(path.join(outDir, rel));
    }

    // Tiny threshold skip: setting minTriangles > 392 skips extra LODs
    const resSkipped = await optimizeGlbFile(srcGlb, outDir, {
      textures: 'none',
      lods: true,
      lodMinTriangles: 1000,
    });
    assert.equal(resSkipped.lodPaths, undefined);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('validateTerrainIndex and validatePlanetAtmo validate valid and invalid schemas', () => {
  const validTerrain = {
    bodies: {
      stanton4: {
        radius: 1000000,
        k0: 12,
        hemi: false,
        ocean: { level: 0, frozen: true, color: [0.1, 0.2, 0.3], shoreColor: '#aabbcc', shoreFalloff: 5, fog: 0.2 },
        json: 'stanton4.json',
        bin: 'stanton4.bin',
        ecoBytes: 1024,
      },
    },
    ecos: { tundra: 'eco_tundra_256.bin' },
    gtex: { snow: { albedo: 'gd_snow.dds' } },
  };
  assert.deepEqual(validateTerrainIndex(validTerrain), { valid: true, errors: [] });

  const badGtex = validateTerrainIndex({
    bodies: {},
    gtex: { snow: { albedo: '../evil.dds', normal: 42 } },
  });
  assert.equal(badGtex.valid, false);
  assert.ok(badGtex.errors.some((e) => e.includes('gtex.snow.albedo')));
  assert.ok(badGtex.errors.some((e) => e.includes('gtex.snow.normal')));

  const badTerrain = validateTerrainIndex({
    bodies: {
      bad: { radius: -5, k0: 1.5, json: '../evil.json', bin: '' },
    },
  });
  assert.equal(badTerrain.valid, false);
  assert.ok(badTerrain.errors.length >= 4);

  const validAtmo = {
    bodies: {
      stanton4: {
        atmoHeightKm: 90,
        rayleigh: { heightScale: 8, beta: [0.1, 0.2, 0.4] },
        mie: { heightScale: 1.2, beta: 0.02, g: 0.8 },
        absorption: { layerHeight: 25, layerThickness: 15, beta: [0.01, 0.02, 0] },
        sunDisc: 1.0,
        nightSky: [0.001, 0.002, 0.003],
        sunLin: [1, 1, 1],
        radiusKm: 1000,
      },
    },
  };
  assert.deepEqual(validatePlanetAtmo(validAtmo), { valid: true, errors: [] });

  const badAtmo = validatePlanetAtmo({
    bodies: {
      stanton4: { atmoHeightKm: -1, rayleigh: { heightScale: 8 }, mie: 'bad' },
    },
  });
  assert.equal(badAtmo.valid, false);
  assert.ok(badAtmo.errors.length >= 3);

  const badManifest = validatePoiManifest({
    id: 'poi',
    name: 'POI',
    systemId: 'stanton',
    origin: { x: 0, y: 0, z: 0 },
    boundingRadiusMeters: 50,
    modules: [
      {
        id: 'm1',
        assetPath: 'modules/abc.glb',
        position: [0, 0, 0],
        lodPaths: { far: '../bad.glb', bogus: 123 },
        boundingSphere: [0, 0, 0, -5],
      },
    ],
  });
  assert.equal(badManifest.valid, false);
  assert.ok(badManifest.errors.some((e) => e.includes('lodPaths.far')));
  assert.ok(badManifest.errors.some((e) => e.includes('lodPaths.bogus')));
  assert.ok(badManifest.errors.some((e) => e.includes('boundingSphere')));
});

test('buildPack hashes terrain tier, copies atmo.json + cc LUTs, and validatePack verifies them', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'orb-phase2-pack-'));
  try {
    const staging = path.join(tmpDir, 'staging');
    const out = path.join(tmpDir, 'out');
    await initTemplate(staging);

    // Ensure terrain/ directory was created by initTemplate
    await fs.access(path.join(staging, 'terrain'));

    // Minimal universe + planet atmo + cc LUT + terrain
    await fs.writeFile(
      path.join(staging, 'universe', 'stanton.json'),
      JSON.stringify({ id: 'stanton', name: 'Stanton', bodies: [] }),
    );
    await fs.mkdir(path.join(staging, 'planets', 'cc'), { recursive: true });
    await fs.writeFile(
      path.join(staging, 'planets', 'atmo.json'),
      JSON.stringify({
        bodies: {
          stanton4: {
            atmoHeightKm: 90,
            rayleigh: { heightScale: 8, beta: [0.1, 0.2, 0.4] },
            mie: { heightScale: 1.2, beta: 0.02, g: 0.76 },
            radiusKm: 1000,
          },
        },
      }),
    );
    await fs.writeFile(path.join(staging, 'planets', 'cc', 'stanton4_cch.png'), Buffer.from([137, 80, 78, 71]));

    await fs.writeFile(path.join(staging, 'terrain', 'stanton4.json'), JSON.stringify({ ver: 'eV4' }));
    await fs.writeFile(path.join(staging, 'terrain', 'stanton4.bin'), Buffer.alloc(64, 7));
    await fs.writeFile(path.join(staging, 'terrain', 'eco_tundra_256.bin'), Buffer.alloc(32, 3));
    await fs.writeFile(path.join(staging, 'terrain', 'gd_snow.dds'), Buffer.alloc(16, 9));
    await fs.writeFile(
      path.join(staging, 'terrain', 'index.json'),
      JSON.stringify({
        bodies: {
          stanton4: {
            radius: 1000000,
            k0: 12,
            json: 'stanton4.json',
            bin: 'stanton4.bin',
          },
        },
        ecos: {
          tundra: 'eco_tundra_256.bin',
        },
        gtex: {
          snow: { albedo: 'gd_snow.dds' },
        },
      }),
    );

    const buildRes = await buildPack({
      inputDir: staging,
      outputDir: out,
      tiers: 'universe,planets,terrain',
    });

    assert.deepEqual(buildRes.catalog.tiers, ['universe', 'planets', 'terrain']);
    assert.equal(buildRes.stats.terrainBodies, 1);
    assert.equal(buildRes.stats.terrainFiles, 4);

    // Check hashed filenames were rewritten in output terrain/index.json
    const outIndex = JSON.parse(await fs.readFile(path.join(out, 'terrain', 'index.json'), 'utf8'));
    assert.match(outIndex.bodies.stanton4.json, /^terrain\/stanton4\.[a-f0-9]{12}\.json$/);
    assert.match(outIndex.bodies.stanton4.bin, /^terrain\/stanton4\.[a-f0-9]{12}\.bin$/);
    assert.match(outIndex.ecos.tundra, /^terrain\/eco_tundra_256\.[a-f0-9]{12}\.bin$/);
    assert.match(outIndex.gtex.snow.albedo, /^terrain\/gd_snow\.[a-f0-9]{12}\.dds$/);

    // validatePack passes cleanly
    const valOk = await validatePack(out);
    assert.equal(valOk.valid, true, `Expected valid pack, got: ${valOk.errors.join('; ')}`);
    assert.equal(valOk.summary.terrainBodies, 1);

    // Deleting a referenced terrain binary makes validatePack fail
    await fs.rm(path.join(out, outIndex.bodies.stanton4.bin));
    const valFail = await validatePack(out);
    assert.equal(valFail.valid, false);
    assert.ok(valFail.errors.some((e) => e.includes('missing file')));
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('buildPack with lods: true writes lodPaths to manifest.json and validates cleanly', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'orb-phase2-lods-'));
  try {
    const staging = path.join(tmpDir, 'staging');
    const out = path.join(tmpDir, 'out');
    await initTemplate(staging);

    const io = new NodeIO();
    const glbPath = path.join(staging, 'raw-modules', 'hab.glb');
    await io.write(glbPath, makeGridGlbDoc(14)); // 392 tris (>= 250 default threshold)

    await fs.mkdir(path.join(staging, 'pois', 'outpost'), { recursive: true });
    await fs.writeFile(
      path.join(staging, 'pois', 'outpost', 'manifest.json'),
      JSON.stringify({
        id: 'outpost',
        name: 'Outpost',
        systemId: 'stanton',
        origin: { x: 0, y: 0, z: 0 },
        boundingRadiusMeters: 100,
        modules: [
          { id: 'm1', assetPath: 'hab.glb', position: [0, 0, 0] },
          { id: 'm2', assetPath: 'hab.glb', position: [10, 0, 0] },
        ],
      }),
    );

    const buildRes = await buildPack({
      inputDir: staging,
      outputDir: out,
      tiers: 'pois',
      lods: true,
    });
    assert.deepEqual(buildRes.catalog.tiers, ['pois']);

    const outManifest = JSON.parse(
      await fs.readFile(path.join(out, 'pois', 'outpost', 'manifest.json'), 'utf8'),
    );
    for (const mod of outManifest.modules) {
      assert.ok(mod.lodPaths);
      assert.match(mod.lodPaths.full, /^modules\/[a-f0-9]{12}\.glb$/);
      assert.match(mod.lodPaths.mid, /^modules\/[a-f0-9]{12}\.glb$/);
      assert.match(mod.lodPaths.far, /^modules\/[a-f0-9]{12}\.glb$/);
    }
    assert.deepEqual(outManifest.modules[0].lodPaths, outManifest.modules[1].lodPaths);

    const val = await validatePack(out);
    assert.equal(val.valid, true, `Expected valid pack, got: ${val.errors.join('; ')}`);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('buildPack copies nearPath models and validatePack notices a missing one', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'orb-phase2-near-'));
  try {
    const staging = path.join(tmpDir, 'staging');
    const out = path.join(tmpDir, 'out');
    await initTemplate(staging);
    const io = new NodeIO();
    await io.write(path.join(staging, 'raw-modules', 'hab.glb'), makeGridGlbDoc(14));
    await fs.mkdir(path.join(staging, 'raw-modules', 'near'), { recursive: true });
    await io.write(path.join(staging, 'raw-modules', 'near', 'hab-near.glb'), makeGridGlbDoc(20));
    await fs.mkdir(path.join(staging, 'pois', 'outpost'), { recursive: true });
    await fs.writeFile(
      path.join(staging, 'pois', 'outpost', 'manifest.json'),
      JSON.stringify({
        id: 'outpost',
        name: 'Outpost',
        systemId: 'stanton',
        origin: { x: 0, y: 0, z: 0 },
        boundingRadiusMeters: 100,
        modules: [{ id: 'm1', assetPath: 'hab.glb', nearPath: 'near/hab-near.glb', position: [0, 0, 0] }],
      }),
    );

    await buildPack({ inputDir: staging, outputDir: out, tiers: 'pois', lods: true });
    const manifest = JSON.parse(await fs.readFile(path.join(out, 'pois', 'outpost', 'manifest.json'), 'utf8'));
    const [mod] = manifest.modules;
    assert.match(mod.nearPath, /^modules\/[a-f0-9]{12}\.glb$/);
    assert.notEqual(mod.nearPath, mod.assetPath);
    assert.equal((await validatePack(out)).valid, true);

    // The near model gets no LODs of its own: nothing is written that the manifest does not name.
    const written = (await fs.readdir(path.join(out, 'modules'))).map((f) => `modules/${f}`);
    const referenced = new Set([mod.assetPath, mod.nearPath, ...Object.values(mod.lodPaths)]);
    assert.deepEqual(written.sort(), [...referenced].sort());

    await fs.rm(path.join(out, mod.nearPath));
    const val = await validatePack(out);
    assert.match(val.errors.join('; '), /nearPath missing file/);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

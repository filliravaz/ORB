import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTerrainBody,
  convertAleAtmo,
  convertEcoR16Buffer,
  parseAleBuffer,
  readHeightmapBuffer,
  selectPreferredHeightmap,
  swapUint16BeToLe,
} from './convert-terrain.mjs';
import { validatePlanetAtmo, validateTerrainIndex } from './schemas.mjs';

function makeFakeAle(payloadObj) {
  const jsonBytes = Buffer.from(JSON.stringify(payloadObj), 'utf8');
  const headerLen = 16;
  const tableLen = 32; // 2 chunks
  const chunk0Offset = headerLen + tableLen; // 48
  const chunk0Size = 4;
  const chunk1Offset = chunk0Offset + chunk0Size; // 52
  const buf = Buffer.alloc(chunk1Offset + jsonBytes.length);

  buf.write('CrCh', 0, 4, 'ascii');
  buf.writeUInt32LE(0x746, 4);
  buf.writeUInt32LE(2, 8);
  buf.writeUInt32LE(16, 12);

  // chunk 0
  buf.writeUInt16LE(0x02, 16);
  buf.writeUInt16LE(0x05, 18);
  buf.writeUInt32LE(1, 20);
  buf.writeUInt32LE(chunk0Size, 24);
  buf.writeUInt32LE(chunk0Offset, 28);

  // chunk 1 (JSON)
  buf.writeUInt16LE(0x11, 32);
  buf.writeUInt16LE(0x15, 34);
  buf.writeUInt32LE(2, 36);
  buf.writeUInt32LE(jsonBytes.length, 40);
  buf.writeUInt32LE(chunk1Offset, 44);

  jsonBytes.copy(buf, chunk1Offset);
  return buf;
}

const SAMPLE_ALE = {
  version: 21,
  GUID: '4707bdbc-d095-e1bc-7399-c8db49fd5bbf',
  data: {
    General: {
      tSphere: {
        fPlanetTerrainRadius: 337170,
        fScaleH: 1000,
      },
    },
    atmoParams: {
      General: { AtmoHeight: 12 },
      Rayleigh: { HeightScale: 0.54, Beta: [0.006, 0.0175, 0.009] },
      Mie: { HeightScale: 0.5, Beta: [0.005, 0.005, 0.007], G: 0.1 },
      Absorption: { LayerHeight: 25, LayerThickness: 30, Beta: [0.0002, 0.0005, 0.00002] },
    },
    terrainHeightMapParams: {
      General: { MinTerrainHeight: -0.5, MaxTerrainHeight: 4 },
    },
    oceanParams: {
      General: { Enabled: true, Frozen: false },
      Geometry: { OceanRadius: 0 },
      Effects: { fogDensity: 5 },
    },
    globalSplatXY: [2, 2],
    splatMap: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16],
  },
};

test('parseAleBuffer reads plaintext JSON chunk from CrChF', () => {
  const buf = makeFakeAle(SAMPLE_ALE);
  const parsed = parseAleBuffer(buf);
  assert.equal(parsed.version, 21);
  assert.equal(parsed.data.General.tSphere.fPlanetTerrainRadius, 337170);
});

test('parseAleBuffer rejects invalid magic', () => {
  assert.throws(() => parseAleBuffer(Buffer.from('NOPE000000000000')), /Invalid \.ale magic/);
});

test('convertAleAtmo converts km units to meters and validates', () => {
  const entry = convertAleAtmo(SAMPLE_ALE);
  assert.ok(entry);
  assert.equal(entry.atmoHeightKm, 12);
  assert.equal(entry.rayleigh.heightScale, 540);
  assert.deepEqual(entry.rayleigh.beta, [6e-6, 1.75e-5, 9e-6]);
  assert.equal(entry.mie.g, 0.1);
  assert.equal(entry.absorption.layerHeight, 25000);
  const check = validatePlanetAtmo({ bodies: { stanton4b: entry } });
  assert.equal(check.valid, true, check.errors.join(', '));
});

test('readHeightmapBuffer handles raw .r16 and uncompressed 16-bit .dds', () => {
  const r16 = Buffer.alloc(4 * 4 * 2);
  r16.writeUInt16LE(12345, 0);
  const hm1 = readHeightmapBuffer(r16, 'test_displ.r16');
  assert.equal(hm1.width, 4);
  assert.equal(hm1.height, 4);
  assert.equal(hm1.bytes.readUInt16LE(0), 12345);

  const dds = Buffer.alloc(128 + 4 * 4 * 2);
  dds.write('DDS ', 0, 4, 'ascii');
  dds.writeUInt32LE(4, 12); // height
  dds.writeUInt32LE(4, 16); // width
  dds.writeUInt32LE(0, 84); // fourcc
  dds.writeUInt32LE(16, 88); // bpp
  dds.writeUInt16LE(54321, 128);
  const hm2 = readHeightmapBuffer(dds, 'test_elev.dds');
  assert.equal(hm2.width, 4);
  assert.equal(hm2.height, 4);
  assert.equal(hm2.bytes.readUInt16LE(0), 54321);
});

test('buildTerrainBody packs heightmap + splatMap and passes schema validation', () => {
  const r16 = Buffer.alloc(4 * 4 * 2);
  const hm = readHeightmapBuffer(r16, 'stanton4b_displ.r16');
  const { indexEntry, meta, bin } = buildTerrainBody('stanton4b', SAMPLE_ALE, hm);
  assert.equal(bin.length, 32 + 16);
  assert.equal(meta.heightmap.byteOffset, 0);
  assert.equal(meta.splatMap.byteOffset, 32);
  assert.equal(meta.splatMap.byteLength, 16);
  const check = validateTerrainIndex({ v: 1, bodies: { stanton4b: indexEntry } });
  assert.equal(check.valid, true, check.errors.join(', '));
});

test('swapUint16BeToLe byte-swaps big-endian ecosystem heights to little-endian', () => {
  const be = Buffer.alloc(6);
  be.writeUInt16BE(29977, 0); // 0x7519
  be.writeUInt16BE(30027, 2); // 0x754b
  be.writeUInt16BE(65534, 4); // 0xfffe
  const le = swapUint16BeToLe(be);
  assert.equal(le.readUInt16LE(0), 29977);
  assert.equal(le.readUInt16LE(2), 30027);
  assert.equal(le.readUInt16LE(4), 65534);
});

test('convertEcoR16Buffer decodes BE r16 and downsamples cleanly to LE uint16', () => {
  // 4x4 big-endian tile with distinct quadrant values
  const src = Buffer.alloc(4 * 4 * 2);
  const quadVals = [1000, 2000, 3000, 4000];
  for (let y = 0; y < 4; y += 1) {
    for (let x = 0; x < 4; x += 1) {
      const q = (y >= 2 ? 2 : 0) + (x >= 2 ? 1 : 0);
      src.writeUInt16BE(quadVals[q], (y * 4 + x) * 2);
    }
  }
  const out = convertEcoR16Buffer(src, 2);
  assert.equal(out.width, 2);
  assert.equal(out.height, 2);
  assert.equal(out.bytes.length, 2 * 2 * 2);
  assert.equal(out.bytes.readUInt16LE(0), 1000);
  assert.equal(out.bytes.readUInt16LE(2), 2000);
  assert.equal(out.bytes.readUInt16LE(4), 3000);
  assert.equal(out.bytes.readUInt16LE(6), 4000);

  // Full-resolution pass-through (dstSize >= side)
  const full = convertEcoR16Buffer(src, 8);
  assert.equal(full.width, 4);
  assert.equal(full.bytes.readUInt16LE(0), 1000);
  assert.equal(full.bytes.readUInt16LE(30), 4000);
});

test('selectPreferredHeightmap always prefers *_elev.dds over *_displ.r16', () => {
  assert.equal(
    selectPreferredHeightmap([
      'stanton4_displ.r16',
      'stanton4_elev.dds',
    ]),
    'stanton4_elev.dds',
  );
  assert.equal(
    selectPreferredHeightmap(['nyx1_displ.r16']),
    'nyx1_displ.r16',
  );
  assert.equal(selectPreferredHeightmap([]), null);
});

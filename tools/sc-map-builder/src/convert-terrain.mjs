/**
 * Minimal Star Citizen `.ale` (CrChF v0x746 JSON) + global 16-bit heightmap
 * converter for `tools/sc-map-builder`.
 *
 * Node stdlib only — zero external dependencies.
 *
 * Decodes only verified, cleanly readable data:
 *  - `.ale` chunk 1 (type 0x11) plaintext JSON (`atmoParams`, `tSphere`,
 *    `terrainHeightMapParams`, `oceanParams`, `globalSplatXY`/`splatMap`)
 *  - Raw `*_displ.r16` or uncompressed 16-bit `*_elev.dds` heightmaps
 *
 * Leaves opaque sidecars (`.altg`, `.brmp`) untouched.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const CRCH_MAGIC = 'CrCh';
const ALE_JSON_CHUNK_TYPE = 0x11;
const DDS_MAGIC = 'DDS ';
const DDS_HEADER_SIZE = 128;

/**
 * Parses a Star Citizen `.ale` CrChF binary and returns its decoded JSON payload.
 * @param {Buffer} buf
 * @returns {object}
 */
export function parseAleBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 16) {
    throw new Error('Invalid .ale buffer: too short');
  }
  const magic = buf.toString('ascii', 0, 4);
  if (magic !== CRCH_MAGIC) {
    throw new Error(`Invalid .ale magic "${magic}" (expected "${CRCH_MAGIC}")`);
  }
  const numChunks = buf.readUInt32LE(8);
  const tableOffset = buf.readUInt32LE(12);
  if (tableOffset + numChunks * 16 > buf.length) {
    throw new Error('Invalid .ale chunk table bounds');
  }

  for (let i = 0; i < numChunks; i += 1) {
    const entryOff = tableOffset + i * 16;
    const type = buf.readUInt16LE(entryOff);
    const size = buf.readUInt32LE(entryOff + 8);
    const offset = buf.readUInt32LE(entryOff + 12);
    if (type !== ALE_JSON_CHUNK_TYPE) continue;
    if (offset + size > buf.length) {
      throw new Error(`Invalid .ale JSON chunk bounds (${offset}+${size} > ${buf.length})`);
    }
    const text = buf.toString('utf8', offset, offset + size);
    return JSON.parse(text);
  }

  throw new Error('No plaintext JSON chunk (type 0x11) found in .ale');
}

function roundSig(value, digits = 6) {
  return Number.isFinite(value) ? Number(value.toPrecision(digits)) : 0;
}

/**
 * Converts `.ale` `data.atmoParams` (km / km^-1) into ORB's `PlanetAtmoConfig`
 * body entry (atmoHeightKm in km, scale heights in m, beta in m^-1).
 * Returns null if `atmoParams` is missing or invalid.
 * @param {object} aleJson
 * @returns {object | null}
 */
export function convertAleAtmo(aleJson) {
  const atmo = aleJson?.data?.atmoParams;
  if (!atmo || typeof atmo !== 'object') return null;

  const atmoHeightKm = Number(atmo.General?.AtmoHeight);
  const rH = Number(atmo.Rayleigh?.HeightScale);
  const rBeta = atmo.Rayleigh?.Beta;
  const mH = Number(atmo.Mie?.HeightScale);
  const mBeta = atmo.Mie?.Beta;
  const mG = Number(atmo.Mie?.G ?? 0.76);

  if (
    !Number.isFinite(atmoHeightKm) ||
    atmoHeightKm < 0 ||
    !Number.isFinite(rH) ||
    !Array.isArray(rBeta) ||
    rBeta.length !== 3 ||
    !Number.isFinite(mH) ||
    !Array.isArray(mBeta) ||
    mBeta.length !== 3
  ) {
    return null;
  }

  const entry = {
    atmoHeightKm: roundSig(atmoHeightKm),
    rayleigh: {
      heightScale: roundSig(rH * 1000),
      beta: rBeta.map((v) => roundSig(Number(v) * 1e-3)),
    },
    mie: {
      heightScale: roundSig(mH * 1000),
      beta: mBeta.map((v) => roundSig(Number(v) * 1e-3)),
      g: roundSig(mG),
    },
  };

  const abs = atmo.Absorption;
  if (
    abs &&
    Number.isFinite(Number(abs.LayerHeight)) &&
    Number.isFinite(Number(abs.LayerThickness)) &&
    Array.isArray(abs.Beta) &&
    abs.Beta.length === 3
  ) {
    entry.absorption = {
      layerHeight: roundSig(Number(abs.LayerHeight) * 1000),
      layerThickness: roundSig(Number(abs.LayerThickness) * 1000),
      beta: abs.Beta.map((v) => roundSig(Number(v) * 1e-3)),
    };
  }

  return entry;
}

/**
 * Byte-swaps a big-endian 16-bit unsigned integer buffer to little-endian.
 * Star Citizen ecosystem `*_displ.r16` tiles are stored big-endian!
 * @param {Buffer} buf
 * @returns {Buffer}
 */
export function swapUint16BeToLe(buf) {
  if (!Buffer.isBuffer(buf) || buf.length % 2 !== 0) {
    throw new Error('swapUint16BeToLe expects a Buffer with even byte length');
  }
  const out = Buffer.allocUnsafe(buf.length);
  for (let i = 0; i < buf.length; i += 2) {
    out[i] = buf[i + 1];
    out[i + 1] = buf[i];
  }
  return out;
}

/**
 * Decodes a Star Citizen big-endian square ecosystem `*_displ.r16` tile into
 * a little-endian `uint16le` buffer, optionally downsampling to `dstSize×dstSize`.
 * @param {Buffer} buf
 * @param {number} [dstSize=512]
 * @returns {{ width: number, height: number, bytes: Buffer }}
 */
export function convertEcoR16Buffer(buf, dstSize = 512) {
  if (!Buffer.isBuffer(buf) || buf.length === 0 || buf.length % 2 !== 0) {
    throw new Error('Ecosystem .r16 buffer must have an even non-zero byte length');
  }
  const pixels = buf.length / 2;
  const side = Math.round(Math.sqrt(pixels));
  if (side * side !== pixels) {
    throw new Error(`Ecosystem .r16 buffer is not square (${pixels} pixels)`);
  }
  if (!dstSize || dstSize >= side) {
    return { width: side, height: side, bytes: swapUint16BeToLe(buf) };
  }
  const out = Buffer.allocUnsafe(dstSize * dstSize * 2);
  const scale = side / dstSize;
  const box = Math.max(1, Math.floor(scale));
  if (box * dstSize === side) {
    const area = box * box;
    for (let y = 0; y < dstSize; y += 1) {
      const sy0 = y * box;
      for (let x = 0; x < dstSize; x += 1) {
        const sx0 = x * box;
        let sum = 0;
        for (let dy = 0; dy < box; dy += 1) {
          const rowOff = (sy0 + dy) * side;
          for (let dx = 0; dx < box; dx += 1) {
            sum += buf.readUInt16BE((rowOff + sx0 + dx) * 2);
          }
        }
        out.writeUInt16LE(Math.round(sum / area), (y * dstSize + x) * 2);
      }
    }
  } else {
    for (let y = 0; y < dstSize; y += 1) {
      const sy = Math.min(side - 1, Math.floor(y * scale));
      const rowOff = sy * side;
      for (let x = 0; x < dstSize; x += 1) {
        const sx = Math.min(side - 1, Math.floor(x * scale));
        out.writeUInt16LE(buf.readUInt16BE((rowOff + sx) * 2), (y * dstSize + x) * 2);
      }
    }
  }
  return { width: dstSize, height: dstSize, bytes: out };
}

/**
 * Selects the preferred global heightmap path from candidates, ALWAYS preferring
 * uncompressed 16-bit `*_elev.dds` over raw `*_displ.r16` (r = 0.9939 audit).
 * @param {string[]} candidates
 * @returns {string | null}
 */
export function selectPreferredHeightmap(candidates) {
  if (!Array.isArray(candidates) || candidates.length === 0) return null;
  const elev = candidates.find((p) => /_elev\.dds$/i.test(p));
  if (elev) return elev;
  const r16 = candidates.find((p) => /\.r16$/i.test(p));
  return r16 ?? candidates[0];
}

/**
 * Reads a square uncompressed little-endian 16-bit heightmap from either
 * a raw `.r16` buffer or an uncompressed 16-bit `.dds` file.
 * @param {Buffer} buf
 * @param {string} fileName
 * @returns {{ width: number, height: number, bytes: Buffer }}
 */
export function readHeightmapBuffer(buf, fileName = 'heightmap.r16') {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.dds')) {
    if (buf.length < DDS_HEADER_SIZE) {
      throw new Error(`DDS heightmap "${fileName}" too short`);
    }
    const magic = buf.toString('ascii', 0, 4);
    if (magic !== DDS_MAGIC) {
      throw new Error(`Invalid DDS magic "${magic}" in "${fileName}"`);
    }
    const height = buf.readUInt32LE(12);
    const width = buf.readUInt32LE(16);
    const fourcc = buf.readUInt32LE(84);
    const bpp = buf.readUInt32LE(88);
    if (fourcc !== 0 || bpp !== 16) {
      throw new Error(
        `Unsupported DDS heightmap format in "${fileName}" (fourcc=${fourcc}, bpp=${bpp}; expected uncompressed 16-bit)`,
      );
    }
    const payload = buf.subarray(DDS_HEADER_SIZE);
    const expected = width * height * 2;
    if (payload.length !== expected) {
      throw new Error(
        `DDS heightmap "${fileName}" payload mismatch: got ${payload.length}, expected ${expected}`,
      );
    }
    return { width, height, bytes: payload };
  }

  if (buf.length === 0 || buf.length % 2 !== 0) {
    throw new Error(`Raw R16 heightmap "${fileName}" must have an even non-zero byte length`);
  }
  const pixels = buf.length / 2;
  const side = Math.round(Math.sqrt(pixels));
  if (side * side !== pixels) {
    throw new Error(`Raw R16 heightmap "${fileName}" is not square (${pixels} pixels)`);
  }
  return { width: side, height: side, bytes: buf };
}

function flattenColorGlossLut(lutMip0, size = 128) {
  if (!Array.isArray(lutMip0) || lutMip0.length !== size) return null;
  const out = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    const row = lutMip0[y];
    if (!Array.isArray(row) || row.length !== size) return null;
    for (let x = 0; x < size; x += 1) {
      const px = row[x];
      if (!Array.isArray(px) || px.length < 4) return null;
      const off = (y * size + x) * 4;
      out[off] = px[0] & 0xff;
      out[off + 1] = px[1] & 0xff;
      out[off + 2] = px[2] & 0xff;
      out[off + 3] = px[3] & 0xff;
    }
  }
  return out;
}

/**
 * Builds the terrain JSON metadata, packed binary payload, and `terrain/index.json`
 * entry for a single body from its parsed `.ale` and decoded 16-bit heightmap.
 * @param {string} bodyId
 * @param {object} aleJson
 * @param {{ width: number, height: number, bytes: Buffer }} heightmap
 * @param {Array<{ index: number, name: string, file: string, width: number, height: number }>} [ecoEntries]
 * @param {string} [source='ale+elev']
 * @returns {{ indexEntry: object, meta: object, bin: Buffer }}
 */
export function buildTerrainBody(bodyId, aleJson, heightmap, ecoEntries = [], source = 'ale+elev') {
  const data = aleJson?.data ?? {};
  const tSphere = data.General?.tSphere ?? {};
  const radius = Number(tSphere.fPlanetTerrainRadius);
  if (!Number.isFinite(radius) || radius <= 0) {
    throw new Error(`${bodyId}: missing or invalid General.tSphere.fPlanetTerrainRadius`);
  }

  const scaleH = Number(tSphere.fScaleH ?? 0);
  const scaleG = Number(tSphere.fGScale ?? 1);
  const fractalScale = Number(tSphere.fFractalScale ?? 1);
  const negOff = Number(tSphere.fNegativeOffsetWorld ?? 0);
  const offsets2d = Boolean(tSphere.bRandomOffsetsIn2D);
  const bedrockSlopeCutoff = Number(tSphere.fBedrockSlopeCutoff ?? 0.293);
  const hmParams = data.terrainHeightMapParams?.General ?? {};
  const minH = Number(hmParams.MinTerrainHeight ?? 0);
  const maxH = Number(hmParams.MaxTerrainHeight ?? 0);

  // Heightmap payload first (uint16 LE)
  const heightBytes = heightmap.bytes.length;
  const chunks = [heightmap.bytes];
  let cursor = heightBytes;

  // Optional RGBA8 global splat map from `.ale` (eco index is channel 2, `val >> 4`)
  let splatMeta = null;
  const splatXY = data.globalSplatXY;
  const splatArr = data.splatMap;
  if (
    Array.isArray(splatXY) &&
    splatXY.length === 2 &&
    Array.isArray(splatArr) &&
    splatArr.length === splatXY[0] * splatXY[1] * 4
  ) {
    const splatBuf = Buffer.from(Uint8Array.from(splatArr));
    splatMeta = {
      format: 'rgba8',
      width: splatXY[0],
      height: splatXY[1],
      stride: 4,
      channelOffset: 2,
      byteOffset: cursor,
      byteLength: splatBuf.length,
    };
    chunks.push(splatBuf);
    cursor += splatBuf.length;
  }

  // Optional R8 / RG8 random offset map from `.ale`
  let randomOffsetMeta = null;
  const roXY = data.randomOffsetXY;
  const roArr = data.randomOffset;
  if (Array.isArray(roXY) && roXY.length === 2 && Array.isArray(roArr)) {
    const pixels = roXY[0] * roXY[1];
    const channels = roArr.length === pixels * 2 ? 2 : roArr.length === pixels ? 1 : 0;
    if (channels > 0) {
      const roBuf = Buffer.from(Uint8Array.from(roArr));
      randomOffsetMeta = {
        format: channels === 2 ? 'rg8' : 'r8',
        width: roXY[0],
        height: roXY[1],
        channels,
        byteOffset: cursor,
        byteLength: roBuf.length,
      };
      chunks.push(roBuf);
      cursor += roBuf.length;
    }
  }

  // Optional 128×128 RGBA8 nearColorGlossLUT & bedrockColorGlossLUT mip0
  const lutsMeta = {};
  const nearBuf = flattenColorGlossLut(data.nearColorGlossLUT?.mip0, 128);
  if (nearBuf) {
    lutsMeta.nearColorGloss = { byteOffset: cursor, byteLength: nearBuf.length };
    chunks.push(nearBuf);
    cursor += nearBuf.length;
  }
  const bedBuf = flattenColorGlossLut(data.bedrockColorGlossLUT?.mip0, 128);
  if (bedBuf) {
    lutsMeta.bedrockColorGloss = { byteOffset: cursor, byteLength: bedBuf.length };
    chunks.push(bedBuf);
    cursor += bedBuf.length;
  }

  const bin = Buffer.concat(chunks);
  const jsonName = `${bodyId}.json`;
  const binName = `${bodyId}.bin`;

  const indexEntry = {
    radius,
    k0: Math.max(0, Math.round(Math.log2(Math.max(1, radius / 1000)) + 2)),
    json: jsonName,
    bin: binName,
  };

  const ocean = data.oceanParams;
  if (ocean?.General?.Enabled) {
    indexEntry.ocean = {
      level: Number(ocean.Geometry?.OceanRadius ?? 0),
      frozen: Boolean(ocean.General?.Frozen),
    };
    if (Number.isFinite(Number(ocean.Effects?.fogDensity))) {
      indexEntry.ocean.fog = Number(ocean.Effects.fogDensity);
    }
  }

  const meta = {
    bodyId,
    source,
    aleVersion: aleJson?.version ?? null,
    guid: aleJson?.GUID ?? null,
    radius,
    scaleH,
    minTerrainHeightKm: minH,
    maxTerrainHeightKm: maxH,
    ecoParams: {
      scaleH,
      scaleG,
      fractalScale,
      negOff,
      offsets2d,
      bedrockSlopeCutoff,
    },
    heightmap: {
      format: 'uint16le',
      width: heightmap.width,
      height: heightmap.height,
      byteOffset: 0,
      byteLength: heightBytes,
    },
    ...(splatMeta ? { splatMap: splatMeta } : {}),
    ...(randomOffsetMeta ? { randomOffset: randomOffsetMeta } : {}),
    ...(nearBuf || bedBuf ? { luts: { size: 128, ...lutsMeta } } : {}),
    ...(ecoEntries.length > 0 ? { ecos: ecoEntries } : {}),
  };

  return { indexEntry, meta, bin };
}

function parseCliArgs(argv) {
  const args = { bodies: [], outDir: null, atmoOut: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--body') {
      // Format: bodyId:alePath[:heightmapPath]
      args.bodies.push(argv[++i]);
    } else if (a === '--out') {
      args.outDir = argv[++i];
    } else if (a === '--atmo-out') {
      args.atmoOut = argv[++i];
    } else {
      throw new Error(`Unknown arg: ${a}`);
    }
  }
  return args;
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  if (args.bodies.length === 0) {
    console.error(
      'Usage: node convert-terrain.mjs --body <id>:<alePath>[:<r16OrDdsPath>] [--out <terrainDir>] [--atmo-out <atmoJsonPath>]',
    );
    process.exit(1);
  }

  const terrainBodies = {};
  const atmoUpdates = {};

  for (const spec of args.bodies) {
    const [bodyId, alePath, hmPath] = spec.split('|');
    if (!bodyId || !alePath) {
      throw new Error(`Invalid --body spec "${spec}" (expected id|alePath[|heightmapPath])`);
    }
    const aleJson = parseAleBuffer(await fs.readFile(alePath));
    const atmo = convertAleAtmo(aleJson);
    if (atmo) atmoUpdates[bodyId] = atmo;

    if (hmPath && args.outDir) {
      const hmBuf = await fs.readFile(hmPath);
      const hm = readHeightmapBuffer(hmBuf, hmPath);
      const source = /\.dds$/i.test(hmPath) ? 'ale+elev' : 'ale+r16';
      const { indexEntry, meta, bin } = buildTerrainBody(bodyId, aleJson, hm, [], source);
      await fs.mkdir(args.outDir, { recursive: true });
      await fs.writeFile(path.join(args.outDir, indexEntry.json), JSON.stringify(meta, null, 2));
      await fs.writeFile(path.join(args.outDir, indexEntry.bin), bin);
      terrainBodies[bodyId] = indexEntry;
    }
  }

  if (args.outDir && Object.keys(terrainBodies).length > 0) {
    const indexPath = path.join(args.outDir, 'index.json');
    await fs.writeFile(
      indexPath,
      JSON.stringify({ v: 1, bodies: terrainBodies }, null, 2),
    );
  }

  if (args.atmoOut && Object.keys(atmoUpdates).length > 0) {
    let existing = { bodies: {} };
    try {
      existing = JSON.parse(await fs.readFile(args.atmoOut, 'utf8'));
    } catch {
      // start fresh
    }
    existing.bodies = { ...(existing.bodies ?? {}), ...atmoUpdates };
    await fs.mkdir(path.dirname(args.atmoOut), { recursive: true });
    await fs.writeFile(args.atmoOut, JSON.stringify(existing, null, 2));
  }

  console.log(
    JSON.stringify({
      terrainExported: Object.keys(terrainBodies),
      atmoUpdated: Object.keys(atmoUpdates),
    }),
  );
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}

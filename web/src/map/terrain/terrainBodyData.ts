// Terrain pack decoding shared by the star map and the tactical ground patch.
import * as THREE from 'three';
import type {
  TerrainEcoParams,
  TerrainHeightmapInput,
  TerrainLutInput,
  TerrainRandomOffsetInput,
  TerrainSplatInput,
} from './terrainWorker.ts';

export interface TerrainBodyMeta {
  bodyId?: string;
  radius?: number;
  scaleH?: number;
  minTerrainHeightKm?: number;
  maxTerrainHeightKm?: number;
  ecoParams?: TerrainEcoParams;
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
    stride?: number;
    channelOffset?: number;
  };
  randomOffset?: {
    format?: string;
    width: number;
    height: number;
    channels?: 1 | 2;
    byteOffset: number;
    byteLength: number;
  };
  luts?: {
    size?: number;
    nearColorGloss?: { byteOffset: number; byteLength: number };
    bedrockColorGloss?: { byteOffset: number; byteLength: number };
  };
  ecos?: Array<{
    index: number;
    name: string;
    file: string;
    width: number;
    height: number;
  }>;
}

export function extractHeightmapU16(
  meta: TerrainBodyMeta,
  buffer: ArrayBuffer,
): TerrainHeightmapInput | undefined {
  const hm = meta.heightmap;
  if (!hm || hm.width < 2 || hm.height < 2) return undefined;
  if (hm.byteOffset + hm.byteLength > buffer.byteLength) return undefined;

  const srcW = hm.width;
  const srcH = hm.height;
  const view = new DataView(buffer, hm.byteOffset, hm.byteLength);
  const data = new Uint16Array(srcW * srcH);

  for (let i = 0; i < data.length; i += 1) {
    data[i] = view.getUint16(i * 2, true);
  }

  // scaleH 0 (ArcCorp) means the planet has no global relief: sea level everywhere, eco only.
  if (meta.scaleH === 0) {
    return { data: new Uint16Array(srcW * srcH), width: srcW, height: srcH, heightScale: 100, heightBias: 0 };
  }

  const minKm = Number.isFinite(meta.minTerrainHeightKm)
    ? (meta.minTerrainHeightKm as number)
    : 0;
  const maxKm = Number.isFinite(meta.maxTerrainHeightKm)
    ? (meta.maxTerrainHeightKm as number)
    : 4;
  const heightScale =
    Number.isFinite(meta.scaleH) && (meta.scaleH as number) > 0
      ? (meta.scaleH as number)
      : Math.max(100, (maxKm - minKm) * 1000);

  const negOff = Number.isFinite(meta.ecoParams?.negOff)
    ? (meta.ecoParams as TerrainEcoParams).negOff
    : 0;
  const heightBias = negOff !== 0 ? -negOff * heightScale : minKm * 1000;

  return {
    data,
    width: srcW,
    height: srcH,
    heightScale,
    heightBias,
  };
}

export function extractBodyExtras(meta: TerrainBodyMeta, buffer: ArrayBuffer): {
  splat: TerrainSplatInput | null;
  randomOffset: TerrainRandomOffsetInput | null;
  luts: TerrainLutInput | null;
  ecoParams: TerrainEcoParams | null;
} {
  let splat: TerrainSplatInput | null = null;
  if (
    meta.splatMap &&
    meta.splatMap.byteOffset + meta.splatMap.byteLength <= buffer.byteLength
  ) {
    splat = {
      data: new Uint8Array(buffer, meta.splatMap.byteOffset, meta.splatMap.byteLength).slice(),
      width: meta.splatMap.width,
      height: meta.splatMap.height,
      stride: meta.splatMap.stride ?? 4,
      channelOffset: meta.splatMap.channelOffset ?? 2,
    };
  }
  let randomOffset: TerrainRandomOffsetInput | null = null;
  if (
    meta.randomOffset &&
    meta.randomOffset.byteOffset + meta.randomOffset.byteLength <= buffer.byteLength
  ) {
    randomOffset = {
      data: new Uint8Array(
        buffer,
        meta.randomOffset.byteOffset,
        meta.randomOffset.byteLength,
      ).slice(),
      width: meta.randomOffset.width,
      height: meta.randomOffset.height,
      channels: meta.randomOffset.channels === 2 ? 2 : 1,
    };
  }
  let luts: TerrainLutInput | null = null;
  if (meta.luts) {
    const nearMeta = meta.luts.nearColorGloss;
    const bedMeta = meta.luts.bedrockColorGloss;
    const nearColorGloss =
      nearMeta && nearMeta.byteOffset + nearMeta.byteLength <= buffer.byteLength
        ? new Uint8Array(buffer, nearMeta.byteOffset, nearMeta.byteLength).slice()
        : undefined;
    const bedrockColorGloss =
      bedMeta && bedMeta.byteOffset + bedMeta.byteLength <= buffer.byteLength
        ? new Uint8Array(buffer, bedMeta.byteOffset, bedMeta.byteLength).slice()
        : undefined;
    if (nearColorGloss || bedrockColorGloss) {
      luts = { size: meta.luts.size ?? 128, nearColorGloss, bedrockColorGloss };
    }
  }
  return {
    splat,
    randomOffset,
    luts,
    ecoParams: meta.ecoParams ?? null,
  };
}

export function terrainBodyColors(bodyId: string, name: string, baseColor: THREE.Color) {
  const isIcyWorld =
    bodyId.toLowerCase().includes('microtech') ||
    name.toLowerCase().includes('microtech') ||
    (baseColor.b > baseColor.r * 1.15 && baseColor.b > 0.65);
  return isIcyWorld
    ? {
        near: new THREE.Color('#dce8f5'),
        mid: new THREE.Color('#9ab4cf'),
        far: new THREE.Color('#7290b2'),
        bedrock: new THREE.Color('#2c3542'),
      }
    : {
        near: baseColor.clone().multiplyScalar(1.12),
        mid: baseColor.clone().multiplyScalar(0.92),
        far: baseColor.clone().multiplyScalar(0.76),
        bedrock: baseColor.clone().lerp(new THREE.Color('#2b303a'), 0.55).multiplyScalar(0.68),
      };
}

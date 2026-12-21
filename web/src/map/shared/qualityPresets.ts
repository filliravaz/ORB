import type { GraphicsMode } from '../../store/viewStore.ts';

export type QualityPresetId = 'holo' | 'low' | 'balanced' | 'high';
export type QualityTextureTier = 'none' | 'low' | 'standard' | 'high';

export interface QualityPreset {
  readonly id: QualityPresetId;
  readonly maxTerrainLevel: number;
  readonly terrainSseThreshold: number;
  readonly maxTerrainTiles: number;
  readonly terrainSegments: number;
  readonly textureTier: QualityTextureTier;
  readonly atmoEnabled: boolean;
  readonly poiLodBias: number;
}

export const QUALITY_PRESETS: Readonly<Record<QualityPresetId, QualityPreset>> = {
  holo: {
    id: 'holo',
    maxTerrainLevel: 0,
    terrainSseThreshold: 128,
    maxTerrainTiles: 0,
    terrainSegments: 32,
    textureTier: 'none',
    atmoEnabled: false,
    poiLodBias: -1,
  },
  low: {
    id: 'low',
    maxTerrainLevel: 5,
    terrainSseThreshold: 110,
    maxTerrainTiles: 160,
    terrainSegments: 48,
    textureTier: 'low',
    atmoEnabled: false,
    poiLodBias: -1,
  },
  balanced: {
    id: 'balanced',
    maxTerrainLevel: 8,
    terrainSseThreshold: 52,
    maxTerrainTiles: 384,
    terrainSegments: 96,
    textureTier: 'standard',
    atmoEnabled: true,
    poiLodBias: 0,
  },
  high: {
    id: 'high',
    maxTerrainLevel: 9,
    terrainSseThreshold: 40,
    maxTerrainTiles: 512,
    terrainSegments: 96,
    textureTier: 'high',
    atmoEnabled: true,
    poiLodBias: 0.5,
  },
};

export function getQualityPreset(id: QualityPresetId): QualityPreset {
  return QUALITY_PRESETS[id];
}

export function graphicsModeToPresetId(mode: GraphicsMode): QualityPresetId {
  switch (mode) {
    case 'holo':
      return 'holo';
    case 'low-res':
      return 'low';
    case 'standard':
    default:
      return 'balanced';
  }
}

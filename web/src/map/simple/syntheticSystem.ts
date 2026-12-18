import type { UniverseSystemData } from '../../types/assets';
import type {
  ExtendedCelestialBody,
  ExtendedPoiSummary,
} from './ReferenceFrameResolver';

interface SyntheticUniverseSystem extends UniverseSystemData {
  star?: ExtendedCelestialBody;
  bodies: ExtendedCelestialBody[];
  pois: ExtendedPoiSummary[];
}

/**
 * Purely invented synthetic star system used exclusively for local dev/demo testing
 * when no external `map-assets/catalog.json` is mounted.
 * Contains zero third-party or copyrighted game data.
 */
export const SYNTHETIC_DEMO_SYSTEM: SyntheticUniverseSystem = {
  id: 'demo-system',
  name: 'Helios Prime (Synthetic Demo)',
  scaleUnitMeters: 1_000_000,
  star: {
    id: 'helios-star',
    name: 'Helios Prime',
    kind: 'star',
    parentId: null,
    referenceFrame: 'helios-star',
    referenceFrameAliases: ['helios', 'star_0'],
    position: { x: 0, y: 0, z: 0 },
    radiusMeters: 695_000_000,
    color: '#fbbf24',
    atmosphereColor: '#f59e0b',
  },
  bodies: [
    {
      id: 'aethelgard',
      name: 'Aethelgard',
      kind: 'planet',
      parentId: 'helios-star',
      referenceFrame: 'aethelgard',
      referenceFrameAliases: ['planet_aethelgard', 'demo_p1'],
      position: { x: 9_800_000_000, y: 120_000_000, z: 6_200_000_000 },
      radiusMeters: 1_280_000,
      orbitRadiusMeters: 11_596_551_211,
      color: '#38bdf8',
      atmosphereColor: '#7dd3fc',
    },
    {
      id: 'cinder',
      name: 'Cinder',
      kind: 'moon',
      parentId: 'aethelgard',
      referenceFrame: 'cinder',
      referenceFrameAliases: ['moon_cinder', 'demo_p1_m1'],
      position: { x: 10_240_000_000, y: 165_000_000, z: 6_510_000_000 },
      radiusMeters: 310_000,
      orbitRadiusMeters: 538_237_865,
      color: '#f97316',
      atmosphereColor: '#fb923c',
    },
    {
      id: 'kestrel-belt',
      name: 'Kestrel Debris Ring',
      kind: 'asteroidBelt',
      parentId: 'helios-star',
      referenceFrame: 'kestrel-belt',
      referenceFrameAliases: ['belt_kestrel', 'asteroid_ring'],
      position: { x: 0, y: 0, z: 0 },
      radiusMeters: 1_100_000_000,
      orbitRadiusMeters: 17_800_000_000,
      innerRadiusMeters: 16_900_000_000,
      outerRadiusMeters: 18_700_000_000,
      color: '#94a3b8',
    },
    {
      id: 'borealis',
      name: 'Borealis',
      kind: 'planet',
      parentId: 'helios-star',
      referenceFrame: 'borealis',
      referenceFrameAliases: ['planet_borealis', 'demo_p2'],
      position: { x: -18_900_000_000, y: -260_000_000, z: -15_400_000_000 },
      radiusMeters: 2_650_000,
      orbitRadiusMeters: 24_379_704_674,
      color: '#6366f1',
      atmosphereColor: '#38bdf8',
    },
    {
      id: 'vesper',
      name: 'Vesper',
      kind: 'moon',
      parentId: 'borealis',
      referenceFrame: 'vesper',
      referenceFrameAliases: ['moon_vesper', 'demo_p2_m1'],
      position: { x: -18_250_000_000, y: -190_000_000, z: -14_820_000_000 },
      radiusMeters: 440_000,
      orbitRadiusMeters: 871_148_667,
      color: '#10b981',
      atmosphereColor: '#34d399',
    },
  ],
  pois: [
    {
      id: 'poi-vanguard-relay',
      name: 'Vanguard Orbital Relay',
      category: 'station',
      systemId: 'demo-system',
      parentBodyId: 'aethelgard',
      referenceFrame: 'poi-vanguard-relay',
      referenceFrameAliases: ['vanguard_relay', 'vanguard_station'],
      position: { x: 9_802_400_000, y: 121_200_000, z: 6_201_800_000 },
      hasDetailedManifest: false,
    },
    {
      id: 'poi-cinder-outpost',
      name: 'Cinder Deep-Core Outpost',
      category: 'outpost',
      systemId: 'demo-system',
      parentBodyId: 'cinder',
      referenceFrame: 'poi-cinder-outpost',
      referenceFrameAliases: ['cinder_outpost', 'deep_core'],
      position: { x: 10_240_340_000, y: 165_180_000, z: 6_510_210_000 },
      hasDetailedManifest: false,
    },
    {
      id: 'poi-kestrel-beacon',
      name: 'Kestrel Jump Beacon',
      category: 'jumpPoint',
      systemId: 'demo-system',
      parentBodyId: null,
      referenceFrame: 'poi-kestrel-beacon',
      referenceFrameAliases: ['kestrel_beacon', 'jump_beacon'],
      position: { x: 13_400_000_000, y: 80_000_000, z: -11_800_000_000 },
      hasDetailedManifest: false,
    },
  ],
};

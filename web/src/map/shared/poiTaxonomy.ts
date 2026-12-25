import {
  POI_TYPES,
  type PoiFrameType,
  type PoiSummaryData,
  type PoiType,
} from '../../types/assets.ts';

export type PoiGroup =
  | 'hubs'
  | 'navigation'
  | 'asteroids'
  | 'settlements'
  | 'facilities'
  | 'wilds'
  | 'other';

export interface PoiTypeInfo {
  label: string;
  group: PoiGroup;
  color: string;
  /** Shown at system zoom. Everything else waits for its body to be close, focused or filtered in. */
  major: boolean;
  /** Label priority within POIs, lower wins. */
  rank: number;
}

export const POI_TYPE_INFO: Record<PoiType, PoiTypeInfo> = {
  landingZone: { label: 'Landing zone', group: 'hubs', color: '#fbbf24', major: true, rank: 0 },
  station: { label: 'Station', group: 'hubs', color: '#38bdf8', major: true, rank: 1 },
  restStop: { label: 'Rest stop', group: 'hubs', color: '#38bdf8', major: true, rank: 1 },
  jumpGate: { label: 'Jump gate', group: 'navigation', color: '#c084fc', major: true, rank: 0 },
  lagrangePoint: { label: 'Lagrange point', group: 'navigation', color: '#a5b4fc', major: true, rank: 2 },
  transitPoint: { label: 'Transit point', group: 'navigation', color: '#a5b4fc', major: true, rank: 2 },
  commArray: { label: 'Comm array', group: 'navigation', color: '#67e8f9', major: false, rank: 4 },
  orbitalMarker: { label: 'Orbital marker', group: 'navigation', color: '#94a3b8', major: false, rank: 6 },
  asteroidBase: { label: 'Asteroid base', group: 'asteroids', color: '#d6b48a', major: false, rank: 5 },
  asteroidCluster: { label: 'Asteroid cluster', group: 'asteroids', color: '#a8a29e', major: false, rank: 6 },
  outpost: { label: 'Outpost', group: 'settlements', color: '#34d399', major: false, rank: 4 },
  settlement: { label: 'Settlement', group: 'settlements', color: '#34d399', major: false, rank: 3 },
  camp: { label: 'Camp', group: 'settlements', color: '#86efac', major: false, rank: 5 },
  facility: { label: 'Facility', group: 'facilities', color: '#60a5fa', major: false, rank: 4 },
  onyxFacility: { label: 'Onyx facility', group: 'facilities', color: '#f472b6', major: false, rank: 4 },
  bunker: { label: 'Bunker', group: 'facilities', color: '#fb923c', major: false, rank: 4 },
  cave: { label: 'Cave', group: 'wilds', color: '#b08968', major: false, rank: 5 },
  derelict: { label: 'Derelict', group: 'wilds', color: '#cbd5e1', major: false, rank: 5 },
  wreck: { label: 'Wreck', group: 'wilds', color: '#f87171', major: false, rank: 5 },
  salvageYard: { label: 'Salvage yard', group: 'wilds', color: '#fdba74', major: false, rank: 4 },
  resourceZone: { label: 'Resource zone', group: 'wilds', color: '#facc15', major: false, rank: 6 },
  raceTrack: { label: 'Race track', group: 'other', color: '#e879f9', major: false, rank: 5 },
  eventSite: { label: 'Event site', group: 'other', color: '#e2e8f0', major: false, rank: 6 },
  other: { label: 'Other', group: 'other', color: '#7dd3fc', major: false, rank: 7 },
};

const KNOWN_TYPES: ReadonlySet<string> = new Set(POI_TYPES);

/** v1 packs only carry `category`; map the few values they used. */
const TYPE_BY_V1_CATEGORY: Record<string, PoiType> = {
  landingzone: 'landingZone',
  station: 'station',
  outpost: 'outpost',
  commarray: 'commArray',
  jumppoint: 'jumpGate',
};

export function poiTypeOf(poi: Pick<PoiSummaryData, 'poiType' | 'category'>): PoiType {
  if (poi.poiType && KNOWN_TYPES.has(poi.poiType)) return poi.poiType;
  return TYPE_BY_V1_CATEGORY[poi.category.trim().toLowerCase()] ?? 'other';
}

interface ParentBody {
  kind: string;
  radiusMeters: number;
  position: { x: number; y: number; z: number };
}

/** Highest altitude, as a fraction of the body radius, still counted as attached to the ground. */
const MAX_SURFACE_ALTITUDE = 0.06;

/** Whether a point this far from the body centre is on (or just above) the ground, not in orbit. */
export function isNearSurface(distance: number, bodyRadius: number): boolean {
  return distance <= bodyRadius * (1 + MAX_SURFACE_ALTITUDE);
}

/**
 * Where the POI lives. Packs without `frameType` are judged by altitude: categories alone put
 * asteroid bases and GrimHEX, which orbit a moon, on its ground.
 */
export function poiFrameOf(
  poi: Pick<PoiSummaryData, 'frameType' | 'position'>,
  parent: ParentBody | null | undefined,
): PoiFrameType {
  if (poi.frameType) return poi.frameType;
  if (!parent || (parent.kind !== 'planet' && parent.kind !== 'moon')) return 'orbital';
  if (!(parent.radiusMeters > 0)) return 'orbital';
  const distance = Math.hypot(
    poi.position.x - parent.position.x,
    poi.position.y - parent.position.y,
    poi.position.z - parent.position.z,
  );
  return isNearSurface(distance, parent.radiusMeters) ? 'surface' : 'orbital';
}

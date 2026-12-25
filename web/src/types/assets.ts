export interface AssetVec3 {
  x: number;
  y: number;
  z: number;
}

export interface CatalogSystemEntry {
  id: string;
  name: string;
  path: string;
  bodyCount?: number;
  poiCount?: number;
}

export interface CatalogPoiEntry {
  id: string;
  name: string;
  systemId: string;
  /** Body the place is on: names repeat from body to body. Absent in older packs and in open space. */
  parentBodyId?: string;
  path: string;
  category?: string;
  hasDetailedModel?: boolean;
  /** Radius that holds most of the model, for the camera distance. Absent in older packs. */
  viewRadiusMeters?: number;
}

export interface MapAssetCatalog {
  /** '1' or '2'. Version 2 adds the POI taxonomy fields and `poiIndexPath`; readers accept both. */
  version: string;
  /** Compact index of every POI in every system (`PoiIndex`), pack v2 only. */
  poiIndexPath?: string;
  generatedAt?: string;
  gameVersion?: string;
  tiers?: string[];
  systems: CatalogSystemEntry[];
  pois: CatalogPoiEntry[];
}

export interface CelestialBodyData {
  id: string;
  name: string;
  kind: 'star' | 'planet' | 'moon' | 'station' | 'jumpPoint' | 'asteroidBelt' | string;
  parentId?: string | null;
  referenceFrame?: string;
  position: AssetVec3;
  radiusMeters: number;
  orbitRadiusMeters?: number;
  color?: string;
  atmosphereColor?: string;
  textureUrl?: string;
  modelUrl?: string;
}

export const POI_TYPES = [
  'landingZone',
  'station',
  'restStop',
  'jumpGate',
  'lagrangePoint',
  'transitPoint',
  'commArray',
  'orbitalMarker',
  'asteroidBase',
  'asteroidCluster',
  'outpost',
  'settlement',
  'camp',
  'facility',
  'onyxFacility',
  'bunker',
  'cave',
  'derelict',
  'wreck',
  'salvageYard',
  'resourceZone',
  'raceTrack',
  'eventSite',
  'other',
] as const;

export type PoiType = (typeof POI_TYPES)[number];

export type PoiFrameType = 'orbital' | 'surface' | 'interior';

/** Taxonomy fields shared by universe POIs and index rows. All optional: v1 packs have none. */
export interface PoiTaxonomyFields {
  /** Fine-grained canonical type. `category` stays the coarse v1 value. */
  poiType?: PoiType;
  /** Whether the POI is fixed to its body's ground, floats in space, or sits inside another POI. */
  frameType?: PoiFrameType;
  quantumTarget?: boolean;
  security?: 'armistice' | 'hostile';
  /** Only for `jumpGate`. */
  gateState?: 'open' | 'closed';
  /** Only for `jumpGate`: id of the system on the other side. */
  gateTargetSystemId?: string;
  hasLootAnchors?: boolean;
  /** `procedural` marks random or unconfirmed spawns; absent means confirmed by game data. */
  confidence?: 'confirmed' | 'inferred' | 'procedural';
}

export interface PoiSummaryData extends PoiTaxonomyFields {
  id: string;
  name: string;
  category: string;
  systemId: string;
  parentBodyId?: string | null;
  referenceFrame?: string;
  position: AssetVec3;
  manifestPath?: string;
  hasDetailedManifest?: boolean;
}

/** `index.json` (pack v2): one array per column, all the same length. */
export interface PoiIndex {
  version: '2';
  gameVersion?: string;
  count: number;
  id: string[];
  name: string[];
  systemId: string[];
  parentBodyId: (string | null)[];
  poiType: PoiType[];
  frameType: PoiFrameType[];
  /** 0 or 1. */
  quantumTarget: number[];
}

export interface UniverseSystemData {
  id: string;
  name: string;
  scaleUnitMeters?: number;
  star?: CelestialBodyData;
  bodies: CelestialBodyData[];
  pois?: PoiSummaryData[];
}

export interface PoiModuleLodPaths {
  far?: string;
  mid?: string;
  full?: string;
}

export type BoundingSphereData =
  | { center: [number, number, number]; radius: number }
  | [number, number, number, number];

export interface PoiModuleInstance {
  id: string;
  assetPath: string;
  position: [number, number, number];
  rotationQuat?: [number, number, number, number];
  rotationEuler?: [number, number, number];
  scale?: [number, number, number] | number;
  lod?: 'holo' | 'low-res' | 'standard' | string;
  lodPaths?: PoiModuleLodPaths;
  /** Sharper model swapped in while the camera is close (tactical view). */
  nearPath?: string;
  boundingSphere?: BoundingSphereData;
  category?: string;
}

export interface TerrainOceanConfig {
  level: number;
  frozen?: boolean;
  color?: string | [number, number, number] | [number, number, number, number];
  shoreColor?: string | [number, number, number] | [number, number, number, number];
  shoreFalloff?: number;
  fog?: number | [number, number, number] | Record<string, unknown>;
}

export interface TerrainBodyEntry {
  radius: number;
  k0: number;
  hemi?: boolean;
  ocean?: TerrainOceanConfig;
  json: string;
  bin: string;
  ecoBytes?: number;
}

export interface TerrainPackIndex {
  bodies: Record<string, TerrainBodyEntry>;
  ecos?: Record<string, string | Record<string, unknown>>;
  gtex?: Record<string, string | Record<string, unknown>>;
}

export interface PlanetAtmoScatterLayer {
  heightScale: number;
  beta: number | [number, number, number];
  g?: number;
}

export interface PlanetAtmoAbsorptionLayer {
  layerHeight: number;
  layerThickness: number;
  beta: number | [number, number, number];
}

export interface PlanetAtmoEntry {
  atmoHeightKm: number;
  rayleigh: PlanetAtmoScatterLayer;
  mie: PlanetAtmoScatterLayer;
  absorption?: PlanetAtmoAbsorptionLayer;
  sunDisc?: number | boolean | Record<string, unknown>;
  nightSky?: number | [number, number, number] | Record<string, unknown>;
  sunLin?: number | [number, number, number];
  radiusKm?: number;
}

export interface PlanetAtmoConfig {
  bodies: Record<string, PlanetAtmoEntry>;
}

export interface PoiManifest {
  /** Triangles the POI needs to load whole, when more than the view's default. */
  triangleBudget?: number;
  id: string;
  name: string;
  systemId: string;
  parentBodyId?: string;
  referenceFrame?: string;
  origin: AssetVec3;
  rotationQuat?: [number, number, number, number];
  boundingRadiusMeters: number;
  bounds?: {
    min: [number, number, number];
    max: [number, number, number];
  };
  lods?: {
    holo?: string;
    lowRes?: string;
    standard?: string;
  };
  boundingSphere?: BoundingSphereData;
  modules: PoiModuleInstance[];
}

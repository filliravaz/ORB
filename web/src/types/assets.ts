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
  path: string;
  category?: string;
  hasDetailedModel?: boolean;
}

export interface MapAssetCatalog {
  version: string;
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

export interface PoiSummaryData {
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

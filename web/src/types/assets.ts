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

export interface PoiModuleInstance {
  id: string;
  assetPath: string;
  position: [number, number, number];
  rotationQuat?: [number, number, number, number];
  rotationEuler?: [number, number, number];
  scale?: [number, number, number] | number;
  lod?: 'holo' | 'low-res' | 'standard' | string;
  category?: string;
}

export interface PoiManifest {
  id: string;
  name: string;
  systemId: string;
  referenceFrame?: string;
  origin: AssetVec3;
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
  modules: PoiModuleInstance[];
}

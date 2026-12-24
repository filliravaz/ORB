import type {
  BoundingSphereData,
  PoiModuleInstance,
  PoiModuleLodPaths,
} from '../../types/assets.ts';
export type PoiLodTier = 'far' | 'mid' | 'full';

const FULL_MAX_RATIO = 6;
const MID_MAX_RATIO = 24;

const LOD_FALLBACK_ORDER: Record<PoiLodTier, readonly PoiLodTier[]> = {
  full: ['full', 'mid', 'far'],
  mid: ['mid', 'full', 'far'],
  far: ['far', 'mid', 'full'],
};

export function getBoundingSphereRadius(
  sphere?: BoundingSphereData,
  fallbackMeters = 10,
): number {
  if (!sphere) return fallbackMeters;
  if (Array.isArray(sphere)) {
    const r = sphere[3];
    return typeof r === 'number' && Number.isFinite(r) && r > 0 ? r : fallbackMeters;
  }
  const r = sphere.radius;
  return typeof r === 'number' && Number.isFinite(r) && r > 0 ? r : fallbackMeters;
}

/**
 * Selects the desired POI LOD tier from camera distance and bounding radius.
 * Positive `bias` retains higher detail further away; negative `bias` steps down sooner.
 * When `lodPaths` is provided, falls back to the nearest available tier.
 */
export function selectPoiLodTier(
  distanceMeters: number,
  boundingRadiusMeters: number,
  bias = 0,
  lodPaths?: PoiModuleLodPaths,
): PoiLodTier {
  const radius = Math.max(1, Number.isFinite(boundingRadiusMeters) ? boundingRadiusMeters : 1);
  const dist = Math.max(0, Number.isFinite(distanceMeters) ? distanceMeters : 0);
  const scale = Math.pow(2, Number.isFinite(bias) ? bias : 0);
  const ratio = dist / radius;

  let desired: PoiLodTier;
  if (ratio <= FULL_MAX_RATIO * scale) {
    desired = 'full';
  } else if (ratio <= MID_MAX_RATIO * scale) {
    desired = 'mid';
  } else {
    desired = 'far';
  }

  if (!lodPaths) return desired;

  for (const candidate of LOD_FALLBACK_ORDER[desired]) {
    const path = lodPaths[candidate];
    if (typeof path === 'string' && path.trim().length > 0) {
      return candidate;
    }
  }
  return desired;
}

export interface ModuleLodSelectionOptions {
  /** Quality preset LOD bias (negative = lower detail, positive = higher detail). */
  poiLodBias?: number;
  /** Approximate camera distance in meters from the POI origin. */
  cameraDistanceMeters?: number;
  /** Caps selection away from `'full'` (e.g. Low-Res mode) unless no lower tier exists. */
  disallowFullLod?: boolean;
  /** Fallback bounding radius when module metadata omits `boundingSphere`. */
  defaultRadiusMeters?: number;
}

/**
 * Resolves the concrete asset path and LOD tier for a `PoiModuleInstance`
 * using `selectPoiLodTier`, respecting optional `disallowFullLod` capping.
 */
export function selectModuleAssetPath(
  module: Pick<PoiModuleInstance, 'assetPath' | 'boundingSphere' | 'lodPaths'>,
  options: ModuleLodSelectionOptions = {},
): { assetPath: string; tier: PoiLodTier } {
  const lodPaths = module.lodPaths;
  if (!lodPaths) {
    return { assetPath: module.assetPath, tier: 'full' };
  }

  const radius = getBoundingSphereRadius(
    module.boundingSphere,
    options.defaultRadiusMeters ?? 500,
  );
  const distanceMeters = options.cameraDistanceMeters ?? 0;
  const bias = options.poiLodBias ?? 0;
  let tier = selectPoiLodTier(distanceMeters, radius, bias, lodPaths);

  if (options.disallowFullLod && tier === 'full') {
    if (typeof lodPaths.mid === 'string' && lodPaths.mid.trim().length > 0) {
      tier = 'mid';
    } else if (typeof lodPaths.far === 'string' && lodPaths.far.trim().length > 0) {
      tier = 'far';
    }
  }

  const chosen = lodPaths[tier]?.trim() || module.assetPath;
  return { assetPath: chosen, tier };
}

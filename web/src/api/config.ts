import { sharedAssetRequestManager } from '../map/shared/AssetRequestManager';
import type { MapAssetCatalog } from '../types/assets';

export interface RuntimeConfig {
  mapAssetsUrl: string;
}

const DEFAULT_CONFIG: RuntimeConfig = {
  mapAssetsUrl: '/map-assets',
};

let cachedConfig: RuntimeConfig | null = null;

export async function getRuntimeConfig(): Promise<RuntimeConfig> {
  if (cachedConfig) {
    return cachedConfig;
  }

  try {
    const res = await fetch('/config.json', { cache: 'no-store' });
    if (!res.ok) {
      cachedConfig = DEFAULT_CONFIG;
      return cachedConfig;
    }
    const json = (await res.json()) as Partial<RuntimeConfig>;
    const rawUrl =
      typeof json.mapAssetsUrl === 'string' && json.mapAssetsUrl.trim().length > 0
        ? json.mapAssetsUrl.trim().replace(/\/+$/, '')
        : DEFAULT_CONFIG.mapAssetsUrl;
    cachedConfig = { mapAssetsUrl: rawUrl };
    return cachedConfig;
  } catch {
    cachedConfig = DEFAULT_CONFIG;
    return cachedConfig;
  }
}

export async function fetchAssetCatalog(
  mapAssetsUrl: string,
): Promise<MapAssetCatalog | null> {
  const base = mapAssetsUrl.replace(/\/+$/, '');
  try {
    const data = await sharedAssetRequestManager.fetchJson<MapAssetCatalog>(
      `${base}/catalog.json`,
      { cache: 'no-cache', useMemoryCache: false, priority: 'high' },
    );
    if (!data || !Array.isArray(data.systems)) {
      return null;
    }
    return data;
  } catch {
    return null;
  }
}

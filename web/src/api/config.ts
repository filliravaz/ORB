import { sharedAssetRequestManager } from '../map/shared/AssetRequestManager.ts';
import type { MapAssetCatalog } from '../types/assets';

export interface RuntimeConfig {
  mapAssetsUrl: string;
}

export interface PublicServerConfig {
  publicGrpcAddress: string;
  grpcPort: number;
}

const DEFAULT_CONFIG: RuntimeConfig = {
  mapAssetsUrl: '/map-assets',
};

const DEFAULT_SERVER_CONFIG: PublicServerConfig = {
  publicGrpcAddress: '',
  grpcPort: 5001,
};

let cachedConfig: RuntimeConfig | null = null;
let cachedServerConfig: PublicServerConfig | null = null;

export async function getPublicServerConfig(): Promise<PublicServerConfig> {
  if (cachedServerConfig) {
    return cachedServerConfig;
  }

  try {
    const res = await fetch('/api/config', { cache: 'no-store' });
    if (!res.ok) {
      return DEFAULT_SERVER_CONFIG;
    }
    const json = (await res.json()) as Partial<PublicServerConfig>;
    const publicGrpcAddress =
      typeof json.publicGrpcAddress === 'string'
        ? json.publicGrpcAddress.trim()
        : '';
    const grpcPort =
      typeof json.grpcPort === 'number' &&
      Number.isInteger(json.grpcPort) &&
      json.grpcPort >= 1 &&
      json.grpcPort <= 65535
        ? json.grpcPort
        : DEFAULT_SERVER_CONFIG.grpcPort;
    cachedServerConfig = { publicGrpcAddress, grpcPort };
    return cachedServerConfig;
  } catch {
    return DEFAULT_SERVER_CONFIG;
  }
}

export function resolvePublicGrpcAddress(
  raw: string | null | undefined,
  grpcPort = DEFAULT_SERVER_CONFIG.grpcPort,
  location?: Pick<Location, 'protocol' | 'hostname' | 'origin'>,
): string {
  const loc =
    location ?? (typeof window !== 'undefined' ? window.location : undefined);
  const trimmed = (raw ?? '').trim().replace(/\/+$/, '');

  if (!trimmed) {
    return loc ? `${loc.protocol}//${loc.hostname}:${grpcPort}` : `:${grpcPort}`;
  }

  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }

  if (trimmed.startsWith('//')) {
    return loc ? `${loc.protocol}//${loc.hostname}:${grpcPort}` : `:${grpcPort}`;
  }

  if (trimmed.startsWith('/')) {
    return loc ? `${loc.origin}${trimmed}` : trimmed;
  }

  const portMatch = /^:?(\d{1,5})$/.exec(trimmed);
  if (portMatch) {
    const port = Number(portMatch[1]);
    if (port >= 1 && port <= 65535) {
      return loc ? `${loc.protocol}//${loc.hostname}:${port}` : `:${port}`;
    }
  }

  const scheme = loc?.protocol ?? 'https:';
  return `${scheme}//${trimmed}`;
}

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

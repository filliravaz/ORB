import { sharedAssetRequestManager } from '../map/shared/AssetRequestManager.ts';
import type { MapAssetCatalog } from '../types/assets';

export interface RuntimeConfig {
  mapAssetsUrl: string;
}

export const SOURCE_URL = 'https://github.com/filliravaz/ORB';
export const CLIENT_RELEASES_URL = `${SOURCE_URL}/releases`;
/** Written by `vite build` (see vite.config.ts); absent from the dev server. */
export const THIRD_PARTY_LICENSES_URL = '/third-party-licenses.txt';

export const WEB_VERSION =
  (
    (import.meta as { env?: Record<string, string | undefined> }).env
      ?.VITE_ORB_VERSION ?? ''
  ).trim() || 'dev';

function normalizeVersion(v: string): string {
  return v.trim().replace(/^v/i, '');
}

export function isVersionMismatch(
  localVersion: string | null | undefined,
  remoteVersion: string | null | undefined,
): boolean {
  const a = normalizeVersion(localVersion ?? '');
  const b = normalizeVersion(remoteVersion ?? '');
  if (!a || !b || a === 'dev' || b === 'dev') {
    return false;
  }
  return a !== b;
}

export interface PublicServerConfig {
  publicGrpcAddress: string;
  grpcPort: number;
  grpcTls: boolean;
  version: string;
}

const DEFAULT_CONFIG: RuntimeConfig = {
  mapAssetsUrl: '/map-assets',
};

const DEFAULT_SERVER_CONFIG: PublicServerConfig = {
  publicGrpcAddress: '',
  grpcPort: 5001,
  grpcTls: true,
  version: '',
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
    const grpcTls =
      typeof json.grpcTls === 'boolean'
        ? json.grpcTls
        : DEFAULT_SERVER_CONFIG.grpcTls;
    const version =
      typeof json.version === 'string' ? json.version.trim() : '';
    cachedServerConfig = { publicGrpcAddress, grpcPort, grpcTls, version };
    return cachedServerConfig;
  } catch {
    return DEFAULT_SERVER_CONFIG;
  }
}

export function resolvePublicGrpcAddress(
  raw: string | null | undefined,
  grpcPort = DEFAULT_SERVER_CONFIG.grpcPort,
  location?: Pick<Location, 'protocol' | 'hostname' | 'origin'>,
  grpcTls = DEFAULT_SERVER_CONFIG.grpcTls,
): string {
  const loc =
    location ?? (typeof window !== 'undefined' ? window.location : undefined);
  const directScheme = grpcTls ? 'https:' : 'http:';
  const trimmed = (raw ?? '').trim().replace(/\/+$/, '');

  if (!trimmed) {
    return loc ? `${directScheme}//${loc.hostname}:${grpcPort}` : `:${grpcPort}`;
  }

  if (/^(https?|wss?):\/\//i.test(trimmed)) {
    return trimmed;
  }

  if (trimmed.startsWith('//')) {
    return loc ? `${directScheme}//${loc.hostname}:${grpcPort}` : `:${grpcPort}`;
  }

  if (trimmed.startsWith('/')) {
    return loc ? `${loc.origin}${trimmed}` : trimmed;
  }

  const portMatch = /^:?(\d{1,5})$/.exec(trimmed);
  if (portMatch) {
    const port = Number(portMatch[1]);
    if (port >= 1 && port <= 65535) {
      return loc ? `${directScheme}//${loc.hostname}:${port}` : `:${port}`;
    }
  }

  return `${directScheme}//${trimmed}`;
}

export function buildOrbConnectUri(
  serverAddress: string,
  rawToken: string,
): string {
  const params = new URLSearchParams({
    server: serverAddress.trim(),
    token: rawToken.trim(),
  });
  return `orb://connect?${params.toString()}`;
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

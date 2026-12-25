// Loads one body's terrain pack and builds the POI ground patch off the main thread.
// One request per worker; the owner terminates it to cancel.

import {
  extractBodyExtras,
  extractHeightmapU16,
  type TerrainBodyMeta,
} from '../terrain/terrainBodyData.ts';
import type { TerrainEcoTileInput } from '../terrain/terrainWorker.ts';
import { resolveTerrainAssetUrl } from '../simple/groundedPoiHelpers.ts';
import { isNearSurface } from '../shared/poiTaxonomy.ts';
import type { TerrainPackIndex } from '../../types/assets.ts';
import { buildGroundPatch, type GroundPatch, type GroundPoi } from './groundPatch.ts';

export interface GroundPatchRequest {
  baseUrl: string;
  systemId: string;
  bodyId: string;
  poi: GroundPoi;
  halfSizeMeters: number;
}

export interface GroundPatchReply {
  patch: GroundPatch;
  bodyName: string;
  bodyColor: string;
}

async function get(url: string): Promise<Response> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  return res;
}

async function build(req: GroundPatchRequest): Promise<GroundPatchReply | null> {
  const base = req.baseUrl.replace(/\/+$/, '');
  const index = (await (await get(`${base}/terrain/index.json`)).json()) as TerrainPackIndex;
  const entry = (index.bodies as Record<string, { radius: number; json: string; bin: string; ocean?: { level?: number } }>)?.[req.bodyId];
  if (!entry) return null;
  // A pad would lift the ground up to a POI in orbit
  const { x, y, z } = req.poi.origin;
  if (!isNearSurface(Math.hypot(x, y, z), entry.radius)) return null;
  const meta = (await (await get(resolveTerrainAssetUrl(base, entry.json))).json()) as TerrainBodyMeta;
  // Gas giants ship a stub pack without a splat map: there is no ground to draw
  if (!meta.splatMap) return null;
  const ecoTiles: Array<TerrainEcoTileInput | null> = [];
  const [buffer, universe] = await Promise.all([
    get(resolveTerrainAssetUrl(base, entry.bin)).then((res) => res.arrayBuffer()),
    get(`${base}/universe/${req.systemId}.json`).then(
      (res) => res.json() as Promise<{ bodies?: { id: string; name: string; color?: string }[] }>,
    ),
    ...(meta.ecos ?? []).map(async (eco) => {
      const res = await get(resolveTerrainAssetUrl(base, eco.file));
      ecoTiles[eco.index] = { data: new Uint16Array(await res.arrayBuffer()), width: eco.width, height: eco.height };
    }),
  ]);
  const heightmap = extractHeightmapU16(meta, buffer);
  if (!heightmap) return null;
  const extras = extractBodyExtras(meta, buffer);
  const body = universe.bodies?.find((b) => b.id === req.bodyId);
  const patch = buildGroundPatch(
    { radius: entry.radius, heightmap, ecoTiles, frozenOcean: req.bodyId === 'stanton4', ...extras },
    req.poi,
    req.halfSizeMeters,
    entry.ocean ? (entry.ocean.level ?? 0) : null,
  );
  return { patch, bodyName: body?.name ?? req.bodyId, bodyColor: body?.color ?? '#94a3b8' };
}

const scope = self as unknown as {
  onmessage: ((e: MessageEvent<GroundPatchRequest>) => void) | null;
  postMessage: (msg: GroundPatchReply | null, transfer?: Transferable[]) => void;
};

scope.onmessage = (event) => {
  void build(event.data)
    .then((reply) => {
      if (!reply) return scope.postMessage(null);
      const p = reply.patch;
      const transfer: Transferable[] = [p.positions.buffer, p.normals.buffer, p.colors.buffer, p.indices.buffer];
      if (p.water) transfer.push(p.water.buffer);
      scope.postMessage(reply, transfer);
    })
    .catch((err) => {
      console.warn('[groundPatchWorker]', err);
      scope.postMessage(null);
    });
};

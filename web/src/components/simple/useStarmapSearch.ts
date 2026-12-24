import { useEffect, useMemo, useState } from 'react';
import { POI_TYPE_INFO, poiTypeOf } from '../../map/shared/poiTaxonomy';
import { sharedAssetRequestManager } from '../../map/shared/AssetRequestManager';
import type { MapAssetCatalog, PoiIndex, UniverseSystemData } from '../../types/assets';
import { bodyTypeLabel, resolveSystemUrl } from './starmapModel';
import { buildSearchIndex, searchIndex, type SearchDoc } from './starmapSearch';

const LOCAL_LIMIT = 200;
const REMOTE_LIMIT = 30;

export interface RemoteHit {
  id: string;
  name: string;
  systemId: string;
  systemName: string;
  typeLabel: string;
}

type LocalItem = { kind: 'body' | 'poi'; id: string };

function localDocs(system: UniverseSystemData): SearchDoc<LocalItem>[] {
  const bodies = [...(system.star ? [system.star] : []), ...system.bodies];
  const names = new Map(bodies.map((b) => [b.id, b.name]));
  return [
    ...bodies.map((b) => ({
      item: { kind: 'body' as const, id: b.id },
      name: b.name,
      typeLabel: bodyTypeLabel(b.kind),
      bodyName: names.get(b.parentId ?? ''),
      systemName: system.name,
    })),
    ...(system.pois ?? []).map((p) => ({
      item: { kind: 'poi' as const, id: p.id },
      name: p.name,
      typeLabel: POI_TYPE_INFO[poiTypeOf(p)].label,
      bodyName: names.get(p.parentBodyId ?? ''),
      systemName: system.name,
    })),
  ];
}

/** Hits in the loaded system, as id sets for the tree. Null while the query is empty. */
export function useLocalSearch(system: UniverseSystemData | null, query: string) {
  const index = useMemo(() => buildSearchIndex(system ? localDocs(system) : []), [system]);
  return useMemo(() => {
    if (!query.trim()) return null;
    const { hits, total } = searchIndex(index, query, LOCAL_LIMIT);
    const bodyIds = new Set<string>();
    const poiIds = new Set<string>();
    for (const hit of hits) (hit.kind === 'body' ? bodyIds : poiIds).add(hit.id);
    return { bodyIds, poiIds, shown: hits.length, total };
  }, [index, query]);
}

/** Hits in other systems, from the pack's POI index (v2 only). */
export function useRemoteSearch(
  catalog: MapAssetCatalog | null,
  assetBaseUrl: string,
  currentSystemId: string | null,
  query: string,
): RemoteHit[] {
  const url = catalog?.poiIndexPath
    ? resolveSystemUrl(assetBaseUrl, '', catalog.poiIndexPath)
    : null;
  const [fetched, setFetched] = useState<{ url: string; data: PoiIndex } | null>(null);

  useEffect(() => {
    if (!url) return;
    let cancelled = false;
    sharedAssetRequestManager
      .fetchJson<PoiIndex>(url, { cache: 'no-cache' })
      .then((data) => {
        if (!cancelled && Array.isArray(data?.id)) setFetched({ url, data });
      })
      // Without the index, search simply stays within the current system.
      .catch((err: unknown) => console.warn('POI index unavailable', err));
    return () => {
      cancelled = true;
    };
  }, [url]);

  const index = useMemo(() => {
    if (!fetched || fetched.url !== url) return [];
    const { data } = fetched;
    const systemNames = new Map(catalog?.systems.map((s) => [s.id.toLowerCase(), s.name]));
    return buildSearchIndex(
      data.id.map((id, i) => {
        const hit: RemoteHit = {
          id,
          name: data.name[i],
          systemId: data.systemId[i],
          systemName: systemNames.get(data.systemId[i].toLowerCase()) ?? data.systemId[i],
          typeLabel: POI_TYPE_INFO[data.poiType[i]]?.label ?? POI_TYPE_INFO.other.label,
        };
        return { item: hit, name: hit.name, typeLabel: hit.typeLabel, systemName: hit.systemName };
      }),
    );
  }, [fetched, url, catalog]);

  return useMemo(() => {
    const current = currentSystemId?.toLowerCase();
    return searchIndex(index, query, REMOTE_LIMIT, (h) => h.systemId.toLowerCase() !== current).hits;
  }, [index, query, currentSystemId]);
}

/** Pure POI filtering and inspector facts. */
import { POI_TYPE_INFO, poiTypeOf } from '../../map/shared/poiTaxonomy.ts';
import type { MapAssetCatalog, PoiSummaryData, PoiType } from '../../types/assets.ts';

export interface PoiFilter {
  /** Empty means every type. */
  types: ReadonlySet<PoiType>;
  quantum: boolean;
  security: 'armistice' | 'hostile' | null;
  loot: boolean;
  model: boolean;
}

export const NO_FILTER: PoiFilter = {
  types: new Set(),
  quantum: false,
  security: null,
  loot: false,
  model: false,
};

export function activeFilterCount(f: PoiFilter): number {
  return f.types.size + Number(f.quantum) + Number(f.security !== null) + Number(f.loot) + Number(f.model);
}

/** Ids passing the filter, or null when nothing is filtered (the engine's default view). */
export function filterPoiIds(
  pois: readonly PoiSummaryData[],
  filter: PoiFilter,
  modelIds: ReadonlySet<string>,
): ReadonlySet<string> | null {
  if (activeFilterCount(filter) === 0) return null;
  const ids = new Set<string>();
  for (const p of pois) {
    if (filter.types.size > 0 && !filter.types.has(poiTypeOf(p))) continue;
    if (filter.quantum && !p.quantumTarget) continue;
    if (filter.security && p.security !== filter.security) continue;
    if (filter.loot && !p.hasLootAnchors) continue;
    if (filter.model && !modelIds.has(p.id)) continue;
    ids.add(p.id);
  }
  return ids;
}

export interface PoiCounts {
  types: ReadonlyMap<PoiType, number>;
  quantum: number;
  armistice: number;
  hostile: number;
  loot: number;
  model: number;
}

export function countPois(
  pois: readonly PoiSummaryData[],
  modelIds: ReadonlySet<string>,
): PoiCounts {
  const types = new Map<PoiType, number>();
  const counts = { types, quantum: 0, armistice: 0, hostile: 0, loot: 0, model: 0 };
  for (const p of pois) {
    const type = poiTypeOf(p);
    types.set(type, (types.get(type) ?? 0) + 1);
    if (p.quantumTarget) counts.quantum += 1;
    if (p.security) counts[p.security] += 1;
    if (p.hasLootAnchors) counts.loot += 1;
    if (modelIds.has(p.id)) counts.model += 1;
  }
  return counts;
}

/** POIs split by type, most important type first. */
export function groupByType(pois: readonly PoiSummaryData[]): [PoiType, PoiSummaryData[]][] {
  const groups = new Map<PoiType, PoiSummaryData[]>();
  for (const p of pois) {
    const type = poiTypeOf(p);
    const list = groups.get(type);
    if (list) list.push(p);
    else groups.set(type, [p]);
  }
  return [...groups].sort(
    ([a], [b]) =>
      POI_TYPE_INFO[a].rank - POI_TYPE_INFO[b].rank ||
      POI_TYPE_INFO[a].label.localeCompare(POI_TYPE_INFO[b].label),
  );
}

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export type PoiCatalogInfo = Pick<MapAssetCatalog, 'version' | 'gameVersion' | 'generatedAt' | 'systems'>;

/** Label/value rows for the inspector; absent data yields no row. */
export function poiFacts(
  poi: PoiSummaryData,
  parentName: string | null,
  catalog: PoiCatalogInfo | null,
): { details: [string, string][]; provenance: [string, string][]; unconfirmed: boolean } {
  const gateTarget = poi.gateTargetSystemId?.toLowerCase();
  const rows = (list: [string, string | null | undefined][]) =>
    list.filter((row): row is [string, string] => Boolean(row[1]));

  return {
    details: rows([
      ['Frame', poi.frameType && capitalize(poi.frameType)],
      ['Parent body', parentName],
      ['Quantum target', poi.quantumTarget === undefined ? null : poi.quantumTarget ? 'Yes' : 'No'],
      ['Security', poi.security && capitalize(poi.security)],
      ['Gate', poi.gateState && capitalize(poi.gateState)],
      [
        'Destination',
        catalog?.systems.find((s) => s.id.toLowerCase() === gateTarget)?.name ??
          poi.gateTargetSystemId,
      ],
    ]),
    provenance: rows([
      ['Pack version', catalog?.version],
      ['Game version', catalog?.gameVersion],
      ['Pack built', catalog?.generatedAt?.slice(0, 10)],
      ['Ref frame', poi.referenceFrame],
    ]),
    unconfirmed: poi.confidence === 'inferred' || poi.confidence === 'procedural',
  };
}

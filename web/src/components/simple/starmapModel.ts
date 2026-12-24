import type { ProjectedLabel } from '../../map/simple/FleetStarmapLayer';
import type {
  CelestialBodyData,
  PoiSummaryData,
  UniverseSystemData,
} from '../../types/assets';

/** Label priority tiers, lowest rank wins screen space first. */
export type LabelTier = 'planet' | 'moon' | 'station' | 'other';

export interface BodyNode {
  body: CelestialBodyData;
  /** Moons orbiting this body (only populated for non-moon bodies). */
  moons: MoonNode[];
  /** POIs parented directly to this body. */
  pois: PoiSummaryData[];
  /** Total POIs on this body plus all of its moons. */
  poiCount: number;
}

export interface MoonNode {
  body: CelestialBodyData;
  pois: PoiSummaryData[];
}

export interface StarmapTree {
  star: CelestialBodyData | null;
  bodies: BodyNode[];
  orphanPois: PoiSummaryData[];
  /** Bodies + POIs, used for the "N positions" counter. */
  positionCount: number;
  bodyTiers: Map<string, LabelTier>;
  poiTiers: Map<string, LabelTier>;
}

const EMPTY_TREE: StarmapTree = {
  star: null,
  bodies: [],
  orphanPois: [],
  positionCount: 0,
  bodyTiers: new Map(),
  poiTiers: new Map(),
};

const STATION_CATEGORY = /station|outpost|port|habitat|city|settlement/i;

export function formatDistanceMeters(meters: number): string {
  if (!Number.isFinite(meters)) return '—';
  const abs = Math.abs(meters);
  if (abs >= 1e9) return `${(meters / 1e9).toFixed(2)} Gm`;
  if (abs >= 1e6) return `${(meters / 1e6).toFixed(2)} Mm`;
  if (abs >= 1e3) return `${(meters / 1e3).toFixed(1)} km`;
  return `${Math.round(meters)} m`;
}

export function formatCoordKm(meters: number): string {
  if (!Number.isFinite(meters)) return '0';
  return `${(meters / 1000).toFixed(0)} km`;
}

export function bodyTypeLabel(kind: string): string {
  if (kind === 'asteroidBelt') return 'Belt';
  if (kind === 'jumpPoint') return 'Jump point';
  return kind.charAt(0).toUpperCase() + kind.slice(1);
}

export function resolveSystemUrl(
  assetBaseUrl: string,
  systemId: string,
  catalogPath?: string,
): string {
  const base = assetBaseUrl.replace(/\/+$/, '');
  if (catalogPath && catalogPath.trim().length > 0) {
    const clean = catalogPath.trim();
    if (clean.startsWith('http://') || clean.startsWith('https://') || clean.startsWith('/')) {
      return clean;
    }
    return `${base}/${clean.replace(/^\/+/, '')}`;
  }
  return `${base}/universe/${systemId}.json`;
}

/** Hierarchy: star -> planets/stations -> moons -> POIs. Moons are bodies whose parent is not the star. */
export function buildStarmapTree(system: UniverseSystemData | null): StarmapTree {
  if (!system) return EMPTY_TREE;

  const star = system.star ?? null;
  const bodyById = new Map<string, CelestialBodyData>();
  if (star) bodyById.set(star.id, star);
  for (const b of system.bodies) bodyById.set(b.id, b);

  const bodyTiers = new Map<string, LabelTier>();
  const poiTiers = new Map<string, LabelTier>();
  if (star) bodyTiers.set(star.id, 'planet');

  const nodes = new Map<string, BodyNode>();
  const bodies: BodyNode[] = [];

  // Top-level bodies (anything not a moon) become BodyNodes in source order.
  for (const b of system.bodies) {
    const parentIsBody =
      Boolean(b.parentId) && b.parentId !== star?.id && bodyById.has(b.parentId!);
    if (parentIsBody) continue;
    const node: BodyNode = { body: b, moons: [], pois: [], poiCount: 0 };
    nodes.set(b.id, node);
    bodies.push(node);
    bodyTiers.set(b.id, b.kind === 'station' ? 'station' : b.kind === 'planet' ? 'planet' : 'other');
  }

  // Moons attach to their parent node.
  for (const b of system.bodies) {
    const parentIsBody =
      Boolean(b.parentId) && b.parentId !== star?.id && bodyById.has(b.parentId!);
    if (!parentIsBody) continue;
    const parentNode = nodes.get(b.parentId!);
    const moon: MoonNode = { body: b, pois: [] };
    bodyTiers.set(b.id, 'moon');
    if (parentNode) {
      parentNode.moons.push(moon);
    } else {
      // Parent is itself a moon (rare): surface it as a top-level entry.
      const node: BodyNode = { body: b, moons: [], pois: [], poiCount: 0 };
      nodes.set(b.id, node);
      bodies.push(node);
    }
  }

  // Attach POIs to bodies or moons; anything else is deep-space.
  const moonById = new Map<string, MoonNode>();
  for (const node of bodies) {
    for (const m of node.moons) moonById.set(m.body.id, m);
  }

  const orphanPois: PoiSummaryData[] = [];
  for (const poi of system.pois ?? []) {
    const tier: LabelTier = STATION_CATEGORY.test(poi.category) ? 'station' : 'other';
    poiTiers.set(poi.id, tier);
    const parentId = poi.parentBodyId ?? null;
    const moon = parentId ? moonById.get(parentId) : undefined;
    if (moon) {
      moon.pois.push(poi);
      continue;
    }
    const node = parentId ? nodes.get(parentId) : undefined;
    if (node) {
      node.pois.push(poi);
    } else {
      orphanPois.push(poi);
    }
  }

  for (const node of bodies) {
    node.poiCount = node.pois.length + node.moons.reduce((n, m) => n + m.pois.length, 0);
  }

  const positionCount = system.bodies.length + (star ? 1 : 0) + (system.pois?.length ?? 0);
  return { star, bodies, orphanPois, positionCount, bodyTiers, poiTiers };
}

/** Case-insensitive name match that keeps ancestors of any matching node. */
export function filterStarmapTree(tree: StarmapTree, query: string): StarmapTree {
  const q = query.trim().toLowerCase();
  if (!q) return tree;

  const hit = (name: string) => name.toLowerCase().includes(q);
  const bodies: BodyNode[] = [];
  let positionCount = 0;

  for (const node of tree.bodies) {
    const bodyHit = hit(node.body.name);
    const moons: MoonNode[] = [];
    for (const m of node.moons) {
      const moonHit = bodyHit || hit(m.body.name);
      const pois = m.pois.filter((p) => moonHit || hit(p.name));
      if (moonHit || pois.length > 0) {
        moons.push({ body: m.body, pois: moonHit ? m.pois : pois });
      }
    }
    const pois = node.pois.filter((p) => bodyHit || hit(p.name));
    if (bodyHit || pois.length > 0 || moons.length > 0) {
      const poiCount = pois.length + moons.reduce((n, m) => n + m.pois.length, 0);
      bodies.push({ body: node.body, moons, pois, poiCount });
      positionCount += 1 + moons.length + poiCount;
    }
  }

  const orphanPois = tree.orphanPois.filter((p) => hit(p.name));
  positionCount += orphanPois.length;
  const starHit = tree.star ? hit(tree.star.name) : false;
  if (starHit) positionCount += 1;

  return {
    star: starHit ? tree.star : null,
    bodies,
    orphanPois,
    positionCount,
    bodyTiers: tree.bodyTiers,
    poiTiers: tree.poiTiers,
  };
}

const TIER_RANK: Record<LabelTier, number> = {
  planet: 1,
  moon: 2,
  station: 3,
  other: 4,
};

/** Lower is more important. Selected labels always win; SOS pilots are promoted to the station tier. */
export function labelRank(
  label: ProjectedLabel,
  tree: { bodyTiers: Map<string, LabelTier>; poiTiers: Map<string, LabelTier> },
): number {
  if (label.selected) return 0;
  if (label.kind === 'belt') return TIER_RANK[label.moonRing ? 'moon' : 'other'];
  if (label.kind === 'pilot') return label.hasSos ? TIER_RANK.station : TIER_RANK.other;
  const tier =
    label.kind === 'body'
      ? tree.bodyTiers.get(label.id)
      : tree.poiTiers.get(label.id);
  return TIER_RANK[tier ?? 'other'];
}

export function labelTier(
  label: ProjectedLabel,
  tree: { bodyTiers: Map<string, LabelTier>; poiTiers: Map<string, LabelTier> },
): LabelTier {
  if (label.kind === 'pilot') return 'other';
  if (label.kind === 'belt') return label.moonRing ? 'moon' : 'other';
  return (label.kind === 'body' ? tree.bodyTiers.get(label.id) : tree.poiTiers.get(label.id)) ?? 'other';
}

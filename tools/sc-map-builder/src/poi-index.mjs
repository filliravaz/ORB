/**
 * The pack v2 POI fields and `index.json`, shared by the pack build and by `--upgrade`.
 */
import { classifyPoi, deriveFrameType, gateTargetSystem, POI_TYPES } from './poi-taxonomy.mjs';

/** What a v1 `category` says when the names do not. `poi` is left out: it says nothing. */
const TYPE_BY_CATEGORY = {
  landingZone: 'landingZone',
  station: 'station',
  outpost: 'outpost',
  commArray: 'commArray',
  jumpPoint: 'jumpGate',
  bunker: 'bunker',
};
const CATEGORY_NAV_ICON = { landingZone: 'LandingZone', station: 'Station' };

const isPosition = (p) => [p?.x, p?.y, p?.z].every(Number.isFinite);

/**
 * Fills in the v2 fields a system's POIs lack, in place. Fields already there are kept: the
 * universe compile sets them from richer data. v1 ids are made from record names, so they classify
 * just as well. `quantumTarget` is not filled in: a v1 pack does not hold it.
 */
export function addPoiFields(system, systemIds) {
  const bodies = new Map((system.bodies ?? []).map((body) => [body.id, body]));
  for (const poi of system.pois ?? []) {
    if (!poi.poiType) {
      const match = classifyPoi({
        recordName: poi.id,
        entityName: poi.referenceFrame,
        navIcon: CATEGORY_NAV_ICON[poi.category],
      });
      poi.poiType = match?.poiType ?? TYPE_BY_CATEGORY[poi.category] ?? 'other';
      if (match?.procedural) poi.confidence ??= 'procedural';
    }
    if (!poi.frameType && isPosition(poi.position)) {
      poi.frameType = deriveFrameType(poi.position, bodies.get(poi.parentBodyId));
    }
    if (poi.poiType === 'jumpGate' && !poi.gateTargetSystemId) {
      const target = gateTargetSystem({
        recordName: poi.id,
        displayName: poi.name,
        systemId: system.id,
        systemIds,
      });
      if (target) poi.gateTargetSystemId = target;
    }
  }
}

/** `PoiIndex`: every POI of every system, one array per column. */
export function buildPoiIndex(systems, gameVersion) {
  const pois = systems.flatMap((system) => system.pois ?? []);
  return {
    version: '2',
    ...(gameVersion ? { gameVersion } : {}),
    count: pois.length,
    id: pois.map((p) => p.id),
    name: pois.map((p) => p.name),
    systemId: pois.map((p) => p.systemId),
    parentBodyId: pois.map((p) => p.parentBodyId ?? null),
    poiType: pois.map((p) => p.poiType),
    frameType: pois.map((p) => p.frameType),
    quantumTarget: pois.map((p) => (p.quantumTarget ? 1 : 0)),
  };
}

/** What a pack's universe holds: types, POIs nobody could classify, missing data, 3D models. */
export function poiCoverage(systems) {
  const pois = systems.flatMap((system) => system.pois ?? []);
  const has3d = (poi) => Boolean(poi.manifestPath);
  const byType = {};
  for (const type of POI_TYPES) {
    const ofType = pois.filter((p) => p.poiType === type);
    if (ofType.length > 0) byType[type] = { total: ofType.length, with3d: ofType.filter(has3d).length };
  }
  return {
    totalPois: pois.length,
    bySystem: Object.fromEntries(systems.map((s) => [s.id, (s.pois ?? []).length])),
    byType,
    unclassified: pois.filter((p) => p.poiType === 'other').map((p) => p.id),
    missingCoordinates: pois.filter((p) => !isPosition(p.position)).map((p) => p.id),
    without3d: pois.filter((p) => !has3d(p)).length,
  };
}

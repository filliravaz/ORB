/**
 * POI classifier: names in, canonical type out. Pure, no I/O.
 *
 * The game has no "type of place" field, but its designers name records and containers
 * consistently, so an ordered table of name patterns does the job. The first matching rule wins:
 * specific patterns go first. A new kind of place needs one new line in RULES.
 *
 * Keep POI_TYPES in sync with `web/src/types/assets.ts`.
 */

export const POI_TYPES = [
  'landingZone',
  'station',
  'restStop',
  'jumpGate',
  'lagrangePoint',
  'transitPoint',
  'commArray',
  'orbitalMarker',
  'asteroidBase',
  'asteroidCluster',
  'outpost',
  'settlement',
  'camp',
  'facility',
  'onyxFacility',
  'bunker',
  'cave',
  'derelict',
  'wreck',
  'salvageYard',
  'resourceZone',
  'raceTrack',
  'eventSite',
  'other',
];

export const POI_FRAME_TYPES = ['orbital', 'surface', 'interior'];

/** Highest altitude, as a fraction of the body radius, still on the ground. Same value as the web. */
const MAX_SURFACE_ALTITUDE = 0.06;

/**
 * [pattern, type, label, procedural?]. Patterns run on names in lower case with every run of other
 * characters turned into `_`, so `Stanton1_L4`, its slug `stanton1-l4` and an XML entity name all
 * look alike. The label names places that have no name of their own; `procedural` marks spots the
 * game only fills when a mission or event spawns there.
 */
const RULES = [
  // Navigation
  [/^(ooc_)?jumppoint_/, 'jumpGate', 'Jump point'],
  [/commarray|_comm\d+$/, 'commArray', 'Comm array'],
  [/^(ooc_)?[a-z]+\d+_l[1-5]$/, 'lagrangePoint', 'Lagrange point'],
  [/transitpoint/, 'transitPoint', 'Transit point'],
  [/^rr_|^rs_ext_/, 'restStop', 'Rest stop'],
  [/segment_levski$/, 'landingZone', 'Levski'],

  // Races and events, before the clusters and labs that host them
  [/^race_|^racing_|rctrk_|scramblerace/, 'raceTrack', 'Race course'],
  [/iasi_?platform/, 'eventSite', 'Event platform'],
  [/vanduulinc/, 'eventSite', 'Vanduul incursion', true],
  [/valakkarevent|stmgn_vlk_spwn/, 'eventSite', 'Valakkar arena', true],

  // Asteroids and deep space
  [/securitypostkareah|covalexshippinghub|thecollectorasteroid|ab_collector_/, 'station', 'Station'],
  [/rockcracker_sandbox|nyx_social|segment_social/, 'station', 'Station'],
  [/ab_mine_|_miningbase_|asteroidcluster_\d+bases?_|asteroidclusterbase_|ab_pyro_final_set/, 'asteroidBase', 'Asteroid base'],
  [/keeger_segment_(outlaw|rckcrk)/, 'asteroidBase', 'Asteroid base'],
  [/segment_mission_|asteroidarena_/, 'asteroidCluster', 'Asteroid cluster', true],
  [/^asteroidcluster_/, 'asteroidCluster', 'Asteroid cluster'],
  [/qvextractionstation|tsg_gascloud/, 'facility', 'Gas extraction station'],
  [/glaciemring_segment_wtn/, 'facility', 'Logistics station'],

  // Generated planet locations: location_<set>_<kind>_<size>_<number>
  [/^location_\w+?_campsite_/, 'camp', 'Campsite'],
  [/^location_\w+?_cave_/, 'cave', 'Cave'],
  [/^location_\w+?_meteorite_/, 'resourceZone', 'Meteorite site'],
  [/^location_\w+?_habitation_/, 'settlement', 'Settlement'],
  [/^location_\w+?_(science|extraction|logistics|construction)_/, 'facility', 'Facility'],
  [/^location_\w+?_(agriculture|moisture|surveyance|communications|securitypost|compound|outlaw_supplycache)_/, 'outpost', 'Outpost'],

  // Wilds
  [/(rock|sand|acidic)\d+_(unoc|occu)_|_orbtl_\d+_vlk_spa?wn_/, 'cave', 'Cave'],
  [/shipgraveyard/, 'wreck', 'Ship graveyard'],
  [/^sd_[a-z]+_|_sfce_|_scfe_|_hjck_|_crash_|^drlct_cutlass_/, 'wreck', 'Wreck'],
  [/junksite|_col_[a-z]+_scrp_/, 'salvageYard', 'Salvage yard'],
  [/fob_aba?nd/, 'camp', 'Abandoned FOB'],
  [/drlct_stl?mnt_/, 'derelict', 'Derelict settlement'],
  [/drlct_otpst|outpost_drlct|abandonedoutpost|^abandoned_/, 'derelict', 'Derelict outpost'],
  // Unnamed location entities: the ones without a better match all hold derelict ruins.
  [/^rastar_?location(entity)?_\d+$/, 'derelict', 'Ruins'],

  // Facilities
  [/asd_delve_facility|asd_facility/, 'onyxFacility', 'Onyx facility'],
  [/ugf_|hdrso|hdsf|security_?(post|center)|_bnkr_|_hideout_/, 'bunker', 'Bunker'],
  [/distributioncentre|^s\d[a-f]?_dc_/, 'facility', 'Distribution centre'],
  [/asd_(df|rf|monorail)_|stmgn_/, 'facility', 'Research facility'],
  [/druglab|^jumptown_/, 'facility', 'Drug lab'],
  [/outpost_(paf|olp)_|orbtl_\d+_saf_/, 'facility', 'Orbital laser platform'],
  [/prisonmine/, 'facility', 'Prison'],
  [/^sr_layout_/, 'facility', 'Surface relay'],
  [/^mng_twr_/, 'facility', 'Mining tower'],
  [/terraformer/, 'facility', 'Terraformer'],

  // Settlements and outposts
  [/_col_[a-z]+_hmstd_|orison_cluster_hotel|^area\d+$/, 'settlement', 'Settlement'],
  [/em_?shelter/, 'outpost', 'Emergency shelter'],
  [/_col_(xs|s|m)_|_xs_depot_/, 'outpost', 'Outpost'],
  [/shubin|hurdyn|arccorp|rayari|t(erra)?_?mills|indy_?(mine|farm)|stash_/, 'outpost', 'Outpost'],
];

/** The game's own icon settles what the names leave open. */
const TYPE_BY_NAV_ICON = { landingzone: 'landingZone', station: 'station' };

const SHIP_RE = /caterpillar|cutlass|starfarer|constellation|freelancer|javelin|600i/;

const normalizeName = (name) => String(name ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');

/**
 * @param {{ recordName?: string, entityName?: string, navIcon?: string }} poi
 * @returns {{ poiType: string, label: string, procedural: boolean } | null} null when no rule
 *   matches: the caller decides what to do and must report it, so gaps stay visible.
 */
export function classifyPoi({ recordName, entityName, navIcon }) {
  const names = [recordName, entityName].map(normalizeName).filter(Boolean);
  // Test containers left in the game data are not places.
  if (names.some((n) => /_test(_|$)/.test(n))) return null;
  const iconType = TYPE_BY_NAV_ICON[String(navIcon ?? '').toLowerCase()];
  if (iconType === 'landingZone') return { poiType: iconType, label: 'Landing zone', procedural: false };

  for (const [pattern, poiType, label, procedural = false] of RULES) {
    const name = names.find((n) => pattern.test(n));
    if (!name) continue;
    const ship = poiType === 'wreck' && name.match(SHIP_RE)?.[0];
    return {
      poiType,
      label: ship ? `${ship[0].toUpperCase()}${ship.slice(1)} wreck` : label,
      procedural,
    };
  }
  return iconType ? { poiType: iconType, label: 'Station', procedural: false } : null;
}

/** Judged by height, not by type: asteroid bases orbit moons, some "outposts" float in space. */
export function deriveFrameType(position, body) {
  if (!body || (body.kind !== 'planet' && body.kind !== 'moon') || !(body.radiusMeters > 0)) return 'orbital';
  const distance = Math.hypot(
    position.x - body.position.x,
    position.y - body.position.y,
    position.z - body.position.z,
  );
  return distance <= body.radiusMeters * (1 + MAX_SURFACE_ALTITUDE) ? 'surface' : 'orbital';
}

/**
 * System on the other side of a jump point, or undefined. The record (`JumpPoint_A_B`) and the name
 * shown in game must agree, because some records are reused for another gate, and the target must be
 * a system of the pack.
 */
export function gateTargetSystem({ recordName, displayName, systemId, systemIds }) {
  const pair = normalizeName(recordName).match(/^jumppoint_([a-z]+)_([a-z]+)$/);
  if (!pair || pair[1] !== systemId || !systemIds.includes(pair[2])) return undefined;
  return normalizeName(displayName).split('_').includes(pair[2]) ? pair[2] : undefined;
}

const V1_CATEGORY_BY_TYPE = {
  landingZone: 'landingZone',
  station: 'station',
  restStop: 'station',
  jumpGate: 'jumpPoint',
  commArray: 'commArray',
  bunker: 'bunker',
  outpost: 'outpost',
  settlement: 'outpost',
  facility: 'outpost',
  onyxFacility: 'outpost',
};

/** Coarse v1 `category`, which the web still uses for placement. The game's icon comes first, as in v1. */
export function v1Category(poiType, navIcon) {
  if (poiType === 'jumpGate') return 'jumpPoint';
  const icon = String(navIcon ?? '').toLowerCase();
  if (icon === 'outpost') return 'outpost';
  if (icon === 'station') return 'station';
  if (icon === 'default' && poiType !== 'commArray') return 'poi';
  return V1_CATEGORY_BY_TYPE[poiType] ?? 'poi';
}

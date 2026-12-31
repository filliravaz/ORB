import {
  DATALINK_EXPIRE_AFTER_MS,
  DATALINK_OFFLINE_AFTER_MS,
  DATALINK_OFFLINE_GRACE_MS,
  type PilotState,
} from '../../store/fleetStore.ts';
import type { AlertDto, FeedProfileDto, ShipHealthDto } from '../../types/telemetry';

export {
  DATALINK_EXPIRE_AFTER_MS,
  DATALINK_OFFLINE_AFTER_MS,
  DATALINK_OFFLINE_GRACE_MS,
};

export type PilotDatalinkState = 'online' | 'offline' | 'expired';

export type TelemetryFeed = 'Position' | 'Status';

/** True when the server profile tells the client not to send this feed. */
export function isFeedOff(
  profile: FeedProfileDto | null | undefined,
  feed: TelemetryFeed,
): boolean {
  if (!profile) return false;
  const hz = feed === 'Position' ? profile.positionHz : profile.statusHz;
  return hz <= 0 || profile.disabledCategories.includes(feed);
}

/** A switched-off balance arrives as 0. */
export function isUecOff(
  profile: FeedProfileDto | null | undefined,
  balance: number | null | undefined,
): boolean {
  return !balance && Boolean(profile?.disabledFields.includes('uec'));
}

/** What is wrong with a connected pilot's feeds, e.g. "Position stopped"; null when both arrive. */
export function getFeedNotice(
  pilot: Pick<PilotState, 'lastPositionAtMs' | 'lastStatusAtMs' | 'profile'>,
  nowMs: number,
): string | null {
  const notices: string[] = [];
  for (const feed of ['Position', 'Status'] as const) {
    const lastAtMs =
      feed === 'Position' ? pilot.lastPositionAtMs : pilot.lastStatusAtMs;
    // Data that still arrives wins over the profile: the pilot may not have accepted it yet.
    if (lastAtMs !== null && nowMs - lastAtMs <= DATALINK_OFFLINE_AFTER_MS) continue;
    if (isFeedOff(pilot.profile, feed)) notices.push(`${feed} switched off`);
    else if (lastAtMs !== null) notices.push(`${feed} stopped`);
  }
  return notices.length > 0 ? notices.join(' · ') : null;
}

export function getPilotDatalinkState(
  pilot: Pick<PilotState, 'lastTelemetryAtMs' | 'disconnectedAtMs'> &
    Partial<Pick<PilotState, 'profile'>>,
  nowMs: number,
): PilotDatalinkState {
  // Told to send nothing: silence is expected, and the server still reports a disconnect.
  if (
    pilot.disconnectedAtMs == null &&
    isFeedOff(pilot.profile, 'Position') &&
    isFeedOff(pilot.profile, 'Status')
  ) {
    return 'online';
  }
  const ageMs = nowMs - pilot.lastTelemetryAtMs;
  if (ageMs > DATALINK_EXPIRE_AFTER_MS) return 'expired';
  if (pilot.disconnectedAtMs != null) {
    return nowMs - pilot.disconnectedAtMs > DATALINK_OFFLINE_GRACE_MS
      ? 'expired'
      : 'offline';
  }
  if (ageMs > DATALINK_OFFLINE_AFTER_MS) return 'offline';
  return 'online';
}

export function isSosAlert(alert: AlertDto): boolean {
  const kind = (alert.kind ?? '').toLowerCase();
  return (
    kind.includes('sos') ||
    // The desktop client's panic key sends "Help".
    kind.includes('help') ||
    kind.includes('med') ||
    kind.includes('distress') ||
    kind.includes('down') ||
    kind.includes('mayday') ||
    kind.includes('emergency')
  );
}

export function getActiveSosCallsigns(alerts: AlertDto[]): Set<string> {
  const senders = new Set<string>();
  for (const alert of alerts) {
    if (isSosAlert(alert) && alert.sender) {
      senders.add(alert.sender.trim().toLowerCase());
    }
  }
  return senders;
}

export function clampPercent(value: number | undefined | null): number {
  if (typeof value !== 'number' || Number.isNaN(value)) return 0;
  return Math.max(0, Math.min(100, value));
}

export interface ShieldFace {
  key: 'ALL' | 'FORE' | 'AFT' | 'PORT' | 'STBD' | 'TOP' | 'BOT';
  pct: number;
}

/**
 * The shield faces this ship really has. The game sends 1 (bubble), 2 (front/back) or 4 values,
 * and none for a ship without shields.
 */
export function getShieldFaces(
  ship: Pick<ShipHealthDto, 'shieldLevel' | 'shieldFaces'> | null | undefined,
): ShieldFace[] {
  const faces = ship?.shieldFaces ?? [];
  if (faces.length === 0) {
    const level = clampPercent(ship?.shieldLevel);
    return level > 0 ? [{ key: 'ALL', pct: level }] : [];
  }
  if (faces.length === 1) return [{ key: 'ALL', pct: clampPercent(faces[0]) }];
  const keys = ['FORE', 'AFT', 'PORT', 'STBD', 'TOP', 'BOT'] as const;
  return faces
    .slice(0, keys.length)
    .map((pct, i) => ({ key: keys[i], pct: clampPercent(pct) }));
}

/** Overall shield level, or null for a ship without shields. */
export function getShieldLevel(
  ship: Pick<ShipHealthDto, 'shieldLevel' | 'shieldFaces'> | null | undefined,
): number | null {
  return ship && getShieldFaces(ship).length > 0
    ? clampPercent(ship.shieldLevel)
    : null;
}

/** "g_force" -> "G force" */
export function formatExtraLabel(key: string): string {
  const words = key.replace(/_/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function isCriticalPilot(pilot: PilotState): boolean {
  const actorHp = pilot.status?.actorHealth?.health;
  const hull = pilot.status?.shipHealth?.hull;
  const ann = pilot.status?.annunciators;
  if (typeof actorHp === 'number' && actorHp <= 35) return true;
  // A pilot who left a wreck is not in danger because of the wreck.
  if (typeof hull === 'number' && hull <= 35 && !isPilotOnFoot(pilot)) return true;
  if (ann?.missileIncoming || ann?.hit?.toLowerCase().includes('major')) {
    return true;
  }
  return false;
}

export function isPilotOnFoot(pilot: Pick<PilotState, 'status'>): boolean {
  const st = pilot.status;
  const ship = st?.shipHealth ?? null;
  const loco = (st?.locomotion ?? '').toLowerCase();
  return (
    (!st?.shipName && !ship) ||
    loco.includes('foot') ||
    loco.includes('eva') ||
    loco.includes('prone') ||
    loco.includes('crouch')
  );
}

export interface VehicleInstanceInfo {
  displayName: string;
  instanceId: string | null;
}

/**
 * Extracts the trailing numeric entity ID from Star Citizen internal ship names
 * (e.g. "RSI_CONSTELLATION_TAURUS_273463" -> displayName: "RSI Constellation Taurus", instanceId: "273463").
 */
export function parseVehicleInstance(shipName: string | undefined | null): VehicleInstanceInfo {
  const raw = (shipName ?? '').trim();
  if (!raw) return { displayName: '', instanceId: null };

  const match = raw.match(/^(.*?)_(\d{4,})$/);
  if (!match) {
    return { displayName: raw, instanceId: null };
  }

  const base = match[1].replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
  return {
    displayName: base || raw,
    instanceId: match[2],
  };
}

export type LimbSeverity = 'none' | 'minor' | 'moderate' | 'severe';

export function classifyLimbSeverity(raw: string | undefined | null): LimbSeverity {
  if (!raw) return 'none';
  const v = raw.toLowerCase();
  if (v.includes('tier1') || v.includes('tier_1') || v.includes('severe')) {
    return 'severe';
  }
  if (v.includes('tier2') || v.includes('tier_2') || v.includes('moderate')) {
    return 'moderate';
  }
  if (v.includes('tier3') || v.includes('tier_3') || v.includes('minor')) {
    return 'minor';
  }
  return 'none';
}

export function limbBadgeStyle(severity: LimbSeverity): string {
  switch (severity) {
    case 'severe':
      return 'bg-red-500/20 text-red-200 border-red-500/50';
    case 'moderate':
      return 'bg-amber-500/20 text-amber-200 border-amber-500/45';
    case 'minor':
      return 'bg-yellow-500/15 text-yellow-200 border-yellow-500/40';
    default:
      return 'bg-[#0e1015] text-[#64748b] border-white/[0.06]';
  }
}

export function isAnnunciatorActive(level: string | undefined | null): 'none' | 'minor' | 'major' {
  if (!level) return 'none';
  const v = level.toLowerCase();
  if (v.includes('major')) return 'major';
  if (v.includes('minor')) return 'minor';
  return 'none';
}

export function formatSpeed(speed: number | undefined | null): string {
  if (typeof speed !== 'number' || Number.isNaN(speed)) return '—';
  return `${Math.round(speed)} m/s`;
}

export function formatAltitude(alt: number | undefined | null): string {
  if (typeof alt !== 'number' || Number.isNaN(alt)) return '—';
  if (Math.abs(alt) >= 1000) {
    return `${(alt / 1000).toFixed(1)} km`;
  }
  return `${Math.round(alt)} m`;
}

export function formatRelativeTime(tsMs: number): string {
  if (!tsMs) return '—';
  const diffSec = Math.max(0, Math.floor((Date.now() - tsMs) / 1000));
  if (diffSec < 5) return 'just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  return new Date(tsMs).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function normalizeHeading(deg: number | undefined | null): number | null {
  if (typeof deg !== 'number' || Number.isNaN(deg)) return null;
  return ((deg % 360) + 360) % 360;
}

const CARDINALS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;

export function formatHeading(deg: number | undefined | null): string {
  const norm = normalizeHeading(deg);
  if (norm === null) return '—';
  const idx = Math.round(norm / 45) % 8;
  return `${Math.round(norm).toString().padStart(3, '0')}° ${CARDINALS[idx]}`;
}

export function shieldFaceStroke(pct: number): string {
  if (pct <= 0) return '#475569';
  if (pct <= 25) return '#ef4444';
  if (pct <= 55) return '#f59e0b';
  return '#38bdf8';
}

export function integrityColor(pct: number, nominalHex = '#10b981'): string {
  if (pct <= 25) return '#ef4444';
  if (pct <= 55) return '#f59e0b';
  return nominalHex;
}

export function integrityBarClass(pct: number, nominalClass = 'bg-emerald-400'): string {
  if (pct <= 25) return 'bg-red-500';
  if (pct <= 55) return 'bg-amber-400';
  return nominalClass;
}

export function limbSvgStyle(severity: LimbSeverity): {
  fill: string;
  stroke: string;
  label: string;
  textClass: string;
} {
  switch (severity) {
    case 'severe':
      return {
        fill: 'rgba(239, 68, 68, 0.45)',
        stroke: '#f87171',
        label: 'T1',
        textClass: 'text-red-300',
      };
    case 'moderate':
      return {
        fill: 'rgba(245, 158, 11, 0.42)',
        stroke: '#fbbf24',
        label: 'T2',
        textClass: 'text-amber-300',
      };
    case 'minor':
      return {
        fill: 'rgba(234, 179, 8, 0.35)',
        stroke: '#facc15',
        label: 'T3',
        textClass: 'text-yellow-200',
      };
    default:
      return {
        fill: 'rgba(16, 185, 129, 0.16)',
        stroke: 'rgba(52, 211, 153, 0.6)',
        label: 'OK',
        textClass: 'text-emerald-300/80',
      };
  }
}

export function ammoLevelMeta(raw: string | undefined | null): {
  pct: number;
  label: string;
  textClass: string;
  barClass: string;
} {
  const v = (raw || '').trim().toLowerCase();
  if (!v || v === 'unspecified' || v === 'unknown') {
    return { pct: 0, label: '—', textClass: 'text-slate-400', barClass: 'bg-slate-700' };
  }
  if (v.includes('empty') || v.includes('none') || v === '0') {
    return { pct: 0, label: raw || 'EMPTY', textClass: 'text-red-300', barClass: 'bg-red-500' };
  }
  if (v.includes('bingo')) {
    return { pct: 12, label: raw || 'BINGO', textClass: 'text-red-300', barClass: 'bg-red-500' };
  }
  if (v.includes('low')) {
    return { pct: 30, label: raw || 'LOW', textClass: 'text-amber-300', barClass: 'bg-amber-400' };
  }
  if (v.includes('medium') || v.includes('med') || v.includes('half')) {
    return { pct: 55, label: raw || 'MED', textClass: 'text-sky-300', barClass: 'bg-sky-400' };
  }
  if (v.includes('high')) {
    return { pct: 80, label: raw || 'HIGH', textClass: 'text-emerald-300', barClass: 'bg-emerald-400' };
  }
  if (v.includes('full')) {
    return { pct: 100, label: raw || 'FULL', textClass: 'text-emerald-300', barClass: 'bg-emerald-400' };
  }
  const numeric = Number.parseFloat(v.replace('%', ''));
  if (!Number.isNaN(numeric)) {
    const pct = clampPercent(numeric);
    return {
      pct,
      label: `${Math.round(pct)}%`,
      textClass: pct <= 25 ? 'text-red-300' : pct <= 55 ? 'text-amber-300' : 'text-emerald-300',
      barClass: pct <= 25 ? 'bg-red-500' : pct <= 55 ? 'bg-amber-400' : 'bg-emerald-400',
    };
  }
  return { pct: 50, label: raw || '—', textClass: 'text-slate-300', barClass: 'bg-sky-400' };
}

export function pilotHasThreat(pilot: PilotState): boolean {
  const ann = pilot.status?.annunciators;
  if (!ann) return false;
  return Boolean(
    ann.missileIncoming ||
      ann.missileLock ||
      ann.radarLock ||
      isAnnunciatorActive(ann.hit) !== 'none' ||
      isAnnunciatorActive(ann.prox) !== 'none',
  );
}

export function pilotHasInjury(pilot: PilotState): boolean {
  const actor = pilot.status?.actorHealth;
  if (!actor) return false;
  const limbs = [
    actor.head,
    actor.torso,
    actor.leftArm,
    actor.rightArm,
    actor.leftLeg,
    actor.rightLeg,
  ];
  return limbs.some((l) => classifyLimbSeverity(l) !== 'none');
}

export function pilotSeverityScore(pilot: PilotState): number {
  let score = 0;
  const ann = pilot.status?.annunciators;
  if (ann?.missileIncoming) score += 1000;
  if (ann?.missileLock) score += 500;
  if (isAnnunciatorActive(ann?.hit) === 'major') score += 350;
  if (ann?.radarLock) score += 200;

  const hull = pilot.status?.shipHealth?.hull;
  if (typeof hull === 'number') score += Math.max(0, 100 - clampPercent(hull)) * 2;

  const hp = pilot.status?.actorHealth?.health;
  if (typeof hp === 'number') score += Math.max(0, 100 - clampPercent(hp)) * 2;

  if (pilotHasInjury(pilot)) score += 100;
  score += (pilot.status?.crimeStat ?? 0) * 25;
  return score;
}

export interface FleetSummaryMetrics {
  total: number;
  landed: number;
  inflight: number;
  crimestat: number;
  critical: number;
  threats: number;
  qtSpooled: number;
  avgActorHp: number | null;
}

function average(values: number[]): number | null {
  if (values.length === 0) return null;
  const sum = values.reduce((acc, v) => acc + v, 0);
  return sum / values.length;
}

export function computeFleetSummary(pilots: PilotState[]): FleetSummaryMetrics {
  const actorHps: number[] = [];

  let landed = 0;
  let inflight = 0;
  let crimestat = 0;
  let critical = 0;
  let threats = 0;
  let qtSpooled = 0;

  for (const p of pilots) {
    if (p.position?.isLanded === true) landed += 1;
    else if (p.position?.isLanded === false) inflight += 1;

    if ((p.status?.crimeStat ?? 0) > 0) crimestat += 1;
    if (isCriticalPilot(p)) critical += 1;
    if (pilotHasThreat(p)) threats += 1;
    if (p.status?.qdrvSpooled) qtSpooled += 1;

    const hp = p.status?.actorHealth?.health;
    if (typeof hp === 'number') actorHps.push(clampPercent(hp));
  }

  return {
    total: pilots.length,
    landed,
    inflight,
    crimestat,
    critical,
    threats,
    qtSpooled,
    avgActorHp: average(actorHps),
  };
}

export interface AutoTelemetryAlert {
  id: string;
  pilotId: string;
  callsign: string;
  severity: 'critical' | 'warn';
  label: string;
  detail: string;
}

/**
 * Derives live, automatic UI alerts directly from telemetry state.
 * Distinct from manual FleetComms messages: these appear/clear automatically
 * as pilot vitals, vehicle health, or annunciators cross critical thresholds.
 */
export function deriveCriticalAlerts(pilots: PilotState[]): AutoTelemetryAlert[] {
  const alerts: AutoTelemetryAlert[] = [];

  for (const p of pilots) {
    const st = p.status;
    const onFoot = isPilotOnFoot(p);
    const ann = st?.annunciators;
    const ship = st?.shipHealth;
    const actor = st?.actorHealth;
    const fuel = st?.fuel;

    if (!onFoot && ann?.missileIncoming) {
      alerts.push({
        id: `${p.pilotId}:misl-inc`,
        pilotId: p.pilotId,
        callsign: p.callsign,
        severity: 'critical',
        label: 'Missile incoming',
        detail: st?.location || p.position?.referenceFrame || st?.shipName || 'In flight',
      });
    } else if (!onFoot && ann?.missileLock) {
      alerts.push({
        id: `${p.pilotId}:misl-lock`,
        pilotId: p.pilotId,
        callsign: p.callsign,
        severity: 'critical',
        label: 'Missile lock',
        detail: st?.location || p.position?.referenceFrame || st?.shipName || 'In flight',
      });
    }

    if (!onFoot && typeof ship?.hull === 'number' && clampPercent(ship.hull) <= 35) {
      alerts.push({
        id: `${p.pilotId}:hull`,
        pilotId: p.pilotId,
        callsign: p.callsign,
        severity: 'critical',
        label: `Hull critical (${Math.round(clampPercent(ship.hull))}%)`,
        detail: st?.shipName ? parseVehicleInstance(st.shipName).displayName : 'Vehicle',
      });
    }

    if (actor && typeof actor.health === 'number' && clampPercent(actor.health) <= 35) {
      alerts.push({
        id: `${p.pilotId}:hp`,
        pilotId: p.pilotId,
        callsign: p.callsign,
        severity: 'critical',
        label: `HP critical (${Math.round(clampPercent(actor.health))}%)`,
        detail: onFoot ? 'On foot / EVA' : st?.shipName ? parseVehicleInstance(st.shipName).displayName : 'Pilot',
      });
    }

    if (actor) {
      const limbs = [
        { name: 'Head', val: actor.head },
        { name: 'Torso', val: actor.torso },
        { name: 'L-Arm', val: actor.leftArm },
        { name: 'R-Arm', val: actor.rightArm },
        { name: 'L-Leg', val: actor.leftLeg },
        { name: 'R-Leg', val: actor.rightLeg },
      ];
      const severe = limbs.filter((l) => classifyLimbSeverity(l.val) === 'severe');
      if (severe.length > 0) {
        alerts.push({
          id: `${p.pilotId}:t1`,
          pilotId: p.pilotId,
          callsign: p.callsign,
          severity: 'critical',
          label: `Severe injury (T1)`,
          detail: severe.map((s) => s.name).join(', '),
        });
      }

      if (typeof actor.oxygen === 'number' && clampPercent(actor.oxygen) <= 50) {
        alerts.push({
          id: `${p.pilotId}:o2`,
          pilotId: p.pilotId,
          callsign: p.callsign,
          severity: 'warn',
          label: `Low O2 (${Math.round(clampPercent(actor.oxygen))}%)`,
          detail: st?.location || (onFoot ? 'On foot / EVA' : 'Cockpit'),
        });
      }
    }

    if (!onFoot && p.position?.isLanded === false && fuel) {
      if (typeof fuel.hydrogen === 'number' && clampPercent(fuel.hydrogen) <= 15) {
        alerts.push({
          id: `${p.pilotId}:h2`,
          pilotId: p.pilotId,
          callsign: p.callsign,
          severity: 'warn',
          label: `Low H2 (${Math.round(clampPercent(fuel.hydrogen))}%)`,
          detail: st?.location || p.position?.referenceFrame || 'In flight',
        });
      }
      if (typeof fuel.quantum === 'number' && clampPercent(fuel.quantum) <= 15) {
        alerts.push({
          id: `${p.pilotId}:qt`,
          pilotId: p.pilotId,
          callsign: p.callsign,
          severity: 'warn',
          label: `Low QT (${Math.round(clampPercent(fuel.quantum))}%)`,
          detail: st?.location || p.position?.referenceFrame || 'In flight',
        });
      }
    }
  }

  return alerts.sort((a, b) => {
    if (a.severity !== b.severity) return a.severity === 'critical' ? -1 : 1;
    return a.callsign.localeCompare(b.callsign);
  });
}

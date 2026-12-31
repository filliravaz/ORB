import { memo } from 'react';
import {
  AlertTriangle,
  EyeOff,
  Footprints,
  MapPin,
  Navigation,
  ShieldAlert,
  WifiOff,
  Zap,
} from 'lucide-react';
import { getPilotShard, useFleetStore, type PilotState } from '../../store/fleetStore';
import { formatShardTooltip, getShardColor } from '../../store/shardColors';
import {
  clampPercent,
  classifyLimbSeverity,
  formatAltitude,
  formatRelativeTime,
  formatSpeed,
  integrityBarClass,
  isAnnunciatorActive,
  isCriticalPilot,
  getShieldLevel,
  isPilotOnFoot,
  limbBadgeStyle,
  parseVehicleInstance,
} from './telemetryHelpers';
import { MiniBodyIcon, MiniShieldIcon } from './TelemetryVisuals';

interface PilotCardProps {
  pilot: PilotState;
  selected: boolean;
  onSelect: () => void;
  /** Additional seated crew/gunners sharing the same vehicle instance ID. */
  crew?: PilotState[];
  selectedPilotId?: string | null;
  onSelectPilot?: (pilotId: string) => void;
  /** Admin-only action in live mode to exclude this pilot from the operation. */
  onExcludePilot?: (pilotId: string) => void;
  /** True when the pilot is disconnected or has not sent telemetry for >30s (shown at bottom for 1m). */
  datalinkOffline?: boolean;
  feedNotice?: string | null;
}

function getInjuredLimbsList(pilot: PilotState) {
  const actor = pilot.status?.actorHealth;
  if (!actor) return [];
  const limbs = [
    { label: 'HD', full: 'HEAD', val: actor.head },
    { label: 'TR', full: 'TORSO', val: actor.torso },
    { label: 'LA', full: 'L-ARM', val: actor.leftArm },
    { label: 'RA', full: 'R-ARM', val: actor.rightArm },
    { label: 'LL', full: 'L-LEG', val: actor.leftLeg },
    { label: 'RL', full: 'R-LEG', val: actor.rightLeg },
  ];
  return limbs
    .map((l) => ({ ...l, sev: classifyLimbSeverity(l.val) }))
    .filter((l) => l.sev !== 'none');
}

function MicroBar({
  label,
  value,
  barClass,
}: {
  label: string;
  value: number | undefined | null;
  barClass: string;
}) {
  const hasVal = typeof value === 'number';
  const pct = clampPercent(value);
  return (
    <div className="flex items-center gap-1.5 text-[10px] mono-telemetry min-w-0">
      <span className="text-[#64748b] shrink-0 w-4">{label}</span>
      <div className="flex-1 h-1.5 rounded-full bg-[#0e1015] overflow-hidden border border-white/[0.05]">
        <div
          className={`h-full transition-[width] duration-300 ${barClass}`}
          style={{ width: `${hasVal ? pct : 0}%` }}
        />
      </div>
      <span className="text-[#e2e8f0] w-6 text-right shrink-0">
        {hasVal ? `${Math.round(pct)}` : '—'}
      </span>
    </div>
  );
}

/**
 * Unified compact card for both spacecraft/vehicle pilots and on-foot/EVA operators.
 * Keeps identical grid rhythm & density while adapting fields strictly to real SC SDK data:
 *  - Vehicles: shield quadrant icon, HL/SH/HP/H2/QT, speed/heading/alt, VehicleAnnunciator.
 *  - On-Foot / EVA: body silhouette icon, HP/O2, ActorVitals/ActorEnvironment context, injuries (no RWR/speed noise).
 */
export const PilotCard = memo(function PilotCard({
  pilot,
  selected,
  onSelect,
  crew,
  selectedPilotId,
  onSelectPilot,
  onExcludePilot,
  datalinkOffline = false,
  feedNotice = null,
}: PilotCardProps) {
  const pos = pilot.position;
  const st = pilot.status;
  const actor = st?.actorHealth ?? null;
  const ship = st?.shipHealth ?? null;
  const fuel = st?.fuel ?? null;
  const ann = st?.annunciators ?? null;
  const extra = st?.extra ?? null;
  const assignedRole = useFleetStore(
    (s) => s.squadRoles[pilot.callsign.trim().toLowerCase()] ?? '',
  );
  const shard = useFleetStore((s) => getPilotShard(pilot.pilotId, s.shards));
  const shardColor = shard ? getShardColor(shard.colorIndex) : null;

  const onFoot = isPilotOnFoot(pilot);
  const loco = (st?.locomotion ?? '').toLowerCase();
  const isEva = loco.includes('eva');
  const hasParkedShip = onFoot && Boolean(st?.shipName);

  const crimeStat = st?.crimeStat ?? 0;
  const hasCrimestat = crimeStat > 0;
  const isCritical = isCriticalPilot(pilot);
  const injuredLimbs = getInjuredLimbsList(pilot);
  const o2Pct = actor ? clampPercent(actor.oxygen) : null;
  const isLowO2 = onFoot && o2Pct !== null && o2Pct <= 50;

  // Vehicle annunciators ONLY apply when in a vehicle (VehicleState.annunciators)
  const hitState = onFoot ? 'none' : isAnnunciatorActive(ann?.hit);
  const proxState = onFoot ? 'none' : isAnnunciatorActive(ann?.prox);

  const warningBadges: { label: string; severity: 'major' | 'minor' }[] = [];
  if (!onFoot) {
    if (ann?.missileIncoming) {
      warningBadges.push({ label: 'MISSILE INC', severity: 'major' });
    }
    if (ann?.missileLock) {
      warningBadges.push({ label: 'MSL LOCK', severity: 'major' });
    }
    if (ann?.radarLock) {
      warningBadges.push({ label: 'RADAR', severity: 'minor' });
    }
    if (hitState !== 'none') {
      warningBadges.push({
        label: 'HIT',
        severity: hitState === 'major' ? 'major' : 'minor',
      });
    }
    if (proxState !== 'none') {
      warningBadges.push({
        label: 'PROX',
        severity: proxState === 'major' ? 'major' : 'minor',
      });
    }
  } else if (isLowO2) {
    warningBadges.push({ label: 'LOW O2', severity: 'minor' });
  }

  const hasMajorThreat =
    !datalinkOffline &&
    !onFoot &&
    Boolean(ann?.missileIncoming || ann?.missileLock || hitState === 'major');

  const accentStrip = datalinkOffline
    ? 'datalink-offline-bar'
    : hasMajorThreat
      ? 'bg-red-500'
      : isCritical
        ? 'bg-amber-400'
        : hasCrimestat
          ? 'bg-red-400/80'
          : isLowO2
            ? 'bg-amber-400'
            : onFoot
              ? isEva
                ? 'bg-sky-400/75'
                : 'bg-teal-400/75'
              : pos?.isLanded
                ? 'bg-emerald-400/70'
                : 'bg-sky-400/50';

  const headingDeg =
    typeof pos?.aimDirection?.headingDeg === 'number'
      ? `${Math.round(((pos.aimDirection.headingDeg % 360) + 360) % 360)
          .toString()
          .padStart(3, '0')}°`
      : null;

  // Real ActorVitals / ActorEnvironment metadata when on-foot/EVA
  const heartRate = extra?.HeartRate ?? extra?.heart_rate ?? null;
  const bodyTemp = extra?.BodyTemp ?? extra?.body_temperature ?? null;
  const extTemp = extra?.ExtTemp ?? extra?.external_temperature ?? null;
  const gravity = extra?.Gravity ?? extra?.gravity ?? null;
  const breathable = extra?.Breathable ?? extra?.breathable_atmosphere ?? null;
  const breathableLower = typeof breathable === 'string' ? breathable.trim().toLowerCase() : '';
  const isVacuum =
    isEva ||
    breathableLower.startsWith('no') ||
    breathableLower === 'false' ||
    breathableLower === '0';

  const vehicleInfo = parseVehicleInstance(st?.shipName);
  const subtitle = onFoot
    ? hasParkedShip
      ? `${vehicleInfo.displayName} (parked)`
      : assignedRole || (isEva ? 'EVA' : 'On foot')
    : vehicleInfo.displayName || 'Unassigned';

  return (
    <div
      className={`w-full rounded-lg overflow-hidden transition-all glass-panel flex flex-col ${
        datalinkOffline
          ? selected
            ? 'border-amber-400/90 ring-1 ring-amber-400/45 bg-[#13151c]'
            : 'border-amber-400/55 border-dashed bg-[#101218] hover:border-amber-300/80'
          : selected
            ? 'border-sky-400/70 ring-1 ring-sky-400/30 bg-[#151821]'
            : hasMajorThreat
              ? 'border-red-500/60 hover:border-red-400/80'
              : hasCrimestat
                ? 'border-red-500/35 hover:border-red-400/60'
                : isLowO2
                  ? 'border-amber-500/45 hover:border-amber-400/70'
                  : 'hover:border-white/[0.15] hover:bg-[#14171f]'
      }`}
    >
      {/* Top Status Accent (6px animated caution ribbon when datalink offline) */}
      <div className={`${datalinkOffline ? 'h-1.5' : 'h-0.5'} w-full ${accentStrip}`} />

      <button
        type="button"
        onClick={onSelect}
        className="text-left w-full px-2.5 py-2 flex flex-col gap-1.5 flex-1 cursor-pointer"
      >
        {/* Row 1: Callsign + Subtitle + Status Badges */}
        <div className="flex items-center justify-between gap-2 min-w-0">
          <div className="flex items-baseline gap-1.5 min-w-0">
            <span className="font-semibold text-[13px] text-[#f1f5f9] truncate">
              {pilot.callsign}
            </span>
            <span className="text-[11px] text-[#94a3b8] truncate">
              {subtitle}
            </span>
            {vehicleInfo.instanceId && !onFoot && (
              <span className="hidden sm:inline text-[9.5px] mono-telemetry text-[#64748b] shrink-0">
                #{vehicleInfo.instanceId}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {shard && shardColor && (
              <span
                title={formatShardTooltip(shard)}
                className={`inline-flex items-center gap-1 px-1.5 py-px rounded border text-[10px] font-medium mono-telemetry leading-tight ${shardColor.badge}`}
              >
                <span className={`w-1.5 h-1.5 rounded-full ${shardColor.dot}`} />
                Shard {shard.label}
              </span>
            )}
            {hasCrimestat && (
              <span className="inline-flex items-center gap-0.5 px-1 py-px rounded bg-red-500/18 border border-red-500/40 text-red-200 text-[10px] font-medium mono-telemetry leading-tight">
                <ShieldAlert className="w-2.5 h-2.5" />
                CS{crimeStat}
              </span>
            )}
            {datalinkOffline ? (
              <span
                title="Datalink lost — pilot will drop off after 1 minute"
                className="inline-flex items-center gap-1 px-1.5 py-px rounded bg-amber-400/20 border border-amber-400/75 text-amber-200 text-[9.5px] font-bold mono-telemetry leading-tight shadow-[0_0_8px_rgba(251,191,36,0.22)]"
              >
                <span className="w-1.5 h-1.5 rounded-full bg-amber-300 animate-pulse" />
                <WifiOff className="w-2.5 h-2.5 text-amber-300" />
                DATALINK OFFLINE
              </span>
            ) : onFoot ? (
              <span
                className={`inline-flex items-center gap-0.5 px-1.5 py-px rounded border text-[10px] font-medium leading-tight ${
                  isEva
                    ? 'bg-sky-500/12 border-sky-400/30 text-sky-300'
                    : 'bg-teal-500/12 border-teal-400/30 text-teal-300'
                }`}
              >
                <Footprints className="w-2.5 h-2.5" />
                {isEva ? 'EVA' : 'Foot'}
              </span>
            ) : (
              <>
                {st?.qdrvSpooled && st?.masterMode !== 'SCM' && (
                  <span className="inline-flex items-center gap-0.5 px-1 py-px rounded bg-sky-500/15 border border-sky-400/35 text-sky-300 text-[10px] font-medium mono-telemetry leading-tight">
                    <Zap className="w-2.5 h-2.5" />
                    QT
                  </span>
                )}
                {pos?.isLanded ? (
                  <span className="px-1.5 py-px rounded bg-emerald-500/12 border border-emerald-500/30 text-emerald-300 text-[10px] font-medium leading-tight">
                    LND
                  </span>
                ) : (
                  st?.masterMode && (
                    <span className="px-1 py-px rounded bg-[#0e1015] border border-white/[0.08] text-[#94a3b8] text-[10px] font-medium mono-telemetry leading-tight">
                      {st.masterMode}
                    </span>
                  )
                )}
              </>
            )}
            {onExcludePilot && (
              <span
                role="button"
                tabIndex={0}
                title="Exclude pilot from operation & future recordings"
                aria-label={`Exclude ${pilot.callsign} from operation`}
                onClick={(e) => {
                  e.stopPropagation();
                  onExcludePilot(pilot.pilotId);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    e.stopPropagation();
                    onExcludePilot(pilot.pilotId);
                  }
                }}
                className="p-0.5 rounded text-[#64748b] hover:text-amber-300 hover:bg-white/[0.06] transition-colors cursor-pointer"
              >
                <EyeOff className="w-3 h-3" />
              </span>
            )}
          </div>
        </div>

        {/* Row 2: Location + Kinematics (vehicle) OR Environment (on-foot/EVA) */}
        {datalinkOffline && (
          <div className="datalink-offline-sweep flex items-center justify-between gap-2 rounded bg-amber-400/18 border border-amber-400/60 px-2 py-1 text-[10px] mono-telemetry text-amber-100">
            <span className="inline-flex items-center gap-1.5 font-semibold tracking-wide text-amber-200">
              <WifiOff className="w-3 h-3 text-amber-300 animate-pulse shrink-0" />
              <span>SIGNAL LOST</span>
            </span>
            <span className="text-amber-200 font-medium">
              last seen {formatRelativeTime(pilot.lastTelemetryAtMs)}
            </span>
          </div>
        )}
        {!datalinkOffline && feedNotice && (
          <div className="rounded bg-amber-500/12 border border-amber-400/40 px-2 py-0.5 text-[10px] mono-telemetry text-amber-200 truncate">
            {feedNotice}
          </div>
        )}
        <div className="flex items-center justify-between gap-2 rounded bg-[#0e1015] border border-white/[0.06] px-2 py-1 text-[10.5px]">
          <span className="inline-flex items-center gap-1 text-[#cbd5e1] truncate min-w-0">
            <MapPin className="w-2.5 h-2.5 text-[#64748b] shrink-0" />
            <span className="truncate">
              {st?.location || pos?.referenceFrame || 'Unknown'}
            </span>
          </span>

          {onFoot ? (
            <span className="inline-flex items-center gap-1.5 mono-telemetry text-[10px] text-[#94a3b8] shrink-0">
              {isVacuum && (
                <span className="text-sky-300/90">Vacuum</span>
              )}
              {extTemp ? (
                <span>{extTemp}</span>
              ) : gravity ? (
                <span>{gravity}</span>
              ) : null}
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 mono-telemetry text-[#94a3b8] shrink-0">
              <Navigation className="w-2.5 h-2.5 text-[#64748b]" />
              <span className="text-[#f1f5f9]">{formatSpeed(pos?.speed)}</span>
              {headingDeg && <span>{headingDeg}</span>}
              {!pos?.isLanded && (
                <span
                  className={
                    typeof pos?.radarAltitude === 'number' &&
                    pos.radarAltitude > 0 &&
                    pos.radarAltitude < 100
                      ? 'text-amber-300'
                      : 'text-[#64748b]'
                  }
                >
                  {formatAltitude(pos?.altitude)}
                </span>
              )}
            </span>
          )}
        </div>

        {/* Row 3: Unified Vitals Block (same footprint for ships & operators) */}
        {onFoot ? (
          <div className="flex items-center gap-2">
            <div className="w-7 h-7 flex items-center justify-center shrink-0">
              <MiniBodyIcon actor={actor} />
            </div>
            <div className="flex-1 grid grid-cols-2 gap-x-2.5 gap-y-1 min-w-0">
              <MicroBar
                label="HP"
                value={actor?.health}
                barClass={integrityBarClass(
                  clampPercent(actor?.health),
                  'bg-emerald-400',
                )}
              />
              <MicroBar
                label="O2"
                value={actor?.oxygen}
                barClass={integrityBarClass(
                  clampPercent(actor?.oxygen),
                  'bg-sky-400',
                )}
              />
              <div className="flex items-center justify-between text-[10px] mono-telemetry min-w-0">
                <span className="text-[#64748b]">HR</span>
                <span className="text-[#cbd5e1] truncate">
                  {heartRate || '—'}
                </span>
              </div>
              <div className="flex items-center justify-between text-[10px] mono-telemetry min-w-0">
                <span className="text-[#64748b]">
                  {hasParkedShip && ship ? 'SHP' : 'TMP'}
                </span>
                <span className="text-[#cbd5e1] truncate">
                  {hasParkedShip && ship
                    ? `${Math.round(clampPercent(ship.hull))}%`
                    : bodyTemp || '—'}
                </span>
              </div>
            </div>
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <MiniShieldIcon ship={ship} />
            <div className="flex-1 grid grid-cols-2 gap-x-2.5 gap-y-1 min-w-0">
              <MicroBar
                label="HL"
                value={ship?.hull}
                barClass={integrityBarClass(
                  clampPercent(ship?.hull),
                  'bg-emerald-400',
                )}
              />
              <MicroBar
                label="SH"
                value={getShieldLevel(ship)}
                barClass={integrityBarClass(
                  clampPercent(ship?.shieldLevel),
                  'bg-sky-400',
                )}
              />
              <MicroBar
                label="HP"
                value={actor?.health}
                barClass={integrityBarClass(
                  clampPercent(actor?.health),
                  'bg-emerald-400',
                )}
              />
              <MicroBar
                label="H2"
                value={fuel?.hydrogen}
                barClass={integrityBarClass(
                  clampPercent(fuel?.hydrogen),
                  'bg-sky-400',
                )}
              />
            </div>
            <div className="text-right mono-telemetry text-[10px] shrink-0 leading-tight">
              <div className="text-[#64748b]">QT</div>
              <div className="text-[#cbd5e1] font-medium">
                {typeof fuel?.quantum === 'number' ? `${Math.round(clampPercent(fuel.quantum))}%` : '—'}
              </div>
            </div>
          </div>
        )}

        {/* Row 4: Alerts & Injuries ONLY when active */}
        {(warningBadges.length > 0 || injuredLimbs.length > 0) && (
          <div className="flex items-center flex-wrap gap-1 pt-1 border-t border-white/[0.06]">
            {warningBadges.map((w) => (
              <span
                key={w.label}
                className={`inline-flex items-center gap-0.5 px-1.5 py-px rounded text-[9.5px] font-medium mono-telemetry border leading-tight ${
                  w.severity === 'major'
                    ? 'bg-red-500/20 text-red-200 border-red-500/50 animate-pulse'
                    : 'bg-amber-500/18 text-amber-200 border-amber-500/45'
                }`}
              >
                <AlertTriangle className="w-2.5 h-2.5" />
                {w.label}
              </span>
            ))}
            {injuredLimbs.map((limb) => (
              <span
                key={limb.full}
                title={`${limb.full}: ${limb.val}`}
                className={`px-1.5 py-px rounded border text-[9.5px] font-medium mono-telemetry leading-tight ${limbBadgeStyle(
                  limb.sev,
                )}`}
              >
                {limb.label}{' '}
                {limb.sev === 'severe'
                  ? 'T1'
                  : limb.sev === 'moderate'
                    ? 'T2'
                    : 'T3'}
              </span>
            ))}
          </div>
        )}
      </button>

      {/* Seated Crew / Gunners sharing the same vehicle instance ID */}
      {crew && crew.length > 0 && (
        <div className="border-t border-white/[0.06] bg-[#0e1015]/70 px-2.5 py-1.5 flex flex-wrap items-center gap-1.5">
          <span className="text-[9.5px] uppercase tracking-wider text-[#64748b] mr-0.5">
            Crew
          </span>
          {crew.map((member) => {
            const memberSelected = selectedPilotId === member.pilotId;
            const mHp = member.status?.actorHealth
              ? Math.round(clampPercent(member.status.actorHealth.health))
              : null;
            const mRole = member.status?.crewRole || 'Crew';
            const mInjured = getInjuredLimbsList(member).length > 0;
            return (
              <button
                key={member.pilotId}
                type="button"
                onClick={() => onSelectPilot?.(member.pilotId)}
                className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] mono-telemetry transition-colors cursor-pointer ${
                  memberSelected
                    ? 'bg-sky-500/20 border-sky-400/45 text-sky-200'
                    : mInjured
                      ? 'bg-amber-500/12 border-amber-500/35 text-amber-200 hover:border-amber-400/60'
                      : 'bg-[#12141a] border-white/[0.08] text-[#cbd5e1] hover:border-white/[0.16]'
                }`}
              >
                <span className="font-sans font-medium">{member.callsign}</span>
                <span className="text-[#64748b]">{mRole}</span>
                {mHp !== null && (
                  <span className={mHp <= 35 ? 'text-red-300' : mHp <= 65 ? 'text-amber-300' : 'text-emerald-300'}>
                    {mHp}%
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
});

import {
  AlertTriangle,
  Crosshair,
  Fuel,
  HeartPulse,
  MapPin,
  Navigation,
  ShieldAlert,
  Zap,
} from 'lucide-react';
import type { PilotState } from '../../store/fleetStore';
import {
  clampPercent,
  classifyLimbSeverity,
  formatAltitude,
  formatSpeed,
  isAnnunciatorActive,
  limbBadgeStyle,
} from './telemetryHelpers';

interface PilotCardProps {
  pilot: PilotState;
  selected: boolean;
  onSelect: () => void;
}

interface BarRowProps {
  label: string;
  value: number | undefined | null;
  barClass: string;
}

function TelemetryBar({ label, value, barClass }: BarRowProps) {
  const pct = clampPercent(value);
  return (
    <div className="space-y-0.5">
      <div className="flex items-center justify-between text-[10px] mono-telemetry">
        <span className="text-slate-400 uppercase">{label}</span>
        <span className="text-slate-200 font-semibold">
          {typeof value === 'number' ? `${Math.round(pct)}%` : '—'}
        </span>
      </div>
      <div className="h-1.5 w-full rounded-full bg-slate-900/90 overflow-hidden border border-slate-800/80">
        <div
          className={`h-full transition-all duration-300 ${barClass}`}
          style={{ width: `${typeof value === 'number' ? pct : 0}%` }}
        />
      </div>
    </div>
  );
}

export function PilotCard({ pilot, selected, onSelect }: PilotCardProps) {
  const pos = pilot.position;
  const st = pilot.status;
  const actor = st?.actorHealth ?? null;
  const ship = st?.shipHealth ?? null;
  const fuel = st?.fuel ?? null;
  const ann = st?.annunciators ?? null;

  const crimeStat = st?.crimeStat ?? 0;
  const hasCrimestat = crimeStat > 0;

  const hitState = isAnnunciatorActive(ann?.hit);
  const proxState = isAnnunciatorActive(ann?.prox);

  const warningBadges: { label: string; severity: 'major' | 'minor' }[] = [];
  if (ann?.missileIncoming) {
    warningBadges.push({ label: 'MISSILE INCOMING', severity: 'major' });
  }
  if (ann?.missileLock) {
    warningBadges.push({ label: 'MISSILE LOCK', severity: 'major' });
  }
  if (ann?.radarLock) {
    warningBadges.push({ label: 'RADAR LOCK', severity: 'minor' });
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

  const limbs = [
    { label: 'HEAD', val: actor?.head },
    { label: 'TORSO', val: actor?.torso },
    { label: 'L-ARM', val: actor?.leftArm },
    { label: 'R-ARM', val: actor?.rightArm },
    { label: 'L-LEG', val: actor?.leftLeg },
    { label: 'R-LEG', val: actor?.rightLeg },
  ];

  return (
    <button
      type="button"
      onClick={onSelect}
      className={`text-left w-full rounded-xl p-3.5 transition-all cursor-pointer glass-panel flex flex-col gap-3 ${
        selected
          ? 'border-sky-400/75 ring-1 ring-sky-400/40 shadow-[0_0_24px_-8px_rgba(56,189,248,0.5)]'
          : hasCrimestat
            ? 'border-red-500/45 hover:border-red-400/70'
            : 'hover:border-sky-400/40'
      }`}
    >
      {/* Header Row */}
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="font-bold text-sm text-slate-100 truncate">
              {pilot.callsign}
            </span>
            {st?.crewRole && (
              <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800/90 text-slate-300 border border-slate-700/70 uppercase tracking-wider">
                {st.crewRole}
              </span>
            )}
          </div>
          <div className="text-xs text-sky-300/90 font-medium truncate mt-0.5">
            {st?.shipName || 'On Foot / Unassigned'}
            {st?.shipClass ? (
              <span className="text-slate-400 font-normal">
                {' '}
                · {st.shipClass}
              </span>
            ) : null}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-1 shrink-0">
          {hasCrimestat && (
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-red-500/20 border border-red-500/50 text-red-300 text-[10px] font-bold mono-telemetry">
              <ShieldAlert className="w-3 h-3" />
              CS {crimeStat}
            </span>
          )}
          {st?.qdrvSpooled && (
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-sky-500/20 border border-sky-400/50 text-sky-200 text-[10px] font-bold mono-telemetry">
              <Zap className="w-3 h-3" />
              QT SPOOLED
            </span>
          )}
          {st?.masterMode && (
            <span className="px-1.5 py-0.5 rounded bg-slate-900/90 border border-slate-700 text-slate-300 text-[10px] font-semibold mono-telemetry uppercase">
              {st.masterMode}
            </span>
          )}
          {pos?.isLanded && (
            <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 text-[10px] font-semibold uppercase">
              Landed
            </span>
          )}
        </div>
      </div>

      {/* Location & Flight Kinematics */}
      <div className="grid grid-cols-2 gap-2 rounded-lg bg-slate-950/55 border border-slate-800/80 px-2.5 py-2 text-[11px]">
        <div className="min-w-0">
          <div className="flex items-center gap-1 text-[10px] text-slate-500 uppercase">
            <MapPin className="w-3 h-3 text-sky-400/80 shrink-0" />
            Location / Frame
          </div>
          <div className="text-slate-200 truncate font-medium mt-0.5">
            {st?.location || pos?.referenceFrame || 'Unknown'}
          </div>
          {pos?.referenceFrame &&
            st?.location &&
            pos.referenceFrame !== st.location && (
              <div className="text-[10px] text-slate-500 truncate mono-telemetry">
                {pos.referenceFrame}
              </div>
            )}
        </div>

        <div className="text-right mono-telemetry">
          <div className="inline-flex items-center justify-end gap-1 text-[10px] text-slate-500 uppercase">
            <Navigation className="w-3 h-3 text-sky-400/80" />
            Spd / Alt
          </div>
          <div className="text-slate-100 font-semibold mt-0.5">
            {formatSpeed(pos?.speed)}
          </div>
          <div className="text-[10px] text-slate-400">
            ALT {formatAltitude(pos?.altitude)}
          </div>
        </div>
      </div>

      {/* Ship Integrity Bars */}
      <div className="grid grid-cols-3 gap-2">
        <TelemetryBar
          label="Hull"
          value={ship?.hull}
          barClass={
            clampPercent(ship?.hull) <= 35 ? 'bg-red-500' : 'bg-emerald-400'
          }
        />
        <TelemetryBar
          label="Armor"
          value={ship?.armor}
          barClass="bg-amber-400"
        />
        <TelemetryBar
          label="Shield"
          value={ship?.shieldLevel}
          barClass="bg-sky-400"
        />
      </div>

      {/* Actor Health & 6-Zone Limbs */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-[10px] mono-telemetry">
          <span className="inline-flex items-center gap-1 text-slate-400 uppercase">
            <HeartPulse className="w-3 h-3 text-emerald-400" />
            Actor HP / O2
          </span>
          <span className="text-slate-200 font-semibold">
            {actor
              ? `${Math.round(clampPercent(actor.health))}% HP · ${Math.round(clampPercent(actor.oxygen))}% O2`
              : '—'}
          </span>
        </div>

        <div className="grid grid-cols-6 gap-1">
          {limbs.map((limb) => {
            const sev = classifyLimbSeverity(limb.val);
            return (
              <span
                key={limb.label}
                title={`${limb.label}: ${limb.val || 'Nominal'}`}
                className={`text-center py-0.5 rounded border text-[9px] font-semibold mono-telemetry ${limbBadgeStyle(sev)}`}
              >
                {limb.label}
              </span>
            );
          })}
        </div>
      </div>

      {/* Fuel Strip */}
      <div className="grid grid-cols-2 gap-2 pt-0.5">
        <div className="flex items-center gap-1.5 text-[10px] mono-telemetry">
          <Fuel className="w-3 h-3 text-sky-400 shrink-0" />
          <span className="text-slate-400">H2</span>
          <div className="flex-1 h-1.5 rounded-full bg-slate-900 overflow-hidden">
            <div
              className="h-full bg-sky-400"
              style={{ width: `${clampPercent(fuel?.hydrogen)}%` }}
            />
          </div>
          <span className="text-slate-300 w-7 text-right">
            {fuel ? `${Math.round(clampPercent(fuel.hydrogen))}%` : '—'}
          </span>
        </div>

        <div className="flex items-center gap-1.5 text-[10px] mono-telemetry">
          <Crosshair className="w-3 h-3 text-amber-400 shrink-0" />
          <span className="text-slate-400">QT</span>
          <div className="flex-1 h-1.5 rounded-full bg-slate-900 overflow-hidden">
            <div
              className="h-full bg-amber-400"
              style={{ width: `${clampPercent(fuel?.quantum)}%` }}
            />
          </div>
          <span className="text-slate-300 w-7 text-right">
            {fuel ? `${Math.round(clampPercent(fuel.quantum))}%` : '—'}
          </span>
        </div>
      </div>

      {/* Annunciator Warning Badges */}
      {warningBadges.length > 0 && (
        <div className="flex flex-wrap gap-1 pt-1 border-t border-slate-800/80">
          {warningBadges.map((w) => (
            <span
              key={w.label}
              className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[9px] font-bold mono-telemetry uppercase border ${
                w.severity === 'major'
                  ? 'bg-red-500/20 text-red-200 border-red-500/60 animate-pulse'
                  : 'bg-amber-500/20 text-amber-200 border-amber-500/50'
              }`}
            >
              <AlertTriangle className="w-2.5 h-2.5" />
              {w.label}
            </span>
          ))}
        </div>
      )}
    </button>
  );
}

import { memo } from 'react';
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
  formatHeading,
  formatSpeed,
  integrityBarClass,
  isAnnunciatorActive,
  limbBadgeStyle,
} from './telemetryHelpers';
import { MiniShieldIcon } from './TelemetryVisuals';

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
    <div className="space-y-1">
      <div className="flex items-center justify-between text-[11px] mono-telemetry">
        <span className="text-[#85858b]">{label}</span>
        <span className="text-[#ededed] font-medium">
          {typeof value === 'number' ? `${Math.round(pct)}%` : '—'}
        </span>
      </div>
      <div className="h-1.5 w-full rounded-full bg-[#232325] overflow-hidden border border-white/[0.08]">
        <div
          className={`h-full transition-[width] duration-300 ${barClass}`}
          style={{ width: `${typeof value === 'number' ? pct : 0}%` }}
        />
      </div>
    </div>
  );
}

export const PilotCard = memo(function PilotCard({ pilot, selected, onSelect }: PilotCardProps) {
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

  const hasMajorThreat = Boolean(
    ann?.missileIncoming || ann?.missileLock || hitState === 'major',
  );

  return (
    <button
      type="button"
      onClick={onSelect}
      className={`text-left w-full rounded-xl p-3 transition-colors cursor-pointer glass-panel flex flex-col gap-3 ${
        selected
          ? 'border-sky-400/70 ring-1 ring-sky-400/35'
          : hasMajorThreat
            ? 'border-red-500/70 hover:border-red-400'
            : hasCrimestat
              ? 'border-red-500/45 hover:border-red-400/70'
              : 'hover:border-white/[0.16]'
      }`}
    >
      {/* Header Row */}
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="font-semibold text-sm text-[#ededed] truncate">
              {pilot.callsign}
            </span>
            {st?.crewRole && (
              <span className="text-[11px] px-1.5 py-0.5 rounded bg-[#232325] text-[#a1a1a6] border border-white/[0.08]">
                {st.crewRole}
              </span>
            )}
          </div>
          <div className="text-xs text-[#a1a1a6] font-normal truncate mt-0.5">
            {st?.shipName || 'On foot / unassigned'}
            {st?.shipClass ? (
              <span className="text-[#85858b]">
                {' '}
                · {st.shipClass}
              </span>
            ) : null}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-1 shrink-0">
          {hasCrimestat && (
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-red-500/20 border border-red-500/50 text-red-300 text-[11px] font-medium mono-telemetry">
              <ShieldAlert className="w-3 h-3" />
              CS {crimeStat}
            </span>
          )}
          {st?.qdrvSpooled && (
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-sky-500/20 border border-sky-400/45 text-sky-300 text-[11px] font-medium mono-telemetry">
              <Zap className="w-3 h-3" />
              QT spooled
            </span>
          )}
          {st?.masterMode && (
            <span className="px-1.5 py-0.5 rounded bg-[#232325] border border-white/[0.08] text-[#a1a1a6] text-[11px] font-medium mono-telemetry">
              {st.masterMode}
            </span>
          )}
          {pos?.isLanded && (
            <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 text-[11px] font-medium">
              Landed
            </span>
          )}
        </div>
      </div>

      {/* Location & Flight Kinematics */}
      <div className="grid grid-cols-2 gap-2 rounded-lg bg-[#141415] border border-white/[0.08] px-3 py-2 text-[11px]">
        <div className="min-w-0">
          <div className="flex items-center gap-1 text-[11px] text-[#85858b]">
            <MapPin className="w-3 h-3 shrink-0" />
            Location / Frame
          </div>
          <div className="text-[#ededed] truncate font-medium mt-0.5">
            {st?.location || pos?.referenceFrame || 'Unknown'}
          </div>
          {pos?.referenceFrame &&
            st?.location &&
            pos.referenceFrame !== st.location && (
              <div className="text-[11px] text-[#85858b] truncate mono-telemetry">
                {pos.referenceFrame}
              </div>
            )}
        </div>

        <div className="text-right mono-telemetry">
          <div className="inline-flex items-center justify-end gap-1 text-[11px] text-[#85858b]">
            <Navigation className="w-3 h-3" />
            Spd / Alt
          </div>
          <div className="text-[#ededed] font-medium mt-0.5">
            {formatSpeed(pos?.speed)}
            {pos?.aimDirection ? (
              <span className="text-[11px] text-[#a1a1a6] font-normal ml-1.5">
                {formatHeading(pos.aimDirection.headingDeg)}
              </span>
            ) : null}
          </div>
          <div className="text-[11px] text-[#85858b]">
            ALT {formatAltitude(pos?.altitude)}
            {pos?.isLanded === false &&
            typeof pos?.radarAltitude === 'number' &&
            pos.radarAltitude > 0 ? (
              <span
                className={
                  pos.radarAltitude < 100 ? 'text-amber-300 ml-1.5' : 'text-[#85858b] ml-1.5'
                }
              >
                AGL {formatAltitude(pos.radarAltitude)}
              </span>
            ) : null}
          </div>
        </div>
      </div>

      {/* Ship Integrity Bars + Mini Shield Quadrant Icon */}
      <div className="flex items-center gap-3">
        <MiniShieldIcon faces={ship?.shieldFaces} avgLevel={ship?.shieldLevel} />
        <div className="flex-1 grid grid-cols-3 gap-2">
          <TelemetryBar
            label="Hull"
            value={ship?.hull}
            barClass={integrityBarClass(clampPercent(ship?.hull), 'bg-emerald-400')}
          />
          <TelemetryBar
            label="Armor"
            value={ship?.armor}
            barClass="bg-amber-400"
          />
          <TelemetryBar
            label="Shield"
            value={ship?.shieldLevel}
            barClass={integrityBarClass(clampPercent(ship?.shieldLevel), 'bg-sky-400')}
          />
        </div>
      </div>

      {/* Actor Health, O2 Bars & 6-Zone Limbs */}
      <div className="space-y-2">
        <div className="grid grid-cols-2 gap-2">
          <div className="space-y-1">
            <div className="flex items-center justify-between text-[11px] mono-telemetry">
              <span className="inline-flex items-center gap-1 text-[#85858b]">
                <HeartPulse className="w-3 h-3" />
                HP
              </span>
              <span className="text-[#ededed] font-medium">
                {actor ? `${Math.round(clampPercent(actor.health))}%` : '—'}
              </span>
            </div>
            <div className="h-1.5 w-full rounded-full bg-[#232325] overflow-hidden border border-white/[0.08]">
              <div
                className={`h-full transition-[width] duration-300 ${integrityBarClass(clampPercent(actor?.health), 'bg-emerald-400')}`}
                style={{ width: `${actor ? clampPercent(actor.health) : 0}%` }}
              />
            </div>
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between text-[11px] mono-telemetry">
              <span className="text-[#85858b]">O2</span>
              <span className="text-[#ededed] font-medium">
                {actor ? `${Math.round(clampPercent(actor.oxygen))}%` : '—'}
              </span>
            </div>
            <div className="h-1.5 w-full rounded-full bg-[#232325] overflow-hidden border border-white/[0.08]">
              <div
                className={`h-full transition-[width] duration-300 ${integrityBarClass(clampPercent(actor?.oxygen), 'bg-sky-400')}`}
                style={{ width: `${actor ? clampPercent(actor.oxygen) : 0}%` }}
              />
            </div>
          </div>
        </div>

        <div className="grid grid-cols-6 gap-1">
          {limbs.map((limb) => {
            const sev = classifyLimbSeverity(limb.val);
            return (
              <span
                key={limb.label}
                title={`${limb.label}: ${limb.val || 'Nominal'}`}
                className={`text-center py-0.5 rounded border text-[11px] font-medium mono-telemetry ${limbBadgeStyle(sev)}`}
              >
                {limb.label}
              </span>
            );
          })}
        </div>
      </div>

      {/* Fuel Strip */}
      <div className="grid grid-cols-2 gap-2">
        <div className="flex items-center gap-2 text-[11px] mono-telemetry">
          <Fuel className="w-3 h-3 text-[#85858b] shrink-0" />
          <span className="text-[#85858b]">H2</span>
          <div className="flex-1 h-1.5 rounded-full bg-[#232325] overflow-hidden">
            <div
              className={`h-full transition-[width] duration-300 ${integrityBarClass(clampPercent(fuel?.hydrogen), 'bg-sky-400')}`}
              style={{ width: `${clampPercent(fuel?.hydrogen)}%` }}
            />
          </div>
          <span className="text-[#a1a1a6] w-8 text-right">
            {fuel ? `${Math.round(clampPercent(fuel.hydrogen))}%` : '—'}
          </span>
        </div>

        <div className="flex items-center gap-2 text-[11px] mono-telemetry">
          <Crosshair className="w-3 h-3 text-[#85858b] shrink-0" />
          <span className="text-[#85858b]">QT</span>
          <div className="flex-1 h-1.5 rounded-full bg-[#232325] overflow-hidden">
            <div
              className={`h-full transition-[width] duration-300 ${integrityBarClass(clampPercent(fuel?.quantum), 'bg-amber-400')}`}
              style={{ width: `${clampPercent(fuel?.quantum)}%` }}
            />
          </div>
          <span className="text-[#a1a1a6] w-8 text-right">
            {fuel ? `${Math.round(clampPercent(fuel.quantum))}%` : '—'}
          </span>
        </div>
      </div>

      {/* Annunciator Warning Badges */}
      {warningBadges.length > 0 && (
        <div className="flex flex-wrap gap-1 pt-2 border-t border-white/[0.08]">
          {warningBadges.map((w) => (
            <span
              key={w.label}
              className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-medium mono-telemetry border ${
                w.severity === 'major'
                  ? 'bg-red-500/20 text-red-200 border-red-500/60 animate-pulse'
                  : 'bg-amber-500/20 text-amber-200 border-amber-500/50'
              }`}
            >
              <AlertTriangle className="w-3 h-3" />
              {w.label}
            </span>
          ))}
        </div>
      )}
    </button>
  );
});

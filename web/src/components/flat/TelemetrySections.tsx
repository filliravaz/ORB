import { AlertTriangle, Coins, Crosshair, Fuel, Info } from 'lucide-react';
import { isZeroCoords } from '../../map/shared/playerMarkers';
import type {
  AmmoDto,
  AnnunciatorsDto,
  FeedProfileDto,
  FuelDto,
  Vec3Dto,
} from '../../types/telemetry';
import {
  ammoLevelMeta,
  clampPercent,
  formatExtraLabel,
  integrityBarClass,
  isAnnunciatorActive,
  isUecOff,
} from './telemetryHelpers';

export function FuelSection({ fuel }: { fuel: FuelDto }) {
  const items = [
    { label: 'H2', val: fuel.hydrogen, nominal: 'bg-sky-400' },
    { label: 'QT', val: fuel.quantum, nominal: 'bg-amber-400' },
    { label: 'BST', val: fuel.boostReserves, nominal: 'bg-sky-400' },
  ];

  return (
    <section className="space-y-2">
      <div className="flex items-center gap-1.5 text-xs font-medium text-[#94a3b8]">
        <Fuel className="w-3.5 h-3.5 text-[#64748b]" />
        Propellant reserves
      </div>
      <div className="grid grid-cols-3 gap-2 rounded-lg bg-[#0e1015] border border-white/[0.08] p-3 text-[11px] mono-telemetry">
        {items.map((item) => (
          <div key={item.label} className="space-y-1">
            <div className="flex justify-between">
              <span className="text-[#64748b]">{item.label}</span>
              <span className="text-[#f1f5f9] font-medium">
                {item.val == null
                  ? '—'
                  : `${Math.round(clampPercent(item.val))}%`}
              </span>
            </div>
            <div className="h-2 rounded-full bg-[#171a22] overflow-hidden border border-white/[0.08]">
              <div
                className={`h-full transition-[width] duration-300 ${integrityBarClass(clampPercent(item.val), item.nominal)}`}
                style={{ width: `${clampPercent(item.val)}%` }}
              />
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

export function AmmoSection({
  ammo,
  showEmpty = false,
}: {
  ammo: AmmoDto | null;
  showEmpty?: boolean;
}) {
  if (!ammo && !showEmpty) return null;

  const ammoBuckets = ammo
    ? [
        { label: 'ALL', val: ammo.overall },
        { label: 'GUN', val: ammo.guns },
        { label: 'MSL', val: ammo.missiles },
        { label: 'TRP', val: ammo.torpedoes },
        { label: 'BMB', val: ammo.bombs },
      ]
    : [];
  const hasWeaponAmmo = ammoBuckets.some(
    (b) => ammoLevelMeta(b.val).label !== '—',
  );

  return (
    <section className="space-y-2">
      <div className="flex items-center gap-1.5 text-xs font-medium text-[#94a3b8]">
        <Crosshair className="w-3.5 h-3.5 text-[#64748b]" />
        Ammo &amp; countermeasures
      </div>

      {ammo ? (
        <div className="rounded-lg bg-[#0e1015] border border-white/[0.08] p-3 space-y-2 text-[11px] mono-telemetry">
          {hasWeaponAmmo && (
            <div className="grid grid-cols-5 gap-1 text-center">
              {ammoBuckets.map((item) => {
                const meta = ammoLevelMeta(item.val);
                return (
                  <div
                    key={item.label}
                    title={`${item.label}: ${item.val || 'Unknown'}`}
                    className="rounded bg-[#171a22] border border-white/[0.08] py-1 px-1 space-y-1"
                  >
                    <div className="text-[11px] text-[#64748b]">
                      {item.label}
                    </div>
                    <div className={`font-medium truncate ${meta.textClass}`}>
                      {meta.label}
                    </div>
                    <div className="h-1 w-full rounded-full bg-[#0e1015] overflow-hidden">
                      <div
                        className={`h-full transition-[width] duration-300 ${meta.barClass}`}
                        style={{ width: `${meta.pct}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
          <div
            className={`grid grid-cols-2 gap-2${hasWeaponAmmo ? ' pt-2 border-t border-white/[0.08]' : ''}`}
          >
            <div className="flex items-center justify-between rounded bg-[#171a22] border border-white/[0.08] px-2 py-1">
              <span className="text-[#64748b]">Decoys</span>
              <span className="text-[#f1f5f9] font-medium text-xs">
                {ammo.decoyCount}
              </span>
            </div>
            <div className="flex items-center justify-between rounded bg-[#171a22] border border-white/[0.08] px-2 py-1">
              <span className="text-[#64748b]">Noise</span>
              <span className="text-[#f1f5f9] font-medium text-xs">
                {ammo.noiseCount}
              </span>
            </div>
          </div>
        </div>
      ) : (
        <div className="text-[11px] text-[#64748b] rounded-md border border-white/[0.08] px-3 py-2">
          No ammo telemetry reported
        </div>
      )}
    </section>
  );
}

export function AnnunciatorsSection({
  annunciators,
  wide = false,
}: {
  annunciators: AnnunciatorsDto | null;
  wide?: boolean;
}) {
  if (!annunciators) return null;

  const items = [
    { label: 'PWR', val: annunciators.pwr },
    { label: 'WPN', val: annunciators.wpn },
    { label: 'THR', val: annunciators.thr },
    { label: 'SHLD', val: annunciators.shld },
    { label: 'COOL', val: annunciators.cool },
    { label: 'QDRV', val: annunciators.qdrv },
    { label: 'RADR', val: annunciators.radr },
    { label: 'PROX', val: annunciators.prox },
    { label: 'HIT', val: annunciators.hit },
    { label: 'MISL', val: annunciators.misl },
  ];

  const threatPills: { label: string; major: boolean }[] = [];
  if (annunciators.missileIncoming) {
    threatPills.push({ label: 'MISSILE INCOMING', major: true });
  }
  if (annunciators.missileLock) {
    threatPills.push({ label: 'MISSILE LOCK', major: true });
  }
  if (annunciators.radarLock) {
    threatPills.push({ label: 'RADAR LOCK', major: false });
  }

  return (
    <section className="space-y-2">
      <div className="text-xs font-medium text-[#94a3b8]">
        Annunciator matrix
      </div>

      {threatPills.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {threatPills.map((t) => (
            <span
              key={t.label}
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[11px] font-medium mono-telemetry ${
                t.major
                  ? 'bg-red-500/20 text-red-200 border-red-500/60 animate-pulse'
                  : 'bg-amber-500/20 text-amber-200 border-amber-500/50'
              }`}
            >
              <AlertTriangle className="w-3 h-3" />
              {t.label}
            </span>
          ))}
        </div>
      )}

      <div className={wide ? 'grid grid-cols-5 sm:grid-cols-10 gap-1' : 'grid grid-cols-5 gap-1'}>
        {items.map((item) => {
          const state = isAnnunciatorActive(item.val);
          const statusTag =
            state === 'major' ? 'MAJ' : state === 'minor' ? 'MIN' : 'OK';
          return (
            <div
              key={item.label}
              title={`${item.label}: ${item.val || 'Nominal'}`}
              className={`rounded border px-1 py-1 text-center mono-telemetry flex flex-col items-center gap-0.5 ${
                state === 'major'
                  ? 'bg-red-500/20 text-red-200 border-red-500/60'
                  : state === 'minor'
                    ? 'bg-amber-500/20 text-amber-200 border-amber-500/50'
                    : 'bg-[#0e1015] text-[#64748b] border-white/[0.08]'
              }`}
            >
              <div className="flex items-center gap-1">
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    state === 'major'
                      ? 'bg-red-400'
                      : state === 'minor'
                        ? 'bg-amber-400'
                        : 'bg-emerald-500/60'
                  }`}
                />
                <span className="text-[11px] font-medium">{item.label}</span>
              </div>
              <span className="text-[11px] opacity-80">{statusTag}</span>
            </div>
          );
        })}
      </div>
    </section>
  );
}

export function BalanceCoordsSection({
  uecBalance,
  coords,
  profile,
  showMissingCoords = false,
}: {
  uecBalance: number | undefined;
  coords: Vec3Dto | null | undefined;
  profile: FeedProfileDto | null | undefined;
  showMissingCoords?: boolean;
}) {
  const realCoords = isZeroCoords(coords) ? null : coords;

  return (
    <section className="rounded-lg bg-[#0e1015] border border-white/[0.08] p-3 space-y-1 text-[11px] mono-telemetry">
      <div className="flex items-center justify-between">
        <span className="inline-flex items-center gap-1.5 text-[#64748b]">
          <Coins className="w-3.5 h-3.5" />
          aUEC balance
        </span>
        <span className="font-medium text-[#f1f5f9]">
          {isUecOff(profile, uecBalance)
            ? 'Switched off'
            : typeof uecBalance === 'number'
              ? `${uecBalance.toLocaleString()} aUEC`
              : '—'}
        </span>
      </div>
      {(realCoords || showMissingCoords) && (
        <div className="text-[11px] text-[#64748b] pt-1 border-t border-white/[0.08] break-all">
          {realCoords
            ? `XYZ: ${realCoords.x.toFixed(1)}, ${realCoords.y.toFixed(1)}, ${realCoords.z.toFixed(1)}`
            : 'XYZ: not reported'}
        </div>
      )}
    </section>
  );
}

export function ExtraTelemetrySection({
  extra,
  compact = false,
}: {
  extra: Record<string, string> | null | undefined;
  compact?: boolean;
}) {
  const entries = extra
    ? Object.entries(extra).sort(([a], [b]) => a.localeCompare(b))
    : [];
  if (entries.length === 0) return null;

  if (compact) {
    return (
      <div className="rounded-lg bg-[#0e1015] border border-white/[0.08] p-3 space-y-1 text-[11px]">
        <div className="flex items-center gap-1.5 text-[#94a3b8] font-medium pb-1 border-b border-white/[0.06]">
          <Info className="w-3.5 h-3.5 text-[#64748b]" />
          Extra telemetry
        </div>
        <div className="space-y-1 max-h-28 overflow-y-auto">
          {entries.map(([k, v]) => (
            <div key={k} className="flex items-center justify-between gap-2">
              <span className="text-[#64748b] truncate">
                {formatExtraLabel(k)}
              </span>
              <span className="mono-telemetry text-[#f1f5f9] text-right break-all">
                {v}
              </span>
            </div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <section className="space-y-1.5">
      <div className="flex items-center gap-1.5 text-xs font-medium text-[#94a3b8]">
        <Info className="w-3.5 h-3.5 text-[#64748b]" />
        Extra telemetry
      </div>
      <div className="rounded-lg bg-[#0e1015] border border-white/[0.08] divide-y divide-white/[0.08] text-[11px]">
        {entries.map(([k, v]) => (
          <div
            key={k}
            className="flex items-center justify-between gap-2 px-3 py-1.5"
          >
            <span className="text-[#64748b] truncate">
              {formatExtraLabel(k)}
            </span>
            <span className="mono-telemetry text-[#f1f5f9] text-right break-all">
              {v}
            </span>
          </div>
        ))}
      </div>
    </section>
  );
}

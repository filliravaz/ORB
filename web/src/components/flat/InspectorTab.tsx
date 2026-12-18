import {
  Box,
  Compass,
  Coins,
  Crosshair,
  Shield,
  Sparkles,
  UserCheck,
} from 'lucide-react';
import type { PilotState } from '../../store/fleetStore';
import { useViewStore } from '../../store/viewStore';
import {
  clampPercent,
  formatAltitude,
  formatRelativeTime,
  formatSpeed,
  isAnnunciatorActive,
} from './telemetryHelpers';

interface InspectorTabProps {
  pilot: PilotState | null;
}

const SHIELD_FACE_LABELS = ['Fore', 'Aft', 'Port', 'Stbd', 'Top', 'Bottom'];

function ammoTone(level: string | undefined): string {
  const v = (level || '').toLowerCase();
  if (v.includes('empty') || v.includes('bingo')) return 'text-red-300';
  if (v.includes('low')) return 'text-amber-300';
  if (v.includes('medium')) return 'text-sky-300';
  if (v.includes('full')) return 'text-emerald-300';
  return 'text-slate-400';
}

export function InspectorTab({ pilot }: InspectorTabProps) {
  const { setActiveView, openPoiInDetailedView, assetCatalog } = useViewStore();

  if (!pilot) {
    return (
      <div className="h-full flex flex-col items-center justify-center text-center p-6 text-slate-500 space-y-2">
        <UserCheck className="w-8 h-8 text-sky-400/40" />
        <p className="text-xs font-medium text-slate-300">No Pilot Selected</p>
        <p className="text-[11px] max-w-[240px]">
          Select any pilot card from the fleet roster to inspect shield faces,
          ordnance, annunciators, and UEC telemetry.
        </p>
      </div>
    );
  }

  const st = pilot.status;
  const pos = pilot.position;
  const ship = st?.shipHealth ?? null;
  const ammo = st?.ammo ?? null;
  const ann = st?.annunciators ?? null;
  const extraEntries = st?.extra ? Object.entries(st.extra) : [];

  const handleJumpDetailed = () => {
    const locationText = (
      st?.location ||
      pos?.referenceFrame ||
      ''
    ).toLowerCase();
    const matchedPoi = assetCatalog?.pois.find(
      (p) =>
        locationText.includes(p.id.toLowerCase()) ||
        locationText.includes(p.name.toLowerCase()),
    );
    if (matchedPoi) {
      openPoiInDetailedView(matchedPoi.id);
    } else {
      setActiveView('detailed');
    }
  };

  const annunciatorItems = ann
    ? [
        { label: 'PWR', val: ann.pwr },
        { label: 'WPN', val: ann.wpn },
        { label: 'THR', val: ann.thr },
        { label: 'SHLD', val: ann.shld },
        { label: 'COOL', val: ann.cool },
        { label: 'QDRV', val: ann.qdrv },
        { label: 'RADR', val: ann.radr },
        { label: 'PROX', val: ann.prox },
        { label: 'HIT', val: ann.hit },
        { label: 'MISL', val: ann.misl },
      ]
    : [];

  return (
    <div className="p-4 space-y-4 overflow-y-auto h-full">
      {/* Pilot Summary Header */}
      <div className="rounded-lg bg-slate-950/65 border border-sky-400/20 p-3 space-y-2">
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="text-sm font-bold text-slate-100">
              {pilot.callsign}
            </div>
            <div className="text-xs text-sky-300">
              {st?.shipName || 'No Active Vessel'}
            </div>
          </div>
          <span className="text-[10px] mono-telemetry text-slate-400">
            Seen {formatRelativeTime(pilot.lastSeenMs)}
          </span>
        </div>

        <div className="grid grid-cols-2 gap-2 pt-1 text-[11px] mono-telemetry">
          <div className="text-slate-400">
            Locomotion:{' '}
            <span className="text-slate-200">{st?.locomotion || '—'}</span>
          </div>
          <div className="text-slate-400 text-right">
            Radar Alt:{' '}
            <span className="text-slate-200">
              {formatAltitude(pos?.radarAltitude)}
            </span>
          </div>
          <div className="text-slate-400">
            Speed:{' '}
            <span className="text-slate-200">{formatSpeed(pos?.speed)}</span>
          </div>
          <div className="text-slate-400 text-right">
            Boost:{' '}
            <span className="text-slate-200">
              {st?.fuel ? `${Math.round(clampPercent(st.fuel.boostReserves))}%` : '—'}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2 pt-2 border-t border-slate-800/80">
          <button
            type="button"
            onClick={() => setActiveView('simple')}
            className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-md bg-sky-500/15 hover:bg-sky-500/25 border border-sky-400/35 px-2.5 py-1.5 text-[11px] font-semibold text-sky-200 transition-colors cursor-pointer"
          >
            <Compass className="w-3.5 h-3.5" />
            Simple Map
          </button>
          <button
            type="button"
            onClick={handleJumpDetailed}
            className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-md bg-slate-800/90 hover:bg-slate-700/90 border border-slate-600/60 px-2.5 py-1.5 text-[11px] font-semibold text-slate-200 transition-colors cursor-pointer"
          >
            <Box className="w-3.5 h-3.5" />
            Detailed Map
          </button>
        </div>
      </div>

      {/* Shield Faces */}
      <section className="space-y-2">
        <div className="flex items-center justify-between text-[11px] uppercase tracking-wider font-semibold text-slate-300">
          <span className="inline-flex items-center gap-1.5">
            <Shield className="w-3.5 h-3.5 text-sky-400" />
            Shield Faces
          </span>
          <span className="mono-telemetry text-sky-300">
            {ship ? `${Math.round(clampPercent(ship.shieldLevel))}% AVG` : '—'}
          </span>
        </div>

        {ship && ship.shieldFaces.length > 0 ? (
          <div className="grid grid-cols-2 gap-2">
            {ship.shieldFaces.map((faceVal, idx) => {
              const pct = clampPercent(faceVal);
              const label = SHIELD_FACE_LABELS[idx] ?? `Face ${idx + 1}`;
              return (
                <div
                  key={label}
                  className="rounded-md bg-slate-950/60 border border-slate-800 px-2.5 py-1.5 space-y-1"
                >
                  <div className="flex justify-between text-[10px] mono-telemetry">
                    <span className="text-slate-400">{label}</span>
                    <span className="text-slate-200 font-semibold">
                      {Math.round(pct)}%
                    </span>
                  </div>
                  <div className="h-1.5 rounded-full bg-slate-900 overflow-hidden">
                    <div
                      className={`h-full ${pct <= 25 ? 'bg-red-500' : 'bg-sky-400'}`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="text-[11px] text-slate-500 rounded-md border border-slate-800/70 px-3 py-2">
            No shield face data reported.
          </div>
        )}
      </section>

      {/* Ordnance & Countermeasures */}
      <section className="space-y-2">
        <div className="flex items-center gap-1.5 text-[11px] uppercase tracking-wider font-semibold text-slate-300">
          <Crosshair className="w-3.5 h-3.5 text-amber-400" />
          Ammo & Countermeasures
        </div>

        {ammo ? (
          <div className="rounded-lg bg-slate-950/60 border border-slate-800 p-2.5 space-y-2 text-[11px] mono-telemetry">
            <div className="grid grid-cols-5 gap-1.5 text-center">
              {[
                { label: 'ALL', val: ammo.overall },
                { label: 'GUN', val: ammo.guns },
                { label: 'MSL', val: ammo.missiles },
                { label: 'TRP', val: ammo.torpedoes },
                { label: 'BMB', val: ammo.bombs },
              ].map((item) => (
                <div
                  key={item.label}
                  className="rounded bg-slate-900/80 border border-slate-800 py-1 px-1"
                >
                  <div className="text-[9px] text-slate-500">{item.label}</div>
                  <div className={`font-semibold truncate ${ammoTone(item.val)}`}>
                    {item.val || '—'}
                  </div>
                </div>
              ))}
            </div>
            <div className="flex items-center justify-between pt-1 border-t border-slate-800/80 text-slate-300">
              <span>
                Decoys:{' '}
                <strong className="text-sky-300">{ammo.decoyCount}</strong>
              </span>
              <span>
                Noise:{' '}
                <strong className="text-sky-300">{ammo.noiseCount}</strong>
              </span>
            </div>
          </div>
        ) : (
          <div className="text-[11px] text-slate-500 rounded-md border border-slate-800/70 px-3 py-2">
            No ammo telemetry reported.
          </div>
        )}
      </section>

      {/* Annunciator Matrix */}
      {annunciatorItems.length > 0 && (
        <section className="space-y-2">
          <div className="text-[11px] uppercase tracking-wider font-semibold text-slate-300">
            Annunciator Matrix
          </div>
          <div className="grid grid-cols-5 gap-1.5">
            {annunciatorItems.map((item) => {
              const state = isAnnunciatorActive(item.val);
              return (
                <div
                  key={item.label}
                  title={`${item.label}: ${item.val}`}
                  className={`rounded border px-1.5 py-1 text-center text-[10px] font-bold mono-telemetry ${
                    state === 'major'
                      ? 'bg-red-500/20 text-red-200 border-red-500/60'
                      : state === 'minor'
                        ? 'bg-amber-500/20 text-amber-200 border-amber-500/50'
                        : 'bg-slate-950/60 text-slate-400 border-slate-800'
                  }`}
                >
                  {item.label}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* UEC & Coordinates */}
      <section className="rounded-lg bg-slate-950/60 border border-slate-800 p-2.5 space-y-1.5 text-[11px] mono-telemetry">
        <div className="flex items-center justify-between">
          <span className="inline-flex items-center gap-1.5 text-slate-400">
            <Coins className="w-3.5 h-3.5 text-amber-400" />
            aUEC Balance
          </span>
          <span className="font-bold text-amber-300">
            {typeof st?.uecBalance === 'number'
              ? `${st.uecBalance.toLocaleString()} aUEC`
              : '—'}
          </span>
        </div>
        {pos?.coords && (
          <div className="text-[10px] text-slate-400 pt-1 border-t border-slate-800/80 break-all">
            XYZ: {pos.coords.x.toFixed(1)}, {pos.coords.y.toFixed(1)},{' '}
            {pos.coords.z.toFixed(1)}
          </div>
        )}
      </section>

      {/* Extra Metadata */}
      {extraEntries.length > 0 && (
        <section className="space-y-1.5">
          <div className="flex items-center gap-1.5 text-[11px] uppercase tracking-wider font-semibold text-slate-300">
            <Sparkles className="w-3.5 h-3.5 text-sky-400" />
            Extra Telemetry
          </div>
          <div className="rounded-lg bg-slate-950/60 border border-slate-800 divide-y divide-slate-800/80 text-[11px]">
            {extraEntries.map(([k, v]) => (
              <div
                key={k}
                className="flex items-center justify-between gap-2 px-2.5 py-1.5"
              >
                <span className="text-slate-400 truncate">{k}</span>
                <span className="mono-telemetry text-slate-200 text-right break-all">
                  {v}
                </span>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

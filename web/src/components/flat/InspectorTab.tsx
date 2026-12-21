import {
  AlertTriangle,
  Box,
  Compass,
  Coins,
  Crosshair,
  Fuel,
  Gauge,
  HeartPulse,
  Info,
  Shield,
  UserCheck,
} from 'lucide-react';
import type { PilotState } from '../../store/fleetStore';
import { useViewStore } from '../../store/viewStore';
import {
  ammoLevelMeta,
  clampPercent,
  formatRelativeTime,
  integrityBarClass,
  isAnnunciatorActive,
} from './telemetryHelpers';
import {
  ActorBodyDiagram,
  AttitudeHeadingWidget,
  ShieldSchematic,
} from './TelemetryVisuals';

interface InspectorTabProps {
  pilot: PilotState | null;
}

export function InspectorTab({ pilot }: InspectorTabProps) {
  const { setActiveView, openPoiInDetailedView, assetCatalog } = useViewStore();

  if (!pilot) {
    return (
      <div className="h-full flex flex-col items-center justify-center text-center p-6 text-[#85858b] space-y-2">
        <UserCheck className="w-8 h-8 text-[#85858b]" />
        <p className="text-xs font-medium text-[#ededed]">No pilot selected</p>
        <p className="text-[11px] max-w-60 text-[#a1a1a6]">
          Select any pilot card to inspect shields, attitude, medical status, ordnance, and annunciators
        </p>
      </div>
    );
  }

  const st = pilot.status;
  const pos = pilot.position;
  const ship = st?.shipHealth ?? null;
  const actor = st?.actorHealth ?? null;
  const fuel = st?.fuel ?? null;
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

  const threatPills: { label: string; major: boolean }[] = [];
  if (ann?.missileIncoming) {
    threatPills.push({ label: 'MISSILE INCOMING', major: true });
  }
  if (ann?.missileLock) {
    threatPills.push({ label: 'MISSILE LOCK', major: true });
  }
  if (ann?.radarLock) {
    threatPills.push({ label: 'RADAR LOCK', major: false });
  }

  return (
    <div className="p-4 space-y-4 overflow-y-auto h-full">
      {/* Pilot Summary Header */}
      <div className="rounded-lg bg-[#141415] border border-white/[0.08] p-3 space-y-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="text-sm font-semibold text-[#ededed] truncate">
              {pilot.callsign}
            </div>
            <div className="text-xs text-[#a1a1a6] truncate">
              {st?.shipName || 'No active vessel'}
              {st?.shipClass ? (
                <span className="text-[#85858b] font-normal">
                  {' '}
                  · {st.shipClass}
                </span>
              ) : null}
            </div>
          </div>
          <span className="text-[11px] mono-telemetry text-[#85858b] shrink-0">
            {formatRelativeTime(pilot.lastSeenMs)}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1 text-[11px] mono-telemetry">
          {st?.locomotion && (
            <span className="px-1.5 py-0.5 rounded bg-[#232325] border border-white/[0.08] text-[#a1a1a6]">
              {st.locomotion}
            </span>
          )}
          {st?.masterMode && (
            <span className="px-1.5 py-0.5 rounded bg-[#232325] border border-white/[0.08] text-[#ededed]">
              {st.masterMode}
            </span>
          )}
          {st?.crewRole && (
            <span className="px-1.5 py-0.5 rounded bg-[#232325] border border-white/[0.08] text-[#a1a1a6]">
              {st.crewRole}
            </span>
          )}
          {st?.qdrvSpooled && (
            <span className="px-1.5 py-0.5 rounded bg-sky-500/20 border border-sky-400/45 text-sky-300 font-medium">
              QT spooled
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 pt-2 border-t border-white/[0.08]">
          <button
            type="button"
            onClick={() => setActiveView('simple')}
            className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-md bg-sky-500/15 hover:bg-sky-500/25 border border-sky-400/40 px-2 py-1.5 text-[11px] font-medium text-sky-300 transition-colors cursor-pointer"
          >
            <Compass className="w-3.5 h-3.5" />
            Simple Map
          </button>
          <button
            type="button"
            onClick={handleJumpDetailed}
            className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-md bg-[#232325] hover:bg-[#2a2a2d] border border-white/[0.08] px-2 py-1.5 text-[11px] font-medium text-[#ededed] transition-colors cursor-pointer"
          >
            <Box className="w-3.5 h-3.5" />
            Detailed Map
          </button>
        </div>
      </div>

      {/* Flight Attitude & Kinematics */}
      <section className="space-y-2">
        <div className="flex items-center justify-between text-xs font-medium text-[#a1a1a6]">
          <span className="inline-flex items-center gap-1.5">
            <Gauge className="w-3.5 h-3.5 text-[#85858b]" />
            Flight attitude
          </span>
          <span className="mono-telemetry text-[11px] text-[#85858b] truncate max-w-40">
            {st?.location || pos?.referenceFrame || 'No frame'}
          </span>
        </div>

        <AttitudeHeadingWidget
          aim={pos?.aimDirection}
          speed={pos?.speed}
          altitude={pos?.altitude}
          radarAltitude={pos?.radarAltitude}
          isLanded={pos?.isLanded}
          boostReserves={fuel?.boostReserves}
        />
      </section>

      {/* Ship Shield & Integrity Schematic */}
      <section className="space-y-2">
        <div className="flex items-center justify-between text-xs font-medium text-[#a1a1a6]">
          <span className="inline-flex items-center gap-1.5">
            <Shield className="w-3.5 h-3.5 text-[#85858b]" />
            Shields & hull
          </span>
          <span className="mono-telemetry text-[11px] text-[#ededed]">
            {ship ? `${Math.round(clampPercent(ship.shieldLevel))}% avg` : '—'}
          </span>
        </div>

        {ship ? (
          <ShieldSchematic ship={ship} />
        ) : (
          <div className="text-[11px] text-[#85858b] rounded-md border border-white/[0.08] px-3 py-2">
            No ship integrity or shield face data reported
          </div>
        )}
      </section>

      {/* Actor Medical Diagram */}
      <section className="space-y-2">
        <div className="flex items-center justify-between text-xs font-medium text-[#a1a1a6]">
          <span className="inline-flex items-center gap-1.5">
            <HeartPulse className="w-3.5 h-3.5 text-[#85858b]" />
            Pilot medical
          </span>
          <span className="mono-telemetry text-[11px] text-[#ededed]">
            {actor ? `${Math.round(clampPercent(actor.health))}% HP` : '—'}
          </span>
        </div>

        {actor ? (
          <ActorBodyDiagram actor={actor} />
        ) : (
          <div className="text-[11px] text-[#85858b] rounded-md border border-white/[0.08] px-3 py-2">
            No actor health telemetry reported
          </div>
        )}
      </section>

      {/* Propellant / Fuel Gauges */}
      {fuel && (
        <section className="space-y-2">
          <div className="flex items-center gap-1.5 text-xs font-medium text-[#a1a1a6]">
            <Fuel className="w-3.5 h-3.5 text-[#85858b]" />
            Propellant reserves
          </div>
          <div className="grid grid-cols-3 gap-2 rounded-lg bg-[#141415] border border-white/[0.08] p-3 text-[11px] mono-telemetry">
            {[
              { label: 'H2', val: clampPercent(fuel.hydrogen), nominal: 'bg-sky-400' },
              { label: 'QT', val: clampPercent(fuel.quantum), nominal: 'bg-amber-400' },
              { label: 'BST', val: clampPercent(fuel.boostReserves), nominal: 'bg-sky-400' },
            ].map((item) => (
              <div key={item.label} className="space-y-1">
                <div className="flex justify-between">
                  <span className="text-[#85858b]">{item.label}</span>
                  <span className="text-[#ededed] font-medium">
                    {Math.round(item.val)}%
                  </span>
                </div>
                <div className="h-2 rounded-full bg-[#232325] overflow-hidden border border-white/[0.08]">
                  <div
                    className={`h-full transition-[width] duration-300 ${integrityBarClass(item.val, item.nominal)}`}
                    style={{ width: `${item.val}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Ordnance & Countermeasures */}
      <section className="space-y-2">
        <div className="flex items-center gap-1.5 text-xs font-medium text-[#a1a1a6]">
          <Crosshair className="w-3.5 h-3.5 text-[#85858b]" />
          Ammo & countermeasures
        </div>

        {ammo ? (
          <div className="rounded-lg bg-[#141415] border border-white/[0.08] p-3 space-y-2 text-[11px] mono-telemetry">
            <div className="grid grid-cols-5 gap-1 text-center">
              {[
                { label: 'ALL', val: ammo.overall },
                { label: 'GUN', val: ammo.guns },
                { label: 'MSL', val: ammo.missiles },
                { label: 'TRP', val: ammo.torpedoes },
                { label: 'BMB', val: ammo.bombs },
              ].map((item) => {
                const meta = ammoLevelMeta(item.val);
                return (
                  <div
                    key={item.label}
                    title={`${item.label}: ${item.val || 'Unknown'}`}
                    className="rounded bg-[#232325] border border-white/[0.08] py-1 px-1 space-y-1"
                  >
                    <div className="text-[11px] text-[#85858b]">{item.label}</div>
                    <div className={`font-medium truncate ${meta.textClass}`}>
                      {meta.label}
                    </div>
                    <div className="h-1 w-full rounded-full bg-[#141415] overflow-hidden">
                      <div
                        className={`h-full transition-[width] duration-300 ${meta.barClass}`}
                        style={{ width: `${meta.pct}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="grid grid-cols-2 gap-2 pt-2 border-t border-white/[0.08]">
              <div className="flex items-center justify-between rounded bg-[#232325] border border-white/[0.08] px-2 py-1">
                <span className="text-[#85858b]">Decoys</span>
                <span className="text-[#ededed] font-medium text-xs">
                  {ammo.decoyCount}
                </span>
              </div>
              <div className="flex items-center justify-between rounded bg-[#232325] border border-white/[0.08] px-2 py-1">
                <span className="text-[#85858b]">Noise</span>
                <span className="text-[#ededed] font-medium text-xs">
                  {ammo.noiseCount}
                </span>
              </div>
            </div>
          </div>
        ) : (
          <div className="text-[11px] text-[#85858b] rounded-md border border-white/[0.08] px-3 py-2">
            No ammo telemetry reported
          </div>
        )}
      </section>

      {/* Annunciator Matrix */}
      {(annunciatorItems.length > 0 || threatPills.length > 0) && (
        <section className="space-y-2">
          <div className="text-xs font-medium text-[#a1a1a6]">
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

          {annunciatorItems.length > 0 && (
            <div className="grid grid-cols-5 gap-1">
              {annunciatorItems.map((item) => {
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
                          : 'bg-[#141415] text-[#85858b] border-white/[0.08]'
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
          )}
        </section>
      )}

      {/* UEC & Coordinates */}
      <section className="rounded-lg bg-[#141415] border border-white/[0.08] p-3 space-y-1 text-[11px] mono-telemetry">
        <div className="flex items-center justify-between">
          <span className="inline-flex items-center gap-1.5 text-[#85858b]">
            <Coins className="w-3.5 h-3.5" />
            aUEC balance
          </span>
          <span className="font-medium text-[#ededed]">
            {typeof st?.uecBalance === 'number'
              ? `${st.uecBalance.toLocaleString()} aUEC`
              : '—'}
          </span>
        </div>
        {pos?.coords && (
          <div className="text-[11px] text-[#85858b] pt-1 border-t border-white/[0.08] break-all">
            XYZ: {pos.coords.x.toFixed(1)}, {pos.coords.y.toFixed(1)},{' '}
            {pos.coords.z.toFixed(1)}
          </div>
        )}
      </section>

      {/* Extra Metadata */}
      {extraEntries.length > 0 && (
        <section className="space-y-1.5">
          <div className="flex items-center gap-1.5 text-xs font-medium text-[#a1a1a6]">
            <Info className="w-3.5 h-3.5 text-[#85858b]" />
            Extra telemetry
          </div>
          <div className="rounded-lg bg-[#141415] border border-white/[0.08] divide-y divide-white/[0.08] text-[11px]">
            {extraEntries.map(([k, v]) => (
              <div
                key={k}
                className="flex items-center justify-between gap-2 px-3 py-1.5"
              >
                <span className="text-[#85858b] truncate">{k}</span>
                <span className="mono-telemetry text-[#ededed] text-right break-all">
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

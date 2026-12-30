import {
  AlertTriangle,
  Box,
  Compass,
  Coins,
  Crosshair,
  EyeOff,
  Fuel,
  Gauge,
  HeartPulse,
  Info,
  Server,
  Shield,
  UserCheck,
  WifiOff,
} from 'lucide-react';
import { excludePilot } from '../../api/fleet';
import { useAuthStore } from '../../store/authStore';
import { getPilotShard, useFleetStore, type PilotState } from '../../store/fleetStore';
import { useReplayStore } from '../../store/replayStore';
import { formatShardTooltip, getShardColor } from '../../store/shardColors';
import { useViewStore } from '../../store/viewStore';

const SQUAD_ROLE_PRESETS = [
  'Lead',
  'Point',
  'Recon',
  'Overwatch',
  'Medic',
  'Breacher',
  'Engineer',
] as const;
import {
  ammoLevelMeta,
  clampPercent,
  formatRelativeTime,
  integrityBarClass,
  isAnnunciatorActive,
  isPilotOnFoot,
} from './telemetryHelpers';
import {
  ActorBodyDiagram,
  AttitudeHeadingWidget,
  ShieldSchematic,
} from './TelemetryVisuals';

interface InspectorTabProps {
  pilot: PilotState | null;
  datalinkOffline?: boolean;
}

export function InspectorTab({ pilot, datalinkOffline = false }: InspectorTabProps) {
  const { setActiveView, openPoiInDetailedView, assetCatalog } = useViewStore();
  const squadRoles = useFleetStore((s) => s.squadRoles);
  const setSquadRole = useFleetStore((s) => s.setSquadRole);
  const setExcludedPilotIds = useFleetStore((s) => s.setExcludedPilotIds);
  const shards = useFleetStore((s) => s.shards);
  const user = useAuthStore((s) => s.user);
  const replayMode = useReplayStore((s) => s.mode);
  const isAdminLive = user?.role === 'Admin' && replayMode === 'live';

  if (!pilot) {
    return (
      <div className="h-full flex flex-col items-center justify-center text-center p-6 text-[#64748b] space-y-2">
        <UserCheck className="w-8 h-8 text-[#64748b]" />
        <p className="text-xs font-medium text-[#f1f5f9]">No pilot selected</p>
        <p className="text-[11px] max-w-60 text-[#94a3b8]">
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
  const extraEntries = st?.extra
    ? Object.entries(st.extra).sort(([a], [b]) => a.localeCompare(b))
    : [];
  const isOnFoot = isPilotOnFoot(pilot);
  const showVehicleSections = !isOnFoot;
  const assignedRole =
    squadRoles[pilot.callsign.trim().toLowerCase()] ?? '';
  const shard = getPilotShard(pilot.pilotId, shards);
  const shardColor = shard ? getShardColor(shard.colorIndex) : null;
  const serverFps = st?.extra?.server_fps ?? null;

  const handleExclude = async () => {
    try {
      const res = await excludePilot(pilot.pilotId);
      setExcludedPilotIds(res.excludedPilotIds);
    } catch {
      // ignore; WS state remains authoritative
    }
  };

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
      {datalinkOffline && (
        <div className="rounded-lg overflow-hidden border border-amber-400/65 bg-amber-400/15">
          <div className="h-1.5 w-full datalink-offline-bar" />
          <div className="datalink-offline-sweep px-3 py-2 flex items-center justify-between gap-2 text-[11px] font-mono text-amber-100">
            <span className="inline-flex items-center gap-1.5 font-bold text-amber-200">
              <span className="w-1.5 h-1.5 rounded-full bg-amber-300 animate-pulse" />
              <WifiOff className="w-3.5 h-3.5 text-amber-300 shrink-0" />
              DATALINK OFFLINE
            </span>
            <span className="text-amber-200 text-[10.5px] font-medium">
              last seen {formatRelativeTime(pilot.lastTelemetryAtMs)}
            </span>
          </div>
        </div>
      )}

      {/* Pilot Summary Header */}
      <div className="rounded-lg bg-[#0e1015] border border-white/[0.08] p-3 space-y-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="text-sm font-semibold text-[#f1f5f9] truncate">
              {pilot.callsign}
            </div>
            <div className="text-xs text-[#94a3b8] truncate">
              {st?.shipName || 'No active vessel'}
              {st?.shipClass ? (
                <span className="text-[#64748b] font-normal">
                  {' '}
                  · {st.shipClass}
                </span>
              ) : null}
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {isAdminLive && (
              <button
                type="button"
                onClick={() => void handleExclude()}
                title="Exclude pilot from operation & future recordings"
                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#171a22] hover:bg-amber-500/15 border border-white/[0.08] hover:border-amber-400/35 text-[10.5px] font-medium text-[#94a3b8] hover:text-amber-200 transition-colors cursor-pointer"
              >
                <EyeOff className="w-3 h-3" />
                Exclude
              </button>
            )}
            <span className="text-[11px] mono-telemetry text-[#64748b]">
              {formatRelativeTime(pilot.lastSeenMs)}
            </span>
          </div>
        </div>

        {(shard || serverFps) && (
          <div className="flex flex-wrap items-center gap-1.5 text-[11px] mono-telemetry">
            {shard && shardColor && (
              <span
                title={formatShardTooltip(shard)}
                className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border font-medium ${shardColor.badge}`}
              >
                <span className={`w-1.5 h-1.5 rounded-full ${shardColor.dot}`} />
                Shard {shard.label}
                {shard.region ? ` · ${shard.region}` : ''}
                {shard.shardName ? ` (${shard.shardName})` : ''}
              </span>
            )}
            {serverFps && (
              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#171a22] border border-white/[0.08] text-[#94a3b8]">
                <Server className="w-2.5 h-2.5 text-[#64748b]" />
                {serverFps} sFPS
              </span>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-1 text-[11px] mono-telemetry">
          {st?.locomotion && (
            <span className="px-1.5 py-0.5 rounded bg-[#171a22] border border-white/[0.08] text-[#94a3b8]">
              {st.locomotion}
            </span>
          )}
          {st?.masterMode && (
            <span className="px-1.5 py-0.5 rounded bg-[#171a22] border border-white/[0.08] text-[#f1f5f9]">
              {st.masterMode}
            </span>
          )}
          {st?.crewRole && (
            <span className="px-1.5 py-0.5 rounded bg-[#171a22] border border-white/[0.08] text-[#94a3b8]">
              {st.crewRole}
            </span>
          )}
          {st?.qdrvSpooled && st?.masterMode !== 'SCM' && (
            <span className="px-1.5 py-0.5 rounded bg-sky-500/20 border border-sky-400/45 text-sky-300 font-medium">
              QT spooled
            </span>
          )}
          {assignedRole && (
            <span className="px-1.5 py-0.5 rounded bg-teal-500/15 border border-teal-400/35 text-teal-300 font-medium">
              {assignedRole}
            </span>
          )}
        </div>

        {/* Admin-assigned ORB Squad Role */}
        <div className="flex items-center gap-2 pt-2 border-t border-white/[0.08]">
          <label
            htmlFor="inspector-squad-role"
            className="text-[11px] text-[#64748b] shrink-0"
          >
            Squad role
          </label>
          <select
            id="inspector-squad-role"
            value={assignedRole}
            onChange={(e) => setSquadRole(pilot.callsign, e.target.value)}
            className="flex-1 min-w-0 rounded-md bg-[#12141a] border border-white/[0.09] focus:border-sky-400/55 px-2 py-1 text-[11px] text-[#f1f5f9] cursor-pointer"
          >
            <option value="">None (auto)</option>
            {SQUAD_ROLE_PRESETS.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>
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
            className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-md bg-[#171a22] hover:bg-[#2a2a2d] border border-white/[0.08] px-2 py-1.5 text-[11px] font-medium text-[#f1f5f9] transition-colors cursor-pointer"
          >
            <Box className="w-3.5 h-3.5" />
            Detailed Map
          </button>
        </div>
      </div>

      {/* On-Foot / EVA: strictly ActorFrame data; vehicle sections appear automatically when seated */}
      {!showVehicleSections ? (
        <section className="space-y-2">
          {st?.shipName && (
            <div className="rounded-lg bg-[#0e1015] border border-white/[0.07] px-3 py-2 flex items-center justify-between text-[11px] mono-telemetry">
              <span className="text-[#64748b]">Parked ship</span>
              <span className="text-[#cbd5e1] truncate ml-2">
                {st.shipName}
                {ship ? ` · ${Math.round(clampPercent(ship.hull))}% hull` : ''}
              </span>
            </div>
          )}

          <div className="flex items-center justify-between text-xs font-medium text-[#94a3b8]">
            <span className="inline-flex items-center gap-1.5">
              <HeartPulse className="w-3.5 h-3.5 text-[#64748b]" />
              Pilot medical
            </span>
            <span className="mono-telemetry text-[11px] text-[#f1f5f9]">
              {actor ? `${Math.round(clampPercent(actor.health))}% HP` : '—'}
            </span>
          </div>

          {actor ? (
            <ActorBodyDiagram actor={actor} />
          ) : (
            <div className="text-[11px] text-[#64748b] rounded-md border border-white/[0.08] px-3 py-2">
              No actor health telemetry reported
            </div>
          )}
        </section>
      ) : (
        <>
      {/* Flight Attitude & Kinematics */}
      <section className="space-y-2">
        <div className="flex items-center justify-between text-xs font-medium text-[#94a3b8]">
          <span className="inline-flex items-center gap-1.5">
            <Gauge className="w-3.5 h-3.5 text-[#64748b]" />
            Flight attitude
          </span>
          <span className="mono-telemetry text-[11px] text-[#64748b] truncate max-w-40">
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
        <div className="flex items-center justify-between text-xs font-medium text-[#94a3b8]">
          <span className="inline-flex items-center gap-1.5">
            <Shield className="w-3.5 h-3.5 text-[#64748b]" />
            Shields & hull
          </span>
          <span className="mono-telemetry text-[11px] text-[#f1f5f9]">
            {ship ? `${Math.round(clampPercent(ship.shieldLevel))}% avg` : '—'}
          </span>
        </div>

        {ship ? (
          <ShieldSchematic ship={ship} />
        ) : (
          <div className="text-[11px] text-[#64748b] rounded-md border border-white/[0.08] px-3 py-2">
            No ship integrity or shield face data reported
          </div>
        )}
      </section>

      {/* Actor Medical Diagram */}
      <section className="space-y-2">
        <div className="flex items-center justify-between text-xs font-medium text-[#94a3b8]">
          <span className="inline-flex items-center gap-1.5">
            <HeartPulse className="w-3.5 h-3.5 text-[#64748b]" />
            Pilot medical
          </span>
          <span className="mono-telemetry text-[11px] text-[#f1f5f9]">
            {actor ? `${Math.round(clampPercent(actor.health))}% HP` : '—'}
          </span>
        </div>

        {actor ? (
          <ActorBodyDiagram actor={actor} />
        ) : (
          <div className="text-[11px] text-[#64748b] rounded-md border border-white/[0.08] px-3 py-2">
            No actor health telemetry reported
          </div>
        )}
      </section>
        </>
      )}

      {/* Propellant / Fuel Gauges (only when seated in a vehicle) */}
      {showVehicleSections && fuel && (
        <section className="space-y-2">
          <div className="flex items-center gap-1.5 text-xs font-medium text-[#94a3b8]">
            <Fuel className="w-3.5 h-3.5 text-[#64748b]" />
            Propellant reserves
          </div>
          <div className="grid grid-cols-3 gap-2 rounded-lg bg-[#0e1015] border border-white/[0.08] p-3 text-[11px] mono-telemetry">
            {[
              { label: 'H2', val: fuel.hydrogen, nominal: 'bg-sky-400' },
              { label: 'QT', val: fuel.quantum, nominal: 'bg-amber-400' },
              { label: 'BST', val: fuel.boostReserves, nominal: 'bg-sky-400' },
            ].map((item) => (
              <div key={item.label} className="space-y-1">
                <div className="flex justify-between">
                  <span className="text-[#64748b]">{item.label}</span>
                  <span className="text-[#f1f5f9] font-medium">
                    {item.val === null ? '—' : `${Math.round(clampPercent(item.val))}%`}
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
      )}

      {/* Ordnance & Countermeasures (Vehicle only) */}
      {showVehicleSections && (
      <section className="space-y-2">
        <div className="flex items-center gap-1.5 text-xs font-medium text-[#94a3b8]">
          <Crosshair className="w-3.5 h-3.5 text-[#64748b]" />
          Ammo & countermeasures
        </div>

        {ammo ? (
          (() => {
            const ammoBuckets = [
              { label: 'ALL', val: ammo.overall },
              { label: 'GUN', val: ammo.guns },
              { label: 'MSL', val: ammo.missiles },
              { label: 'TRP', val: ammo.torpedoes },
              { label: 'BMB', val: ammo.bombs },
            ];
            const hasWeaponAmmo = ammoBuckets.some(
              (b) => ammoLevelMeta(b.val).label !== '—',
            );
            return (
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
                    <div className="text-[11px] text-[#64748b]">{item.label}</div>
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
            <div className={`grid grid-cols-2 gap-2${hasWeaponAmmo ? ' pt-2 border-t border-white/[0.08]' : ''}`}>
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
            );
          })()
        ) : (
          <div className="text-[11px] text-[#64748b] rounded-md border border-white/[0.08] px-3 py-2">
            No ammo telemetry reported
          </div>
        )}
      </section>
      )}

      {/* Annunciator Matrix (VehicleAnnunciator — only exists on VehicleState, never on ActorFrame) */}
      {showVehicleSections && (annunciatorItems.length > 0 || threatPills.length > 0) && (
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
          )}
        </section>
      )}

      {/* UEC & Coordinates */}
      <section className="rounded-lg bg-[#0e1015] border border-white/[0.08] p-3 space-y-1 text-[11px] mono-telemetry">
        <div className="flex items-center justify-between">
          <span className="inline-flex items-center gap-1.5 text-[#64748b]">
            <Coins className="w-3.5 h-3.5" />
            aUEC balance
          </span>
          <span className="font-medium text-[#f1f5f9]">
            {typeof st?.uecBalance === 'number'
              ? `${st.uecBalance.toLocaleString()} aUEC`
              : '—'}
          </span>
        </div>
        {pos?.coords && (
          <div className="text-[11px] text-[#64748b] pt-1 border-t border-white/[0.08] break-all">
            XYZ: {pos.coords.x.toFixed(1)}, {pos.coords.y.toFixed(1)},{' '}
            {pos.coords.z.toFixed(1)}
          </div>
        )}
      </section>

      {/* Extra Metadata */}
      {extraEntries.length > 0 && (
        <section className="space-y-1.5">
          <div className="flex items-center gap-1.5 text-xs font-medium text-[#94a3b8]">
            <Info className="w-3.5 h-3.5 text-[#64748b]" />
            Extra telemetry
          </div>
          <div className="rounded-lg bg-[#0e1015] border border-white/[0.08] divide-y divide-white/[0.08] text-[11px]">
            {extraEntries.map(([k, v]) => (
              <div
                key={k}
                className="flex items-center justify-between gap-2 px-3 py-1.5"
              >
                <span className="text-[#64748b] truncate">{k}</span>
                <span className="mono-telemetry text-[#f1f5f9] text-right break-all">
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

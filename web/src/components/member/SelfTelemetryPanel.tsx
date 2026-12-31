import { useEffect, useState } from 'react';
import type { WsEnvelope } from '../../types/telemetry';
import {
  Activity,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Code2,
  Gauge,
  HeartPulse,
  MapPin,
  Radio,
  Shield,
  ShieldAlert,
  WifiOff,
} from 'lucide-react';
import {
  SelfTelemetryWsClient,
  type WsConnectionStatus,
} from '../../api/wsClient';
import {
  clampPercent,
  DATALINK_OFFLINE_AFTER_MS,
  formatRelativeTime,
  getShieldLevel,
  isFeedOff,
  isPilotOnFoot,
  parseVehicleInstance,
} from '../flat/telemetryHelpers';
import {
  AmmoSection,
  AnnunciatorsSection,
  BalanceCoordsSection,
  ExtraTelemetrySection,
  FuelSection,
} from '../flat/TelemetrySections';
import {
  ActorBodyDiagram,
  AttitudeHeadingWidget,
  ShieldSchematic,
} from '../flat/TelemetryVisuals';
import {
  getFeedState,
  INITIAL_SELF_TELEMETRY_STATE,
  reduceSelfTelemetryEnvelope,
  type FeedState,
  type SelfTelemetryState,
} from './selfTelemetryState';

const FLUSH_MS = 50; // like the fleet store: one redraw for packets that arrive together

const FEED_LABELS: Record<FeedState, string> = {
  unknown: 'Unknown',
  ok: 'OK',
  off: 'Switched off',
  stopped: 'Stopped',
  none: 'No data yet',
};

function FeedTile({
  label,
  feed,
  packets,
}: {
  label: string;
  feed: FeedState;
  packets: number;
}) {
  const tone =
    feed === 'ok'
      ? 'text-emerald-300'
      : feed === 'stopped'
        ? 'text-amber-300'
        : 'text-[#64748b]';
  return (
    <div className="rounded-lg bg-[#0e1015] border border-white/[0.08] px-3 py-2 space-y-0.5">
      <div className="text-[10px] text-[#64748b] uppercase tracking-wider">
        {label}
      </div>
      <div className={`font-medium truncate ${tone}`}>
        {FEED_LABELS[feed]}
        {feed === 'ok' && packets > 0 ? ` (${packets})` : ''}
      </div>
    </div>
  );
}

export function SelfTelemetryPanel() {
  const [wsStatus, setWsStatus] = useState<WsConnectionStatus>('disconnected');
  const [state, setState] = useState<SelfTelemetryState>(
    INITIAL_SELF_TELEMETRY_STATE,
  );
  const [showRawJson, setShowRawJson] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    let queued: { env: WsEnvelope; atMs: number }[] = [];
    let flushTimer: number | undefined;
    const client = new SelfTelemetryWsClient({
      onStatusChange: setWsStatus,
      onEnvelope: (env) => {
        queued.push({ env, atMs: Date.now() });
        flushTimer ??= window.setTimeout(() => {
          const batch = queued;
          queued = [];
          flushTimer = undefined;
          setState((prev) =>
            batch.reduce(
              (s, { env: e, atMs }) => reduceSelfTelemetryEnvelope(s, e, atMs),
              prev,
            ),
          );
        }, FLUSH_MS);
      },
    });
    client.start();
    return () => {
      window.clearTimeout(flushTimer);
      client.stop();
    };
  }, []);

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 2_000);
    return () => window.clearInterval(id);
  }, []);

  const pilot = state.pilot;
  const st = pilot?.status ?? null;
  const pos = pilot?.position ?? null;
  const ship = st?.shipHealth ?? null;
  const shieldLevel = getShieldLevel(ship);
  const actor = st?.actorHealth ?? null;
  const fuel = st?.fuel ?? null;
  const ammo = st?.ammo ?? null;
  const ann = st?.annunciators ?? null;

  // Without the web link nothing below is known to be current, whatever the client does.
  const linkUp = wsStatus === 'connected';
  const allFeedsOff =
    isFeedOff(state.profile, 'Position') && isFeedOff(state.profile, 'Status');
  const isStale =
    linkUp &&
    state.online &&
    !allFeedsOff &&
    pilot !== null &&
    nowMs - pilot.lastTelemetryAtMs > DATALINK_OFFLINE_AFTER_MS;

  const isOnFoot = pilot ? isPilotOnFoot(pilot) : true;
  const showVehicleSections = Boolean(pilot) && !isOnFoot;
  const vehicleInfo = parseVehicleInstance(st?.shipName);

  const positionFeed = getFeedState(state, 'Position', linkUp, nowMs);
  const statusFeed = getFeedState(state, 'Status', linkUp, nowMs);
  const lastDataAtMs = Math.max(
    state.lastPositionAtMs ?? 0,
    state.lastStatusAtMs ?? 0,
  );

  let notice: string | null = null;
  if (!linkUp) {
    notice =
      'This page lost its link to the ORB server — your desktop client may still be working';
  } else if (!state.online) {
    notice = lastDataAtMs
      ? 'Desktop client disconnected — showing last received telemetry'
      : 'Desktop client disconnected';
  } else if (allFeedsOff) {
    notice = 'Position and status are switched off in your telemetry profile';
  } else if (isStale) {
    notice =
      'No telemetry received in the last 30s — check that Star Citizen is running and that position and status are switched on in the desktop client';
  }

  const wsBadgeTone =
    wsStatus === 'connected'
      ? 'bg-emerald-500/12 text-emerald-300 border-emerald-500/25'
      : wsStatus === 'connecting'
        ? 'bg-amber-500/12 text-amber-300 border-amber-500/30'
        : 'bg-red-500/12 text-red-300 border-red-500/25';

  const relayBadgeTone = !linkUp || !state.online
    ? 'bg-[#0e1015] text-[#94a3b8] border-white/[0.08]'
    : isStale
      ? 'bg-amber-500/12 text-amber-300 border-amber-500/30'
      : 'bg-emerald-500/12 text-emerald-300 border-emerald-500/25';

  return (
    <section className="glass-panel-elevated rounded-xl p-5 sm:p-6 space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="p-2 rounded-lg bg-[#0e1015] border border-white/[0.08] text-sky-400 shrink-0">
            <Activity className="w-4 h-4" strokeWidth={1.75} />
          </div>
          <div className="space-y-0.5">
            <h2 className="text-sm font-semibold text-[#f1f5f9]">
              My live telemetry
            </h2>
            <p className="text-xs text-[#94a3b8] leading-relaxed">
              Verify what the ORB server is currently reading from your desktop
              client. Only your own telemetry is streamed here.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <span
            className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-medium mono-telemetry border ${wsBadgeTone}`}
            title={`Self-telemetry link: ${wsStatus}`}
          >
            <Radio className="w-3 h-3 opacity-80" strokeWidth={1.75} />
            <span className="capitalize">{wsStatus}</span>
          </span>

          <span
            className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-medium mono-telemetry border ${relayBadgeTone}`}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                !linkUp || !state.online
                  ? 'bg-[#64748b]'
                  : isStale
                    ? 'bg-amber-400 animate-pulse'
                    : 'bg-emerald-400'
              }`}
            />
            {!linkUp
              ? 'Client status unknown'
              : !state.online
                ? 'Client offline'
                : isStale
                  ? 'No recent data'
                  : 'Relay live'}
          </span>
        </div>
      </div>

      {/* Quick Diagnostic Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px] mono-telemetry">
        <div className="rounded-lg bg-[#0e1015] border border-white/[0.08] px-3 py-2 space-y-0.5">
          <div className="text-[10px] text-[#64748b] uppercase tracking-wider">
            Relay Client
          </div>
          <div
            className={`font-medium flex items-center gap-1.5 ${
              linkUp && state.online ? 'text-emerald-300' : 'text-[#94a3b8]'
            }`}
          >
            {linkUp && state.online ? (
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
            ) : (
              <WifiOff className="w-3.5 h-3.5 shrink-0 text-[#64748b]" />
            )}
            {!linkUp ? 'Unknown' : state.online ? 'Connected' : 'Waiting'}
          </div>
        </div>

        <FeedTile
          label="Position Feed"
          feed={positionFeed}
          packets={state.positionPackets}
        />

        <FeedTile
          label="Status Feed"
          feed={statusFeed}
          packets={state.statusPackets}
        />

        <div className="rounded-lg bg-[#0e1015] border border-white/[0.08] px-3 py-2 space-y-0.5">
          <div className="text-[10px] text-[#64748b] uppercase tracking-wider">
            Last Update
          </div>
          <div className="font-medium text-[#f1f5f9] truncate">
            {formatRelativeTime(lastDataAtMs)}
          </div>
        </div>
      </div>

      {/* Empty State when no telemetry received yet */}
      {!pilot ? (
        <div className="rounded-lg border border-dashed border-white/[0.1] bg-[#0e1015]/60 px-4 py-6 text-center space-y-1.5">
          <p className="text-xs font-medium text-[#f1f5f9]">
            {linkUp
              ? 'Waiting for telemetry from your desktop client'
              : 'Connecting to the ORB server'}
          </p>
          <p className="text-[11px] text-[#94a3b8] max-w-md mx-auto leading-relaxed">
            Connect your ORB desktop client using a relay token above and load
            into Star Citizen. Your live ship, position, and medical telemetry
            will appear here automatically.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {notice && (
            <div className="rounded-lg bg-amber-500/12 border border-amber-400/40 px-3 py-2 flex items-center justify-between gap-2 text-[11px] mono-telemetry text-amber-200">
              <span className="inline-flex items-center gap-1.5 font-medium">
                <WifiOff className="w-3.5 h-3.5 shrink-0" />
                {notice}
              </span>
              <span className="text-amber-200/80 shrink-0">
                {formatRelativeTime(lastDataAtMs)}
              </span>
            </div>
          )}

          {/* Pilot Summary Strip */}
          <div className="rounded-lg bg-[#0e1015] border border-white/[0.08] p-3 space-y-2.5">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-semibold text-[#f1f5f9] truncate">
                    {pilot.callsign}
                  </span>
                  {(st?.crimeStat ?? 0) > 0 && (
                    <span className="inline-flex items-center gap-0.5 px-1.5 py-px rounded bg-red-500/18 border border-red-500/40 text-red-200 text-[10px] font-medium mono-telemetry">
                      <ShieldAlert className="w-2.5 h-2.5" />
                      CS{st?.crimeStat}
                    </span>
                  )}
                </div>
                <div className="text-xs text-[#94a3b8] truncate">
                  {vehicleInfo.displayName || 'No active vessel'}
                  {st?.shipClass ? (
                    <span className="text-[#64748b]"> · {st.shipClass}</span>
                  ) : null}
                </div>
              </div>

              <div className="inline-flex items-center gap-1.5 text-[11px] text-[#cbd5e1] bg-[#12141a] border border-white/[0.07] rounded-md px-2 py-1">
                <MapPin className="w-3 h-3 text-[#64748b] shrink-0" />
                <span className="truncate max-w-56">
                  {st?.location || pos?.referenceFrame || 'Unknown location'}
                </span>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 text-[11px] mono-telemetry">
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
              {(st?.shardName || st?.shardId) && (
                <span className="px-1.5 py-0.5 rounded bg-[#171a22] border border-white/[0.08] text-[#94a3b8]">
                  Shard: {st.shardName || st.shardId}
                </span>
              )}
            </div>
          </div>

          {/* Telemetry Readouts */}
          {!showVehicleSections ? (
            <div className="space-y-3">
              {st?.shipName && (
                <div className="rounded-lg bg-[#0e1015] border border-white/[0.07] px-3 py-2 flex items-center justify-between text-[11px] mono-telemetry">
                  <span className="text-[#64748b]">Parked ship</span>
                  <span className="text-[#cbd5e1] truncate ml-2">
                    {vehicleInfo.displayName}
                    {ship
                      ? ` · ${Math.round(clampPercent(ship.hull))}% hull`
                      : ''}
                  </span>
                </div>
              )}

              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs font-medium text-[#94a3b8]">
                  <span className="inline-flex items-center gap-1.5">
                    <HeartPulse className="w-3.5 h-3.5 text-[#64748b]" />
                    Pilot medical
                  </span>
                  <span className="mono-telemetry text-[11px] text-[#f1f5f9]">
                    {actor
                      ? `${Math.round(clampPercent(actor.health))}% HP`
                      : '—'}
                  </span>
                </div>

                {actor ? (
                  <ActorBodyDiagram actor={actor} />
                ) : (
                  <div className="text-[11px] text-[#64748b] rounded-md border border-white/[0.08] px-3 py-2">
                    No actor health telemetry reported yet
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* Flight Attitude & Kinematics */}
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs font-medium text-[#94a3b8]">
                  <span className="inline-flex items-center gap-1.5">
                    <Gauge className="w-3.5 h-3.5 text-[#64748b]" />
                    Flight attitude
                  </span>
                  <span className="mono-telemetry text-[11px] text-[#64748b] truncate max-w-40">
                    {pos?.referenceFrame || 'No frame'}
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
              </div>

              {/* Ship Shield & Integrity Schematic */}
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs font-medium text-[#94a3b8]">
                  <span className="inline-flex items-center gap-1.5">
                    <Shield className="w-3.5 h-3.5 text-[#64748b]" />
                    Shields &amp; hull
                  </span>
                  <span className="mono-telemetry text-[11px] text-[#f1f5f9]">
                    {shieldLevel !== null
                      ? `${Math.round(shieldLevel)}% avg`
                      : '—'}
                  </span>
                </div>
                {ship ? (
                  <ShieldSchematic ship={ship} />
                ) : (
                  <div className="text-[11px] text-[#64748b] rounded-md border border-white/[0.08] px-3 py-2">
                    No ship integrity or shield face data reported
                  </div>
                )}
              </div>

              {/* Actor Medical Diagram */}
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs font-medium text-[#94a3b8]">
                  <span className="inline-flex items-center gap-1.5">
                    <HeartPulse className="w-3.5 h-3.5 text-[#64748b]" />
                    Pilot medical
                  </span>
                  <span className="mono-telemetry text-[11px] text-[#f1f5f9]">
                    {actor
                      ? `${Math.round(clampPercent(actor.health))}% HP`
                      : '—'}
                  </span>
                </div>
                {actor ? (
                  <ActorBodyDiagram actor={actor} />
                ) : (
                  <div className="text-[11px] text-[#64748b] rounded-md border border-white/[0.08] px-3 py-2">
                    No actor health telemetry reported
                  </div>
                )}
              </div>

              {/* Fuel & Ammo Column */}
              <div className="space-y-3">
                {fuel && <FuelSection fuel={fuel} />}
                <AmmoSection ammo={ammo} />
              </div>
            </div>
          )}

          {/* Annunciator Matrix (Vehicle only) */}
          {showVehicleSections && (
            <AnnunciatorsSection annunciators={ann} wide />
          )}

          {/* Coordinates, aUEC & Extra Metadata */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <BalanceCoordsSection
              uecBalance={st?.uecBalance}
              coords={pos?.coords}
              profile={state.profile}
              showMissingCoords
            />
            <ExtraTelemetrySection extra={st?.extra} compact />
          </div>

          {/* Recent Own Events */}
          {state.events.length > 0 && (
            <div className="rounded-lg bg-[#0e1015] border border-white/[0.08] p-3 space-y-1.5">
              <div className="text-xs font-medium text-[#94a3b8]">
                Recent events
              </div>
              <div className="divide-y divide-white/[0.06] text-[11px] mono-telemetry">
                {state.events.slice(0, 5).map((ev, idx) => (
                  <div
                    key={`${ev.ts}-${idx}`}
                    className="py-1 flex items-center justify-between gap-2"
                  >
                    <span className="text-sky-300 shrink-0">{ev.kind}</span>
                    <span className="text-[#cbd5e1] truncate flex-1">
                      {ev.detail || '—'}
                    </span>
                    <span className="text-[#64748b] shrink-0">
                      {formatRelativeTime(ev.ts)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Collapsible Raw JSON Inspector */}
          <div className="pt-1">
            <button
              type="button"
              aria-expanded={showRawJson}
              onClick={() => setShowRawJson((v) => !v)}
              className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[#94a3b8] hover:text-[#f1f5f9] transition-colors cursor-pointer"
            >
              {showRawJson ? (
                <ChevronDown className="w-3.5 h-3.5" />
              ) : (
                <ChevronRight className="w-3.5 h-3.5" />
              )}
              <Code2 className="w-3.5 h-3.5 text-[#64748b]" />
              {showRawJson ? 'Hide raw telemetry JSON' : 'Inspect raw telemetry JSON'}
            </button>

            {showRawJson && (
              <pre className="mt-2 rounded-lg bg-[#0b0c10] border border-white/[0.08] p-3 text-[11px] mono-telemetry text-[#cbd5e1] overflow-x-auto max-h-72 overflow-y-auto">
                {JSON.stringify(
                  {
                    pilotId: pilot.pilotId,
                    callsign: pilot.callsign,
                    lastSeenMs: pilot.lastSeenMs,
                    position: pilot.position,
                    status: pilot.status,
                  },
                  null,
                  2,
                )}
              </pre>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

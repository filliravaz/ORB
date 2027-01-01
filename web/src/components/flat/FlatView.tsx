import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowUpDown,
  Bell,
  Coins,
  Eye,
  EyeOff,
  Plane,
  Search,
  Server,
  ShieldAlert,
  Star,
  UserPlus,
  Users,
  Zap,
} from 'lucide-react';
import {
  clearTargetShard,
  excludePilot,
  includePilot,
  setTargetShard,
} from '../../api/fleet';
import { useAuthStore } from '../../store/authStore';
import {
  getPilotShard,
  isPilotVisible,
  useFleetStore,
} from '../../store/fleetStore';
import { useReplayStore } from '../../store/replayStore';
import { formatShardTooltip, getShardColor } from '../../store/shardColors';
import { CommsAlertsTab } from './CommsAlertsTab';
import { ContractSplitTab } from './ContractSplitTab';
import { InspectorTab } from './InspectorTab';
import { PilotCard } from './PilotCard';
import {
  computeFleetSummary,
  deriveCriticalAlerts,
  getFeedNotice,
  getPilotDatalinkState,
  isCriticalPilot,
  isPilotOnFoot,
  parseVehicleInstance,
  pilotHasThreat,
  pilotSeverityScore,
} from './telemetryHelpers';

type FleetFilter =
  | 'all'
  | 'threats'
  | 'crimestat'
  | 'critical'
  | 'landed'
  | 'inflight';
type FleetSort = 'callsign' | 'severity' | 'speed' | 'crimestat';
type TacticalTab = 'inspector' | 'comms' | 'split';

const TACTICAL_TABS: TacticalTab[] = ['inspector', 'comms', 'split'];

const FILTER_OPTIONS: { id: FleetFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'threats', label: 'Threats' },
  { id: 'crimestat', label: 'CS' },
  { id: 'critical', label: 'Critical' },
  { id: 'inflight', label: 'In-flight' },
  { id: 'landed', label: 'Landed' },
];

export function FlatView() {
  const pilotsMap = useFleetStore((s) => s.pilots);
  const alerts = useFleetStore((s) => s.alerts);
  const shards = useFleetStore((s) => s.shards);
  const excludedPilotIds = useFleetStore((s) => s.excludedPilotIds);
  const hiddenShardKeys = useFleetStore((s) => s.hiddenShardKeys);
  const selectedPilotId = useFleetStore((s) => s.selectedPilotId);
  const selectPilot = useFleetStore((s) => s.selectPilot);
  const setExcludedPilotIds = useFleetStore((s) => s.setExcludedPilotIds);
  const toggleShardHidden = useFleetStore((s) => s.toggleShardHidden);
  const showAllShards = useFleetStore((s) => s.showAllShards);
  const user = useAuthStore((s) => s.user);
  const replayMode = useReplayStore((s) => s.mode);
  const isAdminLive = user?.role === 'Admin' && replayMode === 'live';

  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<FleetFilter>('all');
  const [sortBy, setSortBy] = useState<FleetSort>('severity');
  const [rightTab, setRightTab] = useState<TacticalTab>('inspector');
  const [showExcludedDrawer, setShowExcludedDrawer] = useState(false);
  const [clockMs, setNowMs] = useState(() => Date.now());
  // While our own link is down, pilots keep their last known state: the silence is not theirs.
  const linkDownAtMs = useFleetStore((s) => s.linkDownAtMs);
  const nowMs = linkDownAtMs ?? clockMs;
  const tabRefs = useRef<Partial<Record<TacticalTab, HTMLButtonElement | null>>>(
    {},
  );

  useEffect(() => {
    if (replayMode !== 'live') return;
    const id = window.setInterval(() => setNowMs(Date.now()), 5_000);
    return () => window.clearInterval(id);
  }, [replayMode]);

  const handleExcludePilot = async (pilotId: string) => {
    try {
      const res = await excludePilot(pilotId);
      setExcludedPilotIds(res.excludedPilotIds);
    } catch {
      // ignore; WS state remains authoritative
    }
  };

  const handleIncludePilot = async (pilotId: string) => {
    try {
      const res = await includePilot(pilotId);
      setExcludedPilotIds(res.excludedPilotIds);
    } catch {
      // ignore; WS state remains authoritative
    }
  };

  const handleToggleTargetShard = async (shardKey: string, isTarget: boolean) => {
    try {
      if (isTarget) {
        await clearTargetShard();
      } else {
        await setTargetShard(shardKey);
      }
    } catch {
      // ignore; WS state remains authoritative
    }
  };

  const handleTabKeyDown = (
    e: KeyboardEvent<HTMLButtonElement>,
    current: TacticalTab,
  ) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const idx = TACTICAL_TABS.indexOf(current);
    const nextIdx =
      (idx + (e.key === 'ArrowRight' ? 1 : -1) + TACTICAL_TABS.length) %
      TACTICAL_TABS.length;
    const next = TACTICAL_TABS[nextIdx];
    setRightTab(next);
    tabRefs.current[next]?.focus();
  };

  const allPilots = useMemo(
    () =>
      Object.values(pilotsMap)
        .filter((p) => {
          if (!isPilotVisible(p.pilotId, shards, excludedPilotIds, hiddenShardKeys)) {
            return false;
          }
          if (replayMode === 'live') {
            if (getPilotDatalinkState(p, nowMs) === 'expired') return false;
          } else if (p.disconnectedAtMs != null) {
            return false;
          }
          return true;
        })
        .sort((a, b) => a.callsign.localeCompare(b.callsign)),
    [pilotsMap, shards, excludedPilotIds, hiddenShardKeys, replayMode, nowMs],
  );

  const activeShards = useMemo(
    () =>
      shards
        .map((s) => ({
          ...s,
          opPilotCount: s.pilotIds.filter((id) => !excludedPilotIds.includes(id))
            .length,
        }))
        .filter((s) => s.opPilotCount > 0),
    [shards, excludedPilotIds],
  );

  const onlinePilots = useMemo(
    () =>
      replayMode === 'live'
        ? allPilots.filter((p) => getPilotDatalinkState(p, nowMs) === 'online')
        : allPilots,
    [allPilots, replayMode, nowMs],
  );

  const summary = useMemo(() => computeFleetSummary(allPilots), [allPilots]);
  const autoAlerts = useMemo(
    () => deriveCriticalAlerts(onlinePilots),
    [onlinePilots],
  );
  const hasCriticalAuto = autoAlerts.some((a) => a.severity === 'critical');
  const totalCommsCount = alerts.length + autoAlerts.length;

  const filterCounts = useMemo<Record<FleetFilter, number>>(
    () => ({
      all: summary.total,
      threats: summary.threats,
      crimestat: summary.crimestat,
      critical: summary.critical,
      inflight: summary.inflight,
      landed: summary.landed,
    }),
    [summary],
  );

  const filteredPilots = useMemo(() => {
    const q = search.trim().toLowerCase();
    const matches = allPilots.filter((pilot) => {
      if (filter === 'threats' && !pilotHasThreat(pilot)) {
        return false;
      }
      if (filter === 'crimestat' && (pilot.status?.crimeStat ?? 0) <= 0) {
        return false;
      }
      if (filter === 'critical' && !isCriticalPilot(pilot)) {
        return false;
      }
      if (filter === 'landed' && !pilot.position?.isLanded) {
        return false;
      }
      if (filter === 'inflight' && pilot.position?.isLanded !== false) {
        return false;
      }

      if (!q) return true;
      const haystack = [
        pilot.callsign,
        pilot.status?.shipName,
        pilot.status?.shipClass,
        pilot.status?.location,
        pilot.position?.referenceFrame,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });

    return [...matches].sort((a, b) => {
      // Datalink-offline pilots always sink to the end of the list.
      const aOff =
        replayMode === 'live' && getPilotDatalinkState(a, nowMs) === 'offline' ? 1 : 0;
      const bOff =
        replayMode === 'live' && getPilotDatalinkState(b, nowMs) === 'offline' ? 1 : 0;
      if (aOff !== bOff) return aOff - bOff;
      if (aOff === 1 || sortBy === 'callsign') {
        return a.callsign.localeCompare(b.callsign);
      }
      if (sortBy === 'severity') {
        const diff = pilotSeverityScore(b) - pilotSeverityScore(a);
        return diff !== 0 ? diff : a.callsign.localeCompare(b.callsign);
      }
      if (sortBy === 'speed') {
        const diff = (b.position?.speed ?? 0) - (a.position?.speed ?? 0);
        return diff !== 0 ? diff : a.callsign.localeCompare(b.callsign);
      }
      if (sortBy === 'crimestat') {
        const diff = (b.status?.crimeStat ?? 0) - (a.status?.crimeStat ?? 0);
        return diff !== 0 ? diff : a.callsign.localeCompare(b.callsign);
      }
      return 0;
    });
  }, [allPilots, filter, search, sortBy, replayMode, nowMs]);

  const rawSelectedPilot =
    (selectedPilotId ? pilotsMap[selectedPilotId] : null) ?? null;
  const selectedPilot =
    rawSelectedPilot &&
    !(replayMode === 'live'
      ? getPilotDatalinkState(rawSelectedPilot, nowMs) === 'expired'
      : rawSelectedPilot.disconnectedAtMs != null)
      ? rawSelectedPilot
      : null;
  const selectedPilotOffline =
    Boolean(selectedPilot) &&
    replayMode === 'live' &&
    getPilotDatalinkState(selectedPilot!, nowMs) === 'offline';

  // Group seated crew/gunners sharing the same trailing numeric vehicle instance ID
  // (e.g. "AEGIS_REDEEMER_448912"). Pilots without an instance ID stay standalone cards.
  const groupedCards = useMemo(() => {
    const byInstance = new Map<string, typeof filteredPilots>();
    const standalone: typeof filteredPilots = [];

    for (const p of filteredPilots) {
      if (
        isPilotOnFoot(p) ||
        (replayMode === 'live' && getPilotDatalinkState(p, nowMs) === 'offline')
      ) {
        standalone.push(p);
        continue;
      }
      const { instanceId } = parseVehicleInstance(p.status?.shipName);
      if (!instanceId) {
        standalone.push(p);
        continue;
      }
      const list = byInstance.get(instanceId) ?? [];
      list.push(p);
      byInstance.set(instanceId, list);
    }

    const cards: { primary: (typeof filteredPilots)[number]; crew: typeof filteredPilots }[] = [];
    for (const p of standalone) {
      cards.push({ primary: p, crew: [] });
    }
    for (const list of byInstance.values()) {
      const pilotIdx = list.findIndex(
        (m) => (m.status?.crewRole ?? '').toLowerCase() === 'pilot',
      );
      const primaryIdx = pilotIdx >= 0 ? pilotIdx : 0;
      const primary = list[primaryIdx];
      const crew = list.filter((_, idx) => idx !== primaryIdx);
      cards.push({ primary, crew });
    }

    // Preserve active sort order for primary cards
    const order = new Map(filteredPilots.map((p, i) => [p.pilotId, i]));
    cards.sort(
      (a, b) => (order.get(a.primary.pilotId) ?? 0) - (order.get(b.primary.pilotId) ?? 0),
    );
    return cards;
  }, [filteredPilots, replayMode, nowMs]);

  return (
    <main className="flex-1 min-h-0 flex flex-col lg:flex-row gap-3 p-3 tactical-grid-bg overflow-hidden">
      {/* Left/Main Area: Status Counters + Toolbar + High-Density Pilot Grid */}
      <div className="flex-1 min-w-0 min-h-0 flex flex-col gap-2.5">
        {replayMode === 'live' && linkDownAtMs !== null && allPilots.length > 0 && (
          <div
            role="status"
            className="rounded-lg bg-amber-500/12 border border-amber-400/40 px-3 py-2 text-[11px] font-medium text-amber-200 shrink-0"
          >
            This page lost its link to the ORB server — showing the last received fleet data
          </div>
        )}

        {/* Compact Status Counters Row */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 shrink-0">
          {/* Online KPI */}
          <div className="glass-panel rounded-lg px-3 py-2 flex items-center justify-between gap-2">
            <div className="flex items-baseline gap-2 min-w-0">
              <span className="text-[11px] font-medium text-[#94a3b8]">
                Online
              </span>
              <span className="text-lg font-semibold mono-telemetry text-[#f1f5f9] leading-none">
                {summary.total}
              </span>
              {(summary.inflight > 0 || summary.landed > 0) && (
                <span className="text-[10.5px] mono-telemetry text-[#64748b] inline-flex items-center gap-0.5 truncate">
                  <Plane className="w-2.5 h-2.5 shrink-0" />
                  {summary.inflight}/{summary.landed}
                </span>
              )}
            </div>
            <Users className="w-4 h-4 text-[#64748b] shrink-0" strokeWidth={1.6} />
          </div>

          {/* Threats KPI */}
          <div
            className={`rounded-lg px-3 py-2 flex items-center justify-between gap-2 border ${
              summary.threats > 0
                ? 'bg-red-500/12 border-red-500/40'
                : 'glass-panel'
            }`}
          >
            <div className="flex items-baseline gap-2">
              <span
                className={`text-[11px] font-medium ${
                  summary.threats > 0 ? 'text-red-300' : 'text-[#94a3b8]'
                }`}
              >
                Threats
              </span>
              <span
                className={`text-lg font-semibold mono-telemetry leading-none ${
                  summary.threats > 0 ? 'text-red-200' : 'text-[#f1f5f9]'
                }`}
              >
                {summary.threats}
              </span>
            </div>
            <AlertTriangle
              className={`w-4 h-4 shrink-0 ${
                summary.threats > 0
                  ? 'text-red-300 animate-pulse'
                  : 'text-[#64748b]'
              }`}
              strokeWidth={1.6}
            />
          </div>

          {/* Critical / CS KPI */}
          <div
            className={`rounded-lg px-3 py-2 flex items-center justify-between gap-2 border ${
              summary.critical > 0 || summary.crimestat > 0
                ? 'bg-amber-500/10 border-amber-500/35'
                : 'glass-panel'
            }`}
          >
            <div className="flex items-baseline gap-2">
              <span
                className={`text-[11px] font-medium ${
                  summary.critical > 0 || summary.crimestat > 0
                    ? 'text-amber-300'
                    : 'text-[#94a3b8]'
                }`}
              >
                Crit / CS
              </span>
              <span className="inline-flex items-baseline gap-1 mono-telemetry leading-none">
                <span
                  className={`text-lg font-semibold ${
                    summary.critical > 0 ? 'text-amber-200' : 'text-[#f1f5f9]'
                  }`}
                >
                  {summary.critical}
                </span>
                <span className="text-xs text-[#64748b]">/</span>
                <span
                  className={`text-sm font-semibold ${
                    summary.crimestat > 0 ? 'text-red-300' : 'text-[#64748b]'
                  }`}
                >
                  {summary.crimestat}
                </span>
              </span>
            </div>
            <ShieldAlert
              className={`w-4 h-4 shrink-0 ${
                summary.critical > 0 || summary.crimestat > 0
                  ? 'text-amber-300'
                  : 'text-[#64748b]'
              }`}
              strokeWidth={1.6}
            />
          </div>

          {/* QT Spooled KPI */}
          <div
            className={`rounded-lg px-3 py-2 flex items-center justify-between gap-2 border ${
              summary.qtSpooled > 0
                ? 'bg-sky-500/10 border-sky-400/30'
                : 'glass-panel'
            }`}
          >
            <div className="flex items-baseline gap-2">
              <span
                className={`text-[11px] font-medium ${
                  summary.qtSpooled > 0 ? 'text-sky-300' : 'text-[#94a3b8]'
                }`}
              >
                QT Spooled
              </span>
              <span
                className={`text-lg font-semibold mono-telemetry leading-none ${
                  summary.qtSpooled > 0 ? 'text-sky-200' : 'text-[#f1f5f9]'
                }`}
              >
                {summary.qtSpooled}
              </span>
            </div>
            <Zap
              className={`w-4 h-4 shrink-0 ${
                summary.qtSpooled > 0 ? 'text-sky-300' : 'text-[#64748b]'
              }`}
              strokeWidth={1.6}
            />
          </div>
        </div>

        {/* Unified Filter / Search / Sort Toolbar */}
        <div className="glass-panel rounded-xl px-3 py-2 flex flex-wrap items-center justify-between gap-2.5 shrink-0">
          <div className="flex items-center gap-1 flex-wrap">
            {FILTER_OPTIONS.map((opt) => {
              const active = filter === opt.id;
              const count = filterCounts[opt.id];
              return (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setFilter(opt.id)}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-medium transition-colors cursor-pointer border ${
                    active
                      ? 'bg-sky-500/15 text-sky-300 border-sky-400/35'
                      : 'bg-transparent text-[#94a3b8] hover:text-[#f1f5f9] hover:bg-white/[0.04] border-transparent'
                  }`}
                >
                  <span>{opt.label}</span>
                  <span
                    className={`mono-telemetry text-[10.5px] ${
                      active ? 'text-sky-200/80' : 'text-[#64748b]'
                    }`}
                  >
                    {count}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-2 flex-1 justify-end min-w-56">
            <div className="relative flex-1 max-w-64 min-w-40">
              <Search className="w-3.5 h-3.5 text-[#64748b] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search callsign, ship, frame…"
                className="w-full rounded-lg bg-[#0e1015] border border-white/[0.08] focus:border-sky-400/55 pl-8 pr-3 py-1.5 text-xs text-[#f1f5f9] placeholder:text-[#64748b]"
              />
            </div>

            <label className="inline-flex items-center gap-1.5 text-[11px] text-[#64748b] bg-[#0e1015] border border-white/[0.08] rounded-lg px-2.5 py-1.5">
              <ArrowUpDown className="w-3.5 h-3.5 text-[#94a3b8] shrink-0" />
              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as FleetSort)}
                className="bg-transparent text-[#f1f5f9] text-[11px] font-medium cursor-pointer"
                aria-label="Sort pilots"
              >
                <option value="severity" className="bg-[#12141a]">
                  Priority
                </option>
                <option value="callsign" className="bg-[#12141a]">
                  Callsign
                </option>
                <option value="speed" className="bg-[#12141a]">
                  Speed
                </option>
                <option value="crimestat" className="bg-[#12141a]">
                  Crimestat
                </option>
              </select>
            </label>

            {replayMode === 'live' && excludedPilotIds.length > 0 && (
              <button
                type="button"
                aria-expanded={showExcludedDrawer}
                onClick={() => setShowExcludedDrawer((v) => !v)}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11px] font-medium border transition-colors cursor-pointer shrink-0 ${
                  showExcludedDrawer
                    ? 'bg-amber-500/15 border-amber-400/40 text-amber-200'
                    : 'bg-[#0e1015] border-white/[0.08] text-amber-300/90 hover:border-amber-400/35'
                }`}
              >
                <EyeOff className="w-3.5 h-3.5" />
                <span>Excluded</span>
                <span className="mono-telemetry text-[10.5px]">
                  {excludedPilotIds.length}
                </span>
              </button>
            )}
          </div>
        </div>

        {/* Shard Visibility Filter Bar (visualization-only; does not affect recording) */}
        {activeShards.length > 0 && (
          <div className="glass-panel rounded-xl px-3 py-1.5 flex flex-wrap items-center gap-2 shrink-0">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[#94a3b8]">
              <Server className="w-3.5 h-3.5 text-[#64748b]" />
              Shards
            </span>
            <div className="flex items-center gap-1.5 flex-wrap">
              {activeShards.map((shard) => {
                const isHidden = hiddenShardKeys.includes(shard.key);
                const isTarget = Boolean(shard.isTarget);
                const color = getShardColor(shard.colorIndex);
                return (
                  <div
                    key={shard.key}
                    className={`inline-flex items-center rounded-md border transition-colors ${
                      isHidden
                        ? 'bg-[#0e1015] border-white/[0.07] text-[#64748b] opacity-70 hover:opacity-100'
                        : isTarget
                          ? `${color.activeChip} ring-1 ring-emerald-400/50`
                          : color.activeChip
                    }`}
                  >
                    <button
                      type="button"
                      aria-pressed={!isHidden}
                      title={`${formatShardTooltip(shard)} — click to ${isHidden ? 'show' : 'hide'} in visualization (recording unaffected)`}
                      onClick={() => toggleShardHidden(shard.key)}
                      className={`inline-flex items-center gap-1.5 px-2 py-0.5 text-[11px] font-medium mono-telemetry cursor-pointer ${
                        isHidden ? 'line-through' : ''
                      }`}
                    >
                      <span
                        className={`w-2 h-2 rounded-full shrink-0 ${isHidden ? 'bg-[#475569]' : color.dot}`}
                      />
                      <span>Shard {shard.label}</span>
                      {shard.region && (
                        <span className="text-[10px] opacity-80">
                          {shard.region}
                        </span>
                      )}
                      <span className="text-[10px] opacity-75">
                        ({shard.opPilotCount})
                      </span>
                      {isTarget && !isAdminLive && (
                        <Star className="w-3 h-3 shrink-0 fill-emerald-400 text-emerald-400" />
                      )}
                      {isHidden ? (
                        <EyeOff className="w-3 h-3 shrink-0" />
                      ) : (
                        <Eye className="w-3 h-3 shrink-0 opacity-75" />
                      )}
                    </button>
                    {isAdminLive && (
                      <button
                        type="button"
                        aria-pressed={isTarget}
                        title={
                          isTarget
                            ? `Unmark Shard ${shard.label} as operation shard`
                            : `Mark Shard ${shard.label} as the operation shard (notifies pilots on other shards in their overlay)`
                        }
                        onClick={() =>
                          void handleToggleTargetShard(shard.key, isTarget)
                        }
                        className={`px-1.5 py-0.5 border-l border-white/[0.1] transition-colors cursor-pointer ${
                          isTarget
                            ? 'text-emerald-300 hover:text-emerald-200'
                            : 'text-[#64748b] hover:text-emerald-300'
                        }`}
                      >
                        <Star
                          className={`w-3 h-3 ${isTarget ? 'fill-emerald-400' : ''}`}
                        />
                      </button>
                    )}
                  </div>
                );
              })}
              {hiddenShardKeys.length > 0 && (
                <button
                  type="button"
                  onClick={showAllShards}
                  className="text-[11px] text-sky-300 hover:text-sky-200 px-1.5 py-0.5 cursor-pointer"
                >
                  Show all
                </button>
              )}
            </div>
          </div>
        )}

        {/* Excluded Pilots Panel (re-include into live op & active recording) */}
        {replayMode === 'live' &&
          showExcludedDrawer &&
          excludedPilotIds.length > 0 && (
            <div className="rounded-xl bg-amber-500/[0.07] border border-amber-400/25 px-3 py-2 flex flex-wrap items-center gap-2 shrink-0">
              <span className="text-[11px] font-medium text-amber-200/90 mr-1">
                Excluded from operation:
              </span>
              {excludedPilotIds.map((pid) => {
                const p = pilotsMap[pid];
                const shard = getPilotShard(pid, shards);
                const shardColor = shard ? getShardColor(shard.colorIndex) : null;
                return (
                  <span
                    key={pid}
                    className="inline-flex items-center gap-1.5 rounded-md bg-[#0e1015] border border-white/[0.1] px-2 py-1 text-[11px] text-[#e2e8f0]"
                  >
                    <span className="font-medium">
                      {p ? p.callsign : pid.slice(0, 8)}
                    </span>
                    {!p && (
                      <span className="text-[10px] text-[#64748b]">offline</span>
                    )}
                    {shard && shardColor && (
                      <span
                        className={`inline-flex items-center gap-1 px-1 py-px rounded border text-[9.5px] mono-telemetry ${shardColor.badge}`}
                      >
                        <span className={`w-1.5 h-1.5 rounded-full ${shardColor.dot}`} />
                        {shard.label}
                      </span>
                    )}
                    {isAdminLive && (
                      <button
                        type="button"
                        onClick={() => void handleIncludePilot(pid)}
                        title="Re-include pilot in live visualization and active recording"
                        className="inline-flex items-center gap-1 ml-1 px-1.5 py-0.5 rounded bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 text-[10px] font-medium text-emerald-200 transition-colors cursor-pointer"
                      >
                        <UserPlus className="w-2.5 h-2.5" />
                        Re-include
                      </button>
                    )}
                  </span>
                );
              })}
            </div>
          )}

        {/* Pilot Grid */}
        <div className="flex-1 min-h-0 overflow-y-auto pr-1">
          {filteredPilots.length === 0 ? (
            <div className="h-full min-h-60 glass-panel rounded-xl flex flex-col items-center justify-center text-center p-8 space-y-2.5">
              <div className="w-11 h-11 rounded-xl bg-[#0e1015] border border-white/[0.08] flex items-center justify-center text-[#64748b]">
                <Users className="w-5 h-5" strokeWidth={1.6} />
              </div>
              <p className="text-sm font-medium text-[#f1f5f9]">
                {allPilots.length === 0
                  ? 'Awaiting fleet telemetry'
                  : 'No pilots match active filter'}
              </p>
              <p className="text-xs text-[#94a3b8] max-w-sm leading-relaxed">
                {allPilots.length === 0
                  ? 'Connect an ORB desktop client with a valid relay token to see live ship and crew vitals here.'
                  : 'Clear the search query or switch the status filter above.'}
              </p>
              {allPilots.length > 0 && (filter !== 'all' || search) && (
                <button
                  type="button"
                  onClick={() => {
                    setFilter('all');
                    setSearch('');
                  }}
                  className="mt-1 rounded-lg bg-[#171a22] hover:bg-white/[0.08] border border-white/[0.12] px-3 py-1.5 text-xs font-medium text-[#f1f5f9] cursor-pointer"
                >
                  Reset filters
                </button>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4 gap-2.5 pb-2">
              {groupedCards.map(({ primary, crew }) => (
                <PilotCard
                  key={primary.pilotId}
                  pilot={primary}
                  crew={crew}
                  datalinkOffline={
                    replayMode === 'live' &&
                    getPilotDatalinkState(primary, nowMs) === 'offline'
                  }
                  feedNotice={
                    replayMode === 'live' ? getFeedNotice(primary, nowMs) : null
                  }
                  selected={selectedPilotId === primary.pilotId}
                  selectedPilotId={selectedPilotId}
                  onSelect={() => {
                    selectPilot(primary.pilotId);
                    setRightTab('inspector');
                  }}
                  onSelectPilot={(id) => {
                    selectPilot(id);
                    setRightTab('inspector');
                  }}
                  onExcludePilot={isAdminLive ? (id) => void handleExcludePilot(id) : undefined}
                />
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Right Tactical Panel */}
      <aside className="w-full lg:w-[372px] xl:w-[396px] shrink-0 min-h-84 lg:min-h-0 glass-panel rounded-xl flex flex-col overflow-hidden">
        <div
          role="tablist"
          aria-label="Tactical inspector tabs"
          className="grid grid-cols-3 border-b border-white/[0.075] bg-[#0e1015] shrink-0"
        >
          <button
            ref={(el) => {
              tabRefs.current.inspector = el;
            }}
            type="button"
            role="tab"
            aria-selected={rightTab === 'inspector'}
            tabIndex={rightTab === 'inspector' ? 0 : -1}
            onClick={() => setRightTab('inspector')}
            onKeyDown={(e) => handleTabKeyDown(e, 'inspector')}
            className={`flex items-center justify-center gap-1.5 py-2.5 text-xs font-medium border-b-2 transition-colors cursor-pointer ${
              rightTab === 'inspector'
                ? 'border-sky-400 text-[#f1f5f9] bg-[#12141a]'
                : 'border-transparent text-[#64748b] hover:text-[#f1f5f9]'
            }`}
          >
            <Activity className="w-3.5 h-3.5" strokeWidth={1.75} />
            Inspector
          </button>

          <button
            ref={(el) => {
              tabRefs.current.comms = el;
            }}
            type="button"
            role="tab"
            aria-selected={rightTab === 'comms'}
            tabIndex={rightTab === 'comms' ? 0 : -1}
            onClick={() => setRightTab('comms')}
            onKeyDown={(e) => handleTabKeyDown(e, 'comms')}
            className={`flex items-center justify-center gap-1.5 py-2.5 text-xs font-medium border-b-2 transition-colors cursor-pointer ${
              rightTab === 'comms'
                ? 'border-sky-400 text-[#f1f5f9] bg-[#12141a]'
                : 'border-transparent text-[#64748b] hover:text-[#f1f5f9]'
            }`}
          >
            <Bell className="w-3.5 h-3.5" strokeWidth={1.75} />
            Comms
            {totalCommsCount > 0 && (
              <span
                className={`px-1.5 py-0.5 rounded-full text-[10.5px] mono-telemetry leading-none ${
                  hasCriticalAuto
                    ? 'bg-red-500/25 text-red-200 animate-pulse'
                    : 'bg-amber-500/20 text-amber-300'
                }`}
              >
                {totalCommsCount}
              </span>
            )}
          </button>

          <button
            ref={(el) => {
              tabRefs.current.split = el;
            }}
            type="button"
            role="tab"
            aria-selected={rightTab === 'split'}
            tabIndex={rightTab === 'split' ? 0 : -1}
            onClick={() => setRightTab('split')}
            onKeyDown={(e) => handleTabKeyDown(e, 'split')}
            className={`flex items-center justify-center gap-1.5 py-2.5 text-xs font-medium border-b-2 transition-colors cursor-pointer ${
              rightTab === 'split'
                ? 'border-sky-400 text-[#f1f5f9] bg-[#12141a]'
                : 'border-transparent text-[#64748b] hover:text-[#f1f5f9]'
            }`}
          >
            <Coins className="w-3.5 h-3.5" strokeWidth={1.75} />
            Split
          </button>
        </div>

        <div className="flex-1 min-h-0 overflow-hidden">
          {rightTab === 'inspector' && (
            <InspectorTab
              pilot={selectedPilot}
              datalinkOffline={selectedPilotOffline}
              feedNotice={
                selectedPilot && replayMode === 'live'
                  ? getFeedNotice(selectedPilot, nowMs)
                  : null
              }
            />
          )}
          {rightTab === 'comms' && (
            <CommsAlertsTab
              onSelectPilot={(id) => {
                selectPilot(id);
                setRightTab('inspector');
              }}
            />
          )}
          {rightTab === 'split' && <ContractSplitTab />}
        </div>
      </aside>
    </main>
  );
}

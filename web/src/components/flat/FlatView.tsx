import { useMemo, useRef, useState, type KeyboardEvent } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowUpDown,
  Bell,
  Coins,
  Plane,
  Search,
  ShieldAlert,
  Users,
  Zap,
} from 'lucide-react';
import { useFleetStore } from '../../store/fleetStore';
import { CommsAlertsTab } from './CommsAlertsTab';
import { ContractSplitTab } from './ContractSplitTab';
import { InspectorTab } from './InspectorTab';
import { PilotCard } from './PilotCard';
import {
  computeFleetSummary,
  integrityColor,
  isCriticalPilot,
  pilotHasThreat,
  pilotSeverityScore,
} from './telemetryHelpers';
import { RingGauge } from './TelemetryVisuals';

type FleetFilter = 'all' | 'threats' | 'crimestat' | 'critical' | 'landed' | 'inflight';
type FleetSort = 'callsign' | 'severity' | 'speed' | 'crimestat';
type TacticalTab = 'inspector' | 'comms' | 'split';

const TACTICAL_TABS: TacticalTab[] = ['inspector', 'comms', 'split'];

const FILTER_OPTIONS: { id: FleetFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'threats', label: 'Threats' },
  { id: 'crimestat', label: 'Crimestat' },
  { id: 'critical', label: 'Critical Health' },
  { id: 'landed', label: 'Landed' },
  { id: 'inflight', label: 'In-Flight' },
];

export function FlatView() {
  const pilotsMap = useFleetStore((s) => s.pilots);
  const alerts = useFleetStore((s) => s.alerts);
  const selectedPilotId = useFleetStore((s) => s.selectedPilotId);
  const selectPilot = useFleetStore((s) => s.selectPilot);

  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<FleetFilter>('all');
  const [sortBy, setSortBy] = useState<FleetSort>('callsign');
  const [rightTab, setRightTab] = useState<TacticalTab>('inspector');
  const tabRefs = useRef<Partial<Record<TacticalTab, HTMLButtonElement | null>>>({});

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
      Object.values(pilotsMap).sort((a, b) =>
        a.callsign.localeCompare(b.callsign),
      ),
    [pilotsMap],
  );

  const summary = useMemo(() => computeFleetSummary(allPilots), [allPilots]);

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

    if (sortBy === 'callsign') return matches;
    return [...matches].sort((a, b) => {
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
  }, [allPilots, filter, search, sortBy]);

  const selectedPilot =
    (selectedPilotId ? pilotsMap[selectedPilotId] : null) ?? null;

  return (
    <main className="flex-1 min-h-0 flex flex-col lg:flex-row gap-4 p-4 tactical-grid-bg overflow-hidden">
      {/* Left/Main Area: Fleet Roster & Status Grid */}
      <div className="flex-1 min-w-0 min-h-0 flex flex-col gap-3">
        {/* Telemetry Summary & Filter Bar */}
        <div className="glass-panel rounded-xl p-3 flex flex-col gap-3 shrink-0">
          {/* Top Row: Fleet Counts & Filters */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 flex-wrap">
              <div className="flex items-center gap-2 text-xs mono-telemetry text-[#ededed]">
                <Users className="w-4 h-4 text-[#a1a1a6]" />
                <span className="font-semibold">{summary.total}</span>
                <span className="text-[#85858b]">Online</span>
              </div>

              {(summary.inflight > 0 || summary.landed > 0) && (
                <div className="flex items-center gap-1 text-[11px] mono-telemetry text-[#a1a1a6] px-2 py-1 rounded bg-[#232325] border border-white/[0.08]">
                  <Plane className="w-3 h-3 text-[#85858b]" />
                  <span className="text-[#ededed]">{summary.inflight} Air</span>
                  <span className="text-[#85858b]">/</span>
                  <span className="text-emerald-300">{summary.landed} Lnd</span>
                </div>
              )}

              {summary.threats > 0 && (
                <div className="flex items-center gap-1 text-[11px] mono-telemetry text-red-200 px-2 py-1 rounded bg-red-500/20 border border-red-500/50 animate-pulse">
                  <AlertTriangle className="w-3 h-3" />
                  <span>{summary.threats} Threat</span>
                </div>
              )}

              {summary.qtSpooled > 0 && (
                <div className="flex items-center gap-1 text-[11px] mono-telemetry text-sky-300 px-2 py-1 rounded bg-sky-500/15 border border-sky-400/40">
                  <Zap className="w-3 h-3" />
                  <span>{summary.qtSpooled} QT</span>
                </div>
              )}

              {summary.crimestat > 0 && (
                <div className="flex items-center gap-1 text-[11px] mono-telemetry text-red-300 px-2 py-1 rounded bg-red-500/15 border border-red-500/35">
                  <ShieldAlert className="w-3 h-3" />
                  <span>{summary.crimestat} CS</span>
                </div>
              )}

              {summary.critical > 0 && (
                <div className="flex items-center gap-1 text-[11px] mono-telemetry text-amber-300 px-2 py-1 rounded bg-amber-500/15 border border-amber-500/35">
                  <Activity className="w-3 h-3" />
                  <span>{summary.critical} Crit</span>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 flex-1 justify-end min-w-64">
              <div className="relative flex-1 max-w-xs min-w-40">
                <Search className="w-3.5 h-3.5 text-[#85858b] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search callsign, ship, location"
                  className="w-full rounded-lg bg-[#141415] border border-white/[0.08] focus:border-sky-400/60 pl-8 pr-3 py-1.5 text-xs text-[#ededed] placeholder:text-[#85858b]"
                />
              </div>

              <label className="inline-flex items-center gap-1 text-[11px] text-[#85858b] bg-[#141415] border border-white/[0.08] rounded-lg px-2 py-1">
                <ArrowUpDown className="w-3 h-3 text-[#a1a1a6] shrink-0" />
                <select
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as FleetSort)}
                  className="bg-transparent text-[#ededed] text-[11px] font-medium cursor-pointer"
                  aria-label="Sort pilots"
                >
                  <option value="callsign" className="bg-[#141415]">Callsign</option>
                  <option value="severity" className="bg-[#141415]">Priority</option>
                  <option value="speed" className="bg-[#141415]">Speed</option>
                  <option value="crimestat" className="bg-[#141415]">Crimestat</option>
                </select>
              </label>

              <div className="flex items-center gap-1 flex-wrap">
                {FILTER_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={filter === opt.id}
                    onClick={() => setFilter(opt.id)}
                    className={`px-2 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                      filter === opt.id
                        ? 'bg-sky-500/20 text-sky-300 border border-sky-400/50'
                        : 'bg-[#232325] text-[#a1a1a6] hover:text-[#ededed] border border-white/[0.08]'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Fleet Aggregate Radial Gauges (shown when pilots are connected) */}
          {summary.total > 0 && (
            <div className="pt-3 border-t border-white/[0.08] flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <RingGauge
                  label="Avg Hull"
                  value={summary.avgHull}
                  colorHex={integrityColor(summary.avgHull ?? 0, '#10b981')}
                />
                <RingGauge
                  label="Avg Shld"
                  value={summary.avgShield}
                  colorHex={integrityColor(summary.avgShield ?? 0, '#38bdf8')}
                />
                <RingGauge
                  label="Avg HP"
                  value={summary.avgActorHp}
                  colorHex={integrityColor(summary.avgActorHp ?? 0, '#34d399')}
                />
                <RingGauge
                  label="Avg H2"
                  value={summary.avgHydrogen}
                  colorHex={integrityColor(summary.avgHydrogen ?? 0, '#38bdf8')}
                />
                <RingGauge
                  label="Avg QT"
                  value={summary.avgQuantum}
                  colorHex={integrityColor(summary.avgQuantum ?? 0, '#f59e0b')}
                />
              </div>
              <div className="text-[11px] mono-telemetry text-[#85858b] hidden sm:block">
                Showing {filteredPilots.length} of {summary.total}
              </div>
            </div>
          )}
        </div>

        {/* Pilot Grid */}
        <div className="flex-1 min-h-0 overflow-y-auto pr-1">
          {filteredPilots.length === 0 ? (
            <div className="h-full min-h-60 glass-panel rounded-xl flex flex-col items-center justify-center text-center p-8 text-[#85858b] space-y-2">
              <Users className="w-8 h-8 text-[#85858b]" />
              <p className="text-sm font-medium text-[#ededed]">
                {allPilots.length === 0
                  ? 'Awaiting fleet telemetry'
                  : 'No pilots match active filter'}
              </p>
              <p className="text-xs text-[#a1a1a6] max-w-sm">
                {allPilots.length === 0
                  ? 'Connect an ORB Desktop Client with a valid relay token to stream telemetry'
                  : 'Clear the search query or switch the status filter above'}
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3 pb-2">
              {filteredPilots.map((pilot) => (
                <PilotCard
                  key={pilot.pilotId}
                  pilot={pilot}
                  selected={selectedPilotId === pilot.pilotId}
                  onSelect={() => {
                    selectPilot(pilot.pilotId);
                    setRightTab('inspector');
                  }}
                />
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Right Tactical Panel */}
      <aside className="w-full lg:w-96 xl:w-[416px] shrink-0 min-h-84 lg:min-h-0 glass-panel rounded-xl flex flex-col overflow-hidden">
        <div
          role="tablist"
          aria-label="Tactical inspector tabs"
          className="grid grid-cols-3 border-b border-white/[0.08] bg-[#141415] shrink-0"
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
            className={`flex items-center justify-center gap-2 py-2 text-xs font-medium border-b-2 transition-colors cursor-pointer ${
              rightTab === 'inspector'
                ? 'border-sky-400 text-[#ededed] bg-[#19191b]'
                : 'border-transparent text-[#85858b] hover:text-[#ededed]'
            }`}
          >
            <Activity className="w-3.5 h-3.5" />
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
            className={`flex items-center justify-center gap-2 py-2 text-xs font-medium border-b-2 transition-colors cursor-pointer ${
              rightTab === 'comms'
                ? 'border-sky-400 text-[#ededed] bg-[#19191b]'
                : 'border-transparent text-[#85858b] hover:text-[#ededed]'
            }`}
          >
            <Bell className="w-3.5 h-3.5" />
            Comms
            {alerts.length > 0 && (
              <span className="px-1.5 py-0.5 rounded-full bg-amber-500/20 text-amber-300 text-[11px] mono-telemetry leading-none">
                {alerts.length}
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
            className={`flex items-center justify-center gap-2 py-2 text-xs font-medium border-b-2 transition-colors cursor-pointer ${
              rightTab === 'split'
                ? 'border-sky-400 text-[#ededed] bg-[#19191b]'
                : 'border-transparent text-[#85858b] hover:text-[#ededed]'
            }`}
          >
            <Coins className="w-3.5 h-3.5" />
            Split
          </button>
        </div>

        <div className="flex-1 min-h-0 overflow-hidden">
          {rightTab === 'inspector' && <InspectorTab pilot={selectedPilot} />}
          {rightTab === 'comms' && <CommsAlertsTab />}
          {rightTab === 'split' && <ContractSplitTab />}
        </div>
      </aside>
    </main>
  );
}

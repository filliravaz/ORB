import { useMemo, useState } from 'react';
import {
  Activity,
  Bell,
  Coins,
  Search,
  ShieldAlert,
  Users,
} from 'lucide-react';
import { useFleetStore } from '../../store/fleetStore';
import { CommsAlertsTab } from './CommsAlertsTab';
import { ContractSplitTab } from './ContractSplitTab';
import { InspectorTab } from './InspectorTab';
import { PilotCard } from './PilotCard';
import { isCriticalPilot } from './telemetryHelpers';

type FleetFilter = 'all' | 'crimestat' | 'critical' | 'landed' | 'inflight';
type TacticalTab = 'inspector' | 'comms' | 'split';

const FILTER_OPTIONS: { id: FleetFilter; label: string }[] = [
  { id: 'all', label: 'All' },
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
  const [rightTab, setRightTab] = useState<TacticalTab>('inspector');

  const allPilots = useMemo(
    () =>
      Object.values(pilotsMap).sort((a, b) =>
        a.callsign.localeCompare(b.callsign),
      ),
    [pilotsMap],
  );

  const filteredPilots = useMemo(() => {
    const q = search.trim().toLowerCase();
    return allPilots.filter((pilot) => {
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
  }, [allPilots, filter, search]);

  const crimestatCount = useMemo(
    () => allPilots.filter((p) => (p.status?.crimeStat ?? 0) > 0).length,
    [allPilots],
  );
  const criticalCount = useMemo(
    () => allPilots.filter((p) => isCriticalPilot(p)).length,
    [allPilots],
  );

  const selectedPilot =
    (selectedPilotId ? pilotsMap[selectedPilotId] : null) ?? null;

  return (
    <div className="flex-1 min-h-0 flex flex-col lg:flex-row gap-4 p-4 tactical-grid-bg overflow-hidden">
      {/* Left/Main Area: Fleet Roster & Status Grid */}
      <div className="flex-1 min-w-0 min-h-0 flex flex-col gap-3">
        {/* Telemetry Summary & Filter Bar */}
        <div className="glass-panel rounded-xl p-3 flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 flex-wrap">
            <div className="flex items-center gap-1.5 text-xs mono-telemetry text-slate-200">
              <Users className="w-4 h-4 text-sky-400" />
              <span className="font-bold">{allPilots.length}</span>
              <span className="text-slate-400">Online</span>
            </div>

            {crimestatCount > 0 && (
              <div className="flex items-center gap-1 text-xs mono-telemetry text-red-300 px-2 py-0.5 rounded bg-red-500/15 border border-red-500/35">
                <ShieldAlert className="w-3.5 h-3.5" />
                <span>{crimestatCount} Crimestat</span>
              </div>
            )}

            {criticalCount > 0 && (
              <div className="flex items-center gap-1 text-xs mono-telemetry text-amber-300 px-2 py-0.5 rounded bg-amber-500/15 border border-amber-500/35">
                <Activity className="w-3.5 h-3.5" />
                <span>{criticalCount} Critical</span>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 flex-1 justify-end min-w-[260px]">
            <div className="relative flex-1 max-w-xs min-w-[180px]">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Filter callsign, ship, location..."
                className="w-full rounded-lg bg-slate-950/80 border border-slate-700/80 focus:border-sky-400/60 focus:outline-none pl-8 pr-3 py-1.5 text-xs text-slate-100"
              />
            </div>

            <div className="flex items-center gap-1 flex-wrap">
              {FILTER_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setFilter(opt.id)}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-semibold transition-colors cursor-pointer ${
                    filter === opt.id
                      ? 'bg-sky-500/25 text-sky-200 border border-sky-400/45'
                      : 'bg-slate-900/80 text-slate-400 hover:text-slate-200 border border-slate-800'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Pilot Grid */}
        <div className="flex-1 min-h-0 overflow-y-auto pr-1">
          {filteredPilots.length === 0 ? (
            <div className="h-full min-h-[240px] glass-panel rounded-xl flex flex-col items-center justify-center text-center p-8 text-slate-400 space-y-2">
              <Users className="w-9 h-9 text-sky-400/35" />
              <p className="text-sm font-semibold text-slate-200">
                {allPilots.length === 0
                  ? 'Awaiting Fleet Telemetry'
                  : 'No Pilots Match Active Filter'}
              </p>
              <p className="text-xs text-slate-500 max-w-sm">
                {allPilots.length === 0
                  ? 'Connect an ORB Desktop Client with a valid relay token to stream real-time pilot telemetry.'
                  : 'Clear the search query or switch the status filter above.'}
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
      <aside className="w-full lg:w-[380px] xl:w-[410px] shrink-0 min-h-[340px] lg:min-h-0 glass-panel rounded-xl flex flex-col overflow-hidden">
        <div className="grid grid-cols-3 border-b border-sky-400/15 bg-slate-950/60 shrink-0">
          <button
            type="button"
            onClick={() => setRightTab('inspector')}
            className={`flex items-center justify-center gap-1.5 py-2.5 text-xs font-semibold border-b-2 transition-colors cursor-pointer ${
              rightTab === 'inspector'
                ? 'border-sky-400 text-sky-200 bg-sky-500/10'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <Activity className="w-3.5 h-3.5" />
            Inspector
          </button>

          <button
            type="button"
            onClick={() => setRightTab('comms')}
            className={`flex items-center justify-center gap-1.5 py-2.5 text-xs font-semibold border-b-2 transition-colors cursor-pointer ${
              rightTab === 'comms'
                ? 'border-sky-400 text-sky-200 bg-sky-500/10'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <Bell className="w-3.5 h-3.5" />
            Comms
            {alerts.length > 0 && (
              <span className="px-1.5 py-0.2 rounded-full bg-amber-500/20 text-amber-300 text-[10px] mono-telemetry">
                {alerts.length}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setRightTab('split')}
            className={`flex items-center justify-center gap-1.5 py-2.5 text-xs font-semibold border-b-2 transition-colors cursor-pointer ${
              rightTab === 'split'
                ? 'border-sky-400 text-sky-200 bg-sky-500/10'
                : 'border-transparent text-slate-400 hover:text-slate-200'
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
    </div>
  );
}

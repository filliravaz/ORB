import { useMemo, useState } from 'react';
import { Check, Coins, Copy, Plus, Trash2 } from 'lucide-react';
import { useFleetStore } from '../../store/fleetStore';

interface ManualParticipant {
  id: string;
  callsign: string;
}

interface ParticipantOverride {
  included?: boolean;
  weight?: number;
}

export function ContractSplitTab() {
  const pilotsMap = useFleetStore((s) => s.pilots);
  const onlinePilots = useMemo(() => Object.values(pilotsMap), [pilotsMap]);

  const [grossPayout, setGrossPayout] = useState<string>('150000');
  const [expenses, setExpenses] = useState<string>('0');
  const [splitMode, setSplitMode] = useState<'equal' | 'weighted'>('equal');
  const [manualParticipants, setManualParticipants] = useState<
    ManualParticipant[]
  >([]);
  const [overrides, setOverrides] = useState<
    Record<string, ParticipantOverride>
  >({});
  const [customCallsign, setCustomCallsign] = useState('');
  const [copied, setCopied] = useState(false);

  const participants = useMemo(() => {
    const fleetEntries = onlinePilots.map((pilot) => {
      const ov = overrides[pilot.pilotId];
      return {
        id: pilot.pilotId,
        callsign: pilot.callsign,
        included: ov?.included ?? true,
        weight: ov?.weight ?? 1,
        fromFleet: true,
      };
    });

    const manualEntries = manualParticipants.map((m) => {
      const ov = overrides[m.id];
      return {
        id: m.id,
        callsign: m.callsign,
        included: ov?.included ?? true,
        weight: ov?.weight ?? 1,
        fromFleet: false,
      };
    });

    return [...fleetEntries, ...manualEntries];
  }, [onlinePilots, manualParticipants, overrides]);

  const gross = Math.max(0, Number(grossPayout) || 0);
  const exp = Math.max(0, Number(expenses) || 0);
  const netPool = Math.max(0, gross - exp);

  const activeParticipants = participants.filter((p) => p.included);
  const totalWeight =
    splitMode === 'equal'
      ? activeParticipants.length
      : activeParticipants.reduce(
          (sum, p) => sum + Math.max(0, p.weight || 0),
          0,
        );

  const rows = useMemo(() => {
    return participants.map((p) => {
      if (!p.included || totalWeight <= 0) {
        return { ...p, sharePct: 0, amount: 0 };
      }
      const w = splitMode === 'equal' ? 1 : Math.max(0, p.weight || 0);
      const ratio = w / totalWeight;
      return {
        ...p,
        sharePct: ratio * 100,
        amount: Math.floor(netPool * ratio),
      };
    });
  }, [participants, splitMode, totalWeight, netPool]);

  const allocatedTotal = rows.reduce((sum, r) => sum + r.amount, 0);
  const remainder = activeParticipants.length > 0 && totalWeight > 0
    ? netPool - allocatedTotal
    : 0;

  const handleAddParticipant = () => {
    const name = customCallsign.trim();
    if (!name) return;
    setManualParticipants((prev) => [
      ...prev,
      {
        id: `manual-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        callsign: name,
      },
    ]);
    setCustomCallsign('');
  };

  const toggleIncluded = (id: string, currentIncluded: boolean) => {
    setOverrides((prev) => ({
      ...prev,
      [id]: { ...prev[id], included: !currentIncluded },
    }));
  };

  const updateWeight = (id: string, val: string) => {
    const num = Math.max(0, Number(val) || 0);
    setOverrides((prev) => ({
      ...prev,
      [id]: { ...prev[id], weight: num },
    }));
  };

  const removeManual = (id: string) => {
    setManualParticipants((prev) => prev.filter((p) => p.id !== id));
    setOverrides((prev) => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
  };

  const handleCopySummary = async () => {
    const lines = [
      `ORB Contract Payout Summary (${splitMode.toUpperCase()})`,
      `Gross: ${gross.toLocaleString()} aUEC | Expenses: ${exp.toLocaleString()} aUEC | Net: ${netPool.toLocaleString()} aUEC`,
      '---',
      ...rows
        .filter((r) => r.included)
        .map(
          (r) =>
            `• ${r.callsign}: ${r.amount.toLocaleString()} aUEC (${r.sharePct.toFixed(1)}%)`,
        ),
    ];

    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard blocked
    }
  };

  return (
    <div className="p-4 space-y-4 overflow-y-auto h-full">
      <div className="rounded-lg bg-slate-950/60 border border-sky-400/20 p-3 space-y-3">
        <div className="flex items-center justify-between">
          <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-sky-300">
            <Coins className="w-3.5 h-3.5 text-amber-400" />
            Contract Split Calculator
          </span>

          <div className="flex rounded-md bg-slate-900 border border-slate-700/80 p-0.5 text-[10px] font-semibold">
            <button
              type="button"
              onClick={() => setSplitMode('equal')}
              className={`px-2 py-0.5 rounded cursor-pointer ${
                splitMode === 'equal'
                  ? 'bg-sky-500/25 text-sky-200'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Equal
            </button>
            <button
              type="button"
              onClick={() => setSplitMode('weighted')}
              className={`px-2 py-0.5 rounded cursor-pointer ${
                splitMode === 'weighted'
                  ? 'bg-sky-500/25 text-sky-200'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Weighted
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <label className="space-y-1">
            <span className="text-[10px] uppercase tracking-wider text-slate-400 block">
              Total Payout (aUEC)
            </span>
            <input
              type="number"
              min={0}
              step={1000}
              value={grossPayout}
              onChange={(e) => setGrossPayout(e.target.value)}
              className="w-full rounded-md bg-slate-900 border border-slate-700/80 px-2.5 py-1.5 text-xs mono-telemetry text-slate-100 focus:border-sky-400/60 focus:outline-none"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[10px] uppercase tracking-wider text-slate-400 block">
              Expenses (aUEC)
            </span>
            <input
              type="number"
              min={0}
              step={500}
              value={expenses}
              onChange={(e) => setExpenses(e.target.value)}
              className="w-full rounded-md bg-slate-900 border border-slate-700/80 px-2.5 py-1.5 text-xs mono-telemetry text-slate-100 focus:border-sky-400/60 focus:outline-none"
            />
          </label>
        </div>

        <div className="flex items-center justify-between pt-2 border-t border-slate-800/80 text-xs mono-telemetry">
          <span className="text-slate-400">Net Distributable</span>
          <span className="font-bold text-emerald-300">
            {netPool.toLocaleString()} aUEC
          </span>
        </div>
        {remainder > 0 && (
          <div className="text-[10px] mono-telemetry text-amber-300/90 text-right">
            Rounding remainder: {remainder.toLocaleString()} aUEC unallocated
          </div>
        )}
      </div>

      {/* Add non-relay crew member */}
      <div className="flex gap-2">
        <input
          type="text"
          value={customCallsign}
          onChange={(e) => setCustomCallsign(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              handleAddParticipant();
            }
          }}
          placeholder="Add manual crew callsign..."
          className="flex-1 min-w-0 rounded-md bg-slate-900/90 border border-slate-700/80 px-2.5 py-1.5 text-xs text-slate-100 focus:border-sky-400/60 focus:outline-none"
        />
        <button
          type="button"
          onClick={handleAddParticipant}
          disabled={!customCallsign.trim()}
          className="inline-flex items-center gap-1 rounded-md bg-slate-800 hover:bg-slate-700 border border-slate-600/70 px-2.5 py-1.5 text-xs font-semibold text-slate-200 disabled:opacity-40 cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
          Add
        </button>
      </div>

      {/* Participants List */}
      <div className="space-y-1.5">
        {rows.length === 0 ? (
          <div className="rounded-lg border border-dashed border-slate-800 py-6 text-center text-[11px] text-slate-500">
            No online pilots yet. Add a crew member manually above or wait for
            pilots to join.
          </div>
        ) : (
          <div className="divide-y divide-slate-800/80 rounded-lg border border-slate-800 bg-slate-950/55">
            {rows.map((row) => (
              <div
                key={row.id}
                className="flex items-center justify-between gap-2 px-3 py-2 text-xs"
              >
                <label className="flex items-center gap-2 min-w-0 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={row.included}
                    onChange={() => toggleIncluded(row.id, row.included)}
                    className="rounded border-slate-600 bg-slate-900 text-sky-400 focus:ring-sky-500"
                  />
                  <span
                    className={`truncate font-medium ${
                      row.included
                        ? 'text-slate-100'
                        : 'text-slate-500 line-through'
                    }`}
                  >
                    {row.callsign}
                  </span>
                </label>

                <div className="flex items-center gap-2 shrink-0">
                  {splitMode === 'weighted' && row.included && (
                    <input
                      type="number"
                      min={0}
                      step={0.5}
                      value={row.weight}
                      onChange={(e) => updateWeight(row.id, e.target.value)}
                      className="w-14 rounded bg-slate-900 border border-slate-700 px-1.5 py-0.5 text-[11px] mono-telemetry text-right text-slate-200"
                      title="Share weight"
                    />
                  )}
                  <div className="text-right mono-telemetry min-w-[92px]">
                    <div className="text-amber-300 font-semibold">
                      {row.amount.toLocaleString()}
                    </div>
                    <div className="text-[10px] text-slate-500">
                      {row.sharePct.toFixed(1)}%
                    </div>
                  </div>
                  {!row.fromFleet && (
                    <button
                      type="button"
                      onClick={() => removeManual(row.id)}
                      className="p-1 text-slate-500 hover:text-red-300 cursor-pointer"
                      aria-label={`Remove ${row.callsign}`}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <button
        type="button"
        onClick={() => void handleCopySummary()}
        disabled={activeParticipants.length === 0}
        className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-sky-500/20 hover:bg-sky-500/30 border border-sky-400/40 px-3 py-2 text-xs font-semibold text-sky-200 transition-colors disabled:opacity-45 cursor-pointer"
      >
        {copied ? (
          <>
            <Check className="w-3.5 h-3.5 text-emerald-300" />
            Copied Payout Summary
          </>
        ) : (
          <>
            <Copy className="w-3.5 h-3.5" />
            Copy Payout Summary
          </>
        )}
      </button>
    </div>
  );
}

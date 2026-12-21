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
      <div className="rounded-lg bg-[#141415] border border-white/[0.08] p-3 space-y-3">
        <div className="flex items-center justify-between">
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#ededed]">
            <Coins className="w-3.5 h-3.5 text-[#85858b]" />
            Contract split
          </span>

          <div className="flex rounded-md bg-[#232325] border border-white/[0.08] p-1 text-[11px] font-medium">
            <button
              type="button"
              aria-pressed={splitMode === 'equal'}
              onClick={() => setSplitMode('equal')}
              className={`px-2 py-1 rounded cursor-pointer ${
                splitMode === 'equal'
                  ? 'bg-sky-500/20 text-sky-300'
                  : 'text-[#85858b] hover:text-[#ededed]'
              }`}
            >
              Equal
            </button>
            <button
              type="button"
              aria-pressed={splitMode === 'weighted'}
              onClick={() => setSplitMode('weighted')}
              className={`px-2 py-1 rounded cursor-pointer ${
                splitMode === 'weighted'
                  ? 'bg-sky-500/20 text-sky-300'
                  : 'text-[#85858b] hover:text-[#ededed]'
              }`}
            >
              Weighted
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <label className="space-y-1">
            <span className="text-[11px] text-[#85858b] block">
              Total payout (aUEC)
            </span>
            <input
              type="number"
              min={0}
              step={1000}
              value={grossPayout}
              onChange={(e) => setGrossPayout(e.target.value)}
              className="w-full rounded-md bg-[#19191b] border border-white/[0.08] px-2 py-1.5 text-xs mono-telemetry text-[#ededed] focus:border-sky-400/60"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[11px] text-[#85858b] block">
              Expenses (aUEC)
            </span>
            <input
              type="number"
              min={0}
              step={500}
              value={expenses}
              onChange={(e) => setExpenses(e.target.value)}
              className="w-full rounded-md bg-[#19191b] border border-white/[0.08] px-2 py-1.5 text-xs mono-telemetry text-[#ededed] focus:border-sky-400/60"
            />
          </label>
        </div>

        <div className="flex items-center justify-between pt-2 border-t border-white/[0.08] text-xs mono-telemetry">
          <span className="text-[#a1a1a6]">Net distributable</span>
          <span className="font-semibold text-emerald-300">
            {netPool.toLocaleString()} aUEC
          </span>
        </div>
        {remainder > 0 && (
          <div className="text-[11px] mono-telemetry text-amber-300/90 text-right">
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
          placeholder="Add crew callsign"
          className="flex-1 min-w-0 rounded-md bg-[#141415] border border-white/[0.08] px-2 py-1.5 text-xs text-[#ededed] placeholder:text-[#85858b] focus:border-sky-400/60"
        />
        <button
          type="button"
          onClick={handleAddParticipant}
          disabled={!customCallsign.trim()}
          className="inline-flex items-center gap-1 rounded-md bg-[#232325] hover:bg-[#2a2a2d] border border-white/[0.08] px-2 py-1.5 text-xs font-medium text-[#ededed] disabled:opacity-40 cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
          Add
        </button>
      </div>

      {/* Participants List */}
      <div className="space-y-2">
        {rows.length === 0 ? (
          <div className="rounded-lg border border-dashed border-white/[0.08] py-6 text-center text-[11px] text-[#85858b]">
            No online pilots yet — add a crew member above
          </div>
        ) : (
          <div className="divide-y divide-white/[0.08] rounded-lg border border-white/[0.08] bg-[#141415]">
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
                    className="rounded border-white/[0.16] bg-[#232325] text-sky-400 focus:ring-sky-500"
                  />
                  <span
                    className={`truncate font-medium ${
                      row.included
                        ? 'text-[#ededed]'
                        : 'text-[#85858b] line-through'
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
                      className="w-16 rounded bg-[#232325] border border-white/[0.08] px-2 py-0.5 text-[11px] mono-telemetry text-right text-[#ededed]"
                      title="Share weight"
                    />
                  )}
                  <div className="text-right mono-telemetry min-w-24">
                    <div className="text-[#ededed] font-medium">
                      {row.amount.toLocaleString()}
                    </div>
                    <div className="text-[11px] text-[#85858b]">
                      {row.sharePct.toFixed(1)}%
                    </div>
                  </div>
                  {!row.fromFleet && (
                    <button
                      type="button"
                      onClick={() => removeManual(row.id)}
                      className="p-2 min-w-8 min-h-8 inline-flex items-center justify-center rounded-md text-[#85858b] hover:text-red-300 cursor-pointer"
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
        className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-sky-500/20 hover:bg-sky-500/30 border border-sky-400/40 px-3 py-2 text-xs font-medium text-sky-300 transition-colors disabled:opacity-45 cursor-pointer"
      >
        {copied ? (
          <>
            <Check className="w-3.5 h-3.5 text-emerald-300" />
            Copied payout summary
          </>
        ) : (
          <>
            <Copy className="w-3.5 h-3.5" />
            Copy payout summary
          </>
        )}
      </button>
    </div>
  );
}

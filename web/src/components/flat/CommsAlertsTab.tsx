import { useState, type FormEvent } from 'react';
import {
  Activity,
  Bell,
  CheckCheck,
  Radio,
  Send,
} from 'lucide-react';
import { sendAdminAlert } from '../../api/alerts';
import { useFleetStore } from '../../store/fleetStore';
import { formatRelativeTime } from './telemetryHelpers';

function alertKindBadge(kind: string): string {
  const k = kind.toLowerCase();
  if (k.includes('sos')) {
    return 'bg-red-500/20 text-red-200 border-red-500/50';
  }
  if (k.includes('help')) {
    return 'bg-amber-500/20 text-amber-200 border-amber-500/50';
  }
  if (k.includes('contract')) {
    return 'bg-emerald-500/20 text-emerald-200 border-emerald-500/50';
  }
  return 'bg-sky-500/20 text-sky-200 border-sky-400/50';
}

export function CommsAlertsTab() {
  const alerts = useFleetStore((s) => s.alerts);
  const events = useFleetStore((s) => s.events);

  const [mode, setMode] = useState<'alert' | 'notice'>('alert');
  const [kind, setKind] = useState<'Comms' | 'Help' | 'Sos' | 'Contract'>('Comms');
  const [level, setLevel] = useState<'info' | 'warn' | 'error'>('info');
  const [shipName, setShipName] = useState('COMMAND');
  const [message, setMessage] = useState('');
  const [sending, setSending] = useState(false);
  const [feedback, setFeedback] = useState<{
    type: 'ok' | 'err';
    text: string;
  } | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = message.trim();
    if (!trimmed) return;

    setSending(true);
    setFeedback(null);
    try {
      await sendAdminAlert(
        mode === 'notice'
          ? { mode: 'notice', level, message: trimmed }
          : {
              mode: 'alert',
              kind,
              shipName: shipName.trim() || 'COMMAND',
              message: trimmed,
            },
      );
      setMessage('');
      setFeedback({
        type: 'ok',
        text:
          mode === 'notice'
            ? `HUD notice (${level.toUpperCase()}) sent to all pilots.`
            : `Fleet ${kind.toUpperCase()} alert broadcast.`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to send broadcast',
      });
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="flex flex-col h-full overflow-hidden">
      {/* Admin Broadcast Form */}
      <form
        onSubmit={handleSubmit}
        className="p-3.5 border-b border-sky-400/15 bg-slate-950/50 space-y-2.5 shrink-0"
      >
        <div className="flex items-center justify-between">
          <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-sky-300">
            <Radio className="w-3.5 h-3.5" />
            Command Broadcast
          </span>

          <div className="flex rounded-md bg-slate-900 border border-slate-700/80 p-0.5 text-[10px] font-semibold">
            <button
              type="button"
              onClick={() => setMode('alert')}
              className={`px-2 py-0.5 rounded cursor-pointer ${
                mode === 'alert'
                  ? 'bg-sky-500/25 text-sky-200'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Fleet Alert
            </button>
            <button
              type="button"
              onClick={() => setMode('notice')}
              className={`px-2 py-0.5 rounded cursor-pointer ${
                mode === 'notice'
                  ? 'bg-amber-500/25 text-amber-200'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              HUD Notice
            </button>
          </div>
        </div>

        <div className="flex gap-2">
          {mode === 'alert' ? (
            <>
              <select
                value={kind}
                onChange={(e) =>
                  setKind(
                    e.target.value as 'Comms' | 'Help' | 'Sos' | 'Contract',
                  )
                }
                className="rounded-md bg-slate-900 border border-slate-700/80 px-2 py-1 text-xs text-slate-200 focus:border-sky-400/60 focus:outline-none"
              >
                <option value="Comms">COMMS</option>
                <option value="Contract">CONTRACT</option>
                <option value="Help">HELP</option>
                <option value="Sos">SOS</option>
              </select>
              <input
                type="text"
                value={shipName}
                onChange={(e) => setShipName(e.target.value)}
                placeholder="Origin / Ship"
                className="flex-1 min-w-0 rounded-md bg-slate-900 border border-slate-700/80 px-2.5 py-1 text-xs text-slate-200 focus:border-sky-400/60 focus:outline-none"
              />
            </>
          ) : (
            <select
              value={level}
              onChange={(e) =>
                setLevel(e.target.value as 'info' | 'warn' | 'error')
              }
              className="w-full rounded-md bg-slate-900 border border-slate-700/80 px-2.5 py-1 text-xs text-slate-200 focus:border-sky-400/60 focus:outline-none"
            >
              <option value="info">Level: INFO</option>
              <option value="warn">Level: WARN</option>
              <option value="error">Level: ERROR</option>
            </select>
          )}
        </div>

        <div className="flex gap-2">
          <input
            type="text"
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            placeholder={
              mode === 'notice'
                ? 'HUD banner notice to all desktop overlays...'
                : 'Fleet alert message...'
            }
            className="flex-1 min-w-0 rounded-md bg-slate-900 border border-slate-700/80 px-2.5 py-1.5 text-xs text-slate-100 focus:border-sky-400/60 focus:outline-none"
          />
          <button
            type="submit"
            disabled={sending || !message.trim()}
            className="shrink-0 inline-flex items-center gap-1 rounded-md bg-sky-500/20 hover:bg-sky-500/30 border border-sky-400/40 px-3 py-1.5 text-xs font-semibold text-sky-200 disabled:opacity-45 cursor-pointer"
          >
            <Send className="w-3.5 h-3.5" />
            Send
          </button>
        </div>

        {feedback && (
          <div
            className={`text-[11px] ${
              feedback.type === 'ok' ? 'text-emerald-300' : 'text-red-300'
            }`}
          >
            {feedback.text}
          </div>
        )}
      </form>

      {/* Scrollable Feed: Alerts + Discrete Events */}
      <div className="flex-1 overflow-y-auto p-3.5 space-y-4">
        <section className="space-y-2">
          <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-slate-300">
            <span className="inline-flex items-center gap-1.5">
              <Bell className="w-3.5 h-3.5 text-amber-400" />
              Active Alerts ({alerts.length})
            </span>
          </div>

          {alerts.length === 0 ? (
            <div className="rounded-lg border border-dashed border-slate-800 py-4 text-center text-[11px] text-slate-500">
              No fleet alerts in current session.
            </div>
          ) : (
            <div className="space-y-2">
              {alerts.map((alert) => (
                <div
                  key={alert.alertId}
                  className="rounded-lg bg-slate-950/65 border border-slate-800/90 p-2.5 space-y-1.5 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span
                        className={`px-1.5 py-0.5 rounded border text-[9px] font-bold uppercase mono-telemetry ${alertKindBadge(alert.kind)}`}
                      >
                        {alert.kind}
                      </span>
                      <span className="font-semibold text-slate-100 truncate">
                        {alert.sender}
                      </span>
                      {alert.shipName && (
                        <span className="text-[10px] text-slate-400 truncate">
                          ({alert.shipName})
                        </span>
                      )}
                    </div>
                    <span className="text-[10px] mono-telemetry text-slate-500 shrink-0">
                      {formatRelativeTime(alert.timestampMs)}
                    </span>
                  </div>

                  <p className="text-slate-200 text-xs leading-snug">
                    {alert.message}
                  </p>

                  {alert.ackedBy.length > 0 && (
                    <div className="flex items-center gap-1 flex-wrap pt-1 border-t border-slate-800/70 text-[10px] text-emerald-300">
                      <CheckCheck className="w-3 h-3 shrink-0" />
                      <span>ACK: {alert.ackedBy.join(', ')}</span>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="space-y-2">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-300">
            <Activity className="w-3.5 h-3.5 text-sky-400" />
            Discrete Event Log ({events.length})
          </div>

          {events.length === 0 ? (
            <div className="rounded-lg border border-dashed border-slate-800 py-4 text-center text-[11px] text-slate-500">
              No discrete pilot events logged yet.
            </div>
          ) : (
            <div className="rounded-lg bg-slate-950/60 border border-slate-800/90 divide-y divide-slate-800/70">
              {events.map((ev, index) => (
                <div
                  key={`${ev.ts}-${ev.callsign}-${index}`}
                  className="px-2.5 py-2 text-[11px] space-y-0.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-200">
                      {ev.callsign}
                    </span>
                    <span className="text-[10px] mono-telemetry text-slate-500">
                      {formatRelativeTime(ev.ts)}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 text-slate-400">
                    <span className="text-[10px] mono-telemetry text-sky-300">
                      {ev.kind}
                    </span>
                    {ev.detail && <span className="truncate">· {ev.detail}</span>}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

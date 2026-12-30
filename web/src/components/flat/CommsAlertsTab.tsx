import { useMemo, useState, type FormEvent } from 'react';
import {
  Activity,
  AlertTriangle,
  Bell,
  CheckCheck,
  Lock,
  Radio,
  Send,
  X,
} from 'lucide-react';
import { dismissAlert, sendAdminAlert, setCommsPolicy } from '../../api/alerts';
import { useAuthStore } from '../../store/authStore';
import { useFleetStore } from '../../store/fleetStore';
import {
  deriveCriticalAlerts,
  formatRelativeTime,
  isSosAlert,
} from './telemetryHelpers';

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

export function CommsAlertsTab({
  onSelectPilot,
}: {
  onSelectPilot?: (pilotId: string) => void;
} = {}) {
  const user = useAuthStore((s) => s.user);
  const isAdmin = user?.role === 'Admin';
  const isMuted = Boolean(user?.isMuted);
  const pilotsMap = useFleetStore((s) => s.pilots);
  const alerts = useFleetStore((s) => s.alerts);
  const events = useFleetStore((s) => s.events);
  const freeTextViewersOnly = useFleetStore((s) => s.freeTextViewersOnly);
  const setFreeTextViewersOnly = useFleetStore((s) => s.setFreeTextViewersOnly);
  const autoAlerts = useMemo(
    () => deriveCriticalAlerts(Object.values(pilotsMap)),
    [pilotsMap],
  );

  const [mode, setMode] = useState<'alert' | 'notice'>('alert');
  const [kind, setKind] = useState<'Comms' | 'Help' | 'Sos' | 'Contract'>('Comms');
  const [level, setLevel] = useState<'info' | 'warn' | 'error'>('info');
  const [shipName, setShipName] = useState('COMMAND');
  const [message, setMessage] = useState('');
  const [sending, setSending] = useState(false);
  const [updatingPolicy, setUpdatingPolicy] = useState(false);
  const [dismissingId, setDismissingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    type: 'ok' | 'err';
    text: string;
  } | null>(null);

  const handleToggleFreeTextPolicy = async () => {
    const next = !freeTextViewersOnly;
    setUpdatingPolicy(true);
    setFeedback(null);
    try {
      const res = await setCommsPolicy(next);
      setFreeTextViewersOnly(res.freeTextViewersOnly);
    } catch (err) {
      setFeedback({
        type: 'err',
        text:
          err instanceof Error
            ? err.message
            : 'Failed to update comms policy',
      });
    } finally {
      setUpdatingPolicy(false);
    }
  };

  const handleDismissAlert = async (alertId: string) => {
    setDismissingId(alertId);
    setFeedback(null);
    try {
      await dismissAlert(alertId);
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to dismiss alert',
      });
    } finally {
      setDismissingId(null);
    }
  };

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
        className="p-3 border-b border-white/[0.08] bg-[#0e1015] space-y-2 shrink-0"
      >
        <div className="flex items-center justify-between">
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#f1f5f9]">
            <Radio className="w-3.5 h-3.5 text-[#64748b]" />
            {isAdmin ? 'Command broadcast' : 'Fleet message'}
          </span>

          {isAdmin && (
            <div className="flex rounded-md bg-[#171a22] border border-white/[0.08] p-1 text-[11px] font-medium">
              <button
                type="button"
                aria-pressed={mode === 'alert'}
                onClick={() => setMode('alert')}
                className={`px-2 py-1 rounded cursor-pointer ${
                  mode === 'alert'
                    ? 'bg-sky-500/20 text-sky-300'
                    : 'text-[#64748b] hover:text-[#f1f5f9]'
                }`}
              >
                Fleet alert
              </button>
              <button
                type="button"
                aria-pressed={mode === 'notice'}
                onClick={() => setMode('notice')}
                className={`px-2 py-1 rounded cursor-pointer ${
                  mode === 'notice'
                    ? 'bg-amber-500/20 text-amber-200'
                    : 'text-[#64748b] hover:text-[#f1f5f9]'
                }`}
              >
                HUD notice
              </button>
            </div>
          )}
        </div>

        {isMuted ? (
          <div className="rounded-md bg-amber-500/10 border border-amber-500/30 px-2.5 py-2 text-[11px] text-amber-200">
            You are muted and cannot send fleet messages.
          </div>
        ) : (
        <>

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
                className="rounded-md bg-[#12141a] border border-white/[0.08] px-2 py-1 text-xs text-[#f1f5f9] focus:border-sky-400/60"
              >
                <option value="Comms">Comms</option>
                <option value="Contract">Contract</option>
                <option value="Help">Help</option>
                <option value="Sos">SOS</option>
              </select>
              <input
                type="text"
                value={shipName}
                onChange={(e) => setShipName(e.target.value)}
                placeholder="Origin or ship"
                className="flex-1 min-w-0 rounded-md bg-[#12141a] border border-white/[0.08] px-2 py-1 text-xs text-[#f1f5f9] placeholder:text-[#64748b] focus:border-sky-400/60"
              />
            </>
          ) : (
            <select
              value={level}
              onChange={(e) =>
                setLevel(e.target.value as 'info' | 'warn' | 'error')
              }
              className="w-full rounded-md bg-[#12141a] border border-white/[0.08] px-2 py-1 text-xs text-[#f1f5f9] focus:border-sky-400/60"
            >
              <option value="info">Level: Info</option>
              <option value="warn">Level: Warn</option>
              <option value="error">Level: Error</option>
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
                ? 'HUD notice message'
                : 'Alert message'
            }
            className="flex-1 min-w-0 rounded-md bg-[#12141a] border border-white/[0.08] px-2 py-1.5 text-xs text-[#f1f5f9] placeholder:text-[#64748b] focus:border-sky-400/60"
          />
          <button
            type="submit"
            disabled={sending || !message.trim()}
            className="shrink-0 inline-flex items-center gap-1 rounded-md bg-sky-500/20 hover:bg-sky-500/30 border border-sky-400/40 px-3 py-1.5 text-xs font-medium text-sky-300 disabled:opacity-45 cursor-pointer"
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
        </>
        )}

        {isAdmin ? (
          <div className="flex items-center justify-between gap-2 pt-2 border-t border-white/[0.06]">
            <div className="min-w-0">
              <div className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[#cbd5e1]">
                <Lock className="w-3 h-3 text-[#64748b] shrink-0" />
                <span>Viewers-only free text</span>
              </div>
              <p className="text-[10px] text-[#64748b] leading-snug">
                Non-viewers can still call for Help / SOS and cancel it.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={freeTextViewersOnly}
              aria-label="Restrict free text messages to viewers only"
              disabled={updatingPolicy}
              onClick={() => void handleToggleFreeTextPolicy()}
              className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors cursor-pointer disabled:opacity-50 ${
                freeTextViewersOnly
                  ? 'bg-sky-500/35 border-sky-400/60'
                  : 'bg-[#171a22] border-white/[0.12]'
              }`}
            >
              <span
                className={`inline-block h-3.5 w-3.5 transform rounded-full transition-transform ${
                  freeTextViewersOnly
                    ? 'translate-x-4 bg-sky-300'
                    : 'translate-x-0.5 bg-[#64748b]'
                }`}
              />
            </button>
          </div>
        ) : freeTextViewersOnly ? (
          <div className="flex items-center gap-1.5 pt-2 border-t border-white/[0.06] text-[10.5px] text-sky-300/90">
            <Lock className="w-3 h-3 shrink-0" />
            <span>Free-text chat is restricted to viewers (Help / SOS remains open).</span>
          </div>
        ) : null}
      </form>

      {/* Scrollable Feed: Auto Alerts + Manual Comms + Discrete Events */}
      <div className="flex-1 overflow-y-auto p-3 space-y-4">
        {autoAlerts.length > 0 && (
          <section className="space-y-2">
            <div className="flex items-center justify-between text-xs font-medium text-red-300">
              <span className="inline-flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5" />
                System alerts ({autoAlerts.length})
              </span>
              <span className="text-[10px] mono-telemetry uppercase tracking-wider text-[#64748b]">
                Auto
              </span>
            </div>

            <div className="space-y-1.5">
              {autoAlerts.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onSelectPilot?.(item.pilotId)}
                  className={`w-full text-left rounded-lg border px-3 py-2 text-xs transition-colors cursor-pointer flex items-start justify-between gap-2 ${
                    item.severity === 'critical'
                      ? 'bg-red-500/12 border-red-500/35 hover:border-red-400/60'
                      : 'bg-amber-500/10 border-amber-500/30 hover:border-amber-400/55'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span
                        className={`text-[11px] font-semibold ${
                          item.severity === 'critical'
                            ? 'text-red-200'
                            : 'text-amber-200'
                        }`}
                      >
                        {item.label}
                      </span>
                      <span className="text-[11px] text-[#f1f5f9] truncate">
                        · {item.callsign}
                      </span>
                    </div>
                    <div className="text-[10.5px] text-[#94a3b8] truncate mt-0.5">
                      {item.detail}
                    </div>
                  </div>
                  <span className="text-[9.5px] mono-telemetry uppercase px-1.5 py-0.5 rounded bg-[#0e1015]/80 border border-white/[0.08] text-[#94a3b8] shrink-0">
                    {item.severity === 'critical' ? 'CRIT' : 'WARN'}
                  </span>
                </button>
              ))}
            </div>
          </section>
        )}

        <section className="space-y-2">
          <div className="flex items-center justify-between text-xs font-medium text-[#94a3b8]">
            <span className="inline-flex items-center gap-1.5">
              <Bell className="w-3.5 h-3.5 text-[#64748b]" />
              Comms alerts ({alerts.length})
            </span>
            <span className="text-[10px] mono-telemetry uppercase tracking-wider text-[#64748b]">
              Manual
            </span>
          </div>

          {alerts.length === 0 ? (
            <div className="rounded-lg border border-dashed border-white/[0.08] py-4 text-center text-[11px] text-[#64748b]">
              No fleet alerts in current session
            </div>
          ) : (
            <div className="space-y-2">
              {alerts.map((alert) => (
                <div
                  key={alert.alertId}
                  className="rounded-lg bg-[#0e1015] border border-white/[0.08] p-3 space-y-1.5 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span
                        className={`px-1.5 py-0.5 rounded border text-[11px] font-medium mono-telemetry ${alertKindBadge(alert.kind)}`}
                      >
                        {alert.kind}
                      </span>
                      <span className="font-medium text-[#f1f5f9] truncate">
                        {alert.sender}
                      </span>
                      {alert.shipName && (
                        <span className="text-[11px] text-[#64748b] truncate">
                          ({alert.shipName})
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <span className="text-[11px] mono-telemetry text-[#64748b]">
                        {formatRelativeTime(alert.timestampMs)}
                      </span>
                      {!isMuted && (isSosAlert(alert) || isAdmin) && (
                        <button
                          type="button"
                          disabled={dismissingId === alert.alertId}
                          onClick={() => void handleDismissAlert(alert.alertId)}
                          title={
                            isSosAlert(alert)
                              ? 'Dismiss stale SOS for all viewers'
                              : 'Dismiss comms alert for all viewers'
                          }
                          aria-label={`Dismiss ${alert.kind} from ${alert.sender}`}
                          className={`inline-flex items-center gap-0.5 rounded border px-1.5 py-0.5 text-[10px] font-medium transition-colors disabled:opacity-50 cursor-pointer ${
                            isSosAlert(alert)
                              ? 'bg-red-500/15 hover:bg-red-500/25 border-red-500/35 text-red-200'
                              : 'bg-white/[0.04] hover:bg-red-500/15 border-white/[0.12] hover:border-red-500/35 text-[#94a3b8] hover:text-red-200'
                          }`}
                        >
                          <X className="w-2.5 h-2.5" strokeWidth={2} />
                          Dismiss
                        </button>
                      )}
                    </div>
                  </div>

                  <p className="text-[#f1f5f9] text-xs leading-snug">
                    {alert.message}
                  </p>

                  {alert.ackedBy.length > 0 && (
                    <div className="flex items-center gap-1 flex-wrap pt-1 border-t border-white/[0.08] text-[11px] text-emerald-300">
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
          <div className="flex items-center gap-1.5 text-xs font-medium text-[#94a3b8]">
            <Activity className="w-3.5 h-3.5 text-[#64748b]" />
            Event log ({events.length})
          </div>

          {events.length === 0 ? (
            <div className="rounded-lg border border-dashed border-white/[0.08] py-4 text-center text-[11px] text-[#64748b]">
              No discrete pilot events logged yet
            </div>
          ) : (
            <div className="rounded-lg bg-[#0e1015] border border-white/[0.08] divide-y divide-white/[0.08]">
              {events.map((ev, index) => (
                <div
                  key={`${ev.ts}-${ev.callsign}-${index}`}
                  className="px-3 py-2 text-[11px] space-y-0.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-[#f1f5f9]">
                      {ev.callsign}
                    </span>
                    <span className="text-[11px] mono-telemetry text-[#64748b]">
                      {formatRelativeTime(ev.ts)}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 text-[#94a3b8]">
                    <span className="text-[11px] mono-telemetry text-[#f1f5f9]">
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

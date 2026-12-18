import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  Check,
  Copy,
  KeyRound,
  Plus,
  RefreshCw,
  Trash2,
  X,
  AlertCircle,
  Terminal,
} from 'lucide-react';
import { createToken, listTokens, revokeToken } from '../../api/tokens';
import type { CreatedRelayTokenDto, RelayTokenDto } from '../../types/telemetry';

interface TokenManagerModalProps {
  open: boolean;
  onClose: () => void;
}

function formatDate(iso: string | null): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function getTokenStatus(token: RelayTokenDto): 'active' | 'revoked' | 'expired' {
  if (token.revokedAt) return 'revoked';
  if (token.expiresAt && new Date(token.expiresAt).getTime() <= Date.now()) {
    return 'expired';
  }
  return 'active';
}

function TokenManagerContent({ onClose }: { onClose: () => void }) {
  const [tokens, setTokens] = useState<RelayTokenDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [label, setLabel] = useState('Desktop Client');
  const [expiryDays, setExpiryDays] = useState<string>('never');
  const [creating, setCreating] = useState(false);
  const [newlyCreated, setNewlyCreated] = useState<CreatedRelayTokenDto | null>(
    null,
  );
  const [copied, setCopied] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  const refreshTokens = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await listTokens();
      setTokens(data);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to load relay tokens',
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    listTokens()
      .then((data) => {
        if (!cancelled) {
          setTokens(data);
          setLoading(false);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(
            err instanceof Error ? err.message : 'Failed to load relay tokens',
          );
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    setCreating(true);
    setError(null);
    setCopied(false);

    let expiresAt: string | null = null;
    if (expiryDays !== 'never') {
      const days = Number(expiryDays);
      if (Number.isFinite(days) && days > 0) {
        expiresAt = new Date(Date.now() + days * 86_400_000).toISOString();
      }
    }

    try {
      const created = await createToken(
        label.trim() || 'Desktop Client',
        expiresAt,
      );
      setNewlyCreated(created);
      setLabel('Desktop Client');
      await refreshTokens();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to create relay token',
      );
    } finally {
      setCreating(false);
    }
  };

  const handleRevoke = async (tokenId: string) => {
    setRevokingId(tokenId);
    setError(null);
    try {
      await revokeToken(tokenId);
      await refreshTokens();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to revoke relay token',
      );
    } finally {
      setRevokingId(null);
    }
  };

  const handleCopy = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Fallback ignored if clipboard blocked
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 backdrop-blur-sm p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl glass-panel-elevated rounded-xl overflow-hidden flex flex-col max-h-[88vh]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-sky-400/15 bg-slate-950/50">
          <div className="flex items-center gap-2.5">
            <KeyRound className="w-5 h-5 text-sky-400" />
            <div>
              <h2 className="text-sm font-bold uppercase tracking-wider text-slate-100">
                Desktop Relay Tokens
              </h2>
              <p className="text-xs text-slate-400">
                Manage bearer credentials for your local ORB Rust desktop
                client.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-slate-800/70 transition-colors cursor-pointer"
            aria-label="Close token manager"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-5">
          {error && (
            <div className="flex items-center gap-2 rounded-lg bg-red-500/10 border border-red-500/30 px-3.5 py-2.5 text-xs text-red-300">
              <AlertCircle className="w-4 h-4 text-red-400 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {newlyCreated && (
            <div className="rounded-lg bg-emerald-500/10 border border-emerald-400/35 p-4 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold uppercase tracking-wider text-emerald-300">
                  New Token Issued — Copy Now
                </span>
                <span className="text-[11px] text-emerald-200/80">
                  Shown once only
                </span>
              </div>
              <div className="flex items-center gap-2">
                <code className="flex-1 rounded bg-slate-950/90 border border-emerald-400/30 px-3 py-2 text-xs mono-telemetry text-emerald-200 break-all select-all">
                  {newlyCreated.rawToken}
                </code>
                <button
                  type="button"
                  onClick={() => void handleCopy(newlyCreated.rawToken)}
                  className="shrink-0 inline-flex items-center gap-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/40 px-3 py-2 text-xs font-semibold text-emerald-200 transition-colors cursor-pointer"
                >
                  {copied ? (
                    <>
                      <Check className="w-3.5 h-3.5" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      Copy
                    </>
                  )}
                </button>
              </div>
              <p className="text-[11px] text-slate-300">
                Store this secret safely. Revoking it immediately disconnects
                any active gRPC stream using this token.
              </p>
            </div>
          )}

          <form
            onSubmit={handleCreate}
            className="rounded-lg bg-slate-950/50 border border-sky-400/15 p-3.5 flex flex-wrap items-end gap-3"
          >
            <label className="flex-1 min-w-[180px]">
              <span className="text-[11px] uppercase tracking-wider text-slate-400 block mb-1">
                Token Label
              </span>
              <input
                type="text"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                maxLength={128}
                placeholder="Desktop Client"
                className="w-full rounded-lg bg-slate-900/90 border border-slate-700/80 focus:border-sky-400/60 focus:outline-none px-3 py-1.5 text-sm text-slate-100"
              />
            </label>

            <label className="w-36">
              <span className="text-[11px] uppercase tracking-wider text-slate-400 block mb-1">
                Expiration
              </span>
              <select
                value={expiryDays}
                onChange={(e) => setExpiryDays(e.target.value)}
                className="w-full rounded-lg bg-slate-900/90 border border-slate-700/80 focus:border-sky-400/60 focus:outline-none px-2.5 py-1.5 text-sm text-slate-100"
              >
                <option value="never">Never</option>
                <option value="7">7 Days</option>
                <option value="30">30 Days</option>
                <option value="90">90 Days</option>
              </select>
            </label>

            <button
              type="submit"
              disabled={creating}
              className="inline-flex items-center gap-1.5 rounded-lg bg-sky-500/20 hover:bg-sky-500/30 border border-sky-400/40 px-3.5 py-1.5 text-sm font-semibold text-sky-200 transition-colors disabled:opacity-50 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              {creating ? 'Issuing...' : 'Create Token'}
            </button>
          </form>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                Issued Tokens ({tokens.length})
              </h3>
              <button
                type="button"
                onClick={() => void refreshTokens()}
                disabled={loading}
                className="inline-flex items-center gap-1 text-xs text-sky-300 hover:text-sky-200 cursor-pointer disabled:opacity-50"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`}
                />
                Refresh
              </button>
            </div>

            {tokens.length === 0 ? (
              <div className="rounded-lg border border-dashed border-slate-700/80 py-8 text-center text-xs text-slate-500">
                {loading
                  ? 'Loading relay tokens...'
                  : 'No relay tokens created yet. Issue one above to connect your desktop client.'}
              </div>
            ) : (
              <div className="divide-y divide-slate-800/80 rounded-lg border border-slate-800/90 bg-slate-950/40">
                {tokens.map((token) => {
                  const status = getTokenStatus(token);
                  return (
                    <div
                      key={token.id}
                      className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex items-center gap-2">
                          <span className="font-semibold text-slate-100 truncate">
                            {token.label}
                          </span>
                          <span className="mono-telemetry text-[11px] px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700/70 text-slate-300">
                            {token.tokenPrefix}…
                          </span>
                          {status === 'active' && (
                            <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 text-[10px] font-semibold uppercase">
                              Active
                            </span>
                          )}
                          {status === 'revoked' && (
                            <span className="px-1.5 py-0.5 rounded bg-red-500/15 text-red-300 border border-red-500/30 text-[10px] font-semibold uppercase">
                              Revoked
                            </span>
                          )}
                          {status === 'expired' && (
                            <span className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30 text-[10px] font-semibold uppercase">
                              Expired
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap gap-x-4 gap-y-0.5 text-[11px] text-slate-400 mono-telemetry">
                          <span>Created: {formatDate(token.createdAt)}</span>
                          <span>Last Used: {formatDate(token.lastUsedAt)}</span>
                          {token.expiresAt && (
                            <span>Expires: {formatDate(token.expiresAt)}</span>
                          )}
                        </div>
                      </div>

                      {status === 'active' && (
                        <button
                          type="button"
                          onClick={() => void handleRevoke(token.id)}
                          disabled={revokingId === token.id}
                          className="shrink-0 inline-flex items-center gap-1 rounded-md bg-red-500/10 hover:bg-red-500/20 border border-red-500/30 px-2.5 py-1 text-[11px] font-semibold text-red-300 transition-colors disabled:opacity-50 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          {revokingId === token.id ? 'Revoking...' : 'Revoke'}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="rounded-lg bg-slate-900/60 border border-sky-400/15 p-3.5 space-y-1.5">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-sky-300">
              <Terminal className="w-3.5 h-3.5" />
              Desktop Client Setup Hint
            </div>
            <p className="text-xs text-slate-400 leading-relaxed">
              In the ORB Desktop Relay app, set the gRPC relay URL (default port{' '}
              <code className="mono-telemetry text-slate-200">:5001</code>) and
              paste your{' '}
              <code className="mono-telemetry text-sky-300">orb_live_…</code>{' '}
              token into the Relay Token field. Ensure Star Citizen is running
              in Borderless Windowed mode with local telemetry enabled.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}

export function TokenManagerModal({ open, onClose }: TokenManagerModalProps) {
  if (!open) return null;
  return <TokenManagerContent onClose={onClose} />;
}

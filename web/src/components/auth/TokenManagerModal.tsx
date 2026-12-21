import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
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

  const dialogRef = useRef<HTMLDivElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const prevFocused = document.activeElement as HTMLElement | null;
    closeBtnRef.current?.focus();
    return () => {
      prevFocused?.focus();
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
        return;
      }
      if (e.key !== 'Tab' || !dialogRef.current) return;
      const focusable = Array.from(
        dialogRef.current.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      );
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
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
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="token-manager-title"
    >
      <div
        ref={dialogRef}
        className="w-full max-w-2xl glass-panel-elevated rounded-lg overflow-hidden flex flex-col max-h-[88vh]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-4 py-4 border-b border-white/[0.08] bg-[#19191b]">
          <div className="flex items-center gap-3">
            <KeyRound className="w-4 h-4 text-[#a1a1a6]" strokeWidth={1.5} />
            <div>
              <h2
                id="token-manager-title"
                className="text-sm font-semibold text-[#ededed]"
              >
                Desktop relay tokens
              </h2>
              <p className="text-xs text-[#a1a1a6]">
                Manage bearer credentials for your local ORB Rust desktop client
              </p>
            </div>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            onClick={onClose}
            className="p-2 rounded-md text-[#a1a1a6] hover:text-[#ededed] hover:bg-[#232325] transition-colors cursor-pointer"
            aria-label="Close token manager"
          >
            <X className="w-4 h-4" strokeWidth={1.5} />
          </button>
        </div>

        <div className="p-4 overflow-y-auto space-y-4">
          {error && (
            <div className="flex items-center gap-2 rounded-md bg-red-500/10 border border-red-500/25 px-3 py-2 text-xs text-red-300">
              <AlertCircle className="w-4 h-4 text-red-400 shrink-0" strokeWidth={1.5} />
              <span>{error}</span>
            </div>
          )}

          {newlyCreated && (
            <div className="rounded-md bg-[#141415] border border-emerald-500/25 p-4 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-emerald-400">
                  New token issued — copy now
                </span>
                <span className="text-[11px] text-[#85858b]">
                  Shown once
                </span>
              </div>
              <div className="flex items-center gap-2">
                <code className="flex-1 rounded-md bg-[#0f0f10] border border-white/[0.08] px-3 py-2 text-xs mono-telemetry text-[#ededed] break-all select-all">
                  {newlyCreated.rawToken}
                </code>
                <button
                  type="button"
                  onClick={() => void handleCopy(newlyCreated.rawToken)}
                  className="shrink-0 inline-flex items-center gap-1.5 rounded-md bg-[#232325] hover:bg-white/[0.08] border border-white/[0.16] px-3 py-2 text-xs font-medium text-[#ededed] transition-colors cursor-pointer"
                >
                  {copied ? (
                    <>
                      <Check className="w-4 h-4" strokeWidth={1.5} />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="w-4 h-4" strokeWidth={1.5} />
                      Copy
                    </>
                  )}
                </button>
              </div>
              <p className="text-[11px] text-[#a1a1a6]">
                Store this secret safely; revoking it disconnects any active
                gRPC stream using this token
              </p>
            </div>
          )}

          <form
            onSubmit={handleCreate}
            className="rounded-md bg-[#141415] border border-white/[0.08] p-4 flex flex-wrap items-end gap-3"
          >
            <label className="flex-1 min-w-[180px]">
              <span className="text-xs text-[#a1a1a6] block mb-1">
                Token label
              </span>
              <input
                type="text"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                maxLength={128}
                placeholder="Desktop Client"
                className="w-full rounded-md bg-[#19191b] border border-white/[0.08] focus:border-sky-400/50 px-3 py-1.5 text-sm text-[#ededed]"
              />
            </label>

            <label className="w-36">
              <span className="text-xs text-[#a1a1a6] block mb-1">
                Expiration
              </span>
              <select
                value={expiryDays}
                onChange={(e) => setExpiryDays(e.target.value)}
                className="w-full rounded-md bg-[#19191b] border border-white/[0.08] focus:border-sky-400/50 px-3 py-1.5 text-sm text-[#ededed]"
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
              className="inline-flex items-center gap-1.5 rounded-md bg-sky-400/15 hover:bg-sky-400/20 border border-sky-400/30 px-3 py-1.5 text-sm font-medium text-sky-300 transition-colors disabled:opacity-50 cursor-pointer"
            >
              <Plus className="w-4 h-4" strokeWidth={1.5} />
              {creating ? 'Issuing' : 'Create token'}
            </button>
          </form>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-medium text-[#ededed]">
                Issued tokens ({tokens.length})
              </h3>
              <button
                type="button"
                onClick={() => void refreshTokens()}
                disabled={loading}
                className="inline-flex items-center gap-1.5 text-xs text-[#a1a1a6] hover:text-[#ededed] cursor-pointer disabled:opacity-50"
              >
                <RefreshCw
                  className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`}
                  strokeWidth={1.5}
                />
                Refresh
              </button>
            </div>

            {tokens.length === 0 ? (
              <div className="rounded-md border border-dashed border-white/[0.12] py-8 text-center text-xs text-[#85858b]">
                {loading
                  ? 'Loading relay tokens'
                  : 'No relay tokens created yet'}
              </div>
            ) : (
              <div className="divide-y divide-white/[0.08] rounded-md border border-white/[0.08] bg-[#141415]">
                {tokens.map((token) => {
                  const status = getTokenStatus(token);
                  return (
                    <div
                      key={token.id}
                      className="flex items-center justify-between gap-3 px-4 py-3 text-xs"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex items-center gap-2">
                          <span className="font-medium text-[#ededed] truncate">
                            {token.label}
                          </span>
                          <span className="mono-telemetry text-[11px] px-2 py-0.5 rounded-md bg-[#19191b] border border-white/[0.08] text-[#a1a1a6]">
                            {token.tokenPrefix}…
                          </span>
                          {status === 'active' && (
                            <span className="px-2 py-0.5 rounded-md bg-emerald-500/10 text-emerald-400 border border-emerald-500/25 text-[11px] font-medium">
                              Active
                            </span>
                          )}
                          {status === 'revoked' && (
                            <span className="px-2 py-0.5 rounded-md bg-red-500/10 text-red-400 border border-red-500/25 text-[11px] font-medium">
                              Revoked
                            </span>
                          )}
                          {status === 'expired' && (
                            <span className="px-2 py-0.5 rounded-md bg-amber-500/10 text-amber-400 border border-amber-500/25 text-[11px] font-medium">
                              Expired
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap gap-x-4 gap-y-0.5 text-[11px] text-[#85858b] mono-telemetry">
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
                          className="shrink-0 inline-flex items-center gap-1.5 rounded-md bg-[#19191b] hover:bg-red-500/10 border border-white/[0.08] hover:border-red-500/25 px-3 py-1.5 text-[11px] font-medium text-[#a1a1a6] hover:text-red-400 transition-colors disabled:opacity-50 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" strokeWidth={1.5} />
                          {revokingId === token.id ? 'Revoking' : 'Revoke'}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="rounded-md bg-[#141415] border border-white/[0.08] p-4 space-y-1.5">
            <div className="flex items-center gap-2 text-xs font-medium text-[#ededed]">
              <Terminal className="w-4 h-4 text-[#a1a1a6]" strokeWidth={1.5} />
              Desktop client setup
            </div>
            <p className="text-xs text-[#a1a1a6] leading-relaxed">
              In the ORB Desktop Relay app, set the gRPC relay URL (default port{' '}
              <code className="mono-telemetry text-[#ededed]">:5001</code>) and
              paste your{' '}
              <code className="mono-telemetry text-[#ededed]">orb_live_…</code>{' '}
              token into the Relay Token field; ensure Star Citizen is running
              in Borderless Windowed mode with local telemetry enabled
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

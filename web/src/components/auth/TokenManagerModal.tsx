import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  BookOpen,
  Check,
  Copy,
  ExternalLink,
  KeyRound,
  Plus,
  RefreshCw,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import { buildOrbConnectUri } from '../../api/config';
import { createToken, listTokens, revokeToken } from '../../api/tokens';
import type { CreatedRelayTokenDto, RelayTokenDto } from '../../types/telemetry';
import { SetupGuideContent } from '../setup/SetupGuideContent';
import { GrpcEndpointDisplay } from './GrpcEndpointDisplay';
import { usePublicRelayAddress } from './usePublicRelayAddress';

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

function getTokenStatus(
  token: RelayTokenDto,
): 'active' | 'revoked' | 'expired' {
  if (token.revokedAt) return 'revoked';
  if (token.expiresAt && new Date(token.expiresAt).getTime() <= Date.now()) {
    return 'expired';
  }
  return 'active';
}

function TokenManagerContent({ onClose }: { onClose: () => void }) {
  const [activeTab, setActiveTab] = useState<'tokens' | 'guide'>('tokens');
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
  const [showInactive, setShowInactive] = useState(false);
  const { address: relayAddress, ready: relayAddressReady } =
    usePublicRelayAddress();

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

  const activeCount = tokens.filter((t) => getTokenStatus(t) === 'active').length;
  const inactiveCount = tokens.length - activeCount;
  const visibleTokens = showInactive
    ? tokens
    : tokens.filter((t) => getTokenStatus(t) === 'active');

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-xs p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="token-manager-title"
    >
      <div
        ref={dialogRef}
        className="w-full max-w-3xl glass-panel-elevated rounded-xl overflow-hidden flex flex-col max-h-[90vh]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 border-b border-white/[0.075] bg-[#12141a]">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-lg bg-[#0e1015] border border-white/[0.08] text-sky-400">
              {activeTab === 'tokens' ? (
                <KeyRound className="w-4 h-4" strokeWidth={1.75} />
              ) : (
                <BookOpen className="w-4 h-4" strokeWidth={1.75} />
              )}
            </div>
            <div>
              <h2
                id="token-manager-title"
                className="text-sm font-semibold text-[#f1f5f9]"
              >
                {activeTab === 'tokens'
                  ? 'Relay tokens'
                  : 'Client & telemetry setup guide'}
              </h2>
              <p className="text-xs text-[#94a3b8]">
                {activeTab === 'tokens'
                  ? `${activeCount} active · Bearer credentials for your ORB desktop client`
                  : 'Connect ORB Client to Star Citizen local telemetry and this relay'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <div
              role="tablist"
              aria-label="Relay token and setup sections"
              className="flex items-center gap-0.5 p-1 rounded-lg bg-[#0e1015] border border-white/[0.08]"
            >
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'tokens'}
                onClick={() => setActiveTab('tokens')}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                  activeTab === 'tokens'
                    ? 'bg-sky-500/15 text-sky-300 border border-sky-400/30'
                    : 'text-[#94a3b8] hover:text-[#f1f5f9] border border-transparent'
                }`}
              >
                <KeyRound className="w-3.5 h-3.5" strokeWidth={1.75} />
                Tokens
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'guide'}
                onClick={() => setActiveTab('guide')}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                  activeTab === 'guide'
                    ? 'bg-sky-500/15 text-sky-300 border border-sky-400/30'
                    : 'text-[#94a3b8] hover:text-[#f1f5f9] border border-transparent'
                }`}
              >
                <BookOpen className="w-3.5 h-3.5" strokeWidth={1.75} />
                Setup guide
              </button>
            </div>

            <button
              ref={closeBtnRef}
              type="button"
              onClick={onClose}
              className="p-2 rounded-lg text-[#94a3b8] hover:text-[#f1f5f9] hover:bg-white/[0.06] transition-colors cursor-pointer"
              aria-label="Close token manager"
            >
              <X className="w-4 h-4" strokeWidth={1.75} />
            </button>
          </div>
        </div>

        <div className="p-5 overflow-y-auto space-y-4">
          {activeTab === 'guide' ? (
            <SetupGuideContent
              isSignedIn
              onOpenTokens={() => setActiveTab('tokens')}
            />
          ) : (
            <>
          {error && (
            <div className="flex items-center gap-2 rounded-lg bg-red-500/10 border border-red-500/25 px-3.5 py-2.5 text-xs text-red-200">
              <AlertCircle
                className="w-4 h-4 text-red-400 shrink-0"
                strokeWidth={1.75}
              />
              <span>{error}</span>
            </div>
          )}

          {newlyCreated && (
            <div className="rounded-lg bg-emerald-500/[0.06] border border-emerald-500/30 p-4 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-emerald-300">
                  New token ready — copy now
                </span>
                <span className="text-[11px] mono-telemetry text-[#64748b]">
                  Shown once
                </span>
              </div>
              <div className="flex items-stretch gap-2">
                <code className="flex-1 rounded-lg bg-[#0e1015] border border-white/[0.1] px-3 py-2 text-xs mono-telemetry text-[#f1f5f9] break-all select-all">
                  {newlyCreated.rawToken}
                </code>
                <button
                  type="button"
                  onClick={() => void handleCopy(newlyCreated.rawToken)}
                  className="shrink-0 inline-flex items-center gap-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/35 px-3.5 py-2 text-xs font-medium text-emerald-200 transition-colors cursor-pointer"
                >
                  {copied ? (
                    <>
                      <Check className="w-4 h-4" strokeWidth={2} />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="w-4 h-4" strokeWidth={1.75} />
                      Copy
                    </>
                  )}
                </button>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                {relayAddressReady ? (
                  <a
                    href={buildOrbConnectUri(relayAddress, newlyCreated.rawToken)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 active:bg-sky-600 px-3.5 py-2 text-xs font-semibold text-[#0c0d10] transition-colors"
                  >
                    <ExternalLink className="w-3.5 h-3.5" strokeWidth={2} />
                    One-click setup in ORB Client
                  </a>
                ) : (
                  <span
                    aria-disabled="true"
                    className="inline-flex items-center gap-1.5 rounded-lg bg-sky-500/40 px-3.5 py-2 text-xs font-semibold text-[#0c0d10]/70 cursor-wait"
                  >
                    Resolving relay URL…
                  </span>
                )}
                <span className="text-[11px] text-[#94a3b8]">
                  Uses <code className="mono-telemetry text-sky-300">orb://</code> (run client once first)
                </span>
              </div>
              <p className="text-[11px] text-[#94a3b8]">
                Revoking this token immediately disconnects any active gRPC
                stream using it.
              </p>
            </div>
          )}

          <form
            onSubmit={handleCreate}
            className="rounded-lg bg-[#0e1015] border border-white/[0.08] p-4 flex flex-wrap items-end gap-3"
          >
            <label className="flex-1 min-w-[180px]">
              <span className="text-[11px] font-medium text-[#94a3b8] block mb-1.5">
                Token label
              </span>
              <input
                type="text"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                maxLength={128}
                placeholder="Desktop Client"
                className="w-full rounded-lg bg-[#12141a] border border-white/[0.09] focus:border-sky-400/55 px-3 py-2 text-xs text-[#f1f5f9] placeholder:text-[#64748b]"
              />
            </label>

            <label className="w-36">
              <span className="text-[11px] font-medium text-[#94a3b8] block mb-1.5">
                Expiration
              </span>
              <select
                value={expiryDays}
                onChange={(e) => setExpiryDays(e.target.value)}
                className="w-full rounded-lg bg-[#12141a] border border-white/[0.09] focus:border-sky-400/55 px-3 py-2 text-xs text-[#f1f5f9]"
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
              className="inline-flex items-center gap-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 px-4 py-2 text-xs font-medium text-[#0c0d10] transition-colors disabled:opacity-50 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" strokeWidth={2} />
              {creating ? 'Issuing…' : 'Create token'}
            </button>
          </form>

          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-medium text-[#f1f5f9]">
                {showInactive ? 'Issued tokens' : 'Active tokens'}{' '}
                <span className="mono-telemetry text-[#64748b] ml-1">
                  ({visibleTokens.length})
                </span>
              </h3>
              <div className="flex items-center gap-3">
                {inactiveCount > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowInactive((prev) => !prev)}
                    className="text-xs text-[#94a3b8] hover:text-[#f1f5f9] transition-colors cursor-pointer"
                  >
                    {showInactive
                      ? 'Hide inactive'
                      : `Show inactive (${inactiveCount})`}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void refreshTokens()}
                  disabled={loading}
                  className="inline-flex items-center gap-1.5 text-xs text-[#94a3b8] hover:text-[#f1f5f9] cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`}
                    strokeWidth={1.75}
                  />
                  Refresh
                </button>
              </div>
            </div>

            {visibleTokens.length === 0 ? (
              <div className="rounded-lg border border-dashed border-white/[0.1] py-8 text-center text-xs text-[#64748b]">
                {loading
                  ? 'Loading relay tokens…'
                  : inactiveCount > 0 && !showInactive
                    ? 'No active relay tokens.'
                    : 'No relay tokens created yet.'}
              </div>
            ) : (
              <div className="divide-y divide-white/[0.06] rounded-lg border border-white/[0.08] bg-[#0e1015]">
                {visibleTokens.map((token) => {
                  const status = getTokenStatus(token);
                  return (
                    <div
                      key={token.id}
                      className="flex items-center justify-between gap-3 px-4 py-3 text-xs"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-medium text-[#f1f5f9] truncate">
                            {token.label}
                          </span>
                          <span className="mono-telemetry text-[11px] px-1.5 py-0.5 rounded bg-[#171a22] border border-white/[0.08] text-[#94a3b8]">
                            {token.tokenPrefix}…
                          </span>
                          {status === 'active' && (
                            <span className="px-2 py-0.5 rounded-full bg-emerald-500/12 text-emerald-300 border border-emerald-500/25 text-[10.5px] font-medium">
                              Active
                            </span>
                          )}
                          {status === 'revoked' && (
                            <span className="px-2 py-0.5 rounded-full bg-red-500/12 text-red-300 border border-red-500/25 text-[10.5px] font-medium">
                              Revoked
                            </span>
                          )}
                          {status === 'expired' && (
                            <span className="px-2 py-0.5 rounded-full bg-amber-500/12 text-amber-300 border border-amber-500/25 text-[10.5px] font-medium">
                              Expired
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap gap-x-4 gap-y-0.5 text-[11px] text-[#64748b] mono-telemetry">
                          <span>Created: {formatDate(token.createdAt)}</span>
                          <span>Last used: {formatDate(token.lastUsedAt)}</span>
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
                          className="shrink-0 inline-flex items-center gap-1.5 rounded-md bg-[#171a22] hover:bg-red-500/15 border border-white/[0.08] hover:border-red-500/30 px-3 py-1.5 text-[11px] font-medium text-[#94a3b8] hover:text-red-300 transition-colors disabled:opacity-50 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" strokeWidth={1.6} />
                          {revokingId === token.id ? 'Revoking…' : 'Revoke'}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="rounded-lg bg-[#0e1015] border border-white/[0.08] p-4 flex items-start gap-3">
            <Terminal
              className="w-4 h-4 text-[#94a3b8] shrink-0 mt-0.5"
              strokeWidth={1.6}
            />
            <div className="space-y-1.5 flex-1 min-w-0">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-medium text-[#f1f5f9]">
                  Desktop client setup
                </div>
                <button
                  type="button"
                  onClick={() => setActiveTab('guide')}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-sky-400 hover:text-sky-300 transition-colors cursor-pointer"
                >
                  <BookOpen className="w-3.5 h-3.5" strokeWidth={1.75} />
                  Watch animated setup guide
                </button>
              </div>
              <p className="text-xs text-[#94a3b8] leading-relaxed">
                In the ORB Desktop Relay app (<strong className="text-[#f1f5f9] font-medium">Connection</strong>),
                set the gRPC relay URL below, paste your{' '}
                <code className="mono-telemetry text-[#f1f5f9]">
                  orb_live_…
                </code>{' '}
                token into <strong className="text-[#f1f5f9] font-medium">Relay token</strong>, and
                link your Star Citizen telemetry passphrase in{' '}
                <strong className="text-[#f1f5f9] font-medium">Star Citizen link</strong>.
              </p>
              <GrpcEndpointDisplay />
            </div>
          </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export function TokenManagerModal({ open, onClose }: TokenManagerModalProps) {
  if (!open) return null;
  return <TokenManagerContent onClose={onClose} />;
}

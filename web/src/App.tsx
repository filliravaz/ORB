import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  ExternalLink,
  KeyRound,
  Loader2,
  Plus,
  RefreshCw,
  ShieldCheck,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import {
  buildOrbConnectUri,
  getPublicServerConfig,
  isVersionMismatch,
  THIRD_PARTY_LICENSES_URL,
  WEB_VERSION,
} from './api/config';
import { createToken, listTokens, revokeToken, rotateToken } from './api/tokens';
import { FleetWsClient } from './api/wsClient';
import { UsersPage } from './components/admin/UsersPage';
import { LoginGate } from './components/auth/LoginGate';
import { TokenManagerModal } from './components/auth/TokenManagerModal';
import { usePublicRelayAddress } from './components/auth/usePublicRelayAddress';
import { FlatView } from './components/flat/FlatView';
import { LegalPage, type LegalDoc } from './components/legal/LegalPage';
import { SelfTelemetryPanel } from './components/member/SelfTelemetryPanel';
import { RecordingsDrawer } from './components/replay/RecordingsDrawer';
import { ReplayScrubberBar } from './components/replay/ReplayScrubberBar';
import { SetupGuideContent } from './components/setup/SetupGuideContent';
import { TopBar } from './components/shell/TopBar';
import { useAuthStore } from './store/authStore';
import { useFleetStore } from './store/fleetStore';
import { useReplayStore } from './store/replayStore';
import { useViewStore } from './store/viewStore';
import type { CreatedRelayTokenDto, RelayTokenDto } from './types/telemetry';

const SimpleView = lazy(() =>
  import('./components/simple/SimpleView').then((m) => ({
    default: m.SimpleView,
  })),
);
const DetailedView = lazy(() =>
  import('./components/detailed/DetailedView').then((m) => ({
    default: m.DetailedView,
  })),
);

function getPortalTokenStatus(
  token: RelayTokenDto,
): 'active' | 'revoked' | 'expired' {
  if (token.revokedAt) return 'revoked';
  if (token.expiresAt && new Date(token.expiresAt).getTime() <= Date.now()) {
    return 'expired';
  }
  return 'active';
}

function formatShortDate(iso: string | null): string {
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

function MemberPortal({ onOpenTokens }: { onOpenTokens: () => void }) {
  const user = useAuthStore((s) => s.user);
  const [busy, setBusy] = useState<'create' | 'rotate' | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [token, setToken] = useState<CreatedRelayTokenDto | null>(null);
  const [tokens, setTokens] = useState<RelayTokenDto[]>([]);
  const [loadingTokens, setLoadingTokens] = useState(true);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { address: relayAddress, ready: relayAddressReady } =
    usePublicRelayAddress();

  const loadTokens = useCallback(async () => {
    setLoadingTokens(true);
    try {
      setTokens(await listTokens());
    } catch {
      // Keep portal usable even if list fetch fails
    } finally {
      setLoadingTokens(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    listTokens()
      .then((data) => {
        if (!cancelled) {
          setTokens(data);
        }
      })
      .catch(() => {
        // Keep portal usable even if list fetch fails
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingTokens(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const activeTokens = tokens.filter(
    (t) => getPortalTokenStatus(t) === 'active',
  );

  const handleCreate = async () => {
    setBusy('create');
    setError(null);
    setCopied(false);
    try {
      const created = await createToken('Desktop Client');
      setToken(created);
      await loadTokens();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create token');
    } finally {
      setBusy(null);
    }
  };

  const handleRotate = async () => {
    setBusy('rotate');
    setError(null);
    setCopied(false);
    try {
      const rotated = await rotateToken('Desktop Client');
      setToken(rotated);
      await loadTokens();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to rotate token');
    } finally {
      setBusy(null);
    }
  };

  const handleRevoke = async (id: string) => {
    setRevokingId(id);
    setError(null);
    try {
      await revokeToken(id);
      await loadTokens();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to revoke token');
    } finally {
      setRevokingId(null);
    }
  };

  const handleCopy = async () => {
    if (!token) return;
    try {
      await navigator.clipboard.writeText(token.rawToken);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard blocked
    }
  };

  return (
    <main className="flex-1 overflow-y-auto tactical-grid-bg px-4 py-8 sm:py-12">
      <div className="w-full max-w-3xl mx-auto space-y-4">
        {/* Hero Card: Quick Token Creation */}
        <section className="glass-panel-elevated rounded-xl p-6 space-y-5">
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1">
              <div className="inline-flex items-center gap-1.5 text-[11px] font-medium mono-telemetry text-emerald-400">
                <ShieldCheck className="w-3.5 h-3.5" strokeWidth={1.75} />
                Signed in as {user?.callsign}
              </div>
              <h1 className="text-xl font-semibold tracking-tight text-[#f1f5f9]">
                Your relay token
              </h1>
              <p className="text-xs text-[#94a3b8] leading-relaxed">
                Generate a personal token to link your ORB desktop client with
                the fleet relay.
              </p>
            </div>
            <span className="shrink-0 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#0e1015] border border-white/[0.08] text-[11px] mono-telemetry text-[#94a3b8]">
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  activeTokens.length > 0 ? 'bg-emerald-400' : 'bg-[#64748b]'
                }`}
              />
              {activeTokens.length} active
            </span>
          </div>

          {error && (
            <div
              role="alert"
              className="rounded-lg bg-red-500/10 border border-red-500/25 px-3.5 py-2.5 text-xs text-red-200"
            >
              {error}
            </div>
          )}

          {/* Immediate copy-once reveal */}
          {token && (
            <div className="rounded-lg bg-emerald-500/[0.06] border border-emerald-500/30 p-4 space-y-2.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-emerald-300">
                  Ready — copy your token now
                </span>
                <span className="text-[11px] mono-telemetry text-[#64748b]">
                  Shown once
                </span>
              </div>
              <div className="flex items-stretch gap-2">
                <code className="flex-1 rounded-lg bg-[#0e1015] border border-white/[0.1] px-3 py-2.5 text-xs mono-telemetry text-[#f1f5f9] break-all select-all">
                  {token.rawToken}
                </code>
                <button
                  type="button"
                  onClick={() => void handleCopy()}
                  className="shrink-0 inline-flex items-center gap-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/35 px-3.5 py-2 text-xs font-medium text-emerald-200 transition-colors cursor-pointer"
                >
                  {copied ? (
                    <Check className="w-4 h-4" strokeWidth={2} />
                  ) : (
                    <Copy className="w-4 h-4" strokeWidth={1.75} />
                  )}
                  {copied ? 'Copied' : 'Copy'}
                </button>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                {relayAddressReady ? (
                  <a
                    href={buildOrbConnectUri(relayAddress, token.rawToken)}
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
                    <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={2} />
                    Resolving relay URL…
                  </span>
                )}
                <span className="text-[11px] text-[#94a3b8]">
                  Opens <code className="mono-telemetry text-sky-300">orb://</code> directly (run client once first)
                </span>
              </div>
            </div>
          )}

          {/* Primary & Secondary Actions */}
          <div className="flex flex-col sm:flex-row gap-2.5">
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void handleCreate()}
              className="flex-1 inline-flex items-center justify-center gap-2 rounded-lg bg-sky-500 hover:bg-sky-400 active:bg-sky-600 py-2.5 px-4 text-sm font-medium text-[#0c0d10] transition-colors disabled:opacity-50 cursor-pointer"
            >
              <Plus className="w-4 h-4" strokeWidth={2} />
              {busy === 'create' ? 'Creating token…' : 'Create relay token'}
            </button>

            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void handleRotate()}
              title="Revokes existing Desktop Client tokens and issues a fresh one"
              className="sm:w-auto inline-flex items-center justify-center gap-2 rounded-lg bg-[#171a22] hover:bg-white/[0.08] border border-white/[0.12] py-2.5 px-4 text-sm font-medium text-[#f1f5f9] transition-colors disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw
                className={`w-4 h-4 text-[#94a3b8] ${
                  busy === 'rotate' ? 'animate-spin' : ''
                }`}
                strokeWidth={1.75}
              />
              {busy === 'rotate' ? 'Rotating…' : 'Rotate'}
            </button>
          </div>

          {/* Inline Active Tokens List */}
          <div className="pt-4 border-t border-white/[0.075] space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-[#94a3b8]">
                Active tokens
              </span>
              <button
                type="button"
                onClick={onOpenTokens}
                className="inline-flex items-center gap-1.5 text-xs text-sky-400 hover:text-sky-300 transition-colors cursor-pointer"
              >
                <KeyRound className="w-3.5 h-3.5" strokeWidth={1.6} />
                Advanced manager
              </button>
            </div>

            {loadingTokens ? (
              <div className="rounded-lg bg-[#0e1015] border border-white/[0.06] py-5 text-center text-xs text-[#64748b]">
                Loading tokens…
              </div>
            ) : activeTokens.length === 0 ? (
              <div className="rounded-lg border border-dashed border-white/[0.1] py-5 text-center text-xs text-[#64748b]">
                No active relay tokens yet. Click{' '}
                <span className="text-[#f1f5f9] font-medium">
                  Create relay token
                </span>{' '}
                above to get started.
              </div>
            ) : (
              <div className="divide-y divide-white/[0.06] rounded-lg border border-white/[0.08] bg-[#0e1015]">
                {activeTokens.map((t) => (
                  <div
                    key={t.id}
                    className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-medium text-[#f1f5f9] truncate">
                          {t.label}
                        </span>
                        <code className="mono-telemetry text-[11px] text-[#94a3b8]">
                          {t.tokenPrefix}…
                        </code>
                      </div>
                      <div className="text-[11px] mono-telemetry text-[#64748b] mt-0.5">
                        Last used: {formatShortDate(t.lastUsedAt)}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={revokingId === t.id}
                      onClick={() => void handleRevoke(t.id)}
                      className="shrink-0 inline-flex items-center gap-1 rounded-md bg-[#171a22] hover:bg-red-500/15 border border-white/[0.08] hover:border-red-500/30 px-2.5 py-1.5 text-[11px] font-medium text-[#94a3b8] hover:text-red-300 transition-colors disabled:opacity-50 cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" strokeWidth={1.6} />
                      {revokingId === t.id ? 'Revoking…' : 'Revoke'}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>

        {/* Live Self-Telemetry Diagnostic Panel */}
        <SelfTelemetryPanel />

        {/* Full Animated Desktop Client & SC Telemetry Setup Guide */}
        <section className="glass-panel rounded-xl p-5 sm:p-6 space-y-5">
          <div className="flex items-start gap-3">
            <div className="p-2 rounded-lg bg-[#0e1015] border border-white/[0.08] text-sky-400 shrink-0">
              <Terminal className="w-4 h-4" strokeWidth={1.6} />
            </div>
            <div className="space-y-0.5 text-xs">
              <h2 className="text-sm font-semibold text-[#f1f5f9]">
                How to connect ORB Client &amp; Star Citizen
              </h2>
              <p className="text-[#94a3b8] leading-relaxed">
                Follow the animated walkthrough and checklist below to connect
                both your{' '}
                <strong className="text-[#f1f5f9] font-medium">
                  ORB Relay
                </strong>{' '}
                account and{' '}
                <strong className="text-[#f1f5f9] font-medium">
                  Star Citizen
                </strong>{' '}
                local telemetry.
              </p>
            </div>
          </div>

          <SetupGuideContent isSignedIn />
        </section>

        <div className="flex items-center justify-center gap-3 text-[11px] text-[#64748b] pt-2">
          <a href="#/privacy" className="hover:text-[#f1f5f9] transition-colors">
            Privacy Policy
          </a>
          <span aria-hidden="true">·</span>
          <a href="#/terms" className="hover:text-[#f1f5f9] transition-colors">
            Terms of Service
          </a>
          <span aria-hidden="true">·</span>
          <a
            href={THIRD_PARTY_LICENSES_URL}
            target="_blank"
            rel="noreferrer"
            className="hover:text-[#f1f5f9] transition-colors"
          >
            Third-party licenses
          </a>
        </div>
      </div>
    </main>
  );
}

function getLegalDocFromHash(): LegalDoc | null {
  if (typeof window === 'undefined') return null;
  const hash = window.location.hash.toLowerCase();
  if (hash === '#/privacy') return 'privacy';
  if (hash === '#/terms') return 'terms';
  return null;
}

export function App() {
  const { user, loading, checkAuth } = useAuthStore();
  const applyEnvelope = useFleetStore((s) => s.applyEnvelope);
  const setWsStatus = useFleetStore((s) => s.setWsStatus);
  const clearFleet = useFleetStore((s) => s.clearFleet);
  const activeView = useViewStore((s) => s.activeView);
  const loadAssetCatalog = useViewStore((s) => s.loadAssetCatalog);
  const replayMode = useReplayStore((s) => s.mode);
  const fetchSessions = useReplayStore((s) => s.fetchSessions);
  const exitReplay = useReplayStore((s) => s.exitReplay);
  const setDrawerOpen = useReplayStore((s) => s.setDrawerOpen);

  const [tokensOpen, setTokensOpen] = useState(false);
  const [legalDoc, setLegalDoc] = useState<LegalDoc | null>(() =>
    getLegalDocFromHash(),
  );
  const [serverVersion, setServerVersion] = useState('');
  const [versionBannerDismissed, setVersionBannerDismissed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void getPublicServerConfig().then((cfg) => {
      if (!cancelled) {
        setServerVersion(cfg.version);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const onHashChange = () => setLegalDoc(getLegalDocFromHash());
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  const isAdmin = user?.role === 'Admin';
  const canViewTelemetry = Boolean(isAdmin || user?.canViewTelemetry);

  useEffect(() => {
    void checkAuth();
  }, [checkAuth]);

  useEffect(() => {
    if (!canViewTelemetry) return;
    void loadAssetCatalog();
  }, [canViewTelemetry, loadAssetCatalog]);

  // Fetch recording status immediately on Admin login so REC indicator in TopBar is accurate;
  // cleanly tear down any replay session & fleet state when signing out or non-viewer.
  useEffect(() => {
    if (!isAdmin) {
      exitReplay();
      setDrawerOpen(false);
      if (!canViewTelemetry) {
        clearFleet();
      }
      return;
    }
    void fetchSessions();
  }, [
    isAdmin,
    canViewTelemetry,
    fetchSessions,
    exitReplay,
    setDrawerOpen,
    clearFleet,
  ]);

  // Connect live /ws/fleet for telemetry viewers (Admins or explicitly granted users) in 'live' mode.
  // Do NOT clear fleet in this effect's cleanup so entering replay cannot race and wipe an incoming replay snapshot;
  // enterReplay(), exitReplay(), and sign-out handle fleet clearing explicitly.
  useEffect(() => {
    if (!canViewTelemetry || replayMode !== 'live') {
      setWsStatus('disconnected');
      return;
    }

    const client = new FleetWsClient({
      onStatusChange: setWsStatus,
      onEnvelope: applyEnvelope,
    });
    client.start();

    return () => {
      client.stop();
    };
  }, [canViewTelemetry, replayMode, applyEnvelope, setWsStatus]);

  if (legalDoc) {
    return (
      <LegalPage
        doc={legalDoc}
        onNavigate={(doc) => {
          window.location.hash = `#/${doc}`;
        }}
        onBack={() => {
          window.location.hash = '';
          setLegalDoc(null);
        }}
      />
    );
  }

  if (loading) {
    return (
      <div className="min-h-screen w-full tactical-grid-bg flex flex-col items-center justify-center gap-3 text-[#94a3b8]">
        <Loader2 className="w-5 h-5 animate-spin text-sky-400" strokeWidth={1.75} />
        <span className="text-xs mono-telemetry text-[#64748b]">
          Verifying session
        </span>
      </div>
    );
  }

  if (!user) {
    return <LoginGate />;
  }

  const showVersionMismatch =
    !versionBannerDismissed && isVersionMismatch(WEB_VERSION, serverVersion);

  return (
    <div className="h-screen w-full flex flex-col overflow-hidden bg-[#0c0d10] text-[#f1f5f9]">
      <TopBar onOpenTokens={() => setTokensOpen(true)} />

      {showVersionMismatch && (
        <div
          role="status"
          className="flex items-center justify-between gap-3 px-4 py-2 bg-amber-500/15 border-b border-amber-400/30 text-xs text-amber-200"
        >
          <div className="flex items-center gap-2 min-w-0">
            <AlertTriangle
              className="w-3.5 h-3.5 text-amber-400 shrink-0"
              strokeWidth={1.75}
            />
            <span className="truncate">
              Version mismatch: web viewer{' '}
              <code className="mono-telemetry text-amber-100">{WEB_VERSION}</code>{' '}
              vs server{' '}
              <code className="mono-telemetry text-amber-100">
                {serverVersion}
              </code>
              . Refresh or update your deployment.
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="rounded-md bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/35 px-2.5 py-1 text-[11px] font-medium text-amber-100 transition-colors cursor-pointer"
            >
              Reload
            </button>
            <button
              type="button"
              onClick={() => setVersionBannerDismissed(true)}
              aria-label="Dismiss version mismatch notice"
              className="p-1 rounded-md text-amber-300/80 hover:text-amber-100 hover:bg-white/[0.06] transition-colors cursor-pointer"
            >
              <X className="w-3.5 h-3.5" strokeWidth={1.75} />
            </button>
          </div>
        </div>
      )}

      <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
        {!canViewTelemetry ? (
          <MemberPortal onOpenTokens={() => setTokensOpen(true)} />
        ) : activeView === 'users' && isAdmin ? (
          <UsersPage />
        ) : activeView === 'flat' ? (
          <FlatView />
        ) : activeView === 'simple' ? (
          <Suspense
            fallback={
              <div className="flex-1 tactical-grid-bg flex flex-col items-center justify-center gap-3 text-[#94a3b8]">
                <Loader2 className="w-5 h-5 animate-spin text-sky-400" strokeWidth={1.75} />
                <span className="text-xs mono-telemetry text-[#64748b]">
                  Loading starmap view
                </span>
              </div>
            }
          >
            <SimpleView />
          </Suspense>
        ) : activeView === 'detailed' ? (
          <Suspense
            fallback={
              <div className="flex-1 tactical-grid-bg flex flex-col items-center justify-center gap-3 text-[#94a3b8]">
                <Loader2 className="w-5 h-5 animate-spin text-sky-400" strokeWidth={1.75} />
                <span className="text-xs mono-telemetry text-[#64748b]">
                  Loading detailed view
                </span>
              </div>
            }
          >
            <DetailedView />
          </Suspense>
        ) : (
          <FlatView />
        )}
      </div>

      {isAdmin && <ReplayScrubberBar />}
      {isAdmin && <RecordingsDrawer />}

      <TokenManagerModal
        open={tokensOpen}
        onClose={() => setTokensOpen(false)}
      />
    </div>
  );
}

export default App;

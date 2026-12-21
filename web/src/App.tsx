import { lazy, Suspense, useEffect, useState } from 'react';
import {
  Check,
  Copy,
  KeyRound,
  Loader2,
  Plus,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import { createToken, rotateToken } from './api/tokens';
import { FleetWsClient } from './api/wsClient';
import { UsersPage } from './components/admin/UsersPage';
import { LoginGate } from './components/auth/LoginGate';
import { TokenManagerModal } from './components/auth/TokenManagerModal';
import { FlatView } from './components/flat/FlatView';
import { RecordingsDrawer } from './components/replay/RecordingsDrawer';
import { ReplayScrubberBar } from './components/replay/ReplayScrubberBar';
import { TopBar } from './components/shell/TopBar';
import { useAuthStore } from './store/authStore';
import { useFleetStore } from './store/fleetStore';
import { useReplayStore } from './store/replayStore';
import { useViewStore } from './store/viewStore';
import type { CreatedRelayTokenDto } from './types/telemetry';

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

function MemberPortal({ onOpenTokens }: { onOpenTokens: () => void }) {
  const user = useAuthStore((s) => s.user);
  const [busy, setBusy] = useState<'create' | 'rotate' | null>(null);
  const [token, setToken] = useState<CreatedRelayTokenDto | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleCreate = async () => {
    setBusy('create');
    setError(null);
    setCopied(false);
    try {
      setToken(await createToken('Desktop Client'));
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
      setToken(await rotateToken('Desktop Client'));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to rotate token');
    } finally {
      setBusy(null);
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
    <main className="flex-1 tactical-grid-bg flex items-center justify-center p-6">
      <div className="w-full max-w-lg glass-panel-elevated rounded-lg p-6 space-y-4">
        <div className="flex items-start gap-3">
          <div className="p-2 rounded-md bg-[#232325] border border-white/[0.08] text-[#a1a1a6]">
            <ShieldCheck className="w-4 h-4" strokeWidth={1.5} />
          </div>
          <div>
            <h1 className="text-base font-semibold text-[#ededed]">
              Relay token portal
            </h1>
            <p className="text-xs text-[#a1a1a6] mt-1">
              Signed in as{' '}
              <span className="text-[#ededed] font-medium">
                {user?.callsign}
              </span>
              {' — create or rotate a relay token for your ORB desktop client'}
            </p>
          </div>
        </div>

        {error && (
          <div className="rounded-md bg-red-500/10 border border-red-500/25 px-3 py-2 text-xs text-red-300">
            {error}
          </div>
        )}

        {token && (
          <div className="rounded-md bg-[#141415] border border-emerald-500/25 p-4 space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-emerald-400">
                New token — copy now
              </span>
              <span className="text-[#85858b]">Shown once</span>
            </div>
            <div className="flex items-center gap-2">
              <code className="flex-1 rounded-md bg-[#0f0f10] border border-white/[0.08] px-3 py-2 text-xs mono-telemetry text-[#ededed] break-all select-all">
                {token.rawToken}
              </code>
              <button
                type="button"
                onClick={() => void handleCopy()}
                className="shrink-0 inline-flex items-center gap-1.5 rounded-md bg-[#232325] hover:bg-white/[0.08] border border-white/[0.16] px-3 py-2 text-xs font-medium text-[#ededed] transition-colors cursor-pointer"
              >
                {copied ? (
                  <Check className="w-4 h-4" strokeWidth={1.5} />
                ) : (
                  <Copy className="w-4 h-4" strokeWidth={1.5} />
                )}
                {copied ? 'Copied' : 'Copy'}
              </button>
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => void handleCreate()}
            className="inline-flex items-center justify-center gap-2 rounded-md bg-sky-400/15 hover:bg-sky-400/20 border border-sky-400/30 py-2 px-4 text-sm font-medium text-sky-300 transition-colors disabled:opacity-50 cursor-pointer"
          >
            <Plus className="w-4 h-4" strokeWidth={1.5} />
            {busy === 'create' ? 'Creating' : 'Create token'}
          </button>

          <button
            type="button"
            disabled={busy !== null}
            onClick={() => void handleRotate()}
            className="inline-flex items-center justify-center gap-2 rounded-md bg-[#232325] hover:bg-white/[0.08] border border-white/[0.16] py-2 px-4 text-sm font-medium text-[#ededed] transition-colors disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw
              className={`w-4 h-4 ${busy === 'rotate' ? 'animate-spin' : ''}`}
              strokeWidth={1.5}
            />
            {busy === 'rotate' ? 'Rotating' : 'Rotate token'}
          </button>
        </div>

        <button
          type="button"
          onClick={onOpenTokens}
          className="w-full inline-flex items-center justify-center gap-2 rounded-md bg-[#141415] hover:bg-[#232325] border border-white/[0.08] py-2 px-4 text-xs font-medium text-[#a1a1a6] hover:text-[#ededed] transition-colors cursor-pointer"
        >
          <KeyRound className="w-4 h-4" strokeWidth={1.5} />
          Manage all tokens
        </button>
      </div>
    </main>
  );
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
  }, [isAdmin, canViewTelemetry, fetchSessions, exitReplay, setDrawerOpen, clearFleet]);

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

  if (loading) {
    return (
      <div className="min-h-screen w-full tactical-grid-bg flex flex-col items-center justify-center gap-3 text-[#a1a1a6]">
        <Loader2 className="w-5 h-5 animate-spin" strokeWidth={1.5} />
        <span className="text-xs mono-telemetry text-[#85858b]">
          Verifying session
        </span>
      </div>
    );
  }

  if (!user) {
    return <LoginGate />;
  }

  return (
    <div className="h-screen w-full flex flex-col overflow-hidden bg-[#141415] text-[#ededed]">
      <TopBar onOpenTokens={() => setTokensOpen(true)} />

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
              <div className="flex-1 tactical-grid-bg flex flex-col items-center justify-center gap-3 text-[#a1a1a6]">
                <Loader2 className="w-5 h-5 animate-spin" strokeWidth={1.5} />
                <span className="text-xs mono-telemetry text-[#85858b]">
                  Loading view
                </span>
              </div>
            }
          >
            <SimpleView />
          </Suspense>
        ) : activeView === 'detailed' ? (
          <Suspense
            fallback={
              <div className="flex-1 tactical-grid-bg flex flex-col items-center justify-center gap-3 text-[#a1a1a6]">
                <Loader2 className="w-5 h-5 animate-spin" strokeWidth={1.5} />
                <span className="text-xs mono-telemetry text-[#85858b]">
                  Loading view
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

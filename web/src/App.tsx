import { useEffect, useState } from 'react';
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
import { DetailedView } from './components/detailed/DetailedView';
import { FlatView } from './components/flat/FlatView';
import { RecordingsDrawer } from './components/replay/RecordingsDrawer';
import { ReplayScrubberBar } from './components/replay/ReplayScrubberBar';
import { TopBar } from './components/shell/TopBar';
import { SimpleView } from './components/simple/SimpleView';
import { useAuthStore } from './store/authStore';
import { useFleetStore } from './store/fleetStore';
import { useReplayStore } from './store/replayStore';
import { useViewStore } from './store/viewStore';
import type { CreatedRelayTokenDto } from './types/telemetry';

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
      setError(err instanceof Error ? err.message : 'Failed to create token.');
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
      setError(err instanceof Error ? err.message : 'Failed to rotate token.');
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
      <div className="w-full max-w-lg glass-panel-elevated rounded-xl p-6 space-y-5">
        <div className="flex items-start gap-3">
          <div className="p-2.5 rounded-lg bg-emerald-500/15 border border-emerald-400/35 text-emerald-300">
            <ShieldCheck className="w-6 h-6" />
          </div>
          <div>
            <h1 className="text-lg font-bold text-slate-100">
              Relay Token Portal
            </h1>
            <p className="text-xs text-slate-400 mt-0.5">
              Signed in as{' '}
              <span className="text-slate-200 font-semibold">
                {user?.callsign}
              </span>
              . Create or rotate a relay token for your ORB Desktop Client.
            </p>
          </div>
        </div>

        {error && (
          <div className="rounded-lg bg-red-500/10 border border-red-500/35 px-3.5 py-2.5 text-xs text-red-200">
            {error}
          </div>
        )}

        {token && (
          <div className="rounded-lg bg-emerald-500/10 border border-emerald-400/35 p-3.5 space-y-2">
            <div className="flex items-center justify-between text-[11px]">
              <span className="font-bold uppercase tracking-wider text-emerald-300">
                New Token — Copy Now
              </span>
              <span className="text-emerald-200/80">Shown once</span>
            </div>
            <div className="flex items-center gap-2">
              <code className="flex-1 rounded bg-slate-950/90 border border-emerald-400/30 px-2.5 py-2 text-xs mono-telemetry text-emerald-200 break-all select-all">
                {token.rawToken}
              </code>
              <button
                type="button"
                onClick={() => void handleCopy()}
                className="shrink-0 inline-flex items-center gap-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/40 px-3 py-2 text-xs font-semibold text-emerald-200 cursor-pointer"
              >
                {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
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
            className="inline-flex items-center justify-center gap-2 rounded-lg bg-sky-500/20 hover:bg-sky-500/30 border border-sky-400/45 py-2.5 px-4 text-sm font-semibold text-sky-200 transition-colors disabled:opacity-50 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            {busy === 'create' ? 'Creating…' : 'Create Token'}
          </button>

          <button
            type="button"
            disabled={busy !== null}
            onClick={() => void handleRotate()}
            className="inline-flex items-center justify-center gap-2 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-400/40 py-2.5 px-4 text-sm font-semibold text-amber-200 transition-colors disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`w-4 h-4 ${busy === 'rotate' ? 'animate-spin' : ''}`} />
            {busy === 'rotate' ? 'Rotating…' : 'Rotate Token'}
          </button>
        </div>

        <button
          type="button"
          onClick={onOpenTokens}
          className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-slate-900/80 hover:bg-slate-800 border border-slate-700/80 py-2 px-4 text-xs font-medium text-slate-300 transition-colors cursor-pointer"
        >
          <KeyRound className="w-3.5 h-3.5" />
          Manage All Tokens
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
      <div className="min-h-screen w-full tactical-grid-bg flex flex-col items-center justify-center gap-3 text-sky-300">
        <Loader2 className="w-7 h-7 animate-spin" />
        <span className="text-xs uppercase tracking-[0.2em] mono-telemetry text-slate-400">
          Verifying Command Session...
        </span>
      </div>
    );
  }

  if (!user) {
    return <LoginGate />;
  }

  return (
    <div className="h-screen w-full flex flex-col overflow-hidden bg-slate-950 text-slate-100">
      <TopBar onOpenTokens={() => setTokensOpen(true)} />

      <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
        {!canViewTelemetry ? (
          <MemberPortal onOpenTokens={() => setTokensOpen(true)} />
        ) : activeView === 'users' && isAdmin ? (
          <UsersPage />
        ) : activeView === 'flat' ? (
          <FlatView />
        ) : activeView === 'simple' ? (
          <SimpleView />
        ) : activeView === 'detailed' ? (
          <DetailedView />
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

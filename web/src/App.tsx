import { useEffect, useState } from 'react';
import { KeyRound, Loader2, ShieldCheck } from 'lucide-react';
import { FleetWsClient } from './api/wsClient';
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

function MemberPortal({ onOpenTokens }: { onOpenTokens: () => void }) {
  const user = useAuthStore((s) => s.user);

  return (
    <main className="flex-1 tactical-grid-bg flex items-center justify-center p-6">
      <div className="w-full max-w-lg glass-panel-elevated rounded-xl p-6 space-y-5">
        <div className="flex items-start gap-3">
          <div className="p-2.5 rounded-lg bg-emerald-500/15 border border-emerald-400/35 text-emerald-300">
            <ShieldCheck className="w-6 h-6" />
          </div>
          <div>
            <h1 className="text-lg font-bold text-slate-100">
              Verified Member Portal
            </h1>
            <p className="text-xs text-slate-400 mt-0.5">
              Signed in as{' '}
              <span className="text-slate-200 font-semibold">
                {user?.callsign}
              </span>{' '}
              ({user?.role}). You can issue and revoke relay bearer tokens for
              the ORB Desktop Client.
            </p>
          </div>
        </div>

        <div className="rounded-lg bg-slate-950/65 border border-sky-400/15 p-4 text-xs text-slate-300 space-y-2 leading-relaxed">
          <p className="font-semibold text-sky-300 uppercase tracking-wider text-[11px]">
            Desktop Telemetry Setup
          </p>
          <p>
            Generate a relay token, copy the <code className="mono-telemetry text-sky-200">orb_live_…</code> secret once, and paste it into your local ORB Desktop Client. Fleet-wide 3D and operational maps are restricted to Admin officers.
          </p>
        </div>

        <button
          type="button"
          onClick={onOpenTokens}
          className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-sky-500/20 hover:bg-sky-500/30 border border-sky-400/45 py-2.5 px-4 text-sm font-semibold text-sky-200 transition-colors cursor-pointer"
        >
          <KeyRound className="w-4 h-4" />
          Manage Relay Tokens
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

  useEffect(() => {
    void checkAuth();
  }, [checkAuth]);

  useEffect(() => {
    if (!user) return;
    void loadAssetCatalog();
  }, [user, loadAssetCatalog]);

  // Fetch recording status immediately on Admin login so REC indicator in TopBar is accurate;
  // cleanly tear down any replay session & fleet state when signing out or non-Admin.
  useEffect(() => {
    if (!user || user.role !== 'Admin') {
      exitReplay();
      setDrawerOpen(false);
      clearFleet();
      return;
    }
    void fetchSessions();
  }, [user, fetchSessions, exitReplay, setDrawerOpen, clearFleet]);

  // Connect live /ws/fleet ONLY for Admin users while in 'live' mode.
  // Do NOT clear fleet in this effect's cleanup so entering replay cannot race and wipe an incoming replay snapshot;
  // enterReplay(), exitReplay(), and sign-out handle fleet clearing explicitly.
  useEffect(() => {
    if (!user || user.role !== 'Admin' || replayMode !== 'live') {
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
  }, [user, replayMode, applyEnvelope, setWsStatus]);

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

  const isAdmin = user.role === 'Admin';

  return (
    <div className="h-screen w-full flex flex-col overflow-hidden bg-slate-950 text-slate-100">
      <TopBar onOpenTokens={() => setTokensOpen(true)} />

      <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
        {!isAdmin ? (
          <MemberPortal onOpenTokens={() => setTokensOpen(true)} />
        ) : activeView === 'flat' ? (
          <FlatView />
        ) : activeView === 'simple' ? (
          <SimpleView />
        ) : (
          <DetailedView />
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

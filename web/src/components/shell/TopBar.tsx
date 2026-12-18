import {
  Box,
  Compass,
  Disc,
  History,
  KeyRound,
  LayoutGrid,
  LogOut,
  Radio,
  ShieldCheck,
  Users,
} from 'lucide-react';
import { useAuthStore } from '../../store/authStore';
import { useFleetStore } from '../../store/fleetStore';
import { useReplayStore } from '../../store/replayStore';
import { useViewStore, type ActiveView } from '../../store/viewStore';

interface TopBarProps {
  onOpenTokens: () => void;
}

const VIEW_OPTIONS: {
  id: ActiveView;
  label: string;
  icon: typeof LayoutGrid;
}[] = [
  { id: 'flat', label: 'Flat', icon: LayoutGrid },
  { id: 'simple', label: 'Simple', icon: Compass },
  { id: 'detailed', label: 'Detailed', icon: Box },
];

export function TopBar({ onOpenTokens }: TopBarProps) {
  const { user, signOut } = useAuthStore();
  const wsStatus = useFleetStore((s) => s.wsStatus);
  const pilotCount = useFleetStore((s) => Object.keys(s.pilots).length);
  const replayMode = useReplayStore((s) => s.mode);
  const replayWsStatus = useReplayStore((s) => s.replayWsStatus);
  const activeRecording = useReplayStore((s) => s.activeRecording);
  const setDrawerOpen = useReplayStore((s) => s.setDrawerOpen);
  const { activeView, setActiveView } = useViewStore();

  const isAdmin = user?.role === 'Admin';
  const canViewTelemetry = isAdmin || Boolean(user?.canViewTelemetry);
  const isReplay = replayMode === 'replay';
  const effectiveWsStatus = isReplay ? replayWsStatus : wsStatus;

  return (
    <header className="h-14 shrink-0 px-4 border-b border-sky-400/20 bg-slate-950/85 backdrop-blur-md flex items-center justify-between gap-3">
      {/* Left: Branding + Live Link Status */}
      <div className="flex items-center gap-3 min-w-0">
        <div className="flex items-center gap-2.5 shrink-0">
          <img
            src="/orb-logo.png"
            alt="ORB"
            className="w-7 h-7 object-contain"
          />
          <div className="leading-tight">
            <div className="text-sm font-bold tracking-wider text-slate-100 flex items-center gap-1.5">
              <span>ORB</span>
              <span className="text-[10px] font-medium px-1.5 py-0.2 rounded bg-sky-500/15 text-sky-300 border border-sky-400/25 uppercase tracking-widest">
                Fleetview
              </span>
            </div>
          </div>
        </div>

        {canViewTelemetry && (
          <div className="hidden sm:flex items-center gap-2 pl-3 border-l border-slate-800">
            {isReplay && (
              <div className="inline-flex items-center gap-1 px-2 py-1 rounded-full text-[11px] font-bold mono-telemetry bg-amber-500/15 text-amber-300 border border-amber-400/45 uppercase tracking-wider">
                <History className="w-3 h-3" />
                <span>REPLAY</span>
              </div>
            )}

            <div
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold mono-telemetry border ${
                effectiveWsStatus === 'connected'
                  ? isReplay
                    ? 'bg-amber-500/10 text-amber-200 border-amber-400/35'
                    : 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
                  : effectiveWsStatus === 'connecting'
                    ? 'bg-amber-500/10 text-amber-300 border-amber-500/30'
                    : 'bg-red-500/10 text-red-300 border-red-500/30'
              }`}
              title={isReplay ? `Replay stream: ${replayWsStatus}` : `Live fleet link: ${wsStatus}`}
            >
              <Radio
                className={`w-3 h-3 ${effectiveWsStatus === 'connected' ? 'animate-pulse' : ''}`}
              />
              <span className="uppercase">{effectiveWsStatus}</span>
            </div>

            <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold mono-telemetry bg-slate-900/80 text-sky-300 border border-sky-400/20">
              <Users className="w-3 h-3" />
              <span>{pilotCount} {isReplay ? 'TRACKED' : 'ONLINE'}</span>
            </div>
          </div>
        )}
      </div>

      {/* Center: View Switcher (telemetry viewers & Admins) */}
      {canViewTelemetry && (
        <nav
          aria-label="Fleetview Mode"
          className="flex items-center p-1 rounded-lg bg-slate-900/90 border border-sky-400/20"
        >
          {VIEW_OPTIONS.map((opt) => {
            const Icon = opt.icon;
            const active = activeView === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => setActiveView(opt.id)}
                className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-semibold transition-all cursor-pointer ${
                  active
                    ? 'bg-sky-500/25 text-sky-200 border border-sky-400/40 shadow-[0_0_12px_-4px_rgba(56,189,248,0.5)]'
                    : 'text-slate-400 hover:text-slate-200 border border-transparent'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{opt.label}</span>
              </button>
            );
          })}
          {isAdmin && (
            <button
              type="button"
              onClick={() => setActiveView('users')}
              className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-semibold transition-all cursor-pointer ${
                activeView === 'users'
                  ? 'bg-sky-500/25 text-sky-200 border border-sky-400/40 shadow-[0_0_12px_-4px_rgba(56,189,248,0.5)]'
                  : 'text-slate-400 hover:text-slate-200 border border-transparent'
              }`}
            >
              <Users className="w-3.5 h-3.5" />
              <span>Users</span>
            </button>
          )}
        </nav>
      )}

      {/* Right: Recordings (Admin) + Tokens + User Badge + Logout */}
      <div className="flex items-center gap-2.5 shrink-0">
        {isAdmin && (
          <button
            type="button"
            onClick={() => setDrawerOpen(true)}
            title={
              activeRecording
                ? `Recording active: ${activeRecording.name}`
                : 'Open Recordings & Replay'
            }
            className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold border transition-colors cursor-pointer ${
              activeRecording
                ? 'bg-red-500/15 hover:bg-red-500/25 border-red-500/45 text-red-200'
                : 'bg-slate-900/90 hover:bg-slate-800 border-sky-400/25 hover:border-sky-400/45 text-sky-200'
            }`}
          >
            {activeRecording ? (
              <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-red-300 mono-telemetry">
                <span className="w-2 h-2 rounded-full bg-red-500 animate-pulse shadow-[0_0_8px_rgba(239,68,68,0.9)]" />
                REC
              </span>
            ) : (
              <Disc className="w-3.5 h-3.5 text-sky-400" />
            )}
            <span className="hidden md:inline">Recordings</span>
          </button>
        )}

        <button
          type="button"
          onClick={onOpenTokens}
          className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900/90 hover:bg-slate-800 border border-sky-400/25 hover:border-sky-400/45 px-2.5 py-1.5 text-xs font-semibold text-sky-200 transition-colors cursor-pointer"
        >
          <KeyRound className="w-3.5 h-3.5 text-sky-400" />
          <span className="hidden md:inline">Tokens</span>
        </button>

        {user && (
          <div className="flex items-center gap-2 pl-2.5 border-l border-slate-800">
            {user.avatarUrl ? (
              <img
                src={user.avatarUrl}
                alt={user.callsign}
                className="w-7 h-7 rounded-full border border-sky-400/35 object-cover"
              />
            ) : (
              <div className="w-7 h-7 rounded-full bg-sky-500/15 border border-sky-400/35 flex items-center justify-center text-xs font-bold text-sky-300">
                {user.callsign.slice(0, 1).toUpperCase()}
              </div>
            )}

            <div className="hidden sm:flex flex-col leading-tight">
              <span className="text-xs font-semibold text-slate-100">
                {user.callsign}
              </span>
              <span
                className={`text-[10px] font-semibold uppercase tracking-wider inline-flex items-center gap-1 ${
                  isAdmin ? 'text-sky-400' : 'text-emerald-400'
                }`}
              >
                <ShieldCheck className="w-2.5 h-2.5" />
                {user.role}
              </span>
            </div>

            <button
              type="button"
              onClick={() => void signOut()}
              title="Sign out"
              className="p-1.5 rounded-lg text-slate-400 hover:text-red-300 hover:bg-red-500/10 border border-transparent hover:border-red-500/25 transition-colors cursor-pointer"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        )}
      </div>
    </header>
  );
}

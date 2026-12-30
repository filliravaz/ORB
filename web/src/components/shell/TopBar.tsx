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
import { getVisiblePilots, useFleetStore } from '../../store/fleetStore';
import { useReplayStore } from '../../store/replayStore';
import { useViewStore, type ActiveView } from '../../store/viewStore';

interface TopBarProps {
  onOpenTokens: () => void;
}

const VIEW_OPTIONS: {
  id: ActiveView;
  label: string;
  icon: typeof LayoutGrid;
  wip?: boolean;
}[] = [
  { id: 'flat', label: 'Flat', icon: LayoutGrid },
  { id: 'simple', label: 'Simple', icon: Compass, wip: true },
  { id: 'detailed', label: 'Detailed', icon: Box, wip: true },
];

export function TopBar({ onOpenTokens }: TopBarProps) {
  const { user, signOut } = useAuthStore();
  const wsStatus = useFleetStore((s) => s.wsStatus);
  const pilotCount = useFleetStore((s) => Object.keys(getVisiblePilots(s)).length);
  const replayMode = useReplayStore((s) => s.mode);
  const replayWsStatus = useReplayStore((s) => s.replayWsStatus);
  const activeRecording = useReplayStore((s) => s.activeRecording);
  const setDrawerOpen = useReplayStore((s) => s.setDrawerOpen);
  const { activeView, setActiveView } = useViewStore();

  const isAdmin = user?.role === 'Admin';
  const canViewTelemetry = isAdmin || Boolean(user?.canViewTelemetry);
  const isReplay = replayMode === 'replay';
  const effectiveWsStatus = isReplay ? replayWsStatus : wsStatus;

  const statusTone =
    effectiveWsStatus === 'connected'
      ? isReplay
        ? 'bg-amber-500/12 text-amber-300 border-amber-500/30'
        : 'bg-emerald-500/12 text-emerald-300 border-emerald-500/25'
      : effectiveWsStatus === 'connecting'
        ? 'bg-amber-500/12 text-amber-300 border-amber-500/30'
        : 'bg-red-500/12 text-red-300 border-red-500/25';

  const statusDot =
    effectiveWsStatus === 'connected'
      ? isReplay
        ? 'bg-amber-400'
        : 'bg-emerald-400'
      : effectiveWsStatus === 'connecting'
        ? 'bg-amber-400 animate-pulse'
        : 'bg-red-400';

  return (
    <header className="h-14 shrink-0 px-3 sm:px-4 border-b border-white/[0.075] bg-[#0e1015]/95 backdrop-blur-md flex items-center justify-between gap-2 sm:gap-3 z-30">
      {/* Left: Branding + Live Link Status */}
      <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
        <div className="flex items-center gap-2 shrink-0">
          <img
            src="/orb-logo.png"
            alt="ORB"
            className="w-7 h-7 object-contain"
          />
          <span className="text-sm font-semibold tracking-tight text-[#f1f5f9]">
            ORB
          </span>
        </div>

        {canViewTelemetry && (
          <div className="hidden sm:flex items-center gap-2 pl-3 border-l border-white/[0.08]">
            {isReplay && (
              <div className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-medium mono-telemetry bg-amber-500/12 text-amber-300 border border-amber-500/30">
                <History className="w-3 h-3" strokeWidth={1.75} />
                <span>REPLAY</span>
              </div>
            )}

            <div
              className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-medium mono-telemetry border ${statusTone}`}
              title={
                isReplay
                  ? `Replay stream: ${replayWsStatus}`
                  : `Live fleet link: ${wsStatus}`
              }
            >
              <span className={`w-1.5 h-1.5 rounded-full ${statusDot}`} />
              <Radio className="w-3 h-3 opacity-80" strokeWidth={1.75} />
              <span className="capitalize">{effectiveWsStatus}</span>
            </div>

            <div className="inline-flex items-center gap-1.5 px-2 py-0.5 text-[11px] font-medium mono-telemetry text-[#94a3b8]">
              <Users className="w-3.5 h-3.5 text-[#64748b]" strokeWidth={1.6} />
              <span className="text-[#f1f5f9]">{pilotCount}</span>
              <span className="text-[#64748b]">
                {isReplay ? 'tracked' : 'online'}
              </span>
            </div>
          </div>
        )}
      </div>

      {/* Center: View Switcher (telemetry viewers & Admins) */}
      {canViewTelemetry && (
        <nav
          aria-label="Fleetview Mode"
          className="flex items-center gap-0.5 p-1 rounded-lg bg-[#12141a] border border-white/[0.08]"
        >
          {VIEW_OPTIONS.map((opt) => {
            const Icon = opt.icon;
            const active = activeView === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                aria-label={opt.label}
                aria-current={active ? 'page' : undefined}
                onClick={() => setActiveView(opt.id)}
                className={`inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                  active
                    ? 'bg-sky-500/15 text-sky-300 border border-sky-400/30 shadow-[inset_0_1px_0_rgba(56,189,248,0.12)]'
                    : 'text-[#94a3b8] hover:text-[#f1f5f9] hover:bg-white/[0.04] border border-transparent'
                }`}
              >
                <Icon className="w-3.5 h-3.5" strokeWidth={1.75} />
                <span className="hidden sm:inline">{opt.label}</span>
                {opt.wip && (
                  <span className="hidden sm:inline-flex items-center px-1.5 py-0.5 rounded bg-amber-500/25 border border-amber-400/55 text-[9.5px] font-semibold mono-telemetry leading-none text-amber-200 uppercase">
                    WIP
                  </span>
                )}
              </button>
            );
          })}
          {isAdmin && (
            <>
              <div className="w-px h-4 bg-white/[0.08] mx-0.5" />
              <button
                type="button"
                aria-label="Users"
                aria-current={activeView === 'users' ? 'page' : undefined}
                onClick={() => setActiveView('users')}
                className={`inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                  activeView === 'users'
                    ? 'bg-sky-500/15 text-sky-300 border border-sky-400/30 shadow-[inset_0_1px_0_rgba(56,189,248,0.12)]'
                    : 'text-[#94a3b8] hover:text-[#f1f5f9] hover:bg-white/[0.04] border border-transparent'
                }`}
              >
                <Users className="w-3.5 h-3.5" strokeWidth={1.75} />
                <span className="hidden sm:inline">Users</span>
              </button>
            </>
          )}
        </nav>
      )}

      {/* Right: Recordings (Admin) + Tokens + User Badge + Logout */}
      <div className="flex items-center gap-2 shrink-0">
        {isAdmin && (
          <button
            type="button"
            onClick={() => setDrawerOpen(true)}
            title={
              activeRecording
                ? `Recording active: ${activeRecording.name}`
                : 'Open Recordings & Replay'
            }
            className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 sm:px-3 py-1.5 text-xs font-medium border transition-colors cursor-pointer ${
              activeRecording
                ? 'bg-red-500/15 hover:bg-red-500/20 border-red-500/35 text-red-300'
                : 'bg-[#12141a] hover:bg-[#171a22] border-white/[0.08] hover:border-white/[0.15] text-[#f1f5f9]'
            }`}
          >
            {activeRecording ? (
              <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-red-300 mono-telemetry">
                <span className="w-2 h-2 rounded-full bg-red-500 animate-pulse" />
                REC
              </span>
            ) : (
              <Disc className="w-3.5 h-3.5 text-[#94a3b8]" strokeWidth={1.75} />
            )}
            <span className="hidden md:inline">Recordings</span>
          </button>
        )}

        <button
          type="button"
          onClick={onOpenTokens}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[#12141a] hover:bg-[#171a22] border border-white/[0.08] hover:border-white/[0.15] px-2.5 sm:px-3 py-1.5 text-xs font-medium text-[#f1f5f9] transition-colors cursor-pointer"
        >
          <KeyRound className="w-3.5 h-3.5 text-[#94a3b8]" strokeWidth={1.75} />
          <span className="hidden md:inline">Tokens</span>
        </button>

        {user && (
          <div className="flex items-center gap-2 pl-2 border-l border-white/[0.08]">
            {user.avatarUrl ? (
              <img
                src={user.avatarUrl}
                alt={user.callsign}
                className="w-7 h-7 rounded-full border border-white/[0.14] object-cover"
              />
            ) : (
              <div className="w-7 h-7 rounded-full bg-[#171a22] border border-white/[0.14] flex items-center justify-center text-xs font-semibold text-[#f1f5f9]">
                {user.callsign.slice(0, 1).toUpperCase()}
              </div>
            )}

            <div className="hidden sm:flex flex-col leading-tight">
              <span className="text-xs font-medium text-[#f1f5f9]">
                {user.callsign}
              </span>
              <span className="text-[10.5px] font-normal inline-flex items-center gap-1 text-[#64748b]">
                <ShieldCheck className="w-3 h-3" strokeWidth={1.6} />
                {user.role}
              </span>
            </div>

            <button
              type="button"
              onClick={() => void signOut()}
              title="Sign out"
              aria-label="Sign out"
              className="p-2 rounded-lg text-[#94a3b8] hover:text-[#f1f5f9] hover:bg-white/[0.06] border border-transparent transition-colors cursor-pointer"
            >
              <LogOut className="w-4 h-4" strokeWidth={1.75} />
            </button>
          </div>
        )}
      </div>
    </header>
  );
}

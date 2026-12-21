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
    <header className="h-14 shrink-0 px-3 sm:px-4 border-b border-white/[0.08] bg-[#141415] flex items-center justify-between gap-2 sm:gap-3">
      {/* Left: Branding + Live Link Status */}
      <div className="flex items-center gap-2 sm:gap-3 min-w-0">
        <div className="flex items-center gap-2 shrink-0">
          <img
            src="/orb-logo.png"
            alt="ORB"
            className="w-7 h-7 object-contain"
          />
          <span className="text-sm font-semibold text-[#ededed]">ORB</span>
        </div>

        {canViewTelemetry && (
          <div className="hidden sm:flex items-center gap-2 pl-3 border-l border-white/[0.08]">
            {isReplay && (
              <div className="inline-flex items-center gap-1.5 px-2 py-1 rounded-md text-[11px] font-medium mono-telemetry bg-amber-500/10 text-amber-400 border border-amber-500/25">
                <History className="w-3.5 h-3.5" strokeWidth={1.5} />
                <span>Replay</span>
              </div>
            )}

            <div
              className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-md text-[11px] font-medium mono-telemetry border ${
                effectiveWsStatus === 'connected'
                  ? isReplay
                    ? 'bg-amber-500/10 text-amber-400 border-amber-500/25'
                    : 'bg-emerald-500/10 text-emerald-400 border-emerald-500/25'
                  : effectiveWsStatus === 'connecting'
                    ? 'bg-amber-500/10 text-amber-400 border-amber-500/25'
                    : 'bg-red-500/10 text-red-400 border-red-500/25'
              }`}
              title={isReplay ? `Replay stream: ${replayWsStatus}` : `Live fleet link: ${wsStatus}`}
            >
              <Radio className="w-3.5 h-3.5" strokeWidth={1.5} />
              <span>{effectiveWsStatus}</span>
            </div>

            <div className="inline-flex items-center gap-1.5 px-2 py-1 text-[11px] font-medium mono-telemetry text-[#a1a1a6]">
              <Users className="w-3.5 h-3.5" strokeWidth={1.5} />
              <span>{pilotCount} {isReplay ? 'tracked' : 'online'}</span>
            </div>
          </div>
        )}
      </div>

      {/* Center: View Switcher (telemetry viewers & Admins) */}
      {canViewTelemetry && (
        <nav
          aria-label="Fleetview Mode"
          className="flex items-center gap-1 p-1 rounded-md bg-[#19191b] border border-white/[0.08]"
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
                className={`inline-flex items-center gap-1.5 px-2 sm:px-3 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                  active
                    ? 'bg-[#232325] text-sky-300 border border-white/[0.16]'
                    : 'text-[#a1a1a6] hover:text-[#ededed] border border-transparent'
                }`}
              >
                <Icon className="w-4 h-4" strokeWidth={1.5} />
                <span className="hidden sm:inline">{opt.label}</span>
              </button>
            );
          })}
          {isAdmin && (
            <button
              type="button"
              aria-label="Users"
              aria-current={activeView === 'users' ? 'page' : undefined}
              onClick={() => setActiveView('users')}
              className={`inline-flex items-center gap-1.5 px-2 sm:px-3 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                activeView === 'users'
                  ? 'bg-[#232325] text-sky-300 border border-white/[0.16]'
                  : 'text-[#a1a1a6] hover:text-[#ededed] border border-transparent'
              }`}
            >
              <Users className="w-4 h-4" strokeWidth={1.5} />
              <span className="hidden sm:inline">Users</span>
            </button>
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
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium border transition-colors cursor-pointer ${
              activeRecording
                ? 'bg-red-500/10 hover:bg-red-500/15 border-red-500/25 text-red-400'
                : 'bg-[#19191b] hover:bg-[#232325] border-white/[0.08] hover:border-white/[0.16] text-[#ededed]'
            }`}
          >
            {activeRecording ? (
              <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-red-400 mono-telemetry">
                <span className="w-2 h-2 rounded-full bg-red-500 animate-pulse" />
                REC
              </span>
            ) : (
              <Disc className="w-4 h-4 text-[#a1a1a6]" strokeWidth={1.5} />
            )}
            <span className="hidden md:inline">Recordings</span>
          </button>
        )}

        <button
          type="button"
          onClick={onOpenTokens}
          className="inline-flex items-center gap-1.5 rounded-md bg-[#19191b] hover:bg-[#232325] border border-white/[0.08] hover:border-white/[0.16] px-3 py-1.5 text-xs font-medium text-[#ededed] transition-colors cursor-pointer"
        >
          <KeyRound className="w-4 h-4 text-[#a1a1a6]" strokeWidth={1.5} />
          <span className="hidden md:inline">Tokens</span>
        </button>

        {user && (
          <div className="flex items-center gap-2 pl-2 border-l border-white/[0.08]">
            {user.avatarUrl ? (
              <img
                src={user.avatarUrl}
                alt={user.callsign}
                className="w-7 h-7 rounded-full border border-white/[0.16] object-cover"
              />
            ) : (
              <div className="w-7 h-7 rounded-full bg-[#232325] border border-white/[0.16] flex items-center justify-center text-xs font-medium text-[#ededed]">
                {user.callsign.slice(0, 1).toUpperCase()}
              </div>
            )}

            <div className="hidden sm:flex flex-col leading-tight">
              <span className="text-xs font-medium text-[#ededed]">
                {user.callsign}
              </span>
              <span className="text-[11px] font-normal inline-flex items-center gap-1 text-[#85858b]">
                <ShieldCheck className="w-3.5 h-3.5" strokeWidth={1.5} />
                {user.role}
              </span>
            </div>

            <button
              type="button"
              onClick={() => void signOut()}
              title="Sign out"
              className="p-2 rounded-md text-[#a1a1a6] hover:text-[#ededed] hover:bg-[#232325] border border-transparent transition-colors cursor-pointer"
            >
              <LogOut className="w-4 h-4" strokeWidth={1.5} />
            </button>
          </div>
        )}
      </div>
    </header>
  );
}

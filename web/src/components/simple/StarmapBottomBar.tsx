import { useEffect, useState, type MutableRefObject } from 'react';
import { EyeOff, RotateCcw, Undo2 } from 'lucide-react';
import type { StarmapHudStats } from '../../map/simple/StarmapEngine';
import type { GraphicsMode } from '../../store/viewStore';
import { SurveyModeControl } from '../detailed/SurveyModeControl';
import { NightVisionButton } from '../NightVisionButton';
import { formatDistanceMeters } from './starmapModel';
import { CONDENSED_FONT, KEY_CAP, PANEL } from './starmapStyles';

export type StarmapCameraAction = 'overview' | 'selection' | 'previous' | 'reset';

const GRAPHICS_MODES: Array<{ id: GraphicsMode; label: string }> = [
  { id: 'holo', label: 'Holo' },
  { id: 'low-res', label: 'Low-Res' },
  { id: 'standard', label: 'Standard' },
];

const KEY_ACTIONS: Array<{
  action: StarmapCameraAction;
  key: string;
  label: string;
  icon?: 'undo' | 'reset';
}> = [
  { action: 'overview', key: '1', label: 'System' },
  { action: 'selection', key: '3', label: 'Selection' },
  { action: 'previous', key: '4', label: 'Back', icon: 'undo' },
  { action: 'reset', key: '5', label: 'Reset', icon: 'reset' },
];

export interface StarmapBottomBarProps {
  onAction: (action: StarmapCameraAction) => void;
  onHideUi: () => void;
  graphicsMode: GraphicsMode;
  onGraphicsMode: (mode: GraphicsMode) => void;
  /** Engine HUD stats bus: the readout subscribes so 4 Hz stats never re-render the parent. */
  hudListenerRef: MutableRefObject<((stats: StarmapHudStats) => void) | null>;
}

export function StarmapBottomBar({
  onAction,
  onHideUi,
  graphicsMode,
  onGraphicsMode,
  hudListenerRef,
}: StarmapBottomBarProps) {
  return (
    <footer className="pointer-events-none flex w-full flex-wrap items-center justify-between gap-2">
      <div className={`${PANEL} pointer-events-auto flex items-center gap-1 px-1.5 py-1`}>
        {KEY_ACTIONS.map(({ action, key, label, icon }) => (
          <button
            key={action}
            type="button"
            onClick={() => onAction(action)}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-sm px-2 py-1 text-[11px] text-[#94a3b8] transition-colors hover:bg-white/[0.06] hover:text-[#f1f5f9]"
          >
            <kbd className={KEY_CAP}>{key}</kbd>
            {icon === 'undo' && <Undo2 className="h-3 w-3 text-[#64748b]" />}
            {icon === 'reset' && <RotateCcw className="h-3 w-3 text-[#64748b]" />}
            <span className={`${CONDENSED_FONT} font-semibold uppercase tracking-[0.1em]`}>{label}</span>
          </button>
        ))}
        <span className="mx-1 h-4 w-px bg-white/[0.1]" />
        <button
          type="button"
          onClick={onHideUi}
          title="Hide interface (H)"
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-sm px-2 py-1 text-[11px] text-[#94a3b8] transition-colors hover:bg-white/[0.06] hover:text-[#f1f5f9]"
        >
          <kbd className={KEY_CAP}>H</kbd>
          <EyeOff className="h-3 w-3 text-[#64748b]" />
          <span className={`${CONDENSED_FONT} font-semibold uppercase tracking-[0.1em]`}>Hide UI</span>
        </button>
      </div>

      <div className="pointer-events-auto flex flex-wrap items-center gap-2">
        {/* Holo draws no terrain */}
        <SurveyModeControl disabled={graphicsMode === 'holo'} />
        <NightVisionButton />
        <div className={`${PANEL} flex items-center gap-0.5 p-0.5`}>
          {GRAPHICS_MODES.map((m) => {
            const active = graphicsMode === m.id;
            return (
              <button
                key={m.id}
                type="button"
                onClick={() => onGraphicsMode(m.id)}
                className={`cursor-pointer rounded-sm px-2 py-1 text-[11px] font-medium transition-colors ${
                  active
                    ? 'border border-white/[0.16] bg-[#171a22] text-[#f8fafc]'
                    : 'border border-transparent text-[#64748b] hover:text-[#f1f5f9]'
                }`}
              >
                {m.label}
              </button>
            );
          })}
        </div>
        <HudReadout hudListenerRef={hudListenerRef} />
      </div>
    </footer>
  );
}

function HudReadout({
  hudListenerRef,
}: {
  hudListenerRef: StarmapBottomBarProps['hudListenerRef'];
}) {
  const [stats, setStats] = useState<StarmapHudStats>({
    fps: 60,
    cameraDistanceMeters: 0,
    targetLabel: 'System Origin',
    followingPilotId: null,
  });

  useEffect(() => {
    hudListenerRef.current = setStats;
    return () => {
      if (hudListenerRef.current === setStats) hudListenerRef.current = null;
    };
  }, [hudListenerRef]);

  const fpsClass =
    stats.fps >= 45 ? 'text-emerald-400' : stats.fps >= 25 ? 'text-amber-400' : 'text-red-400';

  return (
    <div className={`${PANEL} mono-telemetry flex items-center gap-2.5 px-3 py-1.5 text-[11px]`}>
      <span className="text-[10px] uppercase tracking-[0.12em] text-[#64748b]">Target</span>
      <span className="max-w-36 truncate text-[#f1f5f9]">{stats.targetLabel}</span>
      <span className="h-3 w-px bg-white/[0.12]" />
      <span className="text-[#94a3b8]">{formatDistanceMeters(stats.cameraDistanceMeters)}</span>
      <span className="h-3 w-px bg-white/[0.12]" />
      <span className={fpsClass}>{stats.fps} FPS</span>
    </div>
  );
}

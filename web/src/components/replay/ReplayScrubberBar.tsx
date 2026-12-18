import { useCallback, useEffect, useRef, useState } from 'react';
import { History, Pause, Play, Radio } from 'lucide-react';
import { useReplayStore } from '../../store/replayStore';
import { formatDurationMs } from './replayFormat';

const SPEED_OPTIONS = [0.5, 1, 2, 4, 8, 16, 32] as const;
const SEEK_THROTTLE_MS = 120;

export function ReplayScrubberBar() {
  const mode = useReplayStore((s) => s.mode);
  const selectedSessionName = useReplayStore((s) => s.selectedSessionName);
  const offsetMs = useReplayStore((s) => s.offsetMs);
  const durationMs = useReplayStore((s) => s.durationMs);
  const speed = useReplayStore((s) => s.speed);
  const playing = useReplayStore((s) => s.playing);
  const replayWsStatus = useReplayStore((s) => s.replayWsStatus);
  const drawerOpen = useReplayStore((s) => s.drawerOpen);
  const error = useReplayStore((s) => s.error);
  const sendPlay = useReplayStore((s) => s.sendPlay);
  const sendPause = useReplayStore((s) => s.sendPause);
  const sendSeek = useReplayStore((s) => s.sendSeek);
  const setSpeed = useReplayStore((s) => s.setSpeed);
  const exitReplay = useReplayStore((s) => s.exitReplay);

  const [isScrubbing, setIsScrubbing] = useState(false);
  const [scrubValue, setScrubValue] = useState(0);

  const throttleTimerRef = useRef<number | null>(null);
  const pendingSeekRef = useRef<number | null>(null);
  const lastSeekSentRef = useRef<number>(0);

  const clearThrottle = useCallback(() => {
    if (throttleTimerRef.current !== null) {
      window.clearTimeout(throttleTimerRef.current);
      throttleTimerRef.current = null;
    }
    pendingSeekRef.current = null;
  }, []);

  useEffect(() => {
    return () => clearThrottle();
  }, [clearThrottle]);

  const scheduleThrottledSeek = useCallback(
    (value: number) => {
      const now = Date.now();
      const elapsed = now - lastSeekSentRef.current;

      if (elapsed >= SEEK_THROTTLE_MS) {
        lastSeekSentRef.current = now;
        pendingSeekRef.current = null;
        sendSeek(value);
        return;
      }

      pendingSeekRef.current = value;
      if (throttleTimerRef.current === null) {
        throttleTimerRef.current = window.setTimeout(() => {
          throttleTimerRef.current = null;
          if (pendingSeekRef.current !== null) {
            const target = pendingSeekRef.current;
            pendingSeekRef.current = null;
            lastSeekSentRef.current = Date.now();
            sendSeek(target);
          }
        }, SEEK_THROTTLE_MS - elapsed);
      }
    },
    [sendSeek],
  );

  const commitSeek = useCallback(
    (value: number) => {
      clearThrottle();
      lastSeekSentRef.current = Date.now();
      setIsScrubbing(false);
      sendSeek(value);
    },
    [clearThrottle, sendSeek],
  );

  // Spacebar Play/Pause shortcut when not typing in an input or interacting with a drawer/button
  useEffect(() => {
    if (mode !== 'replay') return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || e.repeat || e.ctrlKey || e.metaKey || e.altKey) {
        return;
      }
      if (drawerOpen) return;

      const target = e.target as HTMLElement | null;
      if (target) {
        const tag = target.tagName;
        if (
          tag === 'INPUT' ||
          tag === 'TEXTAREA' ||
          tag === 'SELECT' ||
          tag === 'BUTTON' ||
          tag === 'A' ||
          target.isContentEditable
        ) {
          return;
        }
      }

      e.preventDefault();
      if (playing) {
        sendPause();
      } else {
        sendPlay();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mode, drawerOpen, playing, sendPause, sendPlay]);

  if (mode !== 'replay') return null;

  const safeDuration = Math.max(0, durationMs);
  const displayedOffset = isScrubbing ? scrubValue : offsetMs;
  const clampedOffset = Math.max(0, Math.min(safeDuration, displayedOffset));
  const progressPct =
    safeDuration > 0 ? (clampedOffset / safeDuration) * 100 : 0;
  const forceHours = safeDuration >= 3_600_000;
  const controlsDisabled = replayWsStatus !== 'connected';

  const statusDotClass =
    replayWsStatus === 'connected'
      ? 'bg-emerald-400 animate-pulse shadow-[0_0_8px_rgba(16,185,129,0.85)]'
      : replayWsStatus === 'connecting'
        ? 'bg-amber-400 animate-pulse'
        : 'bg-red-500';

  return (
    <div
      role="region"
      aria-label="Replay Timeline Controls"
      className="shrink-0 z-30 border-t border-amber-400/35 bg-slate-950/92 backdrop-blur-md px-3.5 py-2 flex flex-wrap lg:flex-nowrap items-center justify-between gap-3 shadow-[0_-8px_28px_-12px_rgba(0,0,0,0.85)]"
    >
      {/* Left: REPLAY Badge + Session Name + WS Status Dot */}
      <div className="flex items-center gap-2.5 min-w-0 shrink-0 max-w-full lg:max-w-[240px]">
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-400/45 text-[10px] font-bold uppercase tracking-widest mono-telemetry shrink-0">
          <History className="w-3 h-3" />
          Replay
        </span>
        <span
          className={`w-2 h-2 rounded-full shrink-0 ${statusDotClass}`}
          title={`Replay link: ${replayWsStatus}${error ? ` — ${error}` : ''}`}
        />
        <span
          className="text-xs font-semibold text-slate-200 truncate"
          title={selectedSessionName ?? 'Recorded Session'}
        >
          {selectedSessionName ?? 'Recorded Session'}
        </span>
      </div>

      {/* Center: Play/Pause + Scrubber + Time Readouts */}
      <div className="flex-1 min-w-[240px] flex items-center gap-2.5">
        <button
          type="button"
          onClick={() => (playing ? sendPause() : sendPlay())}
          disabled={controlsDisabled || safeDuration <= 0}
          title={playing ? 'Pause (Space)' : 'Play (Space)'}
          aria-label={playing ? 'Pause replay' : 'Play replay'}
          className="shrink-0 inline-flex items-center justify-center w-8 h-8 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/50 text-amber-200 transition-colors disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
        >
          {playing ? (
            <Pause className="w-4 h-4 fill-current" />
          ) : (
            <Play className="w-4 h-4 fill-current ml-0.5" />
          )}
        </button>

        <span className="mono-telemetry text-[11px] font-semibold text-amber-200 shrink-0 tabular-nums">
          {formatDurationMs(clampedOffset, forceHours)}
        </span>

        <input
          type="range"
          aria-label="Replay seek position"
          min={0}
          max={Math.max(safeDuration, 1)}
          step={250}
          value={clampedOffset}
          disabled={controlsDisabled || safeDuration <= 0}
          onPointerDown={() => {
            setIsScrubbing(true);
            setScrubValue(offsetMs);
          }}
          onChange={(e) => {
            const val = Number(e.target.value);
            setIsScrubbing(true);
            setScrubValue(val);
            scheduleThrottledSeek(val);
          }}
          onPointerUp={(e) => {
            commitSeek(Number((e.target as HTMLInputElement).value));
          }}
          onPointerCancel={() => {
            if (isScrubbing) commitSeek(scrubValue);
          }}
          onBlur={() => {
            if (isScrubbing) commitSeek(scrubValue);
          }}
          onKeyUp={(e) => {
            if (
              isScrubbing &&
              (e.key === 'ArrowLeft' ||
                e.key === 'ArrowRight' ||
                e.key === 'Home' ||
                e.key === 'End')
            ) {
              commitSeek(Number((e.target as HTMLInputElement).value));
            }
          }}
          style={{
            background: `linear-gradient(to right, #f59e0b 0%, #f59e0b ${progressPct}%, rgba(30, 41, 59, 0.9) ${progressPct}%, rgba(30, 41, 59, 0.9) 100%)`,
          }}
          className="flex-1 h-1.5 rounded-full appearance-none cursor-pointer accent-amber-400 disabled:opacity-40 disabled:cursor-not-allowed"
        />

        <span className="mono-telemetry text-[11px] text-slate-400 shrink-0 tabular-nums">
          {formatDurationMs(safeDuration, forceHours)}
        </span>
      </div>

      {/* Right: Speed Pills + Exit to Live */}
      <div className="flex items-center gap-2 shrink-0 flex-wrap">
        <div
          className="flex items-center p-0.5 rounded-lg bg-slate-900/90 border border-slate-700/80"
          role="group"
          aria-label="Playback speed"
        >
          {SPEED_OPTIONS.map((opt) => {
            const active = Math.abs(speed - opt) < 0.01;
            return (
              <button
                key={opt}
                type="button"
                onClick={() => setSpeed(opt)}
                disabled={controlsDisabled}
                className={`px-2 py-1 rounded text-[10px] font-semibold mono-telemetry transition-colors disabled:opacity-40 cursor-pointer ${
                  active
                    ? 'bg-amber-500/25 text-amber-200 border border-amber-400/50'
                    : 'text-slate-400 hover:text-slate-200 border border-transparent'
                }`}
              >
                {opt}x
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={exitReplay}
          className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-400/45 px-2.5 py-1.5 text-xs font-semibold text-emerald-200 transition-colors cursor-pointer"
        >
          <Radio className="w-3.5 h-3.5" />
          <span>Exit to Live</span>
        </button>
      </div>
    </div>
  );
}

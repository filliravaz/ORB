import { useEffect, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  Circle,
  Clock,
  Disc,
  HardDrive,
  Layers,
  Play,
  RefreshCw,
  Square,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { useReplayStore } from '../../store/replayStore';
import type { RecordingSessionDto } from '../../types/telemetry';
import {
  formatDurationMs,
  formatFileSize,
  formatSessionTimestamp,
  normalizeRecordingStatus,
} from './replayFormat';

function RecordingsDrawerContent() {
  const setDrawerOpen = useReplayStore((s) => s.setDrawerOpen);
  const activeRecording = useReplayStore((s) => s.activeRecording);
  const sessions = useReplayStore((s) => s.sessions);
  const loadingSessions = useReplayStore((s) => s.loadingSessions);
  const error = useReplayStore((s) => s.error);
  const mode = useReplayStore((s) => s.mode);
  const selectedSessionId = useReplayStore((s) => s.selectedSessionId);
  const fetchSessions = useReplayStore((s) => s.fetchSessions);
  const startRecording = useReplayStore((s) => s.startRecording);
  const stopRecording = useReplayStore((s) => s.stopRecording);
  const deleteSession = useReplayStore((s) => s.deleteSession);
  const enterReplay = useReplayStore((s) => s.enterReplay);
  const clearError = useReplayStore((s) => s.clearError);

  const [nameInput, setNameInput] = useState('');
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Refresh session list whenever drawer mounts
  useEffect(() => {
    void fetchSessions();
  }, [fetchSessions]);

  // Keep Escape shortcut to close drawer
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setDrawerOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [setDrawerOpen]);

  // Tick elapsed timer while recording is active
  useEffect(() => {
    if (!activeRecording) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [activeRecording]);

  const handleStart = async (e: FormEvent) => {
    e.preventDefault();
    setBusyAction('start');
    const ok = await startRecording(nameInput);
    if (ok) {
      setNameInput('');
    }
    setBusyAction(null);
  };

  const handleStop = async () => {
    setBusyAction('stop');
    await stopRecording(activeRecording?.sessionId);
    setBusyAction(null);
  };

  const handleReplay = (session: RecordingSessionDto) => {
    void enterReplay(session);
    setDrawerOpen(false);
  };

  const handleDelete = async (id: string) => {
    setBusyAction(`delete:${id}`);
    const ok = await deleteSession(id);
    if (ok && confirmDeleteId === id) {
      setConfirmDeleteId(null);
    }
    setBusyAction(null);
  };

  const activeElapsedMs = activeRecording
    ? Math.max(0, nowMs - new Date(activeRecording.startedAt).getTime())
    : 0;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-slate-950/60 backdrop-blur-xs"
      onClick={() => setDrawerOpen(false)}
      role="dialog"
      aria-modal="true"
      aria-label="Recordings and Replay"
    >
      <aside
        className="w-full max-w-md h-full glass-panel-elevated border-y-0 border-r-0 border-l border-sky-400/30 flex flex-col overflow-hidden shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Drawer Header */}
        <div className="shrink-0 flex items-center justify-between px-5 py-4 border-b border-sky-400/20 bg-slate-950/60">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="p-1.5 rounded-lg bg-sky-500/15 border border-sky-400/30 text-sky-300">
              <Disc className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-bold uppercase tracking-wider text-slate-100 truncate">
                Recordings &amp; Replay
              </h2>
              <p className="text-[11px] text-slate-400">
                Capture fleet telemetry and scrub past operations
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => void fetchSessions()}
              disabled={loadingSessions}
              title="Refresh recordings"
              className="p-1.5 rounded-lg text-slate-400 hover:text-sky-200 hover:bg-slate-800/70 transition-colors disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw
                className={`w-4 h-4 ${loadingSessions ? 'animate-spin' : ''}`}
              />
            </button>
            <button
              type="button"
              onClick={() => setDrawerOpen(false)}
              aria-label="Close recordings drawer"
              className="p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-slate-800/70 transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {error && (
            <div className="flex items-start justify-between gap-2 rounded-lg bg-red-500/10 border border-red-500/35 px-3 py-2.5 text-xs text-red-200">
              <div className="flex items-start gap-2 min-w-0">
                <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                <span className="leading-snug">{error}</span>
              </div>
              <button
                type="button"
                onClick={clearError}
                className="text-red-300/70 hover:text-red-200 shrink-0 cursor-pointer"
                aria-label="Dismiss error"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Live Recording Control */}
          <section className="space-y-2">
            <div className="text-[10px] font-bold uppercase tracking-[0.18em] text-slate-400">
              Live Recording Control
            </div>

            {activeRecording ? (
              <div className="rounded-lg bg-red-500/10 border border-red-500/40 p-3.5 space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 space-y-1">
                    <div className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-red-500/20 border border-red-500/45 text-[10px] font-bold uppercase tracking-wider text-red-200 mono-telemetry">
                      <span className="w-2 h-2 rounded-full bg-red-500 animate-pulse shadow-[0_0_8px_rgba(239,68,68,0.9)]" />
                      REC
                    </div>
                    <div className="text-sm font-semibold text-slate-100 truncate">
                      {activeRecording.name || 'Active Operation'}
                    </div>
                  </div>
                  <div className="mono-telemetry text-xs font-semibold text-red-200 shrink-0">
                    {formatDurationMs(activeElapsedMs)}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2 text-[11px] mono-telemetry text-slate-300">
                  <div className="rounded bg-slate-950/60 border border-red-500/20 px-2.5 py-1.5">
                    <div className="text-[9px] uppercase tracking-wider text-slate-500 font-sans">
                      Started
                    </div>
                    <div className="truncate">
                      {formatSessionTimestamp(activeRecording.startedAt)}
                    </div>
                  </div>
                  <div className="rounded bg-slate-950/60 border border-red-500/20 px-2.5 py-1.5">
                    <div className="text-[9px] uppercase tracking-wider text-slate-500 font-sans">
                      Telemetry
                    </div>
                    <div>
                      {activeRecording.frameCount.toLocaleString()} frames ·{' '}
                      {activeRecording.peakPilotCount} peak
                    </div>
                  </div>
                </div>

                {activeRecording.droppedFrameCount > 0 && (
                  <div className="text-[11px] text-amber-300 mono-telemetry">
                    Dropped frames:{' '}
                    {activeRecording.droppedFrameCount.toLocaleString()}
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => void handleStop()}
                  disabled={busyAction === 'stop'}
                  className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-red-500/20 hover:bg-red-500/30 border border-red-500/50 py-2 px-3 text-xs font-semibold text-red-200 transition-colors disabled:opacity-50 cursor-pointer"
                >
                  <Square className="w-3.5 h-3.5 fill-current" />
                  {busyAction === 'stop' ? 'Stopping...' : 'Stop Recording'}
                </button>
              </div>
            ) : (
              <form
                onSubmit={handleStart}
                className="rounded-lg bg-slate-950/60 border border-sky-400/20 p-3.5 space-y-2.5"
              >
                <label className="block space-y-1">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                    Session Name (optional)
                  </span>
                  <input
                    type="text"
                    value={nameInput}
                    onChange={(e) => setNameInput(e.target.value)}
                    maxLength={120}
                    placeholder="e.g. Jumptown Op — Bravo Wing"
                    className="w-full rounded-lg bg-slate-900/90 border border-slate-700/80 focus:border-sky-400/60 focus:outline-none px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500"
                  />
                </label>

                <button
                  type="submit"
                  disabled={busyAction === 'start'}
                  className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-red-500/15 hover:bg-red-500/25 border border-red-500/45 py-2 px-3 text-xs font-semibold text-red-200 transition-colors disabled:opacity-50 cursor-pointer"
                >
                  <Circle className="w-3 h-3 fill-red-500 text-red-500" />
                  {busyAction === 'start' ? 'Starting...' : 'Start Recording'}
                </button>
              </form>
            )}
          </section>

          {/* Recorded Sessions List */}
          <section className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-bold uppercase tracking-[0.18em] text-slate-400">
                Recorded Sessions ({sessions.length})
              </span>
              {mode === 'replay' && (
                <span className="text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-400/40 mono-telemetry">
                  Replay Active
                </span>
              )}
            </div>

            {sessions.length === 0 ? (
              <div className="rounded-lg border border-dashed border-slate-700/80 py-10 px-4 text-center text-xs text-slate-500">
                {loadingSessions
                  ? 'Loading recording archive...'
                  : 'No recordings yet. Start a live capture above to archive fleet telemetry.'}
              </div>
            ) : (
              <div className="space-y-2">
                {sessions.map((session) => {
                  const status = normalizeRecordingStatus(session.status);
                  const isActive =
                    activeRecording?.sessionId === session.id ||
                    status === 'recording' ||
                    status === 'finalizing';
                  const isReplaying =
                    mode === 'replay' && selectedSessionId === session.id;
                  const canReplay =
                    status === 'completed' && session.frameCount > 0;
                  const deleteDisabled =
                    isActive ||
                    isReplaying ||
                    busyAction === `delete:${session.id}`;
                  const confirmingDelete = confirmDeleteId === session.id;

                  return (
                    <div
                      key={session.id}
                      className={`rounded-lg border p-3 space-y-2.5 transition-colors ${
                        isReplaying
                          ? 'bg-amber-500/10 border-amber-400/50'
                          : isActive
                            ? 'bg-red-500/5 border-red-500/35'
                            : 'bg-slate-950/55 border-slate-800/90 hover:border-sky-400/30'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="text-xs font-semibold text-slate-100 truncate">
                              {session.name || 'Untitled Operation'}
                            </span>
                            {isReplaying && (
                              <span className="px-1.5 py-px rounded bg-amber-500/20 text-amber-300 border border-amber-400/45 text-[9px] font-bold uppercase mono-telemetry">
                                Replaying
                              </span>
                            )}
                            {status === 'recording' && (
                              <span className="inline-flex items-center gap-1 px-1.5 py-px rounded bg-red-500/20 text-red-200 border border-red-500/40 text-[9px] font-bold uppercase mono-telemetry">
                                <span className="w-1.5 h-1.5 rounded-full bg-red-500 animate-pulse" />
                                Rec
                              </span>
                            )}
                            {status === 'finalizing' && (
                              <span className="px-1.5 py-px rounded bg-amber-500/20 text-amber-300 border border-amber-500/40 text-[9px] font-bold uppercase mono-telemetry">
                                Finalizing
                              </span>
                            )}
                            {status === 'completed' && !isReplaying && (
                              <span className="px-1.5 py-px rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 text-[9px] font-bold uppercase mono-telemetry">
                                Ready
                              </span>
                            )}
                            {status === 'failed' && (
                              <span className="px-1.5 py-px rounded bg-red-500/15 text-red-300 border border-red-500/30 text-[9px] font-bold uppercase mono-telemetry">
                                Failed
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-400 mono-telemetry mt-0.5">
                            {formatSessionTimestamp(session.startedAt)}
                          </div>
                        </div>

                        <span className="mono-telemetry text-[11px] font-semibold text-sky-300 shrink-0 inline-flex items-center gap-1">
                          <Clock className="w-3 h-3 text-slate-500" />
                          {formatDurationMs(session.durationMs)}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] mono-telemetry text-slate-400">
                        <span className="inline-flex items-center gap-1">
                          <Layers className="w-3 h-3 text-slate-500" />
                          {session.frameCount.toLocaleString()} events
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <Users className="w-3 h-3 text-slate-500" />
                          {session.peakPilotCount} peak
                        </span>
                        {session.fileSizeBytes > 0 && (
                          <span className="inline-flex items-center gap-1">
                            <HardDrive className="w-3 h-3 text-slate-500" />
                            {formatFileSize(session.fileSizeBytes)}
                          </span>
                        )}
                      </div>

                      {session.errorMessage && (
                        <div className="text-[10px] text-red-300/90 leading-snug rounded bg-red-500/10 border border-red-500/25 px-2 py-1">
                          {session.errorMessage}
                        </div>
                      )}

                      <div className="flex items-center justify-end gap-2 pt-0.5">
                        {confirmingDelete ? (
                          <>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              className="px-2 py-1 rounded text-[11px] text-slate-400 hover:text-slate-200 cursor-pointer"
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              disabled={deleteDisabled}
                              onClick={() => void handleDelete(session.id)}
                              className="inline-flex items-center gap-1 rounded-md bg-red-500/25 hover:bg-red-500/35 border border-red-500/55 px-2.5 py-1 text-[11px] font-semibold text-red-200 transition-colors disabled:opacity-50 cursor-pointer"
                            >
                              <Trash2 className="w-3 h-3" />
                              {busyAction === `delete:${session.id}`
                                ? 'Deleting...'
                                : 'Confirm'}
                            </button>
                          </>
                        ) : (
                          <>
                            <button
                              type="button"
                              disabled={deleteDisabled}
                              title={
                                isActive
                                  ? 'Stop the active recording before deleting'
                                  : isReplaying
                                    ? 'Exit replay before deleting this session'
                                    : 'Delete recording'
                              }
                              onClick={() => setConfirmDeleteId(session.id)}
                              className="inline-flex items-center gap-1 rounded-md bg-slate-900 hover:bg-red-500/15 border border-slate-700/80 hover:border-red-500/40 px-2.5 py-1 text-[11px] font-medium text-slate-300 hover:text-red-200 transition-colors disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                            >
                              <Trash2 className="w-3 h-3" />
                              Delete
                            </button>

                            <button
                              type="button"
                              disabled={!canReplay}
                              title={
                                canReplay
                                  ? 'Open session in replay mode'
                                  : status !== 'completed'
                                    ? 'Recording must complete before replaying'
                                    : 'No recorded telemetry frames'
                              }
                              onClick={() => handleReplay(session)}
                              className="inline-flex items-center gap-1 rounded-md bg-amber-500/15 hover:bg-amber-500/25 border border-amber-400/45 px-2.5 py-1 text-[11px] font-semibold text-amber-200 transition-colors disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                            >
                              <Play className="w-3 h-3 fill-current" />
                              {isReplaying ? 'Restart' : 'Replay'}
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      </aside>
    </div>
  );
}

export function RecordingsDrawer() {
  const drawerOpen = useReplayStore((s) => s.drawerOpen);
  if (!drawerOpen) return null;
  return <RecordingsDrawerContent />;
}

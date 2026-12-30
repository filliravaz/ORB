import { useEffect, useRef, useState, type FormEvent } from 'react';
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
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { useFleetStore } from '../../store/fleetStore';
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
  const includePilotInRecording = useReplayStore(
    (s) => s.includePilotInRecording,
  );
  const enterReplay = useReplayStore((s) => s.enterReplay);
  const clearError = useReplayStore((s) => s.clearError);
  const excludedPilotIds = useFleetStore((s) => s.excludedPilotIds);

  const [nameInput, setNameInput] = useState('');
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const drawerRef = useRef<HTMLElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const prevFocused = document.activeElement as HTMLElement | null;
    closeBtnRef.current?.focus();
    return () => {
      prevFocused?.focus();
    };
  }, []);

  // Refresh session list whenever drawer mounts
  useEffect(() => {
    void fetchSessions();
  }, [fetchSessions]);

  // Keep Escape shortcut and Tab focus trap inside drawer
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setDrawerOpen(false);
        return;
      }
      if (e.key !== 'Tab' || !drawerRef.current) return;
      const focusable = Array.from(
        drawerRef.current.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      );
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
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

  const handleIncludeInRecording = async (pilotId: string) => {
    setBusyAction(`include:${pilotId}`);
    await includePilotInRecording(pilotId);
    setBusyAction(null);
  };

  const activeElapsedMs = activeRecording
    ? Math.max(0, nowMs - new Date(activeRecording.startedAt).getTime())
    : 0;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/70 backdrop-blur-xs"
      onClick={() => setDrawerOpen(false)}
      role="dialog"
      aria-modal="true"
      aria-labelledby="recordings-drawer-title"
    >
      <aside
        ref={drawerRef}
        className="w-full max-w-md h-full bg-[#0e1015] border-l border-white/[0.08] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Drawer Header */}
        <div className="shrink-0 flex items-center justify-between px-4 py-3 border-b border-white/[0.08] bg-[#0e1015]">
          <div className="flex items-center gap-2 min-w-0">
            <div className="p-2 rounded-md bg-[#12141a] border border-white/[0.08] text-[#94a3b8]">
              <Disc className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2
                id="recordings-drawer-title"
                className="text-sm font-medium text-[#f1f5f9] truncate"
              >
                Recordings &amp; replay
              </h2>
              <p className="text-[11px] text-[#64748b]">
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
              className="p-2 rounded-md text-[#64748b] hover:text-[#f1f5f9] hover:bg-[#171a22] transition-colors disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw
                className={`w-4 h-4 ${loadingSessions ? 'animate-spin' : ''}`}
              />
            </button>
            <button
              ref={closeBtnRef}
              type="button"
              onClick={() => setDrawerOpen(false)}
              aria-label="Close recordings drawer"
              className="p-2 rounded-md text-[#64748b] hover:text-[#f1f5f9] hover:bg-[#171a22] transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {error && (
            <div className="flex items-start justify-between gap-2 rounded-md bg-red-500/10 border border-red-500/25 px-3 py-2 text-xs text-red-200">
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
            <div className="text-xs font-medium text-[#94a3b8]">
              Live recording
            </div>

            {activeRecording ? (
              <div className="rounded-md bg-red-500/10 border border-red-500/30 p-4 space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 space-y-1">
                    <div className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-red-500/15 border border-red-500/30 text-[11px] font-medium text-red-200 mono-telemetry">
                      <span className="w-1.5 h-1.5 rounded-full bg-red-500" />
                      REC
                    </div>
                    <div className="text-sm font-medium text-[#f1f5f9] truncate">
                      {activeRecording.name || 'Active Operation'}
                    </div>
                  </div>
                  <div className="mono-telemetry text-xs font-medium text-red-200 shrink-0">
                    {formatDurationMs(activeElapsedMs)}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2 text-[11px] mono-telemetry text-[#f1f5f9]">
                  <div className="rounded-md bg-[#0c0d10] border border-white/[0.08] px-3 py-2">
                    <div className="text-[11px] text-[#64748b] font-sans">
                      Started
                    </div>
                    <div className="truncate">
                      {formatSessionTimestamp(activeRecording.startedAt)}
                    </div>
                  </div>
                  <div className="rounded-md bg-[#0c0d10] border border-white/[0.08] px-3 py-2">
                    <div className="text-[11px] text-[#64748b] font-sans">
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

                {activeRecording.excludedPilots &&
                  activeRecording.excludedPilots.length > 0 && (
                    <div className="rounded-md bg-[#0c0d10] border border-white/[0.08] p-2.5 space-y-2">
                      <div className="text-[11px] font-medium text-amber-200/90">
                        Excluded from this recording (
                        {activeRecording.excludedPilots.length})
                      </div>
                      <div className="space-y-1">
                        {activeRecording.excludedPilots.map((ep) => (
                          <div
                            key={ep.pilotId}
                            className="flex items-center justify-between gap-2 text-xs text-[#e2e8f0]"
                          >
                            <span className="truncate font-medium">
                              {ep.callsign}
                            </span>
                            <button
                              type="button"
                              disabled={busyAction === `include:${ep.pilotId}`}
                              onClick={() =>
                                void handleIncludeInRecording(ep.pilotId)
                              }
                              className="inline-flex items-center gap-1 rounded bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 px-2 py-0.5 text-[10.5px] font-medium text-emerald-200 transition-colors disabled:opacity-50 cursor-pointer shrink-0"
                            >
                              <UserPlus className="w-3 h-3" />
                              {busyAction === `include:${ep.pilotId}`
                                ? 'Including'
                                : 'Include'}
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                <button
                  type="button"
                  onClick={() => void handleStop()}
                  disabled={busyAction === 'stop'}
                  className="w-full inline-flex items-center justify-center gap-2 rounded-md bg-red-500/15 hover:bg-red-500/25 border border-red-500/35 py-2 px-3 text-xs font-medium text-red-200 transition-colors disabled:opacity-50 cursor-pointer"
                >
                  <Square className="w-3.5 h-3.5 fill-current" />
                  {busyAction === 'stop' ? 'Stopping' : 'Stop recording'}
                </button>
              </div>
            ) : (
              <form
                onSubmit={handleStart}
                className="rounded-md bg-[#12141a] border border-white/[0.08] p-4 space-y-3"
              >
                <label className="block space-y-1">
                  <span className="text-[11px] font-medium text-[#94a3b8]">
                    Session name (optional)
                  </span>
                  <input
                    type="text"
                    value={nameInput}
                    onChange={(e) => setNameInput(e.target.value)}
                    maxLength={120}
                    placeholder="e.g. Jumptown Op — Bravo Wing"
                    className="w-full rounded-md bg-[#0c0d10] border border-white/[0.08] focus:border-white/[0.16] focus:outline-none px-3 py-2 text-xs text-[#f1f5f9] placeholder:text-[#64748b]"
                  />
                </label>

                {excludedPilotIds.length > 0 && (
                  <div className="rounded-md bg-amber-500/10 border border-amber-400/25 px-2.5 py-1.5 text-[11px] text-amber-200/90">
                    {excludedPilotIds.length} excluded pilot
                    {excludedPilotIds.length === 1 ? '' : 's'} will not be
                    recorded. You can re-include them midway if they join.
                  </div>
                )}

                <button
                  type="submit"
                  disabled={busyAction === 'start'}
                  className="w-full inline-flex items-center justify-center gap-2 rounded-md bg-red-500/15 hover:bg-red-500/25 border border-red-500/35 py-2 px-3 text-xs font-medium text-red-200 transition-colors disabled:opacity-50 cursor-pointer"
                >
                  <Circle className="w-3 h-3 fill-red-500 text-red-500" />
                  {busyAction === 'start' ? 'Starting' : 'Start recording'}
                </button>
              </form>
            )}
          </section>

          {/* Recorded Sessions List */}
          <section className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-[#94a3b8]">
                Recorded sessions ({sessions.length})
              </span>
              {mode === 'replay' && (
                <span className="text-[11px] font-medium px-2 py-0.5 rounded-md bg-amber-500/10 text-amber-300 border border-amber-400/25 mono-telemetry">
                  Replay active
                </span>
              )}
            </div>

            {sessions.length === 0 ? (
              <div className="rounded-md border border-dashed border-white/[0.16] py-8 px-4 text-center text-xs text-[#64748b]">
                {loadingSessions
                  ? 'Loading archive'
                  : 'No recordings yet — start a live capture above to archive fleet telemetry'}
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
                      className={`rounded-md border p-3 space-y-2 transition-colors ${
                        isReplaying
                          ? 'bg-amber-500/10 border-amber-400/35'
                          : isActive
                            ? 'bg-red-500/10 border-red-500/30'
                            : 'bg-[#12141a] border-white/[0.08] hover:border-white/[0.16]'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-xs font-medium text-[#f1f5f9] truncate">
                              {session.name || 'Untitled Operation'}
                            </span>
                            {isReplaying && (
                              <span className="px-1.5 py-0.5 rounded-md bg-amber-500/15 text-amber-300 border border-amber-400/30 text-[11px] font-medium mono-telemetry">
                                Replaying
                              </span>
                            )}
                            {status === 'recording' && (
                              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-red-500/15 text-red-200 border border-red-500/30 text-[11px] font-medium mono-telemetry">
                                <span className="w-1.5 h-1.5 rounded-full bg-red-500" />
                                REC
                              </span>
                            )}
                            {status === 'finalizing' && (
                              <span className="px-1.5 py-0.5 rounded-md bg-amber-500/15 text-amber-300 border border-amber-500/30 text-[11px] font-medium mono-telemetry">
                                Finalizing
                              </span>
                            )}
                            {status === 'completed' && !isReplaying && (
                              <span className="px-1.5 py-0.5 rounded-md bg-emerald-500/10 text-emerald-300 border border-emerald-500/25 text-[11px] font-medium mono-telemetry">
                                Ready
                              </span>
                            )}
                            {status === 'failed' && (
                              <span className="px-1.5 py-0.5 rounded-md bg-red-500/10 text-red-300 border border-red-500/25 text-[11px] font-medium mono-telemetry">
                                Failed
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-[#64748b] mono-telemetry mt-1">
                            {formatSessionTimestamp(session.startedAt)}
                          </div>
                        </div>

                        <span className="mono-telemetry text-[11px] font-medium text-[#94a3b8] shrink-0 inline-flex items-center gap-1">
                          <Clock className="w-3 h-3" />
                          {formatDurationMs(session.durationMs)}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] mono-telemetry text-[#64748b]">
                        <span className="inline-flex items-center gap-1">
                          <Layers className="w-3 h-3" />
                          {session.frameCount.toLocaleString()} events
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <Users className="w-3 h-3" />
                          {session.peakPilotCount} peak
                        </span>
                        {session.fileSizeBytes > 0 && (
                          <span className="inline-flex items-center gap-1">
                            <HardDrive className="w-3 h-3" />
                            {formatFileSize(session.fileSizeBytes)}
                          </span>
                        )}
                      </div>

                      {session.errorMessage && (
                        <div className="text-[11px] text-red-300/90 leading-snug rounded-md bg-red-500/10 border border-red-500/25 px-2 py-1">
                          {session.errorMessage}
                        </div>
                      )}

                      <div className="flex items-center justify-end gap-2 pt-1">
                        {confirmingDelete ? (
                          <>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              className="px-2 py-1 rounded-md text-[11px] text-[#64748b] hover:text-[#f1f5f9] cursor-pointer"
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              disabled={deleteDisabled}
                              onClick={() => void handleDelete(session.id)}
                              className="inline-flex items-center gap-1 rounded-md bg-red-500/20 hover:bg-red-500/30 border border-red-500/40 px-2.5 py-1 text-[11px] font-medium text-red-200 transition-colors disabled:opacity-50 cursor-pointer"
                            >
                              <Trash2 className="w-3 h-3" />
                              {busyAction === `delete:${session.id}`
                                ? 'Deleting'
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
                              className="inline-flex items-center gap-1 rounded-md bg-[#171a22] hover:bg-red-500/15 border border-white/[0.08] hover:border-red-500/35 px-2.5 py-1 text-[11px] font-medium text-[#94a3b8] hover:text-red-200 transition-colors disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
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
                              className="inline-flex items-center gap-1 rounded-md bg-amber-500/15 hover:bg-amber-500/25 border border-amber-400/35 px-2.5 py-1 text-[11px] font-medium text-amber-200 transition-colors disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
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

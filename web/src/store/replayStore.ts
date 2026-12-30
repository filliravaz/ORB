import { create } from 'zustand';
import {
  deleteRecording as apiDeleteRecording,
  includePilotInActiveRecording as apiIncludePilotInActiveRecording,
  listRecordings,
  startRecording as apiStartRecording,
  stopRecording as apiStopRecording,
} from '../api/recordings';
import {
  openReplayWebSocket,
  type ReplayWsConnection,
  type WsConnectionStatus,
} from '../api/wsClient';
import type {
  ActiveRecordingInfoDto,
  RecordingSessionDto,
  ReplayTickDto,
} from '../types/telemetry';
import { useFleetStore } from './fleetStore';

export type ReplayMode = 'live' | 'replay';

interface ReplayState {
  mode: ReplayMode;
  activeRecording: ActiveRecordingInfoDto | null;
  sessions: RecordingSessionDto[];
  selectedSessionId: string | null;
  selectedSessionName: string | null;
  offsetMs: number;
  durationMs: number;
  speed: number;
  playing: boolean;
  replayWsStatus: WsConnectionStatus;
  drawerOpen: boolean;
  loadingSessions: boolean;
  error: string | null;

  fetchSessions: () => Promise<void>;
  startRecording: (name?: string) => Promise<boolean>;
  stopRecording: (id?: string) => Promise<boolean>;
  deleteSession: (id: string) => Promise<boolean>;
  includePilotInRecording: (pilotId: string) => Promise<boolean>;
  enterReplay: (session: RecordingSessionDto) => Promise<void>;
  exitReplay: () => void;
  sendPlay: (speed?: number) => void;
  sendPause: () => void;
  sendSeek: (offsetMs: number) => void;
  setSpeed: (speed: number) => void;
  setDrawerOpen: (open: boolean) => void;
  clearError: () => void;
}

// Keep raw WebSocket handle outside reactive Zustand state and guard async open races
let activeConnection: ReplayWsConnection | null = null;
let connectionSeq = 0;

function closeActiveConnection(): void {
  if (activeConnection) {
    const conn = activeConnection;
    activeConnection = null;
    conn.close();
  }
}

export const useReplayStore = create<ReplayState>((set, get) => ({
  mode: 'live',
  activeRecording: null,
  sessions: [],
  selectedSessionId: null,
  selectedSessionName: null,
  offsetMs: 0,
  durationMs: 0,
  speed: 1,
  playing: false,
  replayWsStatus: 'disconnected',
  drawerOpen: false,
  loadingSessions: false,
  error: null,

  fetchSessions: async () => {
    set({ loadingSessions: true, error: null });
    try {
      const res = await listRecordings();
      set({
        activeRecording: res.active ?? null,
        sessions: res.sessions ?? [],
        loadingSessions: false,
      });
    } catch (err) {
      set({
        loadingSessions: false,
        error:
          err instanceof Error ? err.message : 'Failed to load recordings.',
      });
    }
  },

  startRecording: async (name?: string) => {
    set({ error: null });
    try {
      const trimmed = name?.trim();
      await apiStartRecording(trimmed ? trimmed : undefined);
      await get().fetchSessions();
      return true;
    } catch (err) {
      set({
        error:
          err instanceof Error ? err.message : 'Failed to start recording.',
      });
      return false;
    }
  },

  stopRecording: async (id?: string) => {
    set({ error: null });
    try {
      await apiStopRecording(id);
      await get().fetchSessions();
      return true;
    } catch (err) {
      set({
        error:
          err instanceof Error ? err.message : 'Failed to stop recording.',
      });
      return false;
    }
  },

  deleteSession: async (id: string) => {
    set({ error: null });
    try {
      await apiDeleteRecording(id);
      await get().fetchSessions();
      return true;
    } catch (err) {
      set({
        error:
          err instanceof Error ? err.message : 'Failed to delete recording.',
      });
      return false;
    }
  },

  includePilotInRecording: async (pilotId: string) => {
    set({ error: null });
    try {
      const res = await apiIncludePilotInActiveRecording(pilotId);
      set({ activeRecording: res.active ?? null });
      return true;
    } catch (err) {
      set({
        error:
          err instanceof Error
            ? err.message
            : 'Failed to include pilot in recording.',
      });
      return false;
    }
  },

  enterReplay: async (session: RecordingSessionDto) => {
    const seq = ++connectionSeq;
    closeActiveConnection();
    useFleetStore.getState().clearFleet();

    set({
      mode: 'replay',
      selectedSessionId: session.id,
      selectedSessionName: session.name,
      offsetMs: 0,
      durationMs: Math.max(0, session.durationMs ?? 0),
      speed: 1,
      playing: false,
      replayWsStatus: 'connecting',
      error: null,
    });

    try {
      const conn = await openReplayWebSocket(session.id, {
        onOpen: () => {
          if (seq !== connectionSeq) return;
          set({ replayWsStatus: 'connected' });
        },
        onClose: () => {
          if (seq !== connectionSeq) return;
          activeConnection = null;
          set({
            replayWsStatus: 'disconnected',
            playing: false,
          });
        },
        onError: () => {
          if (seq !== connectionSeq) return;
          set({
            error:
              'Replay stream error. Confirm the recording has finalized chunks and the server is reachable.',
          });
        },
        onEnvelope: (env) => {
          if (seq !== connectionSeq) return;
          if (env.type === 'replayTick') {
            const tick = env.data as ReplayTickDto | null | undefined;
            if (!tick) return;
            set((state) => ({
              offsetMs:
                typeof tick.offsetMs === 'number'
                  ? tick.offsetMs
                  : state.offsetMs,
              durationMs:
                typeof tick.durationMs === 'number'
                  ? tick.durationMs
                  : state.durationMs,
              speed: typeof tick.speed === 'number' ? tick.speed : state.speed,
              playing:
                typeof tick.playing === 'boolean'
                  ? tick.playing
                  : state.playing,
            }));
            return;
          }

          useFleetStore.getState().applyEnvelope(env);
        },
      });

      if (seq !== connectionSeq) {
        conn.close();
        return;
      }

      activeConnection = conn;
    } catch (err) {
      if (seq !== connectionSeq) return;
      set({
        replayWsStatus: 'disconnected',
        playing: false,
        error:
          err instanceof Error
            ? err.message
            : 'Failed to open replay WebSocket.',
      });
    }
  },

  exitReplay: () => {
    connectionSeq += 1;
    closeActiveConnection();
    useFleetStore.getState().clearFleet();

    set({
      mode: 'live',
      selectedSessionId: null,
      selectedSessionName: null,
      offsetMs: 0,
      durationMs: 0,
      speed: 1,
      playing: false,
      replayWsStatus: 'disconnected',
      error: null,
    });
  },

  sendPlay: (speed?: number) => {
    const rawSpeed = speed ?? get().speed;
    const clampedSpeed = Math.max(0.5, Math.min(32, rawSpeed));
    set({ speed: clampedSpeed });
    activeConnection?.sendCommand({ cmd: 'play', speed: clampedSpeed });
  },

  sendPause: () => {
    activeConnection?.sendCommand({ cmd: 'pause' });
  },

  sendSeek: (offsetMs: number) => {
    const duration = Math.max(0, get().durationMs);
    const clamped = Math.round(Math.max(0, Math.min(duration, offsetMs)));
    useFleetStore.getState().clearEvents();
    set({ offsetMs: clamped });
    activeConnection?.sendCommand({ cmd: 'seek', offsetMs: clamped });
  },

  setSpeed: (speed: number) => {
    const clampedSpeed = Math.max(0.5, Math.min(32, speed));
    set({ speed: clampedSpeed });
    if (get().playing) {
      activeConnection?.sendCommand({ cmd: 'play', speed: clampedSpeed });
    }
  },

  setDrawerOpen: (drawerOpen: boolean) => set({ drawerOpen }),

  clearError: () => set({ error: null }),
}));

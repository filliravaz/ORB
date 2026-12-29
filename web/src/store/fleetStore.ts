import { create } from 'zustand';
import type { WsConnectionStatus } from '../api/wsClient';
import type {
  AlertAckDto,
  AlertDto,
  DiscreteEventDto,
  FleetSnapshotDto,
  PilotPresenceDto,
  PositionDto,
  StatusDto,
  WsEnvelope,
} from '../types/telemetry';

export interface PilotPositionSample {
  ts: number;
  position: PositionDto;
}

export interface PilotState {
  pilotId: string;
  callsign: string;
  connectedAtMs: number;
  lastSeenMs: number;
  position: PositionDto | null;
  positionHistory: PilotPositionSample[];
  status: StatusDto | null;
}

export type FleetEventEntry = DiscreteEventDto & { ts: number };

const MAX_POSITION_HISTORY = 3;
const MAX_ALERTS = 50;
const MAX_EVENTS = 150;
const SQUAD_ROLES_STORAGE_KEY = 'orb.squadRoles';

function loadSquadRoles(): Record<string, string> {
  try {
    const raw = window.localStorage.getItem(SQUAD_ROLES_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return {};
    const result: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'string' && v.trim()) {
        result[k.toLowerCase()] = v.trim();
      }
    }
    return result;
  } catch {
    return {};
  }
}

function saveSquadRoles(roles: Record<string, string>): void {
  try {
    window.localStorage.setItem(SQUAD_ROLES_STORAGE_KEY, JSON.stringify(roles));
  } catch {
    // Ignore storage errors (private mode / quota)
  }
}

function pushPositionSample(
  history: PilotPositionSample[],
  sample: PilotPositionSample,
): PilotPositionSample[] {
  const next = [...history, sample];
  return next.length > MAX_POSITION_HISTORY
    ? next.slice(next.length - MAX_POSITION_HISTORY)
    : next;
}

interface FleetState {
  pilots: Record<string, PilotState>;
  alerts: AlertDto[];
  events: FleetEventEntry[];
  wsStatus: WsConnectionStatus;
  selectedPilotId: string | null;
  squadRoles: Record<string, string>;
  applyEnvelope: (env: WsEnvelope) => void;
  setWsStatus: (status: WsConnectionStatus) => void;
  clearEvents: () => void;
  clearFleet: () => void;
  selectPilot: (id: string | null) => void;
  setSquadRole: (callsign: string, role: string) => void;
}

/** Messages are applied in batches, so the views redraw per batch and not per message. A timer, because animation frames stop in a hidden tab. */
const FLUSH_MS = 50;
let queued: WsEnvelope[] = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;

function takeQueued(): WsEnvelope[] {
  if (flushTimer !== null) clearTimeout(flushTimer);
  flushTimer = null;
  const batch = queued;
  queued = [];
  return batch;
}

function reduceEnvelope(state: FleetState, env: WsEnvelope): Partial<FleetState> {
  switch (env.type) {
    case 'snapshot': {
      const snap = env.data as FleetSnapshotDto | null | undefined;
      if (!snap) return state;

      const pilots: Record<string, PilotState> = {};
      for (const p of snap.pilots ?? []) {
        pilots[p.pilotId] = {
          pilotId: p.pilotId,
          callsign: p.callsign,
          connectedAtMs: p.connectedAtMs,
          lastSeenMs: p.lastSeenMs,
          position: p.position,
          positionHistory: p.position
            ? [{ ts: p.lastSeenMs || env.ts, position: p.position }]
            : [],
          status: p.status,
        };
      }

      const selectedStillExists =
        state.selectedPilotId !== null &&
        Boolean(pilots[state.selectedPilotId]);

      return {
        pilots,
        alerts: (snap.alerts ?? []).slice(0, MAX_ALERTS),
        selectedPilotId: selectedStillExists ? state.selectedPilotId : null,
      };
    }

    case 'position': {
      const pilotId = env.pilotId;
      const pos = env.data as PositionDto | null | undefined;
      if (!pilotId || !pos) return state;

      const existing = state.pilots[pilotId];
      const callsign = pos.callsign?.trim() || existing?.callsign || 'Unknown';
      const nextPilot: PilotState = {
        pilotId,
        callsign,
        connectedAtMs: existing?.connectedAtMs ?? env.ts,
        lastSeenMs: env.ts,
        position: pos,
        positionHistory: pushPositionSample(
          existing?.positionHistory ?? [],
          { ts: env.ts, position: pos },
        ),
        status: existing?.status ?? null,
      };

      return {
        pilots: { ...state.pilots, [pilotId]: nextPilot },
      };
    }

    case 'status': {
      const pilotId = env.pilotId;
      const st = env.data as StatusDto | null | undefined;
      if (!pilotId || !st) return state;

      const existing = state.pilots[pilotId];
      const callsign = st.callsign?.trim() || existing?.callsign || 'Unknown';
      const nextPilot: PilotState = {
        pilotId,
        callsign,
        connectedAtMs: existing?.connectedAtMs ?? env.ts,
        lastSeenMs: env.ts,
        position: existing?.position ?? null,
        positionHistory: existing?.positionHistory ?? [],
        status: st,
      };

      return {
        pilots: { ...state.pilots, [pilotId]: nextPilot },
      };
    }

    case 'event': {
      const ev = env.data as DiscreteEventDto | null | undefined;
      if (!ev) return state;
      const entry: FleetEventEntry = { ...ev, ts: env.ts };
      return {
        events: [entry, ...state.events].slice(0, MAX_EVENTS),
      };
    }

    case 'alert': {
      const alert = env.data as AlertDto | null | undefined;
      if (!alert) return state;
      const filtered = state.alerts.filter(
        (a) => a.alertId !== alert.alertId,
      );
      return {
        alerts: [alert, ...filtered].slice(0, MAX_ALERTS),
      };
    }

    case 'alertRecall': {
      const data = env.data as { alertId?: string } | null | undefined;
      if (!data?.alertId) return state;
      return {
        alerts: state.alerts.filter((a) => a.alertId !== data.alertId),
      };
    }

    case 'ack': {
      const ack = env.data as AlertAckDto | null | undefined;
      if (!ack) return state;
      return {
        alerts: state.alerts.map((alert) => {
          if (alert.alertId !== ack.alertId) return alert;
          const alreadyAcked = alert.ackedBy.some(
            (name) => name.toLowerCase() === ack.ackedBy.toLowerCase(),
          );
          if (alreadyAcked) return alert;
          return {
            ...alert,
            ackedBy: [...alert.ackedBy, ack.ackedBy],
          };
        }),
      };
    }

    case 'pilotOnline': {
      const pilotId = env.pilotId;
      const presence = env.data as PilotPresenceDto | null | undefined;
      if (!pilotId) return state;

      const existing = state.pilots[pilotId];
      const nextPilot: PilotState = {
        pilotId,
        callsign: presence?.callsign || existing?.callsign || 'Unknown',
        connectedAtMs: existing?.connectedAtMs ?? env.ts,
        lastSeenMs: env.ts,
        position: existing?.position ?? null,
        positionHistory: existing?.positionHistory ?? [],
        status: existing?.status ?? null,
      };
      return {
        pilots: { ...state.pilots, [pilotId]: nextPilot },
      };
    }

    case 'pilotOffline': {
      const pilotId = env.pilotId;
      if (!pilotId || !(pilotId in state.pilots)) return state;
      const nextPilots = { ...state.pilots };
      delete nextPilots[pilotId];
      return {
        pilots: nextPilots,
        selectedPilotId:
          state.selectedPilotId === pilotId ? null : state.selectedPilotId,
      };
    }

    default:
      return state;
  }
}

export const useFleetStore = create<FleetState>((set) => ({
  pilots: {},
  alerts: [],
  events: [],
  wsStatus: 'disconnected',
  selectedPilotId: null,
  squadRoles: typeof window === 'undefined' ? {} : loadSquadRoles(),

  setWsStatus: (wsStatus) => set({ wsStatus }),

  selectPilot: (selectedPilotId) => set({ selectedPilotId }),

  setSquadRole: (callsign, role) =>
    set((state) => {
      const key = callsign.trim().toLowerCase();
      if (!key) return state;
      const trimmed = role.trim();
      const next = { ...state.squadRoles };
      if (trimmed) {
        next[key] = trimmed;
      } else {
        delete next[key];
      }
      saveSquadRoles(next);
      return { squadRoles: next };
    }),

  clearEvents: () => set({ events: [] }),

  clearFleet: () => {
    takeQueued();
    set({
      pilots: {},
      alerts: [],
      events: [],
      selectedPilotId: null,
    });
  },

  applyEnvelope: (env) => {
    queued.push(env);
    flushTimer ??= setTimeout(() => {
      const batch = takeQueued();
      set((state) =>
        batch.reduce((s, e) => ({ ...s, ...reduceEnvelope(s, e) }), state),
      );
    }, FLUSH_MS);
  },
}));

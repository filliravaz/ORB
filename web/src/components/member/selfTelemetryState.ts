import type { FleetEventEntry, PilotState } from '../../store/fleetStore.ts';
import type {
  DiscreteEventDto,
  PositionDto,
  SelfPresenceDto,
  SelfTelemetrySnapshotDto,
  StatusDto,
  WsEnvelope,
} from '../../types/telemetry.ts';

export interface SelfTelemetryState {
  pilot: PilotState | null;
  online: boolean;
  positionPackets: number;
  statusPackets: number;
  lastPositionAtMs: number | null;
  lastStatusAtMs: number | null;
  events: FleetEventEntry[];
}

const MAX_SELF_EVENTS = 20;

export const INITIAL_SELF_TELEMETRY_STATE: SelfTelemetryState = {
  pilot: null,
  online: false,
  positionPackets: 0,
  statusPackets: 0,
  lastPositionAtMs: null,
  lastStatusAtMs: null,
  events: [],
};

export function reduceSelfTelemetryEnvelope(
  state: SelfTelemetryState,
  env: WsEnvelope,
  nowLocal: number = Date.now(),
): SelfTelemetryState {
  switch (env.type) {
    case 'snapshot': {
      const snap = env.data as SelfTelemetrySnapshotDto | null | undefined;
      if (!snap) return state;
      const p = snap.pilot;
      if (!p) {
        return {
          ...state,
          pilot: null,
          online: false,
        };
      }
      const ageMs = Math.max(0, env.ts - p.lastSeenMs);
      const lastTelemetryAtMs = nowLocal - ageMs;
      return {
        ...state,
        online: true,
        pilot: {
          pilotId: p.pilotId,
          callsign: p.callsign,
          connectedAtMs: p.connectedAtMs,
          lastSeenMs: p.lastSeenMs,
          lastTelemetryAtMs,
          disconnectedAtMs: null,
          position: p.position,
          positionHistory: p.position
            ? [{ ts: p.lastSeenMs || env.ts, position: p.position }]
            : [],
          status: p.status,
        },
        lastPositionAtMs: p.position ? lastTelemetryAtMs : state.lastPositionAtMs,
        lastStatusAtMs: p.status ? lastTelemetryAtMs : state.lastStatusAtMs,
      };
    }

    case 'pilotOnline': {
      const pilotId = env.pilotId;
      if (!pilotId) return state;
      const presence = env.data as SelfPresenceDto | null | undefined;
      const existing = state.pilot;
      return {
        ...state,
        online: true,
        pilot: {
          pilotId,
          callsign: presence?.callsign || existing?.callsign || 'Unknown',
          connectedAtMs: existing?.connectedAtMs ?? env.ts,
          lastSeenMs: env.ts,
          lastTelemetryAtMs: nowLocal,
          disconnectedAtMs: null,
          position: existing?.position ?? null,
          positionHistory: existing?.positionHistory ?? [],
          status: existing?.status ?? null,
        },
      };
    }

    case 'pilotOffline': {
      if (!state.pilot) {
        return { ...state, online: false };
      }
      return {
        ...state,
        online: false,
        pilot: {
          ...state.pilot,
          disconnectedAtMs: nowLocal,
        },
      };
    }

    case 'position': {
      const pilotId = env.pilotId;
      const pos = env.data as PositionDto | null | undefined;
      if (!pilotId || !pos) return state;
      const existing = state.pilot;
      const callsign = pos.callsign?.trim() || existing?.callsign || 'Unknown';
      return {
        ...state,
        online: true,
        positionPackets: state.positionPackets + 1,
        lastPositionAtMs: nowLocal,
        pilot: {
          pilotId,
          callsign,
          connectedAtMs: existing?.connectedAtMs ?? env.ts,
          lastSeenMs: env.ts,
          lastTelemetryAtMs: nowLocal,
          disconnectedAtMs: null,
          position: pos,
          positionHistory: [...(existing?.positionHistory ?? []), { ts: env.ts, position: pos }].slice(-3),
          status: existing?.status ?? null,
        },
      };
    }

    case 'status': {
      const pilotId = env.pilotId;
      const st = env.data as StatusDto | null | undefined;
      if (!pilotId || !st) return state;
      const existing = state.pilot;
      const callsign = st.callsign?.trim() || existing?.callsign || 'Unknown';
      return {
        ...state,
        online: true,
        statusPackets: state.statusPackets + 1,
        lastStatusAtMs: nowLocal,
        pilot: {
          pilotId,
          callsign,
          connectedAtMs: existing?.connectedAtMs ?? env.ts,
          lastSeenMs: env.ts,
          lastTelemetryAtMs: nowLocal,
          disconnectedAtMs: null,
          position: existing?.position ?? null,
          positionHistory: existing?.positionHistory ?? [],
          status: st,
        },
      };
    }

    case 'event': {
      const ev = env.data as DiscreteEventDto | null | undefined;
      if (!ev) return state;
      const entry: FleetEventEntry = { ...ev, ts: env.ts };
      return {
        ...state,
        events: [entry, ...state.events].slice(0, MAX_SELF_EVENTS),
      };
    }

    default:
      return state;
  }
}

import {
  DATALINK_OFFLINE_AFTER_MS,
  type FleetEventEntry,
  type PilotState,
} from '../../store/fleetStore.ts';
import { isFeedOff, type TelemetryFeed } from '../flat/telemetryHelpers.ts';
import type {
  DiscreteEventDto,
  PositionDto,
  SelfPresenceDto,
  FeedProfileDto,
  SelfTelemetrySnapshotDto,
  StatusDto,
  WsEnvelope,
} from '../../types/telemetry.ts';

export interface SelfTelemetryState {
  pilot: Omit<
    PilotState,
    'lastPositionAtMs' | 'lastStatusAtMs' | 'profile'
  > | null;
  online: boolean;
  positionPackets: number;
  statusPackets: number;
  lastPositionAtMs: number | null;
  lastStatusAtMs: number | null;
  events: FleetEventEntry[];
  profile: FeedProfileDto | null;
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
  profile: null,
};

const NO_FEED_DATA = {
  positionPackets: 0,
  statusPackets: 0,
  lastPositionAtMs: null,
  lastStatusAtMs: null,
};

export type FeedState = 'unknown' | 'ok' | 'off' | 'stopped' | 'none';

/** State of one feed. Data that still arrives wins over the profile: the pilot may not have accepted it yet. */
export function getFeedState(
  state: SelfTelemetryState,
  feed: TelemetryFeed,
  linkUp: boolean,
  nowMs: number,
): FeedState {
  if (!linkUp) return 'unknown';
  const lastAtMs =
    feed === 'Position' ? state.lastPositionAtMs : state.lastStatusAtMs;
  if (
    state.online &&
    lastAtMs !== null &&
    nowMs - lastAtMs <= DATALINK_OFFLINE_AFTER_MS
  ) {
    return 'ok';
  }
  if (isFeedOff(state.profile, feed)) return 'off';
  return lastAtMs !== null ? 'stopped' : 'none';
}

export function reduceSelfTelemetryEnvelope(
  state: SelfTelemetryState,
  env: WsEnvelope,
  nowLocal: number = Date.now(),
): SelfTelemetryState {
  switch (env.type) {
    case 'snapshot': {
      const snap = env.data as SelfTelemetrySnapshotDto | null | undefined;
      if (!snap) return state;
      const profile = snap.profile ?? state.profile;
      const p = snap.pilot;
      if (!p) {
        // Keep the last telemetry on screen, as after a pilotOffline.
        return {
          ...state,
          profile,
          online: false,
          pilot: state.pilot && {
            ...state.pilot,
            disconnectedAtMs: state.pilot.disconnectedAtMs ?? nowLocal,
          },
        };
      }
      const sameSession = state.pilot?.connectedAtMs === p.connectedAtMs;
      const ageMs = Math.max(0, env.ts - p.lastSeenMs);
      const lastTelemetryAtMs = nowLocal - ageMs;
      return {
        ...state,
        ...(sameSession ? {} : NO_FEED_DATA),
        profile,
        online: true,
        pilot: {
          pilotId: p.pilotId,
          callsign: p.callsign,
          connectedAtMs: p.connectedAtMs,
          lastSeenMs: p.lastSeenMs,
          lastTelemetryAtMs,
          disconnectedAtMs: null,
          position: p.position ?? null,
          positionHistory: p.position
            ? [{ ts: p.lastSeenMs || env.ts, position: p.position }]
            : [],
          status: p.status ?? null,
        },
        // The server keeps one time for both feeds, so these are upper bounds until the next packet.
        lastPositionAtMs: p.position ? lastTelemetryAtMs : null,
        lastStatusAtMs: p.status ? lastTelemetryAtMs : null,
      };
    }

    case 'pilotOnline': {
      const pilotId = env.pilotId;
      if (!pilotId) return state;
      const presence = env.data as SelfPresenceDto | null | undefined;
      // After an offline spell this is a new session: old readings must not look current.
      const existing = state.online ? state.pilot : null;
      return {
        ...state,
        ...(existing ? {} : NO_FEED_DATA),
        online: true,
        pilot: {
          pilotId,
          callsign: presence?.callsign || state.pilot?.callsign || 'Unknown',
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

    case 'profile': {
      const profile = env.data as FeedProfileDto | null | undefined;
      return profile ? { ...state, profile } : state;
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

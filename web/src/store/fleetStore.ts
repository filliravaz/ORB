import { create } from 'zustand';
import type { WsConnectionStatus } from '../api/wsClient';
import type {
  AlertAckDto,
  AlertDto,
  DiscreteEventDto,
  FeedProfileDto,
  FleetSnapshotDto,
  PilotPresenceDto,
  PositionDto,
  ShardDto,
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
  /** Local wall-clock ms of the last telemetry sample (clock-skew-adjusted on snapshot). */
  lastTelemetryAtMs: number;
  /** Local wall-clock ms when the pilot cleanly disconnected (null while connected). */
  disconnectedAtMs: number | null;
  position: PositionDto | null;
  positionHistory: PilotPositionSample[];
  status: StatusDto | null;
  /** Local wall-clock ms of the last packet of each feed; one can stop while the other goes on. */
  lastPositionAtMs: number | null;
  lastStatusAtMs: number | null;
  /** What the server tells this pilot's client to send. */
  profile: FeedProfileDto | null;
}

export type FleetEventEntry = DiscreteEventDto & { ts: number };

const MAX_POSITION_HISTORY = 3;
const MAX_ALERTS = 50;
const MAX_EVENTS = 150;
const SQUAD_ROLES_STORAGE_KEY = 'orb.squadRoles';

/** Silence duration before a connected pilot is flagged as DATALINK OFFLINE. */
export const DATALINK_OFFLINE_AFTER_MS = 30_000;
/** How long a DATALINK OFFLINE pilot (crash or clean disconnect) stays at the end of the list before disappearing. */
export const DATALINK_OFFLINE_GRACE_MS = 60_000;
/** Total silence duration after which a silent connected pilot disappears completely. */
export const DATALINK_EXPIRE_AFTER_MS =
  DATALINK_OFFLINE_AFTER_MS + DATALINK_OFFLINE_GRACE_MS;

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
  shards: ShardDto[];
  excludedPilotIds: string[];
  /** Client-side visualization-only filter; never affects server-side recordings. */
  hiddenShardKeys: string[];
  freeTextViewersOnly: boolean;
  wsStatus: WsConnectionStatus;
  /** Since when the live link has been down; null once a snapshot has brought the fleet up to date. */
  linkDownAtMs: number | null;
  selectedPilotId: string | null;
  squadRoles: Record<string, string>;
  applyEnvelope: (env: WsEnvelope) => void;
  setWsStatus: (status: WsConnectionStatus) => void;
  setExcludedPilotIds: (ids: string[]) => void;
  setFreeTextViewersOnly: (restricted: boolean) => void;
  toggleShardHidden: (shardKey: string) => void;
  showAllShards: () => void;
  clearEvents: () => void;
  clearFleet: () => void;
  selectPilot: (id: string | null) => void;
  setSquadRole: (callsign: string, role: string) => void;
}

export function getPilotShard(
  pilotId: string,
  shards: readonly ShardDto[],
): ShardDto | null {
  for (const shard of shards) {
    if (shard.pilotIds.includes(pilotId)) {
      return shard;
    }
  }
  return null;
}

export function isPilotVisible(
  pilotId: string,
  shards: readonly ShardDto[],
  excludedPilotIds: readonly string[],
  hiddenShardKeys: readonly string[],
): boolean {
  if (excludedPilotIds.includes(pilotId)) {
    return false;
  }
  if (hiddenShardKeys.length > 0) {
    const shard = getPilotShard(pilotId, shards);
    if (shard && hiddenShardKeys.includes(shard.key)) {
      return false;
    }
  }
  return true;
}

export function getVisiblePilots(
  state: Pick<
    FleetState,
    'pilots' | 'shards' | 'excludedPilotIds' | 'hiddenShardKeys'
  >,
): Record<string, PilotState> {
  if (
    state.excludedPilotIds.length === 0 &&
    state.hiddenShardKeys.length === 0
  ) {
    return state.pilots;
  }
  const visible: Record<string, PilotState> = {};
  for (const [id, pilot] of Object.entries(state.pilots)) {
    if (
      isPilotVisible(
        id,
        state.shards,
        state.excludedPilotIds,
        state.hiddenShardKeys,
      )
    ) {
      visible[id] = pilot;
    }
  }
  return visible;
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

      const nowLocal = Date.now();
      const pilots: Record<string, PilotState> = {};
      for (const p of snap.pilots ?? []) {
        const ageMs = Math.max(0, env.ts - p.lastSeenMs);
        pilots[p.pilotId] = {
          pilotId: p.pilotId,
          callsign: p.callsign,
          connectedAtMs: p.connectedAtMs,
          lastSeenMs: p.lastSeenMs,
          lastTelemetryAtMs: nowLocal - ageMs,
          disconnectedAtMs: null,
          position: p.position ?? null,
          positionHistory: p.position
            ? [{ ts: p.lastSeenMs || env.ts, position: p.position }]
            : [],
          status: p.status ?? null,
          // The server keeps one time for both feeds, so these are upper bounds until the next packet.
          lastPositionAtMs: p.position ? nowLocal - ageMs : null,
          lastStatusAtMs: p.status ? nowLocal - ageMs : null,
          profile: p.profile ?? null,
        };
      }

      const nextExcluded = snap.excludedPilotIds ?? [];
      const selectedStillExists =
        state.selectedPilotId !== null &&
        Boolean(pilots[state.selectedPilotId]) &&
        !nextExcluded.includes(state.selectedPilotId);

      return {
        pilots,
        linkDownAtMs: null,
        alerts: (snap.alerts ?? []).slice(0, MAX_ALERTS),
        shards: snap.shards ?? [],
        excludedPilotIds: nextExcluded,
        freeTextViewersOnly: Boolean(snap.freeTextViewersOnly),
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
        lastTelemetryAtMs: Date.now(),
        disconnectedAtMs: null,
        position: pos,
        positionHistory: pushPositionSample(
          existing?.positionHistory ?? [],
          { ts: env.ts, position: pos },
        ),
        status: existing?.status ?? null,
        lastPositionAtMs: Date.now(),
        lastStatusAtMs: existing?.lastStatusAtMs ?? null,
        profile: existing?.profile ?? null,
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
        lastTelemetryAtMs: Date.now(),
        disconnectedAtMs: null,
        position: existing?.position ?? null,
        positionHistory: existing?.positionHistory ?? [],
        status: st,
        lastPositionAtMs: existing?.lastPositionAtMs ?? null,
        lastStatusAtMs: Date.now(),
        profile: existing?.profile ?? null,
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

      const previous = state.pilots[pilotId];
      // After a disconnect this is a new session: old readings must not look current.
      const existing = previous?.disconnectedAtMs == null ? previous : undefined;
      const nextPilot: PilotState = {
        pilotId,
        callsign: presence?.callsign || previous?.callsign || 'Unknown',
        connectedAtMs: existing?.connectedAtMs ?? env.ts,
        lastSeenMs: env.ts,
        lastTelemetryAtMs: existing?.lastTelemetryAtMs ?? Date.now(),
        disconnectedAtMs: null,
        position: existing?.position ?? null,
        positionHistory: existing?.positionHistory ?? [],
        status: existing?.status ?? null,
        lastPositionAtMs: existing?.lastPositionAtMs ?? null,
        lastStatusAtMs: existing?.lastStatusAtMs ?? null,
        profile: previous?.profile ?? null,
      };
      return {
        pilots: { ...state.pilots, [pilotId]: nextPilot },
      };
    }

    case 'profile': {
      const existing = env.pilotId ? state.pilots[env.pilotId] : undefined;
      const profile = env.data as FeedProfileDto | null | undefined;
      if (!existing || !profile) return state;
      return {
        pilots: { ...state.pilots, [existing.pilotId]: { ...existing, profile } },
      };
    }

    case 'pilotOffline': {
      const pilotId = env.pilotId;
      if (!pilotId || !(pilotId in state.pilots)) return state;
      const existing = state.pilots[pilotId];
      const nowLocal = Date.now();
      // If telemetry had already expired before the client closed, drop immediately instead of resurrecting.
      if (nowLocal - existing.lastTelemetryAtMs > DATALINK_EXPIRE_AFTER_MS) {
        const nextPilots = { ...state.pilots };
        delete nextPilots[pilotId];
        return {
          pilots: nextPilots,
          selectedPilotId:
            state.selectedPilotId === pilotId ? null : state.selectedPilotId,
        };
      }
      return {
        pilots: {
          ...state.pilots,
          [pilotId]: {
            ...existing,
            disconnectedAtMs: existing.disconnectedAtMs ?? nowLocal,
          },
        },
      };
    }

    case 'shards': {
      const nextShards = Array.isArray(env.data)
        ? (env.data as ShardDto[])
        : [];
      const activeKeys = new Set(nextShards.map((s) => s.key));
      const nextHidden = state.hiddenShardKeys.filter((k) =>
        activeKeys.has(k),
      );
      return {
        shards: nextShards,
        hiddenShardKeys: nextHidden,
      };
    }

    case 'excludedPilots': {
      const nextExcluded = Array.isArray(env.data)
        ? (env.data as string[])
        : [];
      return {
        excludedPilotIds: nextExcluded,
        selectedPilotId:
          state.selectedPilotId &&
          nextExcluded.includes(state.selectedPilotId)
            ? null
            : state.selectedPilotId,
      };
    }

    case 'commsPolicy': {
      const data = env.data as { freeTextViewersOnly?: boolean } | null | undefined;
      if (!data || typeof data.freeTextViewersOnly !== 'boolean') return state;
      return {
        freeTextViewersOnly: data.freeTextViewersOnly,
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
  shards: [],
  excludedPilotIds: [],
  hiddenShardKeys: [],
  freeTextViewersOnly: false,
  wsStatus: 'disconnected',
  linkDownAtMs: null,
  selectedPilotId: null,
  squadRoles: typeof window === 'undefined' ? {} : loadSquadRoles(),

  setWsStatus: (wsStatus) =>
    set((state) => ({
      wsStatus,
      // Stays set after a reconnect until the snapshot arrives.
      linkDownAtMs:
        wsStatus === 'connected'
          ? state.linkDownAtMs
          : (state.linkDownAtMs ?? Date.now()),
    })),

  setExcludedPilotIds: (excludedPilotIds) =>
    set((state) => ({
      excludedPilotIds,
      selectedPilotId:
        state.selectedPilotId &&
        excludedPilotIds.includes(state.selectedPilotId)
          ? null
          : state.selectedPilotId,
    })),

  setFreeTextViewersOnly: (freeTextViewersOnly) => set({ freeTextViewersOnly }),

  toggleShardHidden: (shardKey) =>
    set((state) => {
      const isHidden = state.hiddenShardKeys.includes(shardKey);
      const hiddenShardKeys = isHidden
        ? state.hiddenShardKeys.filter((k) => k !== shardKey)
        : [...state.hiddenShardKeys, shardKey];
      return { hiddenShardKeys };
    }),

  showAllShards: () => set({ hiddenShardKeys: [] }),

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
      shards: [],
      excludedPilotIds: [],
      hiddenShardKeys: [],
      freeTextViewersOnly: false,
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

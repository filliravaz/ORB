import assert from 'node:assert/strict';
import test from 'node:test';
import type { PositionDto, StatusDto, WsEnvelope } from '../../types/telemetry.ts';
import {
  getFeedState,
  INITIAL_SELF_TELEMETRY_STATE,
  reduceSelfTelemetryEnvelope,
} from './selfTelemetryState.ts';

const samplePosition: PositionDto = {
  callsign: 'PilotAlpha',
  coords: { x: 10, y: 20, z: 30 },
  referenceFrame: 'Stanton',
  aimDirection: { x: 0, y: 1, z: 0, headingDeg: 90, pitchDeg: 5, rollDeg: 0 },
  altitude: 1200,
  radarAltitude: 400,
  speed: 250,
  isLanded: false,
};

const sampleStatus: StatusDto = {
  callsign: 'PilotAlpha',
  shipName: 'AEGIS_GLADIUS_12345',
  shipClass: 'Light Fighter',
  masterMode: 'SCM',
  qdrvSpooled: false,
  locomotion: 'Seated',
  crewRole: 'Pilot',
  crimeStat: 0,
  location: 'CRU-L1',
  uecBalance: 42000,
  actorHealth: null,
  shipHealth: null,
  annunciators: null,
  ammo: null,
  fuel: null,
  extra: null,
};

test('snapshot hydrates null or populated self pilot state', () => {
  const empty = reduceSelfTelemetryEnvelope(
    INITIAL_SELF_TELEMETRY_STATE,
    { type: 'snapshot', ts: 1000, data: { pilot: null } },
    1000,
  );
  assert.equal(empty.pilot, null);
  assert.equal(empty.online, false);

  const hydrated = reduceSelfTelemetryEnvelope(
    empty,
    {
      type: 'snapshot',
      ts: 2000,
      pilotId: 'u1',
      data: {
        pilot: {
          pilotId: 'u1',
          callsign: 'PilotAlpha',
          connectedAtMs: 1500,
          lastSeenMs: 1900,
          position: samplePosition,
          status: sampleStatus,
        },
      },
    },
    2000,
  );
  assert.equal(hydrated.online, true);
  assert.equal(hydrated.pilot?.callsign, 'PilotAlpha');
  assert.equal(hydrated.pilot?.position?.speed, 250);
  assert.equal(hydrated.pilot?.status?.shipName, 'AEGIS_GLADIUS_12345');
  assert.equal(hydrated.pilot?.lastTelemetryAtMs, 1900);
});

test('position, status, presence, and event envelopes update self telemetry state', () => {
  let state = reduceSelfTelemetryEnvelope(
    INITIAL_SELF_TELEMETRY_STATE,
    { type: 'pilotOnline', ts: 1000, pilotId: 'u1', data: { callsign: 'PilotAlpha' } },
    1000,
  );
  assert.equal(state.online, true);
  assert.equal(state.pilot?.callsign, 'PilotAlpha');

  state = reduceSelfTelemetryEnvelope(
    state,
    { type: 'position', ts: 1100, pilotId: 'u1', data: samplePosition },
    1100,
  );
  assert.equal(state.positionPackets, 1);
  assert.equal(state.pilot?.position?.speed, 250);

  state = reduceSelfTelemetryEnvelope(
    state,
    { type: 'status', ts: 1200, pilotId: 'u1', data: sampleStatus },
    1200,
  );
  assert.equal(state.statusPackets, 1);
  assert.equal(state.pilot?.position?.speed, 250);
  assert.equal(state.pilot?.status?.location, 'CRU-L1');

  state = reduceSelfTelemetryEnvelope(
    state,
    { type: 'event', ts: 1300, pilotId: 'u1', data: { callsign: 'PilotAlpha', kind: 'QuantumJump', detail: 'Hurston' } },
    1300,
  );
  assert.equal(state.events.length, 1);
  assert.equal(state.events[0].kind, 'QuantumJump');

  state = reduceSelfTelemetryEnvelope(
    state,
    { type: 'pilotOffline', ts: 1400, pilotId: 'u1', data: { callsign: 'PilotAlpha' } },
    1400,
  );
  assert.equal(state.online, false);
  assert.equal(state.pilot?.disconnectedAtMs, 1400);
  // Last telemetry stays visible after disconnect
  assert.equal(state.pilot?.status?.location, 'CRU-L1');
});

test('ignores fleet-only envelope types', () => {
  const before = INITIAL_SELF_TELEMETRY_STATE;
  const ignoredTypes: WsEnvelope[] = [
    { type: 'alert', ts: 1, data: { alertId: 'a1' } },
    { type: 'shards', ts: 2, data: [] },
    { type: 'excludedPilots', ts: 3, data: ['u2'] },
    { type: 'commsPolicy', ts: 4, data: { freeTextViewersOnly: true } },
  ];
  let state = before;
  for (const env of ignoredTypes) {
    state = reduceSelfTelemetryEnvelope(state, env, 100);
  }
  assert.strictEqual(state, before);
});

const at = (type: string, ts: number, data: unknown): WsEnvelope => ({ type, ts, pilotId: 'u1', data });

function run(envelopes: WsEnvelope[], from = INITIAL_SELF_TELEMETRY_STATE) {
  return envelopes.reduce((s, env) => reduceSelfTelemetryEnvelope(s, env, env.ts), from);
}

const profile = { positionHz: 5, statusHz: 5, disabledFields: [], disabledCategories: [] as string[] };

test('a client that reconnects starts without the readings of its last session', () => {
  const offline = run([
    at('pilotOnline', 1000, { callsign: 'PilotAlpha' }),
    at('position', 1100, samplePosition),
    at('status', 1200, sampleStatus),
    at('pilotOffline', 1300, { callsign: 'PilotAlpha' }),
  ]);
  const back = run([at('pilotOnline', 900_000, { callsign: 'PilotAlpha' })], offline);
  assert.equal(back.online, true);
  assert.equal(back.pilot?.position, null);
  assert.equal(back.pilot?.status, null);
  assert.equal(back.pilot?.connectedAtMs, 900_000);
  assert.equal(back.positionPackets, 0);
  assert.equal(getFeedState(back, 'Position', true, 900_000), 'none');
});

test('a second pilotOnline while online keeps the readings', () => {
  const state = run([
    at('pilotOnline', 1000, { callsign: 'PilotAlpha' }),
    at('position', 1100, samplePosition),
    at('pilotOnline', 1200, { callsign: 'PilotAlpha' }),
  ]);
  assert.equal(state.pilot?.position?.speed, 250);
  assert.equal(state.positionPackets, 1);
});

test('an empty snapshot keeps the last telemetry and marks the client offline', () => {
  const state = run([
    at('status', 1000, sampleStatus),
    at('pilotOffline', 2000, { callsign: 'PilotAlpha' }),
    at('snapshot', 3000, { profile }),
  ]);
  assert.equal(state.online, false);
  assert.equal(state.pilot?.status?.location, 'CRU-L1');
  assert.equal(state.pilot?.disconnectedAtMs, 2000);
});

test('a snapshot of another session drops the old counters', () => {
  const pilot = { pilotId: 'u1', callsign: 'PilotAlpha', connectedAtMs: 5000, lastSeenMs: 5000 };
  const state = run([
    at('pilotOnline', 1000, { callsign: 'PilotAlpha' }),
    at('position', 1100, samplePosition),
    at('snapshot', 6000, { pilot, profile }),
  ]);
  assert.equal(state.positionPackets, 0);
  assert.equal(state.lastPositionAtMs, null);
  assert.equal(state.pilot?.position, null);
});

test('each feed goes stale on its own', () => {
  const state = run([
    at('position', 1000, samplePosition),
    at('status', 1000, sampleStatus),
    at('status', 40_000, sampleStatus),
  ]);
  assert.equal(getFeedState(state, 'Position', true, 40_000), 'stopped');
  assert.equal(getFeedState(state, 'Status', true, 40_000), 'ok');
  assert.equal(getFeedState(state, 'Status', false, 40_000), 'unknown');
});

test('a feed the profile switches off is not reported as a fault', () => {
  const state = run([
    at('snapshot', 1000, { profile }),
    at('pilotOnline', 1000, { callsign: 'PilotAlpha' }),
    at('profile', 1100, { ...profile, disabledCategories: ['Position'] }),
  ]);
  assert.equal(getFeedState(state, 'Position', true, 1200), 'off');
  assert.equal(getFeedState(state, 'Status', true, 1200), 'none');
  // Until the pilot accepts the new profile, the client still sends.
  const sending = run([at('position', 1300, samplePosition)], state);
  assert.equal(getFeedState(sending, 'Position', true, 1400), 'ok');
});

import assert from 'node:assert/strict';
import test from 'node:test';
import type { PositionDto, StatusDto, WsEnvelope } from '../../types/telemetry.ts';
import {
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

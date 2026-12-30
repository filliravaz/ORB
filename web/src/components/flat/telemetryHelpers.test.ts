import assert from 'node:assert/strict';
import test from 'node:test';
import type { AlertDto } from '../../types/telemetry';
import {
  DATALINK_EXPIRE_AFTER_MS,
  DATALINK_OFFLINE_AFTER_MS,
  getActiveSosCallsigns,
  getPilotDatalinkState,
} from './telemetryHelpers.ts';

function alert(sender: string, kind: string): AlertDto {
  return {
    alertId: sender,
    sender,
    kind,
    message: '',
    shipName: '',
    timestampMs: 0,
    ackedBy: [],
  };
}

test('getActiveSosCallsigns picks Help and Sos senders, not other alert kinds', () => {
  const senders = getActiveSosCallsigns([
    alert(' Viper ', 'Help'),
    alert('Maverick', 'Sos'),
    alert('Goose', 'Comms'),
    alert('Iceman', 'Contract'),
    alert('Jester', 'Ack'),
  ]);
  assert.deepEqual([...senders], ['viper', 'maverick']);
});

test('getPilotDatalinkState transitions online -> offline (>30s) -> expired (>5m30s)', () => {
  const t0 = 1_700_000_000_000;
  const pilot = { lastTelemetryAtMs: t0 };

  assert.equal(getPilotDatalinkState(pilot, t0), 'online');
  assert.equal(getPilotDatalinkState(pilot, t0 + DATALINK_OFFLINE_AFTER_MS), 'online');
  assert.equal(getPilotDatalinkState(pilot, t0 + DATALINK_OFFLINE_AFTER_MS + 1), 'offline');
  assert.equal(getPilotDatalinkState(pilot, t0 + DATALINK_EXPIRE_AFTER_MS), 'offline');
  assert.equal(getPilotDatalinkState(pilot, t0 + DATALINK_EXPIRE_AFTER_MS + 1), 'expired');
});

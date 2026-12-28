import assert from 'node:assert/strict';
import test from 'node:test';
import type { AlertDto } from '../../types/telemetry';
import { getActiveSosCallsigns } from './telemetryHelpers.ts';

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

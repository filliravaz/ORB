import assert from 'node:assert/strict';
import test from 'node:test';
import type { AlertDto } from '../../types/telemetry';
import {
  DATALINK_EXPIRE_AFTER_MS,
  DATALINK_OFFLINE_AFTER_MS,
  DATALINK_OFFLINE_GRACE_MS,
  formatExtraLabel,
  getActiveSosCallsigns,
  getFeedNotice,
  getPilotDatalinkState,
  getShieldFaces,
  getShieldLevel,
  isUecOff,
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

test('getPilotDatalinkState transitions online -> offline (>30s) -> expired (>1m30s) and clean disconnect -> expired (>1m)', () => {
  const t0 = 1_700_000_000_000;
  const silent = { lastTelemetryAtMs: t0, disconnectedAtMs: null };

  assert.equal(getPilotDatalinkState(silent, t0), 'online');
  assert.equal(getPilotDatalinkState(silent, t0 + DATALINK_OFFLINE_AFTER_MS), 'online');
  assert.equal(getPilotDatalinkState(silent, t0 + DATALINK_OFFLINE_AFTER_MS + 1), 'offline');
  assert.equal(getPilotDatalinkState(silent, t0 + DATALINK_EXPIRE_AFTER_MS), 'offline');
  assert.equal(getPilotDatalinkState(silent, t0 + DATALINK_EXPIRE_AFTER_MS + 1), 'expired');

  const disconnected = { lastTelemetryAtMs: t0, disconnectedAtMs: t0 };
  assert.equal(getPilotDatalinkState(disconnected, t0), 'offline');
  assert.equal(getPilotDatalinkState(disconnected, t0 + DATALINK_OFFLINE_GRACE_MS), 'offline');
  assert.equal(getPilotDatalinkState(disconnected, t0 + DATALINK_OFFLINE_GRACE_MS + 1), 'expired');

  // A late disconnect after telemetry already expired must stay expired (never resurrect)
  const lateDisconnect = {
    lastTelemetryAtMs: t0,
    disconnectedAtMs: t0 + 51 * 60_000,
  };
  assert.equal(getPilotDatalinkState(lateDisconnect, t0 + 51 * 60_000), 'expired');
});

const feedProfile = (disabledCategories: string[], disabledFields: string[] = []) => ({
  positionHz: 5,
  statusHz: 5,
  disabledFields,
  disabledCategories,
});

test('a pilot told to send nothing is online until the server reports a disconnect', () => {
  const profile = feedProfile(['Position', 'Status']);
  const later = DATALINK_EXPIRE_AFTER_MS * 10;
  assert.equal(getPilotDatalinkState({ lastTelemetryAtMs: 0, disconnectedAtMs: null, profile }, later), 'online');
  assert.equal(getPilotDatalinkState({ lastTelemetryAtMs: 0, disconnectedAtMs: later, profile }, later), 'expired');
  // With one feed left on, silence still means a lost pilot.
  const half = { lastTelemetryAtMs: 0, disconnectedAtMs: null, profile: feedProfile(['Position']) };
  assert.equal(getPilotDatalinkState(half, later), 'expired');
});

test('getFeedNotice names a stopped or switched-off feed', () => {
  const now = 100_000;
  const fresh = { lastPositionAtMs: now, lastStatusAtMs: now, profile: feedProfile([]) };
  assert.equal(getFeedNotice(fresh, now), null);
  assert.equal(getFeedNotice({ ...fresh, lastPositionAtMs: 1 }, now), 'Position stopped');
  assert.equal(
    getFeedNotice({ ...fresh, lastPositionAtMs: 1, profile: feedProfile(['Position']) }, now),
    'Position switched off',
  );
  assert.equal(getFeedNotice({ ...fresh, profile: feedProfile(['Position']) }, now), null);
  assert.equal(getFeedNotice({ ...fresh, lastPositionAtMs: null }, now), null);
});

test('a zero balance is only "off" when the profile switches it off', () => {
  assert.equal(isUecOff(feedProfile([], ['uec']), 0), true);
  assert.equal(isUecOff(feedProfile([], ['uec']), 500), false);
  assert.equal(isUecOff(feedProfile([]), 0), false);
});

test('only the shield faces a ship has are shown', () => {
  const keys = (shieldFaces: number[], shieldLevel = 100) =>
    getShieldFaces({ shieldFaces, shieldLevel }).map((f) => `${f.key} ${f.pct}`);
  assert.deepEqual(keys([80]), ['ALL 80']); // bubble
  assert.deepEqual(keys([80, 0]), ['FORE 80', 'AFT 0']); // front/back, back face down
  assert.deepEqual(keys([1, 2, 3, 4]), ['FORE 1', 'AFT 2', 'PORT 3', 'STBD 4']);
  assert.deepEqual(keys([], 0), []);
  assert.equal(getShieldLevel({ shieldFaces: [], shieldLevel: 0 }), null);
  assert.equal(getShieldLevel({ shieldFaces: [0], shieldLevel: 0 }), 0);
  assert.equal(getShieldLevel(null), null);
});

test('extra keys read as labels', () => {
  assert.equal(formatExtraLabel('weapons_ready'), 'Weapons ready');
  assert.equal(formatExtraLabel('Wing'), 'Wing');
});

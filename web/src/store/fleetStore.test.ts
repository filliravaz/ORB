import assert from 'node:assert/strict';
import test from 'node:test';
import type { WsEnvelope } from '../types/telemetry.ts';
import { useFleetStore } from './fleetStore.ts';

const online = (pilotId: string): WsEnvelope => ({
  type: 'pilotOnline',
  ts: 1,
  pilotId,
  data: { callsign: pilotId },
}) as WsEnvelope;

test('a burst of messages updates the store once, in order', async () => {
  let updates = 0;
  const stop = useFleetStore.subscribe(() => { updates += 1; });
  const { applyEnvelope } = useFleetStore.getState();
  applyEnvelope(online('a'));
  applyEnvelope(online('b'));
  applyEnvelope({ type: 'pilotOffline', ts: 2, pilotId: 'a', data: null } as WsEnvelope);
  await new Promise((resolve) => setTimeout(resolve, 80));
  stop();
  assert.equal(updates, 1);
  assert.deepEqual(Object.keys(useFleetStore.getState().pilots), ['b']);
});

test('clearing the fleet also drops messages that are still waiting', async () => {
  useFleetStore.getState().applyEnvelope(online('late'));
  useFleetStore.getState().clearFleet();
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.deepEqual(useFleetStore.getState().pilots, {});
});

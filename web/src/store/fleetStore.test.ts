import assert from 'node:assert/strict';
import test from 'node:test';
import type { ShardDto, WsEnvelope } from '../types/telemetry.ts';
import { getVisiblePilots, useFleetStore } from './fleetStore.ts';

const online = (pilotId: string): WsEnvelope => ({
  type: 'pilotOnline',
  ts: 1,
  pilotId,
  data: { callsign: pilotId },
}) as WsEnvelope;

test('a burst of messages updates the store once, in order', async () => {
  useFleetStore.getState().clearFleet();
  let updates = 0;
  const stop = useFleetStore.subscribe(() => { updates += 1; });
  const { applyEnvelope } = useFleetStore.getState();
  applyEnvelope(online('a'));
  applyEnvelope(online('b'));
  applyEnvelope({ type: 'pilotOffline', ts: 2, pilotId: 'a', data: null } as WsEnvelope);
  await new Promise((resolve) => setTimeout(resolve, 80));
  stop();
  assert.equal(updates, 1);
  const pilots = useFleetStore.getState().pilots;
  assert.deepEqual(Object.keys(pilots).sort(), ['a', 'b']);
  assert.equal(pilots.b.disconnectedAtMs, null);
  assert.ok(typeof pilots.a.disconnectedAtMs === 'number');
});

test('clearing the fleet also drops messages that are still waiting', async () => {
  useFleetStore.getState().applyEnvelope(online('late'));
  useFleetStore.getState().clearFleet();
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.deepEqual(useFleetStore.getState().pilots, {});
});

test('excluded pilots and hidden shards are filtered from visible pilots', async () => {
  useFleetStore.getState().clearFleet();
  const shards: ShardDto[] = [
    {
      key: 'pub_euw1b_001',
      label: 'A',
      colorIndex: 0,
      region: 'EU',
      shardId: 'pub_euw1b_001',
      shardName: 'EU-001',
      pilotIds: ['p1', 'p3'],
    },
    {
      key: 'pub_use1b_001',
      label: 'B',
      colorIndex: 1,
      region: 'US',
      shardId: 'pub_use1b_001',
      shardName: 'US-001',
      pilotIds: ['p2'],
    },
  ];

  const { applyEnvelope } = useFleetStore.getState();
  applyEnvelope(online('p1'));
  applyEnvelope(online('p2'));
  applyEnvelope(online('p3'));
  applyEnvelope({ type: 'shards', ts: 2, data: shards });
  applyEnvelope({ type: 'excludedPilots', ts: 3, data: ['p3'] });
  await new Promise((resolve) => setTimeout(resolve, 80));

  // p3 is excluded; p1 and p2 are visible
  assert.deepEqual(Object.keys(getVisiblePilots(useFleetStore.getState())).sort(), ['p1', 'p2']);

  // Hide Shard B (visualization-only)
  useFleetStore.getState().toggleShardHidden('pub_use1b_001');
  assert.deepEqual(Object.keys(getVisiblePilots(useFleetStore.getState())), ['p1']);

  // Show all shards again
  useFleetStore.getState().showAllShards();
  assert.deepEqual(Object.keys(getVisiblePilots(useFleetStore.getState())).sort(), ['p1', 'p2']);
});

test('commsPolicy envelope and snapshot hydrate freeTextViewersOnly', async () => {
  useFleetStore.getState().clearFleet();
  assert.equal(useFleetStore.getState().freeTextViewersOnly, false);

  const { applyEnvelope } = useFleetStore.getState();
  applyEnvelope({
    type: 'snapshot',
    ts: 1,
    data: { pilots: [], alerts: [], freeTextViewersOnly: true },
  });
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(useFleetStore.getState().freeTextViewersOnly, true);

  applyEnvelope({
    type: 'commsPolicy',
    ts: 2,
    data: { freeTextViewersOnly: false },
  });
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(useFleetStore.getState().freeTextViewersOnly, false);
});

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

const flushed = () => new Promise((resolve) => setTimeout(resolve, 80));
const position = { callsign: 'p1', speed: 250 };

test('a pilot who reconnects starts without the readings of the last session', async () => {
  useFleetStore.getState().clearFleet();
  const { applyEnvelope } = useFleetStore.getState();
  applyEnvelope(online('p1'));
  applyEnvelope({ type: 'position', ts: 2, pilotId: 'p1', data: position });
  applyEnvelope(online('p1')); // a replaced connection sends no pilotOffline: same session
  await flushed();
  assert.equal(useFleetStore.getState().pilots.p1.position?.speed, 250);

  applyEnvelope({ type: 'pilotOffline', ts: 3, pilotId: 'p1', data: null });
  applyEnvelope({ ...online('p1'), ts: 4 });
  await flushed();
  const { p1 } = useFleetStore.getState().pilots;
  assert.equal(p1.position, null);
  assert.equal(p1.lastPositionAtMs, null);
  assert.equal(p1.disconnectedAtMs, null);
  assert.equal(p1.connectedAtMs, 4);
});

test('each feed keeps its own time, and the profile follows live', async () => {
  useFleetStore.getState().clearFleet();
  const { applyEnvelope } = useFleetStore.getState();
  applyEnvelope(online('p1'));
  applyEnvelope({ type: 'position', ts: 2, pilotId: 'p1', data: position });
  applyEnvelope({
    type: 'profile',
    ts: 3,
    pilotId: 'p1',
    data: { positionHz: 5, statusHz: 5, disabledFields: [], disabledCategories: ['Status'] },
  });
  await flushed();
  const { p1 } = useFleetStore.getState().pilots;
  assert.ok(typeof p1.lastPositionAtMs === 'number');
  assert.equal(p1.lastStatusAtMs, null);
  assert.deepEqual(p1.profile?.disabledCategories, ['Status']);
});

test('the link counts as down until a snapshot arrives after the reconnect', async () => {
  const { applyEnvelope, setWsStatus } = useFleetStore.getState();
  setWsStatus('disconnected');
  const downAt = useFleetStore.getState().linkDownAtMs;
  assert.ok(typeof downAt === 'number');
  setWsStatus('connecting');
  setWsStatus('connected');
  assert.equal(useFleetStore.getState().linkDownAtMs, downAt);
  applyEnvelope({ type: 'snapshot', ts: 1, data: { pilots: [], alerts: [] } });
  await flushed();
  assert.equal(useFleetStore.getState().linkDownAtMs, null);
});

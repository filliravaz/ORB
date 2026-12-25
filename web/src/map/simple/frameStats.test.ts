import assert from 'node:assert/strict';
import test from 'node:test';
import { FrameStats } from './frameStats.ts';

test('FrameStats reports percentiles over the rolling window only', () => {
  const stats = new FrameStats(100);
  assert.deepEqual(stats.percentiles(), { p50: 0, p95: 0 });
  for (let i = 0; i < 50; i++) stats.record(1000);
  for (let i = 0; i < 100; i++) stats.record(i);
  assert.deepEqual(stats.percentiles(), { p50: 50, p95: 95 });
});

import { apiFetch } from './http';
import type { ActiveRecordingInfoDto, ShardDto } from '../types/telemetry';

export interface ExcludePilotResponse {
  excludedPilotIds: string[];
  activeRecording?: ActiveRecordingInfoDto | null;
}

export interface TargetShardResponse {
  shards: ShardDto[];
}

export function excludePilot(pilotId: string): Promise<ExcludePilotResponse> {
  return apiFetch<ExcludePilotResponse>(
    `/api/fleet/pilots/${encodeURIComponent(pilotId)}/exclude`,
    { method: 'POST' },
  );
}

export function includePilot(pilotId: string): Promise<ExcludePilotResponse> {
  return apiFetch<ExcludePilotResponse>(
    `/api/fleet/pilots/${encodeURIComponent(pilotId)}/exclude`,
    { method: 'DELETE' },
  );
}

export function setTargetShard(shardKey: string): Promise<TargetShardResponse> {
  return apiFetch<TargetShardResponse>(
    `/api/fleet/shards/${encodeURIComponent(shardKey)}/target`,
    { method: 'POST' },
  );
}

export function clearTargetShard(): Promise<TargetShardResponse> {
  return apiFetch<TargetShardResponse>('/api/fleet/shards/target', {
    method: 'DELETE',
  });
}

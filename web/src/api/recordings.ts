import { apiFetch } from './http';
import type {
  ActiveRecordingInfoDto,
  RecordingSessionDto,
} from '../types/telemetry';

export interface RecordingListResponse {
  active: ActiveRecordingInfoDto | null;
  sessions: RecordingSessionDto[];
}

export function listRecordings(): Promise<RecordingListResponse> {
  return apiFetch<RecordingListResponse>('/api/recordings');
}

export function startRecording(name?: string): Promise<RecordingSessionDto> {
  return apiFetch<RecordingSessionDto>('/api/recordings/start', {
    method: 'POST',
    body: JSON.stringify({ name: name ?? null }),
  });
}

export function stopRecording(id?: string): Promise<RecordingSessionDto> {
  const path = id
    ? `/api/recordings/${encodeURIComponent(id)}/stop`
    : '/api/recordings/stop';
  return apiFetch<RecordingSessionDto>(path, {
    method: 'POST',
  });
}

export function deleteRecording(id: string): Promise<void> {
  return apiFetch<void>(`/api/recordings/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export interface IncludeInRecordingResponse {
  included: boolean;
  active: ActiveRecordingInfoDto | null;
}

export function includePilotInActiveRecording(
  pilotId: string,
): Promise<IncludeInRecordingResponse> {
  return apiFetch<IncludeInRecordingResponse>(
    `/api/recordings/active/include/${encodeURIComponent(pilotId)}`,
    { method: 'POST' },
  );
}

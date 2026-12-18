import { apiFetch } from './http';
import type {
  ActiveRecordingInfoDto,
  RecordingIndexDto,
  RecordingSessionDto,
} from '../types/telemetry';

export interface RecordingListResponse {
  active: ActiveRecordingInfoDto | null;
  sessions: RecordingSessionDto[];
}

export interface RecordingDetailResponse {
  session: RecordingSessionDto;
  index: RecordingIndexDto | null;
}

export function listRecordings(): Promise<RecordingListResponse> {
  return apiFetch<RecordingListResponse>('/api/recordings');
}

export function getRecording(id: string): Promise<RecordingDetailResponse> {
  return apiFetch<RecordingDetailResponse>(
    `/api/recordings/${encodeURIComponent(id)}`,
  );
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

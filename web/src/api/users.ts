import { apiFetch } from './http';
import type { AdminUserDto } from '../types/telemetry';

export function listUsers(): Promise<AdminUserDto[]> {
  return apiFetch<AdminUserDto[]>('/api/users');
}

export function setUserTelemetryAccess(
  userId: string,
  canViewTelemetry: boolean,
): Promise<AdminUserDto> {
  return apiFetch<AdminUserDto>(
    `/api/users/${encodeURIComponent(userId)}/telemetry-access`,
    {
      method: 'PATCH',
      body: JSON.stringify({ canViewTelemetry }),
    },
  );
}

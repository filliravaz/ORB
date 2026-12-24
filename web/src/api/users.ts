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

export function updateUserCallsign(
  userId: string,
  callsign: string,
): Promise<AdminUserDto> {
  return apiFetch<AdminUserDto>(
    `/api/users/${encodeURIComponent(userId)}/callsign`,
    {
      method: 'PATCH',
      body: JSON.stringify({ callsign }),
    },
  );
}

/** Signs the user out everywhere and cancels their client tokens for good. */
export function revokeUserAccess(userId: string): Promise<AdminUserDto> {
  return apiFetch<AdminUserDto>(
    `/api/users/${encodeURIComponent(userId)}/revoke-access`,
    { method: 'POST' },
  );
}

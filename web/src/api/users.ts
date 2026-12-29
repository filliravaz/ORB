import { apiFetch } from './http';
import type { AdminUserDto, PilotProfileDto } from '../types/telemetry';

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

export function setUserMuted(
  userId: string,
  isMuted: boolean,
): Promise<AdminUserDto> {
  return apiFetch<AdminUserDto>(
    `/api/users/${encodeURIComponent(userId)}/mute`,
    {
      method: 'PATCH',
      body: JSON.stringify({ isMuted }),
    },
  );
}

export function setUserRole(
  userId: string,
  role: 'Admin' | 'Member',
): Promise<AdminUserDto> {
  return apiFetch<AdminUserDto>(
    `/api/users/${encodeURIComponent(userId)}/role`,
    {
      method: 'PATCH',
      body: JSON.stringify({ role }),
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

/** Deletes the account, its tokens and its profile for good. Recordings are not changed. */
export function deleteUser(userId: string): Promise<void> {
  return apiFetch<void>(`/api/users/${encodeURIComponent(userId)}`, {
    method: 'DELETE',
  });
}

export function getPilotProfile(userId: string): Promise<PilotProfileDto> {
  return apiFetch<PilotProfileDto>(
    `/api/pilots/${encodeURIComponent(userId)}/profile`,
  );
}

export function updatePilotProfile(
  userId: string,
  profile: Omit<PilotProfileDto, 'userId' | 'revision'>,
): Promise<PilotProfileDto> {
  return apiFetch<PilotProfileDto>(
    `/api/pilots/${encodeURIComponent(userId)}/profile`,
    {
      method: 'PUT',
      body: JSON.stringify(profile),
    },
  );
}

import { apiFetch } from './http';
import type { CreatedRelayTokenDto, UserDto } from '../types/telemetry';

export interface AuthProviderDto {
  id: string;
  name: string;
  loginUrl: string;
}

export interface DevLoginRequest {
  callsign?: string;
  asAdmin?: boolean;
  createRelayToken?: boolean;
}

export interface DevLoginResponse {
  user: UserDto;
  relayToken: CreatedRelayTokenDto | null;
}

export function getMe(): Promise<UserDto> {
  return apiFetch<UserDto>('/api/auth/me');
}

export function getAuthProviders(): Promise<AuthProviderDto[]> {
  return apiFetch<AuthProviderDto[]>('/api/auth/providers');
}

export function getDiscordLoginUrl(): string {
  return '/api/auth/login/discord';
}

export function logout(): Promise<void> {
  return apiFetch<void>('/api/auth/logout', { method: 'POST' });
}

export function devLogin(req: DevLoginRequest = {}): Promise<DevLoginResponse> {
  return apiFetch<DevLoginResponse>('/api/dev/login', {
    method: 'POST',
    body: JSON.stringify(req),
  });
}

import { apiFetch } from './http';
import type { CreatedRelayTokenDto, RelayTokenDto } from '../types/telemetry';

export function listTokens(): Promise<RelayTokenDto[]> {
  return apiFetch<RelayTokenDto[]>('/api/tokens');
}

export function createToken(
  label: string,
  expiresAt?: string | null,
): Promise<CreatedRelayTokenDto> {
  return apiFetch<CreatedRelayTokenDto>('/api/tokens', {
    method: 'POST',
    body: JSON.stringify({
      label,
      expiresAt: expiresAt ?? null,
    }),
  });
}

export function rotateToken(
  label = 'Desktop Client',
  expiresAt?: string | null,
): Promise<CreatedRelayTokenDto> {
  return apiFetch<CreatedRelayTokenDto>('/api/tokens/rotate', {
    method: 'POST',
    body: JSON.stringify({
      label,
      expiresAt: expiresAt ?? null,
    }),
  });
}

export function revokeToken(tokenId: string): Promise<void> {
  return apiFetch<void>(`/api/tokens/${encodeURIComponent(tokenId)}`, {
    method: 'DELETE',
  });
}

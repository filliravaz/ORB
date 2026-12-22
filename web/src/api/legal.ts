import { apiFetch } from './http';

export interface LegalInfoDto {
  dataControllerName: string;
  dataControllerContact: string;
  deletionRequestUrl: string;
  retentionSummary: string;
  dataLocation: string;
  supervisoryAuthority: string;
}

export function getLegalInfo(): Promise<LegalInfoDto> {
  return apiFetch<LegalInfoDto>('/api/legal');
}

export function updateLegalInfo(payload: LegalInfoDto): Promise<LegalInfoDto> {
  return apiFetch<LegalInfoDto>('/api/legal', {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

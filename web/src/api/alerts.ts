import { apiFetch } from './http';
import type { AlertDto } from '../types/telemetry';

export interface SendAdminAlertRequest {
  message: string;
  kind?: 'Help' | 'Sos' | 'Comms' | 'Contract' | string;
  shipName?: string;
  mode?: 'alert' | 'notice';
  level?: 'info' | 'warn' | 'error';
}

export interface SentNoticeResponse {
  sent: 'notice';
  level: string;
  message: string;
  ts: number;
}

export function sendAdminAlert(
  req: SendAdminAlertRequest,
): Promise<AlertDto | SentNoticeResponse> {
  return apiFetch<AlertDto | SentNoticeResponse>('/api/fleet/alerts', {
    method: 'POST',
    body: JSON.stringify(req),
  });
}

export function dismissAlert(alertId: string): Promise<void> {
  return apiFetch<void>(
    `/api/fleet/alerts/${encodeURIComponent(alertId)}`,
    { method: 'DELETE' },
  );
}

export interface CommsPolicyResponse {
  freeTextViewersOnly: boolean;
}

export function setCommsPolicy(
  freeTextViewersOnly: boolean,
): Promise<CommsPolicyResponse> {
  return apiFetch<CommsPolicyResponse>('/api/fleet/comms/policy', {
    method: 'PUT',
    body: JSON.stringify({ freeTextViewersOnly }),
  });
}

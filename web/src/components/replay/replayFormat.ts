import type { RecordingStatusCode } from '../../types/telemetry';

export type NormalizedRecordingStatus =
  | 'recording'
  | 'finalizing'
  | 'completed'
  | 'failed';

export function normalizeRecordingStatus(
  status: RecordingStatusCode | string,
): NormalizedRecordingStatus {
  if (typeof status === 'number') {
    switch (status) {
      case 0:
        return 'recording';
      case 1:
        return 'finalizing';
      case 2:
        return 'completed';
      default:
        return 'failed';
    }
  }

  const lower = status.toLowerCase();
  if (lower.includes('record')) return 'recording';
  if (lower.includes('final')) return 'finalizing';
  if (lower.includes('complet')) return 'completed';
  return 'failed';
}

export function formatDurationMs(
  ms: number,
  forceHours = false,
): string {
  const safeMs = Number.isFinite(ms) && ms > 0 ? ms : 0;
  const totalSec = Math.floor(safeMs / 1000);
  const hours = Math.floor(totalSec / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;

  const mm = String(minutes).padStart(2, '0');
  const ss = String(seconds).padStart(2, '0');

  if (hours > 0 || forceHours) {
    const hh = String(hours).padStart(2, '0');
    return `${hh}:${mm}:${ss}`;
  }
  return `${mm}:${ss}`;
}

export function formatSessionTimestamp(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

import type { PilotState } from '../../store/fleetStore';
import type { AlertDto } from '../../types/telemetry';

export function isSosAlert(alert: AlertDto): boolean {
  const kind = (alert.kind ?? '').toLowerCase();
  return (
    kind.includes('sos') ||
    kind.includes('med') ||
    kind.includes('distress') ||
    kind.includes('down') ||
    kind.includes('mayday') ||
    kind.includes('emergency')
  );
}

export function getActiveSosCallsigns(alerts: AlertDto[]): Set<string> {
  const senders = new Set<string>();
  for (const alert of alerts) {
    if (isSosAlert(alert) && alert.sender) {
      senders.add(alert.sender.trim().toLowerCase());
    }
  }
  return senders;
}

export function clampPercent(value: number | undefined | null): number {
  if (typeof value !== 'number' || Number.isNaN(value)) return 0;
  return Math.max(0, Math.min(100, value));
}

export function isCriticalPilot(pilot: PilotState): boolean {
  const actorHp = pilot.status?.actorHealth?.health;
  const hull = pilot.status?.shipHealth?.hull;
  const ann = pilot.status?.annunciators;
  if (typeof actorHp === 'number' && actorHp <= 35) return true;
  if (typeof hull === 'number' && hull <= 35) return true;
  if (ann?.missileIncoming || ann?.hit?.toLowerCase().includes('major')) {
    return true;
  }
  return false;
}

export type LimbSeverity = 'none' | 'minor' | 'moderate' | 'severe';

export function classifyLimbSeverity(raw: string | undefined | null): LimbSeverity {
  if (!raw) return 'none';
  const v = raw.toLowerCase();
  if (v.includes('tier1') || v.includes('tier_1') || v.includes('severe')) {
    return 'severe';
  }
  if (v.includes('tier2') || v.includes('tier_2') || v.includes('moderate')) {
    return 'moderate';
  }
  if (v.includes('tier3') || v.includes('tier_3') || v.includes('minor')) {
    return 'minor';
  }
  return 'none';
}

export function limbBadgeStyle(severity: LimbSeverity): string {
  switch (severity) {
    case 'severe':
      return 'bg-red-500/25 text-red-200 border-red-500/60';
    case 'moderate':
      return 'bg-amber-500/25 text-amber-200 border-amber-500/60';
    case 'minor':
      return 'bg-yellow-500/20 text-yellow-200 border-yellow-500/45';
    default:
      return 'bg-slate-900/80 text-slate-400 border-slate-700/60';
  }
}

export function isAnnunciatorActive(level: string | undefined | null): 'none' | 'minor' | 'major' {
  if (!level) return 'none';
  const v = level.toLowerCase();
  if (v.includes('major')) return 'major';
  if (v.includes('minor')) return 'minor';
  return 'none';
}

export function formatSpeed(speed: number | undefined | null): string {
  if (typeof speed !== 'number' || Number.isNaN(speed)) return '—';
  return `${Math.round(speed)} m/s`;
}

export function formatAltitude(alt: number | undefined | null): string {
  if (typeof alt !== 'number' || Number.isNaN(alt)) return '—';
  if (Math.abs(alt) >= 1000) {
    return `${(alt / 1000).toFixed(1)} km`;
  }
  return `${Math.round(alt)} m`;
}

export function formatRelativeTime(tsMs: number): string {
  if (!tsMs) return '—';
  const diffSec = Math.max(0, Math.floor((Date.now() - tsMs) / 1000));
  if (diffSec < 5) return 'just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  return new Date(tsMs).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  });
}

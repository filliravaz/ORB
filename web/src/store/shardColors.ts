import type { ShardDto } from '../types/telemetry';

export interface ShardColorStyle {
  dot: string;
  badge: string;
  activeChip: string;
  hex: string;
}

const SHARD_PALETTE: ShardColorStyle[] = [
  {
    dot: 'bg-sky-400',
    badge: 'bg-sky-500/15 border-sky-400/40 text-sky-200',
    activeChip: 'bg-sky-500/15 border-sky-400/45 text-sky-200',
    hex: '#38bdf8',
  },
  {
    dot: 'bg-amber-400',
    badge: 'bg-amber-500/15 border-amber-400/40 text-amber-200',
    activeChip: 'bg-amber-500/15 border-amber-400/45 text-amber-200',
    hex: '#fbbf24',
  },
  {
    dot: 'bg-emerald-400',
    badge: 'bg-emerald-500/15 border-emerald-400/40 text-emerald-200',
    activeChip: 'bg-emerald-500/15 border-emerald-400/45 text-emerald-200',
    hex: '#34d399',
  },
  {
    dot: 'bg-violet-400',
    badge: 'bg-violet-500/15 border-violet-400/40 text-violet-200',
    activeChip: 'bg-violet-500/15 border-violet-400/45 text-violet-200',
    hex: '#a78bfa',
  },
  {
    dot: 'bg-rose-400',
    badge: 'bg-rose-500/15 border-rose-400/40 text-rose-200',
    activeChip: 'bg-rose-500/15 border-rose-400/45 text-rose-200',
    hex: '#fb7185',
  },
  {
    dot: 'bg-orange-400',
    badge: 'bg-orange-500/15 border-orange-400/40 text-orange-200',
    activeChip: 'bg-orange-500/15 border-orange-400/45 text-orange-200',
    hex: '#fb923c',
  },
  {
    dot: 'bg-teal-400',
    badge: 'bg-teal-500/15 border-teal-400/40 text-teal-200',
    activeChip: 'bg-teal-500/15 border-teal-400/45 text-teal-200',
    hex: '#2dd4bf',
  },
  {
    dot: 'bg-fuchsia-400',
    badge: 'bg-fuchsia-500/15 border-fuchsia-400/40 text-fuchsia-200',
    activeChip: 'bg-fuchsia-500/15 border-fuchsia-400/45 text-fuchsia-200',
    hex: '#e879f9',
  },
];

export function getShardColor(colorIndex: number): ShardColorStyle {
  const idx = ((colorIndex % SHARD_PALETTE.length) + SHARD_PALETTE.length) % SHARD_PALETTE.length;
  return SHARD_PALETTE[idx];
}

export function formatShardTooltip(shard: ShardDto): string {
  const parts = [`Shard ${shard.label}`];
  if (shard.region) parts.push(shard.region);
  if (shard.shardName) parts.push(shard.shardName);
  if (shard.shardId && shard.shardId !== shard.shardName) {
    parts.push(`(${shard.shardId})`);
  }
  return parts.join(' · ');
}

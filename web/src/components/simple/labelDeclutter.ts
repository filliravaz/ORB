import type { ProjectedLabel } from '../../map/simple/FleetStarmapLayer';
import { POI_TYPE_INFO } from '../../map/shared/poiTaxonomy.ts';
import type { PoiType } from '../../types/assets.ts';
import type { LabelTier } from './starmapModel';

export interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

function rectsOverlap(a: Rect, b: Rect): boolean {
  return a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
}

// Scores, higher wins. Tiers are 10 apart; within a tier the taxonomy rank subtracts up to 3.5.
const SCORE_SELECTED = 100;
const SCORE_HOVERED = 90;
const SCORE_SOS = 80;
const SCORE_HUB = 70;
const SCORE_MOON = 60;
const SCORE_STATION = 50;
const SCORE_OUTPOST = 40;
const SCORE_REST = 30;
/** Keeps a label that is already on screen ahead of its own tier, never ahead of the next one. */
const SHOWN_BONUS = 5;

function poiTierScore(type: PoiType, quantumTarget: boolean): number {
  if (quantumTarget || type === 'landingZone' || type === 'jumpGate') return SCORE_HUB;
  if (POI_TYPE_INFO[type].major) return SCORE_STATION;
  if (type === 'outpost' || type === 'settlement') return SCORE_OUTPOST;
  return SCORE_REST;
}

export function poiLabelScore(
  type: PoiType,
  quantumTarget: boolean,
  selected: boolean,
  hovered: boolean,
  shown: boolean,
): number {
  if (selected) return SCORE_SELECTED;
  if (hovered) return SCORE_HOVERED;
  return (
    poiTierScore(type, quantumTarget) -
    POI_TYPE_INFO[type].rank * 0.5 +
    (shown ? SHOWN_BONUS : 0)
  );
}

/** `tier` only matters for bodies and belts. Pilots rank with the stations, SOS above any place. */
export function labelScore(label: ProjectedLabel, tier: LabelTier): number {
  if (label.kind === 'poi') {
    return poiLabelScore(
      label.poiType ?? 'other',
      label.quantumTarget === true,
      label.selected,
      label.hovered,
      label.shown,
    );
  }
  if (label.selected) return SCORE_SELECTED;
  if (label.hovered) return SCORE_HOVERED;
  if (label.hasSos) return SCORE_SOS;
  const bonus = label.shown ? SHOWN_BONUS : 0;
  if (label.kind === 'pilot') return SCORE_STATION + bonus;
  if (tier === 'planet') return SCORE_HUB + bonus;
  if (tier === 'moon') return SCORE_MOON + bonus;
  return (tier === 'station' ? SCORE_STATION : SCORE_REST) + bonus;
}

/**
 * Greedy label placement. Anchors are always shown and placed first, so nothing can hide
 * them; the rest go in score order (higher wins), are dropped on overlap, and stop at
 * `maxVisible`.
 */
export function declutter(
  rects: readonly Rect[],
  anchors: readonly boolean[],
  scores: readonly number[],
  visible: boolean[],
  maxVisible = Infinity,
): void {
  const placed: Rect[] = [];
  const rest: number[] = [];
  for (let i = 0; i < rects.length; i++) {
    if (anchors[i]) {
      visible[i] = true;
      placed.push(rects[i]);
    } else {
      rest.push(i);
    }
  }
  rest.sort((a, b) => scores[b] - scores[a] || a - b);
  let room = maxVisible;
  for (const i of rest) {
    if (room <= 0) break;
    if (placed.some((p) => rectsOverlap(rects[i], p))) continue;
    placed.push(rects[i]);
    visible[i] = true;
    room -= 1;
  }
}

/** Smaller than any label, so two points in one cell could not both be labelled anyway. */
const CELL_WIDTH_PX = 64;
const CELL_HEIGHT_PX = 24;

export interface LabelCandidate<T> {
  item: T;
  x: number;
  y: number;
  score: number;
}

/**
 * Cheap first cut before decluttering: one pass keeps the best item per screen cell, then the
 * best `limit` cells win. The overlap test never sees more than that, however many items exist.
 */
export class LabelCandidateGrid<T> {
  private readonly cells: (LabelCandidate<T> | undefined)[] = [];
  private readonly limit: number;
  private columns = 1;
  private margin = 0;

  constructor(limit: number) {
    this.limit = limit;
  }

  /** `margin` is how far outside the viewport points may lie. */
  public begin(width: number, height: number, margin: number): void {
    this.margin = margin;
    this.columns = Math.floor((width + margin * 2) / CELL_WIDTH_PX) + 1;
    const rows = Math.floor((height + margin * 2) / CELL_HEIGHT_PX) + 1;
    this.cells.length = this.columns * rows;
    this.cells.fill(undefined);
  }

  public add(item: T, x: number, y: number, score: number): void {
    const column = Math.floor((x + this.margin) / CELL_WIDTH_PX);
    const row = Math.floor((y + this.margin) / CELL_HEIGHT_PX);
    const index = row * this.columns + column;
    const current = this.cells[index];
    if (!current) {
      this.cells[index] = { item, x, y, score };
    } else if (score > current.score) {
      current.item = item;
      current.x = x;
      current.y = y;
      current.score = score;
    }
  }

  public best(): LabelCandidate<T>[] {
    const found = this.cells.filter((cell) => cell !== undefined);
    if (found.length <= this.limit) return found;
    return found.sort((a, b) => b.score - a.score).slice(0, this.limit);
  }
}

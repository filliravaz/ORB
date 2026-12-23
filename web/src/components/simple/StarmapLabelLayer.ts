import type { ProjectedLabel } from '../../map/simple/FleetStarmapLayer';
import { labelRank, labelTier, type LabelTier, type StarmapTree } from './starmapModel';
import { declutter, type Rect } from './labelDeclutter';

const COLOR_PLANET = '#f8fafc';
const COLOR_STATION = '#fb923c';
const COLOR_SELECTED = '#fbbf24';
const COLOR_SOS = '#ef4444';
const COLOR_SUB = '#94a3b8';
const COLOR_BELT = '#cbd5e1';

const LABEL_FONT =
  "'Barlow Condensed', 'Roboto Condensed', 'Oswald', ui-sans-serif, system-ui, sans-serif";
const SUB_FONT = "'JetBrains Mono', ui-monospace, monospace";

// Approximate glyph metrics; avoids forcing layout reads per label each frame.
const CHAR_WIDTH_PX = 6.6;
const SUB_CHAR_WIDTH_PX = 6.2;
const PADDING_X = 14;
const TITLE_HEIGHT = 17;
const SUB_HEIGHT = 14;
const GAP_PX = 3;
const OFFSET_X = 10;
const OFFSET_Y = -12;

interface PoolEntry {
  root: HTMLDivElement;
  titleRow: HTMLDivElement;
  marker: HTMLSpanElement;
  badge: HTMLSpanElement;
  titleText: Text;
  sub: HTMLDivElement;
  /** Last applied values; styles are only written when these change. */
  key: string;
  tx: number;
  ty: number;
  visible: boolean;
}

/** Labels that must never be culled by declutter: the selection and every planet (not the star). */
function isAnchor(label: ProjectedLabel, tree: StarmapTree): boolean {
  if (label.selected) return true;
  if (label.kind !== 'body' || label.id === tree.star?.id) return false;
  return labelTier(label, tree) === 'planet';
}

function colorFor(label: ProjectedLabel, tier: LabelTier): string {
  if (label.selected) return COLOR_SELECTED;
  if (label.kind === 'belt') return COLOR_BELT;
  if (label.kind === 'pilot') return label.color;
  return tier === 'station' ? COLOR_STATION : COLOR_PLANET;
}

/**
 * Imperative screen-label layer. Receives projected labels every frame from the
 * engine, declutters them by priority (selected > planets > moons > stations > rest)
 * and writes DOM only where a value changed.
 */
export class StarmapLabelLayer {
  private readonly container: HTMLElement;
  private readonly pool: PoolEntry[] = [];
  private tree: StarmapTree | null = null;

  constructor(container: HTMLElement) {
    this.container = container;
  }

  setTree(tree: StarmapTree): void {
    this.tree = tree;
  }

  render(labels: ProjectedLabel[]): void {
    const tree = this.tree;
    while (this.pool.length < labels.length) {
      this.pool.push(this.createEntry());
    }

    // Visibility pass: greedy placement in priority order.
    const visible = new Array<boolean>(labels.length).fill(false);
    const rects = new Array<Rect>(labels.length);
    for (let i = 0; i < labels.length; i++) {
      const item = labels[i];
      const sub = item.sublabel ?? '';
      const badgeText = badgeFor(item);
      const width =
        Math.max(item.label.length * CHAR_WIDTH_PX, sub.length * SUB_CHAR_WIDTH_PX) +
        PADDING_X +
        (badgeText ? badgeText.length * CHAR_WIDTH_PX + 6 : 0);
      const height = TITLE_HEIGHT + (sub ? SUB_HEIGHT : 0);
      const x0 = item.x + OFFSET_X;
      const y0 = item.y + OFFSET_Y;
      rects[i] = { x0, y0, x1: x0 + width + GAP_PX, y1: y0 + height + GAP_PX };
    }

    if (tree) {
      // Anchors (selected + every planet except the star) are always shown.
      declutter(
        rects,
        labels.map((l) => isAnchor(l, tree)),
        labels.map((l) => labelRank(l, tree)),
        visible,
      );
    } else {
      visible.fill(true);
    }

    for (let i = 0; i < this.pool.length; i++) {
      const entry = this.pool[i];
      if (i >= labels.length || !visible[i]) {
        if (entry.visible) {
          entry.root.style.display = 'none';
          entry.visible = false;
        }
        continue;
      }
      this.applyEntry(entry, labels[i], rects[i], tree);
    }
  }

  dispose(): void {
    this.pool.length = 0;
    this.container.replaceChildren();
  }

  private createEntry(): PoolEntry {
    const root = document.createElement('div');
    root.style.position = 'absolute';
    root.style.left = '0';
    root.style.top = '0';
    root.style.display = 'none';
    root.style.willChange = 'transform';
    root.style.pointerEvents = 'none';
    root.style.whiteSpace = 'nowrap';
    root.style.padding = '1px 6px 2px 5px';
    root.style.background = 'rgba(8, 9, 12, 0.62)';
    root.style.border = '1px solid rgba(255, 255, 255, 0.12)';
    root.style.borderRadius = '2px';
    root.style.fontFamily = LABEL_FONT;
    root.style.lineHeight = '1.1';

    const titleRow = document.createElement('div');
    titleRow.style.fontSize = '12px';
    titleRow.style.fontWeight = '600';
    titleRow.style.letterSpacing = '0.06em';
    titleRow.style.display = 'flex';
    titleRow.style.alignItems = 'center';
    titleRow.style.gap = '5px';

    const marker = document.createElement('span');
    marker.style.display = 'inline-block';
    marker.style.width = '5px';
    marker.style.height = '5px';
    marker.style.borderRadius = '1px';
    marker.style.flexShrink = '0';

    const badge = document.createElement('span');
    badge.style.color = COLOR_SOS;
    badge.style.fontWeight = '700';
    badge.style.display = 'none';
    badge.style.fontFamily = SUB_FONT;
    badge.style.fontSize = '10px';

    const titleText = document.createTextNode('');
    const textWrap = document.createElement('span');
    textWrap.appendChild(titleText);

    titleRow.appendChild(marker);
    titleRow.appendChild(badge);
    titleRow.appendChild(textWrap);
    root.appendChild(titleRow);

    const sub = document.createElement('div');
    sub.style.fontSize = '10px';
    sub.style.color = COLOR_SUB;
    sub.style.fontFamily = SUB_FONT;
    sub.style.display = 'none';
    root.appendChild(sub);

    this.container.appendChild(root);
    return {
      root,
      titleRow,
      marker,
      badge,
      titleText,
      sub,
      key: '',
      tx: Number.NaN,
      ty: Number.NaN,
      visible: false,
    };
  }

  private applyEntry(
    entry: PoolEntry,
    item: ProjectedLabel,
    rect: Rect,
    tree: StarmapTree | null,
  ): void {
    if (!entry.visible) {
      entry.root.style.display = 'block';
      entry.visible = true;
    }

    const tx = Math.round(rect.x0);
    const ty = Math.round(rect.y0);
    if (tx !== entry.tx || ty !== entry.ty) {
      entry.root.style.transform = `translate3d(${tx}px, ${ty}px, 0)`;
      entry.tx = tx;
      entry.ty = ty;
    }

    const tier = tree ? labelTier(item, tree) : 'other';
    const badgeText = badgeFor(item);
    const sub = item.sublabel ?? '';
    const color = colorFor(item, tier);
    const key = `${item.id}|${item.label}|${sub}|${color}|${item.selected ? 1 : 0}|${badgeText}`;
    if (entry.key === key) return;
    entry.key = key;

    entry.root.style.borderColor = item.selected
      ? 'rgba(245, 158, 11, 0.85)'
      : item.hasSos
        ? 'rgba(239, 68, 68, 0.6)'
        : 'rgba(255, 255, 255, 0.12)';
    entry.marker.style.background = color;
    entry.titleRow.style.color = color;
    entry.titleText.data = item.label;

    if (badgeText) {
      entry.badge.style.display = '';
      entry.badge.textContent = badgeText;
    } else {
      entry.badge.style.display = 'none';
    }

    if (sub) {
      entry.sub.style.display = 'block';
      entry.sub.textContent = sub;
    } else {
      entry.sub.style.display = 'none';
    }
  }
}

function badgeFor(item: ProjectedLabel): string {
  if (item.hasSos) return 'SOS';
  if (item.crimeStat && item.crimeStat > 0) return `CS${item.crimeStat}`;
  return '';
}

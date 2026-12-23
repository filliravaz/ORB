export interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

function rectsOverlap(a: Rect, b: Rect): boolean {
  return a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
}

/**
 * Greedy label placement. Anchors are always shown and placed first, so nothing can hide
 * them; the rest go in rank order (lower wins) and are dropped on overlap.
 */
export function declutter(
  rects: readonly Rect[],
  anchors: readonly boolean[],
  ranks: readonly number[],
  visible: boolean[],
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
  rest.sort((a, b) => ranks[a] - ranks[b] || a - b);
  for (const i of rest) {
    if (placed.some((p) => rectsOverlap(rects[i], p))) continue;
    placed.push(rects[i]);
    visible[i] = true;
  }
}

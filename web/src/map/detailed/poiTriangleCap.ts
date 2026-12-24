/** A manifest may raise the triangle cap, up to 8x; it is fetched JSON, so anything but a finite number is ignored. */
export function poiTriangleCap(budget: number, requested: unknown): number {
  return Number.isFinite(requested) ? Math.min(Math.max(budget, requested as number), budget * 8) : budget;
}

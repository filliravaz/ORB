/** A manifest may raise the triangle cap; it is fetched JSON, so anything but a finite number is ignored. */
export function poiTriangleCap(budget: number, requested: unknown): number {
  return Number.isFinite(requested) ? Math.max(budget, requested as number) : budget;
}

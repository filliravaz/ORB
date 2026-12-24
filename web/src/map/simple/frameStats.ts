/** Rolling window of per-frame durations. Recording never allocates; percentiles sort on demand. */
export class FrameStats {
  private readonly samples: Float32Array;
  private next = 0;
  private filled = 0;

  constructor(windowSize = 300) {
    this.samples = new Float32Array(windowSize);
  }

  public record(ms: number): void {
    this.samples[this.next] = ms;
    this.next = (this.next + 1) % this.samples.length;
    if (this.filled < this.samples.length) this.filled += 1;
  }

  public percentiles(): { p50: number; p95: number } {
    if (this.filled === 0) return { p50: 0, p95: 0 };
    const sorted = this.samples.slice(0, this.filled).sort();
    const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
    return { p50: at(0.5), p95: at(0.95) };
  }
}

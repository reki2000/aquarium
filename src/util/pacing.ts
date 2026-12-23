/** Shortest time between frames (ms): about 60 per second on 60, 120 and 240 Hz screens. */
const MIN_INTERVAL = 13;
/** Interval of work that need not follow every frame (ms). */
const SLOW_INTERVAL = 31;
/** Average frame time (ms) above which the resolution is lowered. */
const TOO_SLOW = 24;
const STEP = 0.85;
const MIN_SCALE = 0.6;
/** Frames averaged for each decision, and frames ignored after start-up or a change. */
const WINDOW = 45;
const SETTLE = 20;

/** Caps the frame rate, spreads periodic work over frames and lowers the resolution on slow devices. */
export class FramePacer {
  private last = -Infinity;
  private now = 0;
  private done = new Map<string, number>();
  private scale = 1;
  private frames = -SETTLE;
  private sum = 0;

  /** `resize` receives the new share of the full resolution; null keeps it fixed. */
  constructor(private resize: ((scale: number) => void) | null) {}

  /** False if this screen refresh should be skipped. */
  begin(now: number) {
    const elapsed = now - this.last;
    if (elapsed < MIN_INTERVAL) return false;
    this.last = this.now = now;
    // Long gaps come from a hidden tab or a one-off stall such as shader compilation.
    if (this.resize && this.scale > MIN_SCALE && elapsed < 500) this.watch(elapsed);
    return true;
  }

  /** Each kind of slow work is due about 30 times per second, preferably not in the same frame as another. */
  due(kind: string) {
    const waited = this.now - (this.done.get(kind) ?? -Infinity);
    const busy = [...this.done].some(([other, at]) => other !== kind && at === this.now);
    if (waited < (busy ? SLOW_INTERVAL * 1.5 : SLOW_INTERVAL)) return false;
    this.done.set(kind, this.now);
    return true;
  }

  private watch(elapsed: number) {
    if (this.frames++ < 0) return;
    this.sum += elapsed;
    if (this.frames < WINDOW) return;
    if (this.sum / this.frames > TOO_SLOW) {
      this.scale = Math.max(MIN_SCALE, this.scale * STEP);
      this.resize!(this.scale);
      this.frames = -SETTLE;
    } else this.frames = 0;
    this.sum = 0;
  }
}

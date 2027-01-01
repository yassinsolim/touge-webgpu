export type WiperMode = 'auto' | 'off' | 'on';
export const WIPER_MODES: readonly WiperMode[] = ['auto', 'off', 'on'];

/** Seconds for a stroke up and back. */
export const WIPER_PERIOD = 1.35;

/** The wiper motor: once started, a sweep always runs to the end, so the blades park at the bottom. */
export class Wipers {
  mode: WiperMode = 'auto';
  /** 0 parked, 0.5 at the top, 1 back at the bottom. */
  phase = 0;
  /** Seconds the glass has gone without a wipe since the blades last parked. */
  idle = 0;

  next(): WiperMode {
    this.mode = WIPER_MODES[(WIPER_MODES.indexOf(this.mode) + 1) % WIPER_MODES.length]!;
    return this.mode;
  }

  /** `falling` is how hard it rains or snows on the car, 0 to 1. */
  update(dt: number, falling: number): void {
    const run = this.mode === 'on' || (this.mode === 'auto' && falling > 0.15);
    if (this.phase === 0 && !run) {
      this.idle += dt;
      return;
    }
    this.phase += dt / WIPER_PERIOD;
    if (this.phase < 1) return;
    this.idle = 0;
    this.phase = run ? this.phase % 1 : 0;
  }

  /** How far up the blades are, 0 to 1. */
  get sweep(): number {
    return 0.5 - 0.5 * Math.cos(this.phase * Math.PI * 2);
  }
}

import { DEG, clamp, clamp01 } from '../math';

export const DRIFT_MIN_ANGLE = 10;
export const DRIFT_MAX_ANGLE = 120;
export const DRIFT_MIN_SPEED = 7.5;
/** Seconds a chain survives between two slides. */
export const CHAIN_GRACE = 1.7;
export const MAX_MULTIPLIER = 8;
export const KISS_DISTANCE = 0.75;
/** Impact above this, m/s, drops the chain. */
export const CHAIN_BREAK_IMPACT = 4;

/** Chain points needed to reach x2, x3 and so on up to x8. */
const THRESHOLDS = [600, 1500, 2900, 4900, 7600, 11000, 15500];

export type DriftEvent =
  | { type: 'kiss'; points: number }
  | { type: 'clip'; points: number }
  | { type: 'multiplier'; value: number }
  | { type: 'banked'; points: number }
  | { type: 'broken'; points: number };

export interface DriftInput {
  /** Body slip angle, radians. */
  slipAngle: number;
  speed: number;
  /** Gap to the nearest guardrail, metres. */
  clearance: number;
  /** Speed into a guardrail or another car this step, m/s. */
  impact: number;
}

/**
 * Scores a run. Points collect in a chain and only reach the total, times the
 * multiplier, when the chain ends cleanly. A hard hit loses the chain.
 */
export class DriftScorer {
  total = 0;
  chain = 0;
  multiplier = 1;
  /** Current drift angle in degrees, 0 when not drifting. */
  angle = 0;
  drifting = false;
  /** Share of the grace period left, 0 to 1. */
  grace = 0;
  best = 0;
  longest = 0;

  private idle = 0;
  private duration = 0;
  private kissing = 0;
  private kissCooldown = 0;
  private readonly events: DriftEvent[] = [];

  reset(): void {
    this.total = 0;
    this.chain = 0;
    this.multiplier = 1;
    this.angle = 0;
    this.drifting = false;
    this.grace = 0;
    this.best = 0;
    this.longest = 0;
    this.idle = 0;
    this.duration = 0;
    this.kissing = 0;
    this.kissCooldown = 0;
    this.events.length = 0;
  }

  update(dt: number, input: DriftInput): void {
    const angle = Math.abs(input.slipAngle) * DEG;
    this.drifting = angle >= DRIFT_MIN_ANGLE && angle <= DRIFT_MAX_ANGLE && input.speed >= DRIFT_MIN_SPEED;
    this.angle = this.drifting ? angle : 0;
    this.kissCooldown = Math.max(0, this.kissCooldown - dt);

    if (input.impact > CHAIN_BREAK_IMPACT) {
      this.breakChain();
      return;
    }
    if (this.drifting) {
      this.idle = 0;
      this.duration += dt;
      this.longest = Math.max(this.longest, this.duration);
      const shape = clamp(angle / 35, 0, 1.6);
      const pace = clamp(input.speed / 22, 0.3, 2.4);
      const near = clamp01(1 - input.clearance / 2.6);
      this.chain += 240 * shape * pace * (1 + near) * dt;
      // A kiss must be held for a moment, so brushing past at a wide angle does not count.
      this.kissing = input.clearance < KISS_DISTANCE && input.impact === 0 ? this.kissing + dt : 0;
      if (this.kissing > 0.09 && this.kissCooldown === 0) {
        this.kissCooldown = 2;
        this.chain += 300;
        this.events.push({ type: 'kiss', points: 300 });
      }
      this.raise();
    } else {
      this.kissing = 0;
      if (this.chain > 0) {
        this.idle += dt;
        if (this.idle >= CHAIN_GRACE) this.bank();
      }
    }
    this.grace = this.chain > 0 ? clamp01(1 - this.idle / CHAIN_GRACE) : 0;
  }

  /** Clipping point passed while sliding. */
  clip(): void {
    if (!this.drifting) return;
    this.chain += 250;
    this.events.push({ type: 'clip', points: 250 });
    this.raise();
  }

  /** Knocking a marker over costs one multiplier step. */
  penalise(): void {
    if (this.multiplier > 1) {
      this.multiplier--;
      this.chain = Math.min(this.chain, THRESHOLDS[this.multiplier - 1]! * 0.9);
      this.events.push({ type: 'multiplier', value: this.multiplier });
    }
  }

  bank(): void {
    const points = Math.round(this.chain * this.multiplier);
    if (points > 0) {
      this.total += points;
      this.best = Math.max(this.best, points);
      this.events.push({ type: 'banked', points });
    }
    this.clear();
  }

  /** Events since the last call. */
  drain(): DriftEvent[] {
    return this.events.splice(0);
  }

  private raise(): void {
    let level = 1;
    while (level < MAX_MULTIPLIER && this.chain >= THRESHOLDS[level - 1]!) level++;
    if (level > this.multiplier) {
      this.multiplier = level;
      this.events.push({ type: 'multiplier', value: level });
    }
  }

  private breakChain(): void {
    if (this.chain > 0) this.events.push({ type: 'broken', points: Math.round(this.chain * this.multiplier) });
    this.clear();
  }

  private clear(): void {
    this.chain = 0;
    this.multiplier = 1;
    this.idle = 0;
    this.duration = 0;
    this.grace = 0;
  }
}

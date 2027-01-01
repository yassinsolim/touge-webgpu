export type Tier = 'high' | 'medium' | 'low';
export type QualityChoice = 'auto' | Tier;

export interface QualitySettings {
  /** Cap on device pixel ratio, and the scale applied after it. */
  maxRatio: number;
  scale: number;
  samples: number;
  /** Mirror resolution as a share of the frame. 0 turns the pass off. */
  mirror: number;
  bloomScale: number;
  smear: boolean;
  shadows: boolean;
  rain: number;
  particles: number;
  /** Share of trees and buildings drawn. */
  scenery: number;
  drawDistance: number;
}

export const TIERS: Record<Tier, QualitySettings> = {
  high: {
    maxRatio: 2, scale: 1, samples: 4, mirror: 0.5, bloomScale: 0.5, smear: true, shadows: true, rain: 5200, particles: 700,
    scenery: 1, drawDistance: 3600,
  },
  medium: {
    maxRatio: 1.35, scale: 0.9, samples: 2, mirror: 0.33, bloomScale: 0.5, smear: true, shadows: true, rain: 2600,
    particles: 420, scenery: 0.65, drawDistance: 3600,
  },
  low: {
    maxRatio: 1, scale: 0.72, samples: 0, mirror: 0, bloomScale: 0.25, smear: false, shadows: false, rain: 900, particles: 200,
    scenery: 0.35, drawDistance: 3600,
  },
};

const ORDER: readonly Tier[] = ['low', 'medium', 'high'];

/** Picks a starting tier from what the browser reveals about the device. */
export function guessTier(mobile: boolean, cores: number, software: boolean): Tier {
  if (software || cores <= 2) return 'low';
  return mobile || cores <= 4 ? 'medium' : 'high';
}

/**
 * Watches frame times and moves between tiers. It steps down quickly when frames are
 * late, and up only once per tier, so it cannot bounce between two settings.
 */
export class QualityGovernor {
  tier: Tier;
  private window = 0;
  private frames = 0;
  private good = 0;
  private ceiling = ORDER.length - 1;

  constructor(start: Tier) {
    this.tier = start;
  }

  /** Returns true when the tier changed. */
  sample(seconds: number): boolean {
    // Ignore stalls such as a tab switch or a shader compile.
    if (seconds > 0.25) return false;
    this.window += seconds;
    this.frames++;
    if (this.window < 1.5) return false;
    const average = this.window / this.frames;
    this.window = 0;
    this.frames = 0;
    const at = ORDER.indexOf(this.tier);
    if (average > 1 / 50 && at > 0) {
      this.ceiling = at - 1;
      this.tier = ORDER[at - 1]!;
      this.good = 0;
      return true;
    }
    this.good = average < 1 / 57 ? this.good + 1 : 0;
    if (this.good >= 6 && at < this.ceiling) {
      this.tier = ORDER[at + 1]!;
      this.good = 0;
      return true;
    }
    return false;
  }

  /** Forget measurements after a scene change. */
  settle(): void {
    this.window = 0;
    this.frames = 0;
    this.good = 0;
  }
}

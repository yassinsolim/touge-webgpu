import { clamp, clamp01, damp, lerp, mod, rng } from '../math';
import { STEP, type Controls, type DriveSpec, type Vehicle } from '../physics/vehicle';
import { newTrackSample, type Projection, type Track } from '../world/track';
import { racingLine, type RacingLine } from './racingLine';
import { pursue, speedProfile, type Rival } from './rival';

export type PersonalityId = 'keisuke' | 'takumi' | 'ren';

/** How one rival drives. Times in seconds, distances in metres, grip limits in g. */
export interface Personality {
  name: string;
  style: string;
  /** Cornering and braking the rival plans for, at full surface grip. */
  cornerG: number;
  brakeG: number;
  /** Share of the road width used by the line. */
  width: number;
  /** Spread of the speed misjudged at each corner, and of the offset held through it. */
  paceError: number;
  lineError: number;
  /** Median, log spread, shortest and longest time to notice what the player did. */
  reaction: readonly [median: number, spread: number, shortest: number, longest: number];
  /** Fitts's law for the wheel: time = a + b log2(distance / width + 1). */
  fitts: readonly [a: number, b: number];
  /** Spread of the distance of each hand movement: overshoot, then a correction. */
  handError: number;
  /** Most pace gained by chasing, and given up when well ahead. */
  chase: number;
  relax: number;
  /** How far across the rival moves to cover the inside, 0 to 1. */
  defend: number;
  /** Chance per tight corner of a handbrake entry, and of a wobble on the way out under pressure. */
  slide: number;
  wobble: number;
}

export const PERSONALITIES: Record<PersonalityId, Personality> = {
  keisuke: {
    name: 'Keisuke', style: 'Aggressive late braker: dives in and slides the tail',
    cornerG: 1.0, brakeG: 0.9, width: 0.9, paceError: 0.02, lineError: 0.3,
    reaction: [0.185, 0.14, 0.15, 0.26], fitts: [0.08, 0.07], handError: 0.12,
    chase: 0.05, relax: 0.03, defend: 0.55, slide: 0.75, wobble: 0.3,
  },
  takumi: {
    name: 'Takumi', style: 'Smooth apex specialist: calm entries, the same line every lap',
    cornerG: 1.0, brakeG: 0.68, width: 1, paceError: 0.008, lineError: 0.08,
    reaction: [0.2, 0.12, 0.17, 0.27], fitts: [0.1, 0.08], handError: 0.06,
    chase: 0.02, relax: 0.03, defend: 0, slide: 0, wobble: 0,
  },
  ren: {
    name: 'Ren', style: 'Adaptive chaser: reads your gap and pounces on mistakes',
    cornerG: 0.97, brakeG: 0.76, width: 0.95, paceError: 0.015, lineError: 0.18,
    reaction: [0.195, 0.13, 0.16, 0.24], fitts: [0.09, 0.075], handError: 0.09,
    chase: 0.06, relax: 0.06, defend: 0.35, slide: 0, wobble: 0.4,
  },
};

export const PERSONALITY_IDS = Object.keys(PERSONALITIES) as PersonalityId[];

/** What the rival can make out of the player: ahead through the windscreen, behind in the mirror. */
const SIGHT_AHEAD = 120;
const SIGHT_BEHIND = 45;
const MEMORY = 128;
/** Curvature that counts as a corner, and as a tight one. */
const CORNER = 0.008;
const TIGHT = 0.022;
/** Tyre grip the personalities' limits assume; cars with less are driven within theirs. */
const FULL_GRIP = 1.27;
/** Steering taken off for each rad/s of unwanted rotation at speed. */
const YAW_FEEL = 0.9;

type Situation = 'alone' | 'chasing' | 'attacking' | 'beside' | 'pressed';

const situationAt = (gap: number): Situation =>
  gap > SIGHT_AHEAD || gap < -SIGHT_BEHIND ? 'alone'
    : gap >= 24 ? 'chasing' : gap > 3 ? 'attacking' : gap >= -3 ? 'beside' : gap > -16 ? 'pressed' : 'alone';

const normal = (random: () => number): number =>
  Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());

/** The player as the rival knows them: always one human reaction time old. */
class Eyes {
  gap = 0;
  lateral = 0;
  /** Player speed relative to the rival, m/s. */
  closing = 0;
  situation: Situation = 'alone';
  private readonly gaps = new Float32Array(MEMORY);
  private readonly laterals = new Float32Array(MEMORY);
  private head = 0;
  private delay = 0;
  private latest: Situation | null = null;

  constructor(private readonly reaction: Personality['reaction'], private readonly random: () => number) {}

  reset(): void {
    this.latest = null;
    this.situation = 'alone';
  }

  see(gap: number, lateral: number): void {
    const situation = situationAt(gap);
    if (this.latest === null) {
      this.gaps.fill(gap);
      this.laterals.fill(lateral);
    }
    if (situation !== this.latest) {
      const [median, spread, shortest, longest] = this.reaction;
      const wait = clamp(median * Math.exp(spread * normal(this.random)), shortest, longest);
      this.delay = Math.ceil(wait / STEP);
      this.latest = situation;
    }
    this.head = (this.head + 1) % MEMORY;
    this.gaps[this.head] = gap;
    this.laterals[this.head] = lateral;
    const seen = mod(this.head - this.delay, MEMORY);
    const before = mod(seen - 30, MEMORY);
    this.gap = this.gaps[seen]!;
    this.lateral = this.laterals[seen]!;
    this.closing = (this.gap - this.gaps[before]!) / (30 * STEP);
    this.situation = situationAt(this.gap);
  }
}

/**
 * Hands on the wheel. Each movement is planned from where the wheel should be now, takes a
 * time set by Fitts's law, misses by a little, and is corrected by the next one. A damped
 * spring carries it out, so the wheel never jumps.
 */
class Hands {
  wheel = 0;
  private speed = 0;
  private goal = 0;
  private drift = 0;
  private timer = 0;
  private stiffness = 16;
  private last = 0;
  private targetSpeed = 0;
  private tremor = 0;

  constructor(private readonly p: Personality, private readonly random: () => number) {}

  reset(): void {
    this.wheel = this.speed = this.goal = this.drift = this.timer = this.last = this.targetSpeed = this.tremor = 0;
  }

  turn(target: number): number {
    this.targetSpeed += (clamp((target - this.last) / STEP, -4, 4) - this.targetSpeed) * damp(14, STEP);
    this.last = target;
    this.timer -= STEP;
    if (this.timer <= 0) {
      const error = target - this.wheel;
      const [a, b] = this.p.fitts;
      const time = a + b * Math.log2(Math.abs(error) / 0.05 + 1);
      this.stiffness = clamp(4.5 / time, 13, 30);
      this.goal = this.wheel + error * (1 + this.p.handError * normal(this.random));
      this.drift = this.targetSpeed;
      this.timer = 0.45 * time + 0.05 * (0.7 + 0.6 * this.random());
    }
    this.goal += this.drift * STEP;
    const pull = this.stiffness * this.stiffness * (this.goal - this.wheel) - 1.7 * this.stiffness * this.speed;
    this.speed = clamp(this.speed + pull * STEP, -5.5, 5.5);
    this.wheel = clamp(this.wheel + this.speed * STEP, -1, 1);
    this.tremor += (normal(this.random) * 0.004 - this.tremor) * 0.3;
    return clamp(this.wheel + this.tremor, -1, 1);
  }
}

/**
 * A rival that drives like a person: it reads the road ahead freely, learns what the player
 * does only after a reaction time, misjudges corners a little, and steers through hands that
 * take time to move.
 */
export class HumanRival implements Rival {
  lane = 0;
  private readonly p: Personality;
  private readonly line: RacingLine;
  /** Speeds the racing line allows, and those of a car held off it. */
  private readonly fast: Float64Array;
  private readonly wide: Float64Array;
  private readonly room: number;
  private readonly point = newTrackSample();
  private readonly eyes: Eyes;
  private readonly hands: Hands;
  private readonly mind: () => number;
  private pedal = 0;
  private cornering = false;
  private judged = 1;
  private offset = 0;
  private side = 0;
  private slideArmed = false;
  private slideLeft = 0;
  private wobbleTime = 9;
  private wobbleSize = 0;
  private tight = false;

  constructor(private readonly track: Track, surface: number, topSpeed: number, spec: DriveSpec, id: PersonalityId, seed: number) {
    const p = PERSONALITIES[id];
    const grip = surface * Math.min(1, Math.min(spec.gripFront, spec.gripRear) / FULL_GRIP);
    this.p = p;
    this.room = track.def.halfWidth - 1.5;
    this.line = racingLine(track, this.room * p.width);
    this.fast = speedProfile(track, grip, topSpeed, this.line.curvature, p.cornerG, p.brakeG);
    this.wide = speedProfile(track, grip, topSpeed, track.curvature, p.cornerG * 0.94, p.brakeG);
    // Separate streams: what the eyes wait for must not disturb the hands before it is seen.
    this.eyes = new Eyes(p.reaction, rng(seed ^ 0x5eed));
    this.hands = new Hands(p, rng(seed ^ 0x4a4d));
    this.mind = rng(seed ^ 0x313d);
  }

  reset(lane: number): void {
    this.lane = lane;
    this.eyes.reset();
    this.hands.reset();
    this.pedal = this.offset = this.side = this.slideLeft = this.wobbleSize = 0;
    this.judged = 1;
    this.wobbleTime = 9;
    this.cornering = this.slideArmed = this.tight = false;
  }

  drive(car: Vehicle, road: Projection, playerGap: number, playerLateral: number, out: Controls): Controls {
    const { track, eyes, room } = this;
    eyes.see(playerGap, playerLateral);
    const bend = track.sample(road.s + 12 + car.speed * 0.7, this.point).curvature;
    this.judgeCorner(car, road, bend);

    const ahead = Math.floor(mod(road.s + 6 + car.speed * 0.5, track.length) / track.step) % track.n;
    const ideal = this.line.lateral[ahead]!;
    const lane = clamp(this.chooseLane(ideal + this.offset), -room, room);
    this.lane += (lane - this.lane) * damp(3.2, STEP);

    const reach = 5 + car.speed * 0.4;
    const aim = track.sample(road.s + reach, this.point);
    let wheel = pursue(car, aim.x + Math.cos(aim.heading) * this.lane, aim.z - Math.sin(aim.heading) * this.lane);
    // Feels the car turning faster or slower than the road asks, and unwinds the wheel early.
    wheel -= (car.yawRate - car.speed * this.line.curvature[ahead]!) * YAW_FEEL * clamp01(car.speed / 40);
    this.wobbleTime += STEP;
    wheel += this.wobbleSize * Math.exp(-this.wobbleTime * 2.6) * Math.sin(this.wobbleTime * 8.5);
    out.steer = this.hands.turn(wheel);

    const i = Math.floor(mod(road.s + car.speed * 0.14, track.length) / track.step) % track.n;
    const offLine = clamp01((Math.abs(this.lane - ideal) - 0.8) / 2.4);
    const want = lerp(this.fast[i]!, Math.min(this.fast[i]!, this.wide[i]!), offLine) * this.judged * this.mood();
    const error = want - car.speed;
    const push = error > -0.4 ? clamp01(error * 0.45 + 0.25) * (1 - 0.5 * Math.abs(out.steer)) : clamp(error * 0.32, -1, 0);
    this.pedal += (push - this.pedal) * damp(13, STEP);
    // A sliding tail, or running wide of the line, is answered by easing off. Braking there would spin the car.
    const wide = clamp01((Math.abs(road.lateral - this.lane) - 1.2) / 2.5);
    out.throttle = clamp01(this.pedal) * (1 - clamp01((Math.abs(car.slipAngle) - 0.05) / 0.12)) * (1 - 0.6 * wide);
    out.brake = clamp01(-this.pedal);
    this.slideLeft = Math.max(0, this.slideLeft - STEP);
    out.handbrake = this.slideLeft > 0;
    return out;
  }

  /** Every corner is judged afresh, a little wrong. */
  private judgeCorner(car: Vehicle, road: Projection, bend: number): void {
    const { p, mind } = this;
    const size = Math.abs(bend);
    if (!this.cornering && size > CORNER) {
      this.cornering = true;
      this.judged = 1 + clamp(normal(mind), -2, 2) * p.paceError;
      this.offset = clamp(normal(mind), -2, 2) * p.lineError;
      this.slideArmed = mind() < p.slide;
    } else if (this.cornering && size < CORNER * 0.6) {
      this.cornering = false;
      const pressed = this.eyes.situation !== 'alone' && this.eyes.situation !== 'chasing';
      if (this.tight && pressed && mind() < p.wobble) this.wobble(0.16 + 0.1 * mind());
      this.tight = false;
    }
    if (size > TIGHT) this.tight = true;
    if (this.slideArmed && Math.abs(road.curvature) > TIGHT * 0.7 && car.speed > 11) {
      this.slideArmed = false;
      this.slideLeft = 0.22 + 0.16 * mind();
    }
  }

  private wobble(size: number): void {
    this.wobbleTime = 0;
    this.wobbleSize = this.mind() < 0.5 ? -size : size;
  }

  /** Where on the road to be, given the player as last seen. */
  private chooseLane(line: number): number {
    const { eyes, p, room } = this;
    const { situation, lateral } = eyes;
    if (situation === 'attacking' || situation === 'beside') {
      // Pick a side once and commit to it: the one with room, and nearer to the line.
      if (this.side === 0) this.side = Math.abs(lateral) < 1 ? Math.sign(line - lateral) || 1 : lateral > 0 ? -1 : 1;
      if (situation === 'attacking' && eyes.gap > 14) return line;
      const pass = lateral + this.side * 2.7;
      if (Math.abs(pass) <= room + 0.4) return this.side > 0 ? Math.max(line, pass) : Math.min(line, pass);
      this.side = -this.side;
      return line;
    }
    this.side = 0;
    return situation === 'pressed' ? line + (lateral - line) * p.defend : line;
  }

  /** Pace against the plan: pushes to catch the player, harder after a mistake, and eases off when clear. */
  private mood(): number {
    const { eyes, p } = this;
    if (eyes.situation === 'alone') return eyes.gap < 0 ? 1 - p.relax * clamp01((-eyes.gap - 20) / 60) : 1 + p.chase;
    const chase = eyes.gap > 3 ? p.chase * clamp01(eyes.gap / 40) : 0;
    const mistake = eyes.gap > -6 && eyes.closing < -2 ? p.chase * 0.5 : 0;
    return 1 + chase + mistake;
  }
}

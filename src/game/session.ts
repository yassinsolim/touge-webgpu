import { damp, lerp, mod, rng, wrapAngle } from '../math';
import { carById, type CarSpec, type CarId } from '../cars/catalog';
import {
  STEP, Vehicle, collideCars, resolveRail, surfaceUnder, type Controls, type Handling, type RailContact, type Surface,
} from '../physics/vehicle';
import { newProjection, type Projection, type Track } from '../world/track';
import { DriftScorer, type DriftEvent } from './drift';
import { GhostRecorder, type GhostRun } from './ghost';
import { HumanRival, PERSONALITIES, type PersonalityId } from './humanRival';
import { tuneCar, type Tuning } from '../tuning/tuning';
import { RivalDriver, type Rival } from './rival';
import { TelemetryRecorder, type TelemetryRow } from './telemetry';

export type Mode = 'drift' | 'chase';
/** Who drives the other car in a chase. */
export type RivalId = PersonalityId | 'stock';
export type Phase = 'countdown' | 'running' | 'finished';

/** What the renderer needs to draw a car. */
export interface Pose {
  x: number;
  y: number;
  z: number;
  heading: number;
  pitch: number;
  roll: number;
}

export interface Cone {
  s: number;
  lateral: number;
  x: number;
  y: number;
  z: number;
  /** Seconds until it stands again, 0 when standing. */
  down: number;
  clipped: boolean;
}

export type SessionEvent =
  | DriftEvent
  | { type: 'impact'; speed: number; x: number; y: number; z: number }
  | { type: 'sector'; index: number; time: number; delta: number | null }
  | { type: 'lap'; time: number; score: number; record: boolean }
  | { type: 'overtake'; leading: boolean }
  | { type: 'go' }
  | { type: 'finish'; won: boolean; time: number; margin: number };

export const HALF_WIDTH = 0.94;
const COUNTDOWN = 3;

/** One car on the road: dynamics plus its place on the course. */
export class Entrant {
  readonly spec: CarSpec;
  readonly car: Vehicle;
  readonly road: Projection = newProjection();
  readonly rail: RailContact = { clearance: 9, side: 1, impact: 0 };
  readonly pose: Pose = { x: 0, y: 0, z: 0, heading: 0, pitch: 0, roll: 0 };
  readonly previous: Pose = { x: 0, y: 0, z: 0, heading: 0, pitch: 0, roll: 0 };
  /** Distance driven along the course since the start line, metres. Can go negative. */
  progress = 0;
  private readonly surface: Surface = { slopeForward: 0, slopeLeft: 0, grip: 1 };

  constructor(spec: CarSpec, handling: Handling) {
    this.spec = spec;
    this.car = new Vehicle(spec.drive, handling);
  }

  place(track: Track, s: number, lateral: number): void {
    const [x, , z] = track.place(s, lateral);
    track.project(x, z, -1, this.road);
    this.car.place(x, z, this.road.heading);
    this.settle(1);
    Object.assign(this.previous, this.pose);
  }

  step(controls: Controls, grip: number): void {
    Object.assign(this.previous, this.pose);
    this.car.step(STEP, controls, surfaceUnder(this.car.heading, this.road, grip, this.surface));
  }

  /** After all cars have moved: rails, course position and body attitude. */
  settleOnRoad(track: Track): void {
    const before = this.road.s;
    track.project(this.car.x, this.car.z, this.road.index, this.road);
    resolveRail(this.car, this.road, track, this.spec.body.length / 2, HALF_WIDTH, this.rail);
    if (this.rail.impact > 0) track.project(this.car.x, this.car.z, this.road.index, this.road);
    this.progress += track.gap(before, this.road.s);
    this.settle(damp(22, STEP));
  }

  private settle(k: number): void {
    const { car, road, pose } = this;
    const rel = car.heading - road.heading;
    const tilt = Math.sin(road.bank);
    // Nose-up is negative about the car's left axis; suspension adds squat and roll.
    const sway = car.chassis.compliance;
    const pitch = -Math.atan(road.grade * Math.cos(rel) + tilt * Math.sin(rel)) - car.accelForward * 0.0042 * sway;
    const roll = Math.atan(-road.grade * Math.sin(rel) + tilt * Math.cos(rel)) + car.accelLeft * 0.0062 * sway;
    pose.x = car.x;
    pose.z = car.z;
    pose.y = k === 1 ? road.height : lerp(pose.y, road.height, k);
    pose.heading = car.heading;
    pose.pitch = k === 1 ? pitch : lerp(pose.pitch, pitch, k);
    pose.roll = k === 1 ? roll : lerp(pose.roll, roll, k);
  }
}

export interface SessionOptions {
  track: Track;
  mode: Mode;
  car: CarId;
  /** Garage settings of the player's car. The rival stays stock. */
  tuning?: Tuning;
  paint: number;
  handling: Handling;
  grip: number;
  rivalCar?: CarId;
  /** The stock driver unless a personality is named. */
  rival?: RivalId;
  /** Varies a personality's judgement from race to race. */
  rivalSeed?: number;
  ghost: GhostRun | null;
}

/**
 * A run on a course, advanced in fixed steps and free of any rendering or browser
 * code: the same inputs always give the same result.
 */
export class Session {
  readonly track: Track;
  readonly mode: Mode;
  readonly player: Entrant;
  readonly rival: Entrant | null;
  /** The driver if they have a name, otherwise their car. */
  readonly rivalName: string;
  readonly scorer = new DriftScorer();
  readonly cones: Cone[] = [];
  phase: Phase = 'countdown';
  /** Seconds left before the start. */
  countdown = COUNTDOWN;
  /** Time in the current lap. */
  time = 0;
  lap = 1;
  sector = 0;
  ghost: GhostRun | null;
  /** Metres between the cars along the road; positive when the player leads. */
  gap = 0;
  leading = false;
  wrongWay = false;

  private readonly grip: number;
  private readonly paint: number;
  private readonly recorder = new GhostRecorder();
  private readonly logger = new TelemetryRecorder();
  private lastLap: TelemetryRow[] | null = null;
  private readonly driver: Rival | null;
  private readonly rivalControls: Controls = { throttle: 0, brake: 0, steer: 0, handbrake: false };
  private readonly held: Controls = { throttle: 0, brake: 0, steer: 0, handbrake: true };
  private readonly coast: Controls = { throttle: 0, brake: 0, steer: 0, handbrake: false };
  private readonly events: SessionEvent[] = [];
  private bestSectors: (number | null)[];
  private lapStart = 0;
  private accumulator = 0;
  private impactCooldown = 0;
  private leadHold = 0;

  constructor(options: SessionOptions) {
    this.track = options.track;
    this.mode = options.mode;
    this.grip = options.grip;
    this.paint = options.paint;
    this.ghost = options.mode === 'drift' ? options.ghost : null;
    this.bestSectors = Array.from({ length: this.track.def.sectors }, () => null);
    const car = carById(options.car);
    this.player = new Entrant(options.tuning ? tuneCar(car, options.tuning) : car, options.handling);
    if (this.mode === 'chase') {
      const spec = carById(options.rivalCar ?? 'r340');
      this.rival = new Entrant(spec, 'rival');
      const topSpeed = spec.drive.boost > 1.5 ? 74 : 68;
      const who = options.rival ?? 'stock';
      this.rivalName = who === 'stock' ? spec.name : PERSONALITIES[who].name;
      this.driver = who === 'stock'
        ? new RivalDriver(this.track, this.grip, topSpeed)
        : new HumanRival(this.track, this.grip, topSpeed, spec.drive, who, options.rivalSeed ?? 1);
    } else {
      this.rival = null;
      this.rivalName = '';
      this.driver = null;
    }
    if (this.track.def.kind === 'highway') this.layCones();
    this.restart();
  }

  restart(): void {
    const lane = this.track.def.halfWidth * 0.42;
    this.player.place(this.track, 4, this.mode === 'chase' ? -lane : 0);
    this.player.progress = 4;
    if (this.rival) {
      this.rival.place(this.track, 14, lane);
      this.rival.progress = 14;
      this.driver!.reset(lane);
    }
    this.phase = 'countdown';
    this.countdown = COUNTDOWN;
    this.time = 0;
    this.lap = 1;
    this.sector = 0;
    this.lapStart = 0;
    this.accumulator = 0;
    this.leading = false;
    this.leadHold = 0;
    this.scorer.reset();
    this.recorder.reset();
    this.logger.reset();
    for (const c of this.cones) {
      c.down = 0;
      c.clipped = false;
    }
    this.events.length = 0;
    this.measureGap();
  }

  /** The last full lap, or the one under way if there is none yet. */
  get telemetry(): readonly TelemetryRow[] {
    return this.lastLap ?? this.logger.rows;
  }

  /** Puts the player back on the centre line where they are. Costs the chain. */
  recover(): void {
    this.scorer.bank();
    this.player.place(this.track, this.player.road.s, 0);
  }

  /** Advances by real time. Returns how far between two steps the frame falls, 0 to 1. */
  advance(seconds: number, controls: Controls): number {
    // A long stall (background tab) must not turn into a burst of catch-up steps.
    this.accumulator += Math.min(seconds, 0.1);
    while (this.accumulator >= STEP) {
      this.accumulator -= STEP;
      this.step(controls);
    }
    return this.accumulator / STEP;
  }

  drain(): SessionEvent[] {
    return this.events.splice(0);
  }

  step(controls: Controls): void {
    const dt = STEP;
    const { track, player, rival } = this;
    let input = controls;
    if (this.phase === 'countdown') {
      this.countdown -= dt;
      input = this.held;
      if (this.countdown <= 0) {
        this.phase = 'running';
        this.events.push({ type: 'go' });
      }
    } else if (this.phase === 'finished') {
      // Roll to a stop. Letting go at walking pace keeps the brake from selecting reverse.
      this.coast.brake = player.car.forwardSpeed > 1 ? 0.7 : 0;
      input = this.coast;
    }

    player.step(input, this.grip * track.gripAt(player.road.s, player.road.lateral));
    if (rival) {
      if (this.phase !== 'countdown') {
        this.driver!.drive(rival.car, rival.road, this.gap, player.road.lateral, this.rivalControls);
      }
      rival.step(this.rivalControls, this.grip * track.gripAt(rival.road.s, rival.road.lateral));
    }
    const contact = rival
      ? collideCars(player.car, rival.car, player.spec.body.length, rival.spec.body.length, HALF_WIDTH)
      : 0;
    player.settleOnRoad(track);
    rival?.settleOnRoad(track);

    const impact = Math.max(player.rail.impact, contact);
    this.impactCooldown = Math.max(0, this.impactCooldown - dt);
    if (impact > 0.8 && this.impactCooldown === 0) {
      this.impactCooldown = 0.18;
      const side = player.rail.impact >= contact ? player.rail.side : 0;
      const h = player.road.heading;
      this.events.push({
        type: 'impact', speed: impact,
        x: player.car.x + Math.cos(h) * side * HALF_WIDTH, y: player.pose.y + 0.45, z: player.car.z - Math.sin(h) * side * HALF_WIDTH,
      });
    }
    this.measureGap();
    this.wrongWay = Math.cos(player.car.heading - player.road.heading) < -0.3 && player.car.forwardSpeed > 2;
    if (this.phase !== 'running') return;

    this.time += dt;
    this.updateCones(dt);
    this.scorer.update(dt, {
      slipAngle: player.car.slipAngle, speed: player.car.speed, clearance: player.rail.clearance, impact,
    });
    for (const e of this.scorer.drain()) this.events.push(e);
    if (this.mode === 'drift') {
      const p = player.pose;
      this.recorder.record(dt, p.x, p.y, p.z, p.heading, p.pitch, p.roll, player.car.steerAngle);
    }
    this.logger.record(this.time, player.progress - (this.lap - 1) * track.length, player.car);
    this.updateProgress(dt);
  }

  private measureGap(): void {
    this.gap = this.rival ? this.player.progress - this.rival.progress : 0;
  }

  private updateProgress(dt: number): void {
    const { track, player } = this;
    const lapDistance = player.progress - (this.lap - 1) * track.length;
    const sectors = track.def.sectors;
    const reached = Math.floor((lapDistance / track.length) * sectors);
    if (reached > this.sector && reached <= sectors) {
      const split = this.time - this.lapStart;
      const best = this.bestSectors[this.sector]!;
      this.events.push({ type: 'sector', index: this.sector + 1, time: split, delta: best === null ? null : split - best });
      if (best === null || split < best) this.bestSectors[this.sector] = split;
      this.sector = reached;
      this.lapStart = this.time;
    }
    if (this.rival) {
      // Hysteresis: two cars side by side must not flicker between first and second.
      const ahead = this.gap > 2.5 ? true : this.gap < -2.5 ? false : this.leading;
      this.leadHold = ahead === this.leading ? 0 : this.leadHold + dt;
      if (this.leadHold > 0.25) {
        this.leading = ahead;
        this.leadHold = 0;
        this.events.push({ type: 'overtake', leading: ahead });
      }
      if (Math.max(player.progress, this.rival.progress) >= track.length) {
        this.phase = 'finished';
        this.scorer.bank();
        this.events.push({
          type: 'finish', won: player.progress >= this.rival.progress, time: this.time, margin: Math.abs(this.gap),
        });
      }
      return;
    }
    if (lapDistance >= track.length) this.finishLap();
  }

  private finishLap(): void {
    this.scorer.bank();
    for (const e of this.scorer.drain()) this.events.push(e);
    const score = this.scorer.total;
    const record = score > 0 && (this.ghost === null || score > this.ghost.score);
    if (record) {
      this.ghost = {
        version: 1, course: this.track.def.id, car: this.player.spec.id, paint: this.paint, score, time: this.time,
        interval: 1 / 20, frames: this.recorder.frames,
      };
    }
    this.events.push({ type: 'lap', time: this.time, score, record });
    this.lap++;
    this.sector = 0;
    this.time = 0;
    this.lapStart = 0;
    this.scorer.reset();
    this.recorder.reset();
    this.lastLap = this.logger.rows;
    this.logger.reset();
    for (const c of this.cones) c.clipped = false;
  }

  /** Holographic markers in staggered rows along the expressway. */
  private layCones(): void {
    const random = rng(77);
    const { track } = this;
    for (let s = 260; s < track.length - 200; s += 230 + random() * 130) {
      const side = random() < 0.5 ? -1 : 1;
      const count = 5;
      for (let i = 0; i < count; i++) {
        const lateral = side * (track.def.halfWidth - 1.1 - i * 0.55);
        const at = mod(s + i * 7, track.length);
        const [x, y, z] = track.place(at, lateral);
        this.cones.push({ s: at, lateral, x, y, z, down: 0, clipped: false });
      }
    }
  }

  private updateCones(dt: number): void {
    const car = this.player.car;
    for (const c of this.cones) {
      if (c.down > 0) {
        c.down = Math.max(0, c.down - dt);
        continue;
      }
      const dx = c.x - car.x;
      const dz = c.z - car.z;
      if (dx * dx + dz * dz > 25) continue;
      const along = dx * Math.sin(car.heading) + dz * Math.cos(car.heading);
      const across = dx * Math.cos(car.heading) - dz * Math.sin(car.heading);
      const outLong = Math.max(Math.abs(along) - this.player.spec.body.length / 2, 0);
      const outSide = Math.max(Math.abs(across) - HALF_WIDTH, 0);
      const d = Math.hypot(outLong, outSide);
      if (d < 0.2) {
        c.down = 6;
        this.scorer.penalise();
      } else if (d < 1.5 && !c.clipped && this.scorer.drifting) {
        c.clipped = true;
        this.scorer.clip();
      }
    }
  }
}

/** Pose between the last two steps, for display rates that do not match 120 Hz. */
export function blendPose(entrant: Entrant, t: number, out: Pose): Pose {
  const a = entrant.previous;
  const b = entrant.pose;
  out.x = lerp(a.x, b.x, t);
  out.y = lerp(a.y, b.y, t);
  out.z = lerp(a.z, b.z, t);
  out.heading = a.heading + wrapAngle(b.heading - a.heading) * t;
  out.pitch = lerp(a.pitch, b.pitch, t);
  out.roll = lerp(a.roll, b.roll, t);
  return out;
}


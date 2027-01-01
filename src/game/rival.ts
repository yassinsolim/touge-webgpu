import { GRAVITY, clamp, clamp01, mod, wrapAngle } from '../math';
import type { Controls, Vehicle } from '../physics/vehicle';
import { ICE_GRIP, newTrackSample, type Projection, type Track } from '../world/track';

/** Cornering and braking the rival plans for, as fractions of g at full surface grip. */
const CORNER_G = 0.92;
const BRAKE_G = 0.72;

/**
 * Fastest speed at each track sample: the cornering limit, then a backward pass so
 * the car can always brake down to the next slow point. Ice anywhere across the road
 * counts, since the car may have to leave its line.
 */
export function speedProfile(
  track: Track, grip: number, topSpeed: number, curvature: Float64Array = track.curvature, cornerG = CORNER_G, brakeG = BRAKE_G,
): Float64Array {
  const n = track.n;
  const limit = new Float64Array(n);
  const held = new Float64Array(n).fill(grip);
  for (const [at, , halfLength] of track.ice) {
    const reach = Math.ceil(halfLength / track.step) + 1;
    const middle = Math.round(at / track.step);
    for (let j = -reach; j <= reach; j++) held[mod(middle + j, n)] = grip * ICE_GRIP;
  }
  for (let i = 0; i < n; i++) {
    let k = 0;
    for (let j = -3; j <= 3; j++) k = Math.max(k, Math.abs(curvature[mod(i + j, n)]!));
    limit[i] = Math.min(topSpeed, Math.sqrt((cornerG * GRAVITY * held[i]!) / Math.max(k, 1e-5)));
  }
  for (let i = 2 * n - 1; i >= 0; i--) {
    const a = i % n;
    const b = (i + 1) % n;
    limit[a] = Math.min(limit[a]!, Math.sqrt(limit[b]! ** 2 + 2 * brakeG * GRAVITY * held[a]! * track.step));
  }
  return limit;
}

/** Steering input (-1 to 1, left positive) that arcs the car onto a point on the road. */
export function pursue(car: Vehicle, targetX: number, targetZ: number): number {
  const dx = targetX - car.x;
  const dz = targetZ - car.z;
  const distance = Math.max(Math.hypot(dx, dz), 1);
  const bearing = wrapAngle(Math.atan2(dx, dz) - car.heading);
  const wheel = Math.atan2(2 * car.spec.wheelbase * Math.sin(bearing), distance);
  // Undo the speed-dependent lock the vehicle applies, with a margin for tyre slip.
  const t = clamp01((car.speed - 4) / 58);
  const lock = 0.56 + (0.085 - 0.56) * (t * t * (3 - 2 * t)) ** 0.62;
  return clamp((wheel / lock) * (1.15 + car.speed * 0.022), -1, 1);
}

/** Whoever is at the wheel of the other car. */
export interface Rival {
  /** Lane offset the rival is heading for, metres left of centre. */
  lane: number;
  /** Back to the grid, in the given lane. */
  reset(lane: number): void;
  /**
   * Sets the controls for one step. `playerGap` is how far the player is ahead along the
   * road, metres; `playerLateral` is their offset.
   */
  drive(car: Vehicle, road: Projection, playerGap: number, playerLateral: number, out: Controls): Controls;
}

/** The stock rival: sees everything at once and steers exactly where it means to. */
export class RivalDriver implements Rival {
  lane = 0;
  private readonly profile: Float64Array;
  private readonly point = newTrackSample();

  constructor(private readonly track: Track, grip: number, topSpeed: number) {
    this.profile = speedProfile(track, grip, topSpeed);
  }

  reset(lane: number): void {
    this.lane = lane;
  }

  /**
   * Takes the inside line, moves over to pass or to defend, and eases its pace slightly
   * with the gap so the race stays close.
   */
  drive(car: Vehicle, road: Projection, playerGap: number, playerLateral: number, out: Controls): Controls {
    const track = this.track;
    const room = track.def.halfWidth - 1.5;
    const ahead = track.sample(road.s + 18 + car.speed * 0.9, this.point);
    let lane = clamp(ahead.curvature * 90, -1, 1) * room * 0.72;
    if (playerGap > 0 && playerGap < 22) {
      lane = playerLateral > 0 ? playerLateral - 2.9 : playerLateral + 2.9;
      if (Math.abs(lane) > room) lane = playerLateral > 0 ? playerLateral + 2.9 : playerLateral - 2.9;
    } else if (playerGap < -3 && playerGap > -14) {
      lane += (playerLateral - lane) * 0.35;
    }
    this.lane += (clamp(lane, -room, room) - this.lane) * 0.018;

    const reach = 5 + car.speed * 0.42;
    const aim = track.sample(road.s + reach, this.point);
    out.steer = pursue(car, aim.x + Math.cos(aim.heading) * this.lane, aim.z - Math.sin(aim.heading) * this.lane);

    const pace = 1 + clamp(playerGap / 260, -0.16, 0.1);
    const i = Math.floor(mod(road.s + car.speed * 0.12, track.length) / track.step) % track.n;
    const want = this.profile[i]! * pace;
    const error = want - car.speed;
    out.throttle = clamp01(error * 0.35 + 0.15) * (1 - 0.55 * Math.abs(out.steer));
    out.brake = clamp01(-error * 0.28 - 0.1);
    out.handbrake = false;
    return out;
  }
}

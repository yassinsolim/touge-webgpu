import { GRAVITY, clamp, clamp01, damp, lerp, smoothstep, wrapAngle } from '../math';
import type { Projection, Track } from '../world/track';

/** Fixed simulation step, seconds. */
export const STEP = 1 / 120;

export interface DriveSpec {
  mass: number;
  wheelbase: number;
  /** Share of static weight on the front axle. */
  frontWeight: number;
  trackWidth: number;
  cgHeight: number;
  wheelRadius: number;
  /** Share of engine torque sent to the front axle: 0 is rear-wheel drive. */
  frontDrive: number;
  /** Crank torque at full boost, N·m. */
  torque: number;
  /** Torque fraction against rev fraction, from idle to redline. */
  curve: readonly (readonly [number, number])[];
  idle: number;
  redline: number;
  gears: readonly number[];
  finalDrive: number;
  /** Peak boost in bar. 0 is naturally aspirated. */
  boost: number;
  /** How quickly the turbo spools, 1/s. */
  spool: number;
  gripFront: number;
  gripRear: number;
  /** Drag and downforce, N per (m/s)². */
  drag: number;
  downforce: number;
  /** Total brake torque over all wheels, N·m. */
  brake: number;
  /** Garage settings. As delivered when absent. */
  chassis?: Chassis;
}

export interface Chassis {
  /** Share of braking done by the front wheels. */
  frontBrake: number;
  /** Most the front wheels can turn, radians. */
  lock: number;
  /** Body movement on the springs: 1 as delivered, more is softer. */
  compliance: number;
}

export const STOCK_CHASSIS: Chassis = { frontBrake: 0.64, lock: 0.72, compliance: 1 };

export interface Controls {
  throttle: number;
  brake: number;
  /** -1 full right to 1 full left. */
  steer: number;
  handbrake: boolean;
}

export type Handling = 'arcade' | 'pro' | 'rival';

export interface Surface {
  /** Road slope along the car's nose and toward its left side. */
  slopeForward: number;
  slopeLeft: number;
  grip: number;
}

export interface Wheel {
  /** Angular speed, rad/s. */
  spin: number;
  load: number;
  /** Combined slip relative to the grip peak: above 1 the tyre is sliding. */
  slip: number;
  /** Ground speed of the contact patch relative to the tread, m/s. */
  slideSpeed: number;
}

const TYRE_B = 9.5;
const TYRE_C = 1.42;
const PEAK_SLIP = Math.tan(Math.PI / 2 / TYRE_C) / TYRE_B;
const WHEEL_INERTIA = 1.6;
const ENGINE_INERTIA = 0.16;
const SHIFT_TIME = 0.16;
const MAX_SPEED = 105;
/** Share of crank torque that reaches the wheels. */
export const DRIVELINE = 0.88;

/** Torque fraction at a rev fraction, from the points of an engine's curve. */
export function torqueFraction(curve: DriveSpec['curve'], rev: number): number {
  let i = 1;
  while (i < curve.length - 1 && rev > curve[i]![0]) i++;
  const [r0, t0] = curve[i - 1]!;
  const [r1, t1] = curve[i]!;
  return lerp(t0, t1, clamp01((rev - r0) / (r1 - r0)));
}

/**
 * Planar four-wheel car. Each tyre has its own load, spin and combined slip; the
 * body carries yaw, and longitudinal and lateral weight transfer. Axes: x forward,
 * y left, positive yaw to the left. World heading h points along (sin h, cos h).
 */
export class Vehicle {
  readonly spec: DriveSpec;
  readonly chassis: Chassis;
  handling: Handling;

  x = 0;
  z = 0;
  heading = 0;
  /** World velocity, m/s. */
  vx = 0;
  vz = 0;
  yawRate = 0;

  /** Wheels in the order front-left, front-right, rear-left, rear-right. */
  readonly wheels: Wheel[] = Array.from({ length: 4 }, () => ({ spin: 0, load: 0, slip: 0, slideSpeed: 0 }));
  /** Front wheel angle, radians, positive left. */
  steerAngle = 0;
  steerInput = 0;
  throttle = 0;
  brake = 0;
  handbrake = false;

  rpm: number;
  /** 1-based gear; -1 is reverse. */
  gear = 1;
  boost = 0;
  /** Brake disc heat, 0 to 1. */
  heatFront = 0;
  heatRear = 0;
  /** Body acceleration with suspension lag, m/s². */
  accelForward = 0;
  accelLeft = 0;

  /** Monotonic counters: listeners compare them with the value they last saw. */
  backfires = 0;
  blowOffs = 0;
  shifts = 0;

  private shiftTimer = 0;
  private sinceShift = 1;
  private popTimer = 0;
  private popsLeft = 0;
  private liftArmed = false;

  constructor(spec: DriveSpec, handling: Handling = 'arcade') {
    this.spec = spec;
    this.chassis = spec.chassis ?? STOCK_CHASSIS;
    this.handling = handling;
    this.rpm = spec.idle;
  }

  get forwardSpeed(): number {
    return this.vx * Math.sin(this.heading) + this.vz * Math.cos(this.heading);
  }
  get leftSpeed(): number {
    return this.vx * Math.cos(this.heading) - this.vz * Math.sin(this.heading);
  }
  get speed(): number {
    return Math.hypot(this.vx, this.vz);
  }
  /** Angle from the nose to the direction of travel, radians. Zero below walking pace. */
  get slipAngle(): number {
    return this.speed < 2 ? 0 : Math.atan2(this.leftSpeed, this.forwardSpeed);
  }

  place(x: number, z: number, heading: number, speed = 0): void {
    this.x = x;
    this.z = z;
    this.heading = heading;
    this.vx = Math.sin(heading) * speed;
    this.vz = Math.cos(heading) * speed;
    this.yawRate = 0;
    this.steerAngle = 0;
    this.steerInput = 0;
    this.accelForward = 0;
    this.accelLeft = 0;
    this.boost = 0;
    this.gear = 1;
    this.shiftTimer = 0;
    this.popsLeft = 0;
    this.rpm = this.spec.idle;
    for (const w of this.wheels) {
      w.spin = speed / this.spec.wheelRadius;
      w.slip = 0;
      w.slideSpeed = 0;
    }
  }

  step(dt: number, input: Controls, surface: Surface): void {
    const spec = this.spec;
    const wheels = this.wheels;
    const u = this.forwardSpeed;
    const v = this.leftSpeed;
    const speed = this.speed;
    const beta = this.slipAngle;
    const pro = this.handling === 'pro';

    const wantsReverse = input.brake > 0.1 && input.throttle < 0.1 && u < 0.6;
    if (wantsReverse && this.gear !== -1) this.gear = -1;
    else if (this.gear === -1 && (input.throttle > 0.1 || u > 1)) this.gear = 1;
    const reversing = this.gear === -1;
    const throttle = clamp01(reversing ? input.brake : input.throttle);
    let brake = clamp01(reversing ? input.throttle : input.brake);
    if (throttle < 0.05 && speed < 0.8) brake = Math.max(brake, 0.4);
    this.brake = reversing ? 0 : brake;
    this.handbrake = input.handbrake;

    // How far into a slide the car is. The arcade helpers fade in with it.
    const sliding = smoothstep(0.1, 0.28, Math.abs(beta)) * smoothstep(5, 10, u);

    this.steer(dt, input.steer, beta, sliding, speed, pro);
    const driveTorque = this.powertrain(dt, throttle, u);

    const a = spec.wheelbase * (1 - spec.frontWeight);
    const b = spec.wheelbase * spec.frontWeight;
    const half = spec.trackWidth / 2;
    const weight = spec.mass * GRAVITY + spec.downforce * u * u;
    // Soft springs let the body lean further out, which moves a little more weight.
    const lever = spec.cgHeight * (1 + 0.12 * (this.chassis.compliance - 1));
    const pitchShift = (spec.mass * this.accelForward * lever) / spec.wheelbase / 2;
    const rollShift = (spec.mass * this.accelLeft * lever) / spec.trackWidth / 2;
    const nominal = (spec.mass * GRAVITY) / 4;

    const R = spec.wheelRadius;
    const ratio = Math.abs(this.ratio());
    const inertiaFromEngine = (ENGINE_INERTIA * ratio * ratio) / 2;
    const { frontBrake } = this.chassis;
    const cosS = Math.cos(this.steerAngle);
    const sinS = Math.sin(this.steerAngle);

    let fx = 0;
    let fy = 0;
    let moment = 0;
    for (let i = 0; i < 4; i++) {
      const w = wheels[i]!;
      const front = i < 2;
      const left = i % 2 === 0;
      const px = front ? a : -b;
      const py = left ? half : -half;
      const share = (front ? spec.frontWeight : 1 - spec.frontWeight) / 2;
      w.load = Math.max(
        weight * share + (front ? -pitchShift : pitchShift) + (left ? -rollShift : rollShift),
        nominal * 0.08,
      );

      const cx = u - this.yawRate * py;
      const cy = v + this.yawRate * px;
      const wx = front ? cx * cosS + cy * sinS : cx;
      const wy = front ? cy * cosS - cx * sinS : cy;

      const axle = front ? spec.frontDrive : 1 - spec.frontDrive;
      const inertia = WHEEL_INERTIA + (axle > 0 ? inertiaFromEngine * axle : 0);
      const held = !front && this.handbrake;
      const brakeShare = (front ? frontBrake : 1 - frontBrake) / 2;
      const brakeTorque = brake * spec.brake * brakeShare + (held ? spec.brake * 0.45 : 0);

      let mu = (front ? spec.gripFront : spec.gripRear) * surface.grip;
      mu *= clamp(1 - 0.07 * (w.load / nominal - 1), 0.75, 1.08);
      if (!pro && !front) {
        // The rear gives up a little grip under power in a slide, so a drift can be held.
        mu *= 1 - sliding * 0.16 * throttle;
        if (this.handbrake) mu *= 0.74;
      }

      const ref = Math.max(Math.abs(wx), 3);
      const slipLong = (w.spin * R - wx) / ref;
      const slipLat = wy / ref;
      const slip = Math.hypot(slipLong, slipLat);
      const force = mu * w.load * Math.sin(TYRE_C * Math.atan(TYRE_B * slip));
      const scale = slip > 1e-6 ? force / slip : mu * w.load * TYRE_B * TYRE_C;
      const long = scale * slipLong;
      const lat = -scale * slipLat;
      w.slip = slip / PEAK_SLIP;
      w.slideSpeed = Math.hypot(w.spin * R - wx, wy);

      // Semi-implicit wheel spin: the tyre stiffness goes in the denominator, so the
      // stiff low-speed case stays stable at 120 Hz.
      const stiffness = (scale * R * R) / ref;
      const effective = inertia + dt * stiffness;
      w.spin += (dt * (driveTorque * axle * 0.5 - R * long)) / effective;
      const stop = (dt * brakeTorque) / effective;
      w.spin = Math.abs(w.spin) <= stop ? 0 : w.spin - Math.sign(w.spin) * stop;

      const bx = front ? long * cosS - lat * sinS : long;
      const by = front ? long * sinS + lat * cosS : lat;
      fx += bx;
      fy += by;
      moment += px * by - py * bx;
    }
    this.differential(dt);

    fx -= spec.drag * u * Math.abs(u) + 0.012 * weight * clamp(u, -1, 1);
    const ax = fx / spec.mass - GRAVITY * surface.slopeForward;
    const ay = fy / spec.mass - GRAVITY * surface.slopeLeft;
    const settle = damp(9 / this.chassis.compliance, dt);
    this.accelForward += (fx / spec.mass - this.accelForward) * settle;
    this.accelLeft += (fy / spec.mass - this.accelLeft) * settle;

    const yawInertia = spec.mass * a * b * 1.05;
    this.yawRate += (moment / yawInertia) * dt;
    this.yawRate *= 1 - 0.35 * dt;
    if (!pro && speed > 4) this.assist(dt, input, beta, sliding, speed, ay, throttle);

    const sin = Math.sin(this.heading);
    const cos = Math.cos(this.heading);
    this.vx += (ax * sin + ay * cos) * dt;
    this.vz += (ax * cos - ay * sin) * dt;

    if (this.handling === 'arcade' && sliding > 0 && throttle > 0.3 && u > 0) {
      // Scrub compensation: a well-held slide keeps its pace instead of bogging down.
      const push = sliding * throttle * 3.4 * smoothstep(48, 20, speed) * dt;
      this.vx += (this.vx / speed) * push;
      this.vz += (this.vz / speed) * push;
    }

    const now = this.speed;
    if (now > MAX_SPEED) {
      this.vx *= MAX_SPEED / now;
      this.vz *= MAX_SPEED / now;
    }
    this.yawRate = clamp(this.yawRate, -4.5, 4.5);
    this.x += this.vx * dt;
    this.z += this.vz * dt;
    this.heading = wrapAngle(this.heading + this.yawRate * dt);

    const cooling = damp(0.16 + speed * 0.006, dt);
    const work = (Math.min(Math.abs(u), 60) / 60) * dt;
    this.heatFront = clamp01(this.heatFront + this.brake * frontBrake * work * 1.8 - this.heatFront * cooling);
    this.heatRear = clamp01(
      this.heatRear + (this.brake * (1 - frontBrake) * 1.67 + (this.handbrake ? 0.7 : 0)) * work - this.heatRear * cooling,
    );
  }

  private steer(dt: number, target: number, beta: number, sliding: number, speed: number, pro: boolean): void {
    const want = clamp(target, -1, 1);
    const returning = Math.abs(want) < Math.abs(this.steerInput) || want * this.steerInput < 0;
    const rate = (returning ? 6.5 : 4.2) * dt;
    this.steerInput += clamp(want - this.steerInput, -rate, rate);

    // Less lock at speed: full lock at 200 km/h would only plough the front tyres.
    const grip = lerp(0.56, 0.085, smoothstep(4, 62, speed) ** 0.62);
    const { lock } = this.chassis;
    let angle: number;
    if (pro) {
      angle = this.steerInput * Math.max(grip, 0.83 * lock * sliding);
    } else {
      // Point the wheels down the road in a slide and let the driver trim around that.
      const counter = beta * sliding * 0.9;
      angle = this.steerInput * lerp(grip, 0.2, sliding) + counter;
    }
    this.steerAngle = clamp(angle, -lock, lock);
  }

  /**
   * Arcade yaw control. In a slide the stick sets the drift angle; out of it, it only
   * damps the tail. `rival` never asks for an angle, so its car always straightens.
   */
  private assist(
    dt: number, input: Controls, beta: number, sliding: number, speed: number, ay: number, throttle: number,
  ): void {
    const along = Math.cos(beta);
    const pathRate = clamp((ay * along) / Math.max(speed, 6), -1.6, 1.6);
    const arcade = this.handling === 'arcade';
    const entry = arcade && this.handbrake ? 0.75 * smoothstep(6, 11, speed) * Math.abs(this.steerInput) : 0;
    const powerOver =
      arcade && this.spec.frontDrive < 0.5 && throttle > 0.9
        ? 0.3 * smoothstep(0.75, 1, Math.abs(this.steerInput)) * smoothstep(8, 13, speed) * smoothstep(55, 35, speed)
        : 0;
    const authority = Math.max(sliding, entry, powerOver);
    const hold = Math.max(throttle, input.handbrake ? 1 : 0);
    // The steering lock decides how far round the car can be held.
    const reach = this.chassis.lock / STOCK_CHASSIS.lock;
    const wanted = arcade ? -this.steerInput * lerp(0.22, 0.82, hold) * reach : 0;
    const error = clamp(beta - wanted, -0.9, 0.9);
    const target = pathRate + error * 3.4;
    this.yawRate += (target - this.yawRate) * damp(5.5, dt) * authority;
    // Gentle stability when gripping, and a hard stop before the car comes round.
    this.yawRate += (pathRate - this.yawRate) * damp(1.6, dt) * (1 - authority);
    const over = Math.abs(beta) - 1.05 * Math.max(1, reach);
    if (over > 0 && Math.abs(beta) < 2.2) this.yawRate += Math.sign(beta) * over * 22 * dt;
  }

  private ratio(): number {
    return (this.gear === -1 ? -this.spec.gears[0]! : this.spec.gears[this.gear - 1]!) * this.spec.finalDrive;
  }

  private drivenSpin(): number {
    const f = this.spec.frontDrive;
    const w = this.wheels;
    return f * 0.5 * (w[0]!.spin + w[1]!.spin) + (1 - f) * 0.5 * (w[2]!.spin + w[3]!.spin);
  }

  /** Engine, turbo and automatic gearbox. Returns torque at the driven wheels. */
  private powertrain(dt: number, throttle: number, u: number): number {
    const spec = this.spec;
    const wasOpen = this.throttle;
    this.throttle += (throttle - this.throttle) * damp(18, dt);
    this.sinceShift += dt;
    this.shiftTimer = Math.max(0, this.shiftTimer - dt);

    const toRpm = 60 / (2 * Math.PI);
    const wheelRpm = Math.abs(this.drivenSpin() * this.ratio()) * toRpm;
    const launch = spec.idle + throttle * spec.redline * 0.42 * smoothstep(9, 0, Math.abs(u));
    const target = Math.min(Math.max(wheelRpm, launch), spec.redline * 1.03);
    this.rpm += (target - this.rpm) * damp(this.shiftTimer > 0 ? 14 : 26, dt);

    if (this.gear > 0 && this.shiftTimer === 0 && this.sinceShift > 0.34) {
      const roadRpm = (gear: number): number =>
        (Math.abs(u) / spec.wheelRadius) * spec.gears[gear - 1]! * spec.finalDrive * toRpm;
      if (this.rpm > spec.redline * 0.965 && this.gear < spec.gears.length && roadRpm(this.gear) > spec.redline * 0.62) {
        this.shift(this.gear + 1);
      } else if (this.gear > 1 && wheelRpm < spec.redline * (throttle > 0.6 || this.brake > 0.3 ? 0.56 : 0.36)) {
        if (roadRpm(this.gear - 1) < spec.redline * 0.86) {
          if (roadRpm(this.gear - 1) > spec.redline * 0.55) this.popsLeft = 3;
          this.shift(this.gear - 1);
        }
      }
    }

    const rev = clamp01(this.rpm / spec.redline);
    if (spec.boost > 0) {
      const wanted = this.throttle * smoothstep(0.24, 0.52, rev) * spec.boost;
      this.boost += (wanted - this.boost) * damp(wanted > this.boost ? spec.spool : 7, dt);
    }
    if (throttle > 0.7 && rev > 0.6) this.liftArmed = true;
    if (this.liftArmed && throttle < 0.3 && wasOpen > 0.3) {
      this.liftArmed = false;
      if (this.boost > spec.boost * 0.35 && spec.boost > 0) this.blowOffs++;
      if (rev > 0.62) this.popsLeft = Math.max(this.popsLeft, 2);
    }
    this.popTimer -= dt;
    if (this.popsLeft > 0 && this.popTimer <= 0) {
      this.popsLeft--;
      this.popTimer = 0.07 + 0.05 * this.popsLeft;
      this.backfires++;
    }

    if (this.shiftTimer > 0) return 0;
    let fraction = torqueFraction(spec.curve, rev);
    if (wheelRpm > spec.redline) fraction = 0;
    if (this.handling !== 'pro') {
      // Traction control: trims runaway wheelspin but leaves enough to steer with the throttle.
      const w = this.wheels;
      const driven = spec.frontDrive < 1 ? Math.max(w[2]!.slip, w[3]!.slip) : Math.max(w[0]!.slip, w[1]!.slip);
      fraction *= clamp(1 - (driven - 2.4) * 0.24, 0.4, 1);
    }
    const charge = spec.boost > 0 ? 0.58 + 0.42 * (this.boost / spec.boost) : 1;
    const engineBrake = (1 - this.throttle) * rev * 38 * Math.sign(this.drivenSpin());
    const crank = spec.torque * fraction * charge * this.throttle;
    return (this.gear === -1 ? -1 : 1) * crank * Math.abs(this.ratio()) * DRIVELINE - engineBrake * Math.abs(this.ratio());
  }

  private shift(gear: number): void {
    this.gear = gear;
    this.shiftTimer = SHIFT_TIME;
    this.sinceShift = 0;
    this.shifts++;
  }

  /** Limited-slip coupling: pulls the two wheels of a driven axle together. */
  private differential(dt: number): void {
    const w = this.wheels;
    const k = damp(14, dt);
    const couple = (l: Wheel, r: Wheel): void => {
      const mean = (l.spin + r.spin) / 2;
      l.spin += (mean - l.spin) * k;
      r.spin += (mean - r.spin) * k;
    };
    if (this.spec.frontDrive > 0) couple(w[0]!, w[1]!);
    if (this.spec.frontDrive < 1) couple(w[2]!, w[3]!);
  }
}

/** Slopes under a car with the given heading, from the road's own grade and camber. */
export function surfaceUnder(heading: number, road: Projection, grip: number, out: Surface): Surface {
  const rel = heading - road.heading;
  const tilt = Math.sin(road.bank);
  out.slopeForward = road.grade * Math.cos(rel) + tilt * Math.sin(rel);
  out.slopeLeft = -road.grade * Math.sin(rel) + tilt * Math.cos(rel);
  out.grip = grip;
  return out;
}

export interface RailContact {
  /** Gap between the nearest corner of the car and its guardrail, metres. */
  clearance: number;
  /** Side of the nearest rail: 1 is left. */
  side: number;
  /** Speed into the rail, m/s. 0 when not touching. */
  impact: number;
}

/** Keeps the body inside the guardrails and removes the speed that pointed into them. */
export function resolveRail(
  car: Vehicle, road: Projection, track: Track, halfLength: number, halfWidth: number, out: RailContact,
): RailContact {
  const rel = wrapAngle(car.heading - road.heading);
  // Extent of the rotated body toward the rail.
  const reach = Math.abs(Math.sin(rel)) * halfLength + Math.abs(Math.cos(rel)) * halfWidth;
  out.side = road.lateral >= 0 ? 1 : -1;
  out.clearance = track.railOffset - Math.abs(road.lateral) - reach;
  out.impact = 0;
  if (out.clearance >= 0) return out;

  const nx = Math.cos(road.heading) * out.side;
  const nz = -Math.sin(road.heading) * out.side;
  car.x += nx * out.clearance;
  car.z += nz * out.clearance;
  const into = car.vx * nx + car.vz * nz;
  if (into > 0) {
    out.impact = into;
    car.vx -= nx * into * 1.18;
    car.vz -= nz * into * 1.18;
    const scrub = 1 - clamp(into * 0.02, 0, 0.25);
    car.vx *= scrub;
    car.vz *= scrub;
    // Swing the nose along the rail, whichever way round the car is pointing.
    const facing = Math.cos(rel) >= 0 ? rel : wrapAngle(rel - Math.PI);
    car.yawRate = car.yawRate * 0.55 - facing * Math.min(into, 8) * 0.28;
  }
  out.clearance = 0;
  return out;
}

/**
 * Car against car. Each body is three circles along its length; the deepest pair
 * separates and exchanges momentum. Returns the closing speed, or 0 without contact.
 */
export function collideCars(
  a: Vehicle, b: Vehicle, lengthA: number, lengthB: number, radius: number,
): number {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const reach = (lengthA + lengthB) / 2 + radius;
  if (dx * dx + dz * dz > reach * reach) return 0;
  let depth = 0;
  let nx = 0;
  let nz = 0;
  let armA = 0;
  let armB = 0;
  for (let i = -1; i <= 1; i++) {
    const oa = i * (lengthA / 2 - radius);
    const ax = a.x + Math.sin(a.heading) * oa;
    const az = a.z + Math.cos(a.heading) * oa;
    for (let j = -1; j <= 1; j++) {
      const ob = j * (lengthB / 2 - radius);
      const ex = b.x + Math.sin(b.heading) * ob - ax;
      const ez = b.z + Math.cos(b.heading) * ob - az;
      const d = Math.hypot(ex, ez);
      if (2 * radius - d > depth) {
        depth = 2 * radius - d;
        nx = d > 1e-5 ? ex / d : 1;
        nz = d > 1e-5 ? ez / d : 0;
        armA = oa;
        armB = ob;
      }
    }
  }
  if (depth === 0) return 0;
  const ma = 1 / a.spec.mass;
  const mb = 1 / b.spec.mass;
  const shareA = ma / (ma + mb);
  a.x -= nx * depth * shareA;
  a.z -= nz * depth * shareA;
  b.x += nx * depth * (1 - shareA);
  b.z += nz * depth * (1 - shareA);
  const closing = (a.vx - b.vx) * nx + (a.vz - b.vz) * nz;
  if (closing <= 0) return 0;
  const impulse = (1.2 * closing) / (ma + mb);
  a.vx -= nx * impulse * ma;
  a.vz -= nz * impulse * ma;
  b.vx += nx * impulse * mb;
  b.vz += nz * impulse * mb;
  // Off-centre hits turn the cars a little, never enough to spin either one.
  const twist = (car: Vehicle, arm: number, sign: number): void => {
    const side = nx * Math.cos(car.heading) - nz * Math.sin(car.heading);
    car.yawRate += clamp((sign * arm * side * closing) * 0.08, -0.5, 0.5);
  };
  twist(a, armA, -1);
  twist(b, armB, 1);
  return closing;
}

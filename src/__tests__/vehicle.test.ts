import { describe, expect, it } from 'vitest';
import { CARS, carById } from '../cars/catalog';
import { STEP, Vehicle, collideCars, resolveRail, type Controls, type RailContact, type Surface } from '../physics/vehicle';
import { COURSES } from '../world/courses';
import { Track, newProjection } from '../world/track';

const FLAT: Surface = { slopeForward: 0, slopeLeft: 0, grip: 1 };
const input = (c: Partial<Controls> = {}): Controls => ({ throttle: 0, brake: 0, steer: 0, handbrake: false, ...c });
const run = (car: Vehicle, seconds: number, c: Partial<Controls>, surface = FLAT): void => {
  for (let i = 0; i < Math.round(seconds / STEP); i++) car.step(STEP, input(c), surface);
};
const degrees = (r: number): number => (r * 180) / Math.PI;

describe.each(CARS.map((c) => [c.name, c] as const))('%s dynamics', (_name, spec) => {
  it('accelerates hard, tops out in a believable range and brakes to a stop', () => {
    const car = new Vehicle(spec.drive);
    run(car, 7.5, { throttle: 1 });
    expect(car.speed).toBeGreaterThan(27.8);
    run(car, 50, { throttle: 1 });
    expect(car.speed * 3.6).toBeGreaterThan(170);
    expect(car.speed * 3.6).toBeLessThan(345);
    car.place(0, 0, 0, 27.8);
    run(car, 4, { brake: 1 });
    expect(car.z).toBeLessThan(50);
  });

  it('tracks straight without input', () => {
    const car = new Vehicle(spec.drive);
    run(car, 10, { throttle: 1 });
    expect(Math.abs(car.x)).toBeLessThan(0.01);
    expect(Math.abs(car.heading)).toBeLessThan(1e-4);
  });

  it('turns left for positive steer and mirrors exactly to the right', () => {
    const left = new Vehicle(spec.drive);
    const right = new Vehicle(spec.drive);
    left.place(0, 0, 0, 18);
    right.place(0, 0, 0, 18);
    run(left, 1.5, { steer: 0.5, throttle: 0.4 });
    run(right, 1.5, { steer: -0.5, throttle: 0.4 });
    expect(left.heading).toBeGreaterThan(0.2);
    expect(right.heading).toBeCloseTo(-left.heading, 6);
    expect(right.x).toBeCloseTo(-left.x, 6);
  });

  it('starts a slide with the handbrake, holds it in arcade and recovers', () => {
    const car = new Vehicle(spec.drive, 'arcade');
    car.place(0, 0, 0, 24);
    run(car, 0.45, { steer: 1, handbrake: true, throttle: 0.4 });
    run(car, 0.6, { steer: 1, throttle: 1 });
    const angles: number[] = [];
    for (let i = 0; i < 12; i++) {
      run(car, 0.1, { steer: 0.8, throttle: 1 });
      angles.push(Math.abs(degrees(car.slipAngle)));
    }
    expect(Math.min(...angles)).toBeGreaterThan(20);
    expect(Math.max(...angles)).toBeLessThan(70);
    expect(car.speed).toBeGreaterThan(10);
    run(car, 3, { throttle: 0.6 });
    expect(Math.abs(degrees(car.slipAngle))).toBeLessThan(6);
  });

  it('stays finite and bounded under violent random input', () => {
    for (const mode of ['arcade', 'pro', 'rival'] as const) {
      const car = new Vehicle(spec.drive, mode);
      let seed = 9;
      for (let k = 0; k < 400; k++) {
        seed = (seed * 16807) % 2147483647;
        const r = seed / 2147483647;
        run(car, 0.1, { throttle: r > 0.3 ? 1 : 0, brake: r < 0.2 ? 1 : 0, steer: Math.sin(seed), handbrake: r > 0.8 }, {
          slopeForward: 0.1 * Math.sin(k), slopeLeft: 0.1 * Math.cos(k), grip: 0.6 + r * 0.5,
        });
        for (const v of [car.x, car.z, car.vx, car.vz, car.yawRate, car.rpm, ...car.wheels.map((w) => w.spin)]) {
          expect(Number.isFinite(v)).toBe(true);
        }
        expect(car.speed).toBeLessThanOrEqual(105.001);
        expect(Math.abs(car.yawRate)).toBeLessThanOrEqual(4.5);
        expect(car.rpm).toBeLessThanOrEqual(spec.drive.redline * 1.04);
      }
    }
  });
});

describe('vehicle behaviour', () => {
  it('is deterministic', () => {
    const drive = (): number[] => {
      const car = new Vehicle(carById('rx70').drive);
      run(car, 3, { throttle: 1, steer: 0.3 });
      run(car, 1, { handbrake: true, steer: -1 });
      return [car.x, car.z, car.heading, car.rpm];
    };
    expect(drive()).toEqual(drive());
  });

  it('moves load rearward under power, forward under braking and outward in a turn', () => {
    const car = new Vehicle(carById('gt43').drive);
    const load = (i: number, j: number): number => car.wheels[i]!.load + car.wheels[j]!.load;
    car.place(0, 0, 0, 10);
    run(car, 0.1, {});
    const front = load(0, 1);
    run(car, 0.6, { throttle: 1 });
    expect(load(0, 1)).toBeLessThan(front);
    car.place(0, 0, 0, 30);
    run(car, 0.5, { brake: 1 });
    expect(load(0, 1)).toBeGreaterThan(front);
    car.place(0, 0, 0, 22);
    run(car, 0.8, { steer: 0.6 });
    expect(load(1, 3)).toBeGreaterThan(load(0, 2));
  });

  it('breaks away more easily in pro than in arcade', () => {
    const peak = (mode: 'arcade' | 'pro'): number => {
      const car = new Vehicle(carById('rs86').drive, mode);
      car.place(0, 0, 0, 20);
      let worst = 0;
      for (let i = 0; i < 30; i++) {
        run(car, 0.1, { steer: 1, throttle: 1, handbrake: i < 5 });
        worst = Math.max(worst, Math.abs(car.slipAngle));
      }
      return worst;
    };
    expect(peak('pro')).toBeGreaterThan(Math.PI / 2);
    expect(peak('arcade')).toBeLessThan(1.3);
  });

  it('heats the discs under braking, then cools them', () => {
    const car = new Vehicle(carById('gt43').drive);
    car.place(0, 0, 0, 60);
    run(car, 1.5, { brake: 1 });
    const hot = car.heatFront;
    expect(hot).toBeGreaterThan(0.5);
    run(car, 8, { throttle: 0.5 });
    expect(car.heatFront).toBeLessThan(hot * 0.5);
  });

  it('spools, then vents and backfires on throttle lift', () => {
    const car = new Vehicle(carById('r340').drive);
    run(car, 5, { throttle: 1 });
    expect(car.boost).toBeGreaterThan(1);
    const { blowOffs, backfires } = car;
    run(car, 0.6, {});
    expect(car.blowOffs).toBe(blowOffs + 1);
    expect(car.backfires).toBeGreaterThan(backfires);
  });

  it('reverses on the brake from rest and holds still on a hill', () => {
    const car = new Vehicle(carById('rs86').drive);
    run(car, 2, { brake: 1 });
    expect(car.forwardSpeed).toBeLessThan(-2);
    car.place(0, 0, 0);
    run(car, 3, {}, { slopeForward: 0.1, slopeLeft: 0, grip: 1 });
    expect(car.speed).toBeLessThan(0.2);
  });
});

describe('contact', () => {
  const contact = (): RailContact => ({ clearance: 0, side: 1, impact: 0 });

  it('keeps a car inside the guardrail and sheds the speed into it', () => {
    const track = new Track(COURSES.hakone);
    const car = new Vehicle(carById('gt43').drive);
    const [x, , z] = track.place(30, track.railOffset);
    const road = track.project(x, z, -1, newProjection());
    car.place(x, z, road.heading + 0.5, 25);
    const out = resolveRail(car, road, track, 2.28, 0.94, contact());
    expect(out.impact).toBeGreaterThan(5);
    expect(out.side).toBe(1);
    const after = track.project(car.x, car.z, road.index, newProjection());
    expect(after.lateral).toBeLessThan(track.railOffset - 0.9);
    expect(car.vx * Math.cos(road.heading) - car.vz * Math.sin(road.heading)).toBeLessThanOrEqual(0);
    expect(car.speed).toBeGreaterThan(12);
  });

  it('separates two cars, conserves momentum and never adds energy', () => {
    const a = new Vehicle(carById('gt43').drive);
    const b = new Vehicle(carById('rs86').drive);
    a.place(0, 0, 0, 30);
    b.place(0.3, 4, 0, 20);
    const momentum = (): number => a.vz * a.spec.mass + b.vz * b.spec.mass;
    const energy = (): number => a.spec.mass * a.speed ** 2 + b.spec.mass * b.speed ** 2;
    const before = momentum();
    const e = energy();
    expect(collideCars(a, b, 4.56, 4.18, 0.94)).toBeGreaterThan(5);
    expect(momentum()).toBeCloseTo(before, 3);
    expect(energy()).toBeLessThanOrEqual(e);
    expect(collideCars(a, b, 4.56, 4.18, 0.94)).toBe(0);
  });

  it('ignores cars that only pass close by', () => {
    const a = new Vehicle(carById('gt43').drive);
    const b = new Vehicle(carById('gt43').drive);
    b.place(2.2, 0, 0, 10);
    expect(collideCars(a, b, 4.56, 4.56, 0.94)).toBe(0);
    expect(a.x).toBe(0);
  });
});

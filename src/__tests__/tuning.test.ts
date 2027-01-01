import { describe, expect, it } from 'vitest';
import { CARS, carById } from '../cars/catalog';
import { STEP, Vehicle, type Controls, type Surface } from '../physics/vehicle';
import { DEFAULTS, parseSettings } from '../settings';
import { dynoPull, roadTest } from '../tuning/dyno';
import { PRESETS, PRESET_IDS, RANGES, STOCK, parseTuning, presetOf, tuneCar, type Tuning } from '../tuning/tuning';

const FLAT: Surface = { slopeForward: 0, slopeLeft: 0, grip: 1 };
const GT = carById('gt43');
const input = (c: Partial<Controls>): Controls => ({ throttle: 0, brake: 0, steer: 0, handbrake: false, ...c });
const tuned = (t: Partial<Tuning>, car = GT): Vehicle => new Vehicle(tuneCar(car, { ...STOCK, ...t }).drive, 'pro');
const run = (car: Vehicle, seconds: number, c: Partial<Controls>): Vehicle => {
  for (let i = 0; i < Math.round(seconds / STEP); i++) car.step(STEP, input(c), FLAT);
  return car;
};

describe('dyno', () => {
  it.each(CARS.map((c) => [c.name, c] as const))('%s: boost raises power and torque by the same share, at the same speeds', (_name, car) => {
    const stock = dynoPull(tuneCar(car, STOCK).drive);
    const boosted = dynoPull(tuneCar(car, { ...STOCK, boost: 30 }).drive);
    const gain = boosted.peakPower / stock.peakPower;
    expect(gain).toBeGreaterThan(1.1);
    expect(gain).toBeLessThan(1.3);
    expect(boosted.peakTorque / stock.peakTorque).toBeCloseTo(gain, 9);
    expect(boosted.points.map((p) => p.kmh)).toEqual(stock.points.map((p) => p.kmh));
  });

  it('a shorter final drive trades speed for wheel torque and leaves power alone', () => {
    const stock = dynoPull(tuneCar(GT, STOCK).drive);
    const short = dynoPull(tuneCar(GT, { ...STOCK, gearing: -20 }).drive);
    expect(short.peakPower).toBeCloseTo(stock.peakPower, 6);
    expect(short.peakTorque).toBeCloseTo(stock.peakTorque * 1.2, 6);
    expect(short.points.at(-1)!.kmh).toBeCloseTo(stock.points.at(-1)!.kmh / 1.2, 6);
  });
});

describe('tuned car on the road', () => {
  it('stock settings drive exactly like the untouched car', () => {
    const drive = { throttle: 0.8, steer: 0.4 };
    const a = run(new Vehicle(GT.drive, 'pro'), 4, drive);
    const b = run(tuned({}), 4, drive);
    expect([b.x, b.z, b.heading]).toEqual([a.x, a.z, a.heading]);
  });

  it('boost shortens the sprint', () => {
    expect(roadTest(tuneCar(GT, { ...STOCK, boost: 30 }).drive).sprint).toBeLessThan(roadTest(tuneCar(GT, STOCK).drive).sprint);
  });

  it('rearward brake bias turns the car further on the brakes', () => {
    const turned = (bias: number): number => {
      const car = tuned({ bias });
      car.place(0, 0, 0, 30);
      run(car, 0.4, { steer: 0.35 });
      return Math.abs(run(car, 0.8, { steer: 0.35, brake: 0.7 }).heading);
    };
    expect(turned(40)).toBeGreaterThan(turned(75));
  });

  it('the lock setting is the most the front wheels can reach in a slide', () => {
    const reached = (lock: number): number => {
      const car = new Vehicle(tuneCar(carById('rs86'), { ...STOCK, lock }).drive, 'arcade');
      car.place(0, 0, 0, 20);
      // Sliding hard to the left, countersteering to the right.
      car.vx = -14;
      car.vz = 14;
      let most = 0;
      for (let i = 0; i < 60; i++) {
        car.step(STEP, input({ steer: -1, throttle: 0.5 }), FLAT);
        most = Math.max(most, Math.abs(car.steerAngle));
      }
      return (most * 180) / Math.PI;
    };
    expect(reached(35)).toBeLessThanOrEqual(35.001);
    expect(reached(58)).toBeGreaterThan(reached(35) + 5);
  });

  it('soft springs move more weight across the car in a bend', () => {
    const moved = (stiffness: number): number => {
      const car = tuned({ stiffness });
      car.place(0, 0, 0, 20);
      run(car, 1, { steer: 0.3, throttle: 0.3 });
      return (car.wheels[1]!.load + car.wheels[3]!.load - car.wheels[0]!.load - car.wheels[2]!.load) / Math.abs(car.accelLeft);
    };
    expect(moved(0)).toBeGreaterThan(moved(100) * 1.05);
  });

  it('boost makes the turbo louder', () => {
    expect(tuneCar(GT, { ...STOCK, boost: 30 }).voice.flutter).toBeGreaterThan(GT.voice.flutter);
  });
});

describe('saved tunes', () => {
  it('survives a round trip and repairs bad values', () => {
    const tuning = { boost: 12, bias: 50, lock: 55, stiffness: 80, gearing: -5 };
    expect(parseSettings(JSON.stringify({ ...DEFAULTS, tuning })).tuning).toEqual(tuning);
    expect(parseTuning({ boost: 900, bias: 'front', lock: null, gearing: -99 })).toEqual({ ...STOCK, boost: RANGES.boost.max, gearing: RANGES.gearing.min });
    expect(parseSettings('{"car":"rs86"}').tuning).toEqual(STOCK);
  });

  it('every preset fits the sliders and is recognised', () => {
    for (const id of PRESET_IDS) {
      expect(parseTuning(PRESETS[id].tuning)).toEqual(PRESETS[id].tuning);
      expect(presetOf(PRESETS[id].tuning)).toBe(id);
    }
    expect(presetOf({ ...STOCK, boost: 1 })).toBeNull();
  });
});

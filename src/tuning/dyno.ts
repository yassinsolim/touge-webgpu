import { DRIVELINE, STEP, Vehicle, torqueFraction, type Controls, type DriveSpec, type Surface } from '../physics/vehicle';

const PS = 735.49875;
const POINTS = 64;

export interface DynoPoint {
  /** Road speed in the gear of the pull. */
  kmh: number;
  /** Power at the wheels, PS. */
  power: number;
  /** Torque at the wheels after the gears, N·m. */
  torque: number;
}

export interface DynoSheet {
  /** 1-based gear of the pull: the one nearest to direct drive. */
  gear: number;
  points: DynoPoint[];
  peakPower: number;
  peakTorque: number;
}

/** A full-throttle pull in one gear, worked out with the same torque curve the car drives with. */
export function dynoPull(d: DriveSpec): DynoSheet {
  const gear = d.gears.reduce((best, g, i) => (Math.abs(g - 1) < Math.abs(d.gears[best]! - 1) ? i : best), 0);
  const ratio = d.gears[gear]! * d.finalDrive;
  const points: DynoPoint[] = [];
  for (let i = 0; i <= POINTS; i++) {
    const rev = 0.25 + (0.75 * i) / POINTS;
    const engine = (rev * d.redline * Math.PI) / 30;
    const crank = d.torque * torqueFraction(d.curve, rev) * DRIVELINE;
    points.push({ kmh: (engine / ratio) * d.wheelRadius * 3.6, power: (crank * engine) / PS, torque: crank * ratio });
  }
  return {
    gear: gear + 1, points,
    peakPower: Math.max(...points.map((p) => p.power)),
    peakTorque: Math.max(...points.map((p) => p.torque)),
  };
}

const LAUNCH: Controls = { throttle: 1, brake: 0, steer: 0, handbrake: false };
const FLAT: Surface = { slopeForward: 0, slopeLeft: 0, grip: 1 };

/** Seconds to 100 km/h and top speed in km/h, from driving the simulated car down a dry, level road. */
export function roadTest(d: DriveSpec): { sprint: number; top: number } {
  const car = new Vehicle(d);
  let sprint = Infinity;
  let top = 0;
  for (let t = 0; t < 45; t += STEP) {
    car.step(STEP, LAUNCH, FLAT);
    const kmh = car.speed * 3.6;
    if (kmh >= 100 && sprint === Infinity) sprint = t + STEP;
    top = Math.max(top, kmh);
  }
  return { sprint, top };
}

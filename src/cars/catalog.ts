import type { DriveSpec } from '../physics/vehicle';

export type CarId = 'gt43' | 'rs86' | 'r340' | 'rx70' | 'v10gt';

/** How the engine is heard: firing pattern, timbre and turbo character. */
export interface EngineVoice {
  /** Ignitions per crank revolution. */
  firing: number;
  /** Relative strength of harmonics of the half firing order. */
  harmonics: readonly number[];
  /** Level of the uneven half-order beat that gives an engine its lope. */
  lope: number;
  drive: number;
  brightness: number;
  turbo: number;
  flutter: number;
}

/** One lengthwise station of the body: [z, half width, shoulder height, centre height]. */
export type BodyStation = readonly [number, number, number, number];

export interface BodyShape {
  length: number;
  sill: number;
  stations: readonly BodyStation[];
  /** Squareness of the shoulder: higher is boxier. */
  crown: number;
  /** Extra width over the wheels. */
  flareFront: number;
  flareRear: number;
  /** Cabin profile from the base of the windscreen to the base of the rear glass: [z, height]. */
  cabin: readonly [readonly [number, number], readonly [number, number], readonly [number, number], readonly [number, number]];
  beltWidth: number;
  roofWidth: number;
  axleFront: number;
  wheelWidth: number;
  spokes: number;
  spokeStyle: 'split' | 'mesh' | 'blade';
  rimColor: number;
  headlights: 'slim' | 'popup' | 'square' | 'oval' | 'blade';
  taillights: 'bar' | 'blocks' | 'rings' | 'ovals' | 'slash';
  wing: 'duck' | 'none' | 'gt' | 'loop' | 'swan';
  exhausts: readonly number[];
  vents: boolean;
}

export interface CarSpec {
  id: CarId;
  name: string;
  maker: string;
  layout: string;
  engine: string;
  blurb: string;
  power: number;
  paint: number;
  /** 0 to 10, for the showroom bars. */
  ratings: { speed: number; grip: number; drift: number; boost: number };
  drive: DriveSpec;
  voice: EngineVoice;
  body: BodyShape;
}

const TURBO_CURVE = [[0, 0.35], [0.14, 0.45], [0.35, 0.85], [0.5, 1], [0.8, 0.97], [1, 0.8]] as const;
const REV_CURVE = [[0, 0.35], [0.14, 0.5], [0.4, 0.78], [0.65, 0.95], [0.85, 1], [1, 0.9]] as const;

export const CARS: readonly CarSpec[] = [
  {
    id: 'gt43',
    name: 'GT-43',
    maker: 'Kurogane',
    layout: 'AWD',
    engine: '4.0 twin-turbo V6',
    blurb: 'Balanced and planted. Forgives late braking.',
    power: 585,
    paint: 0x3a3f46,
    ratings: { speed: 8, grip: 9, drift: 6, boost: 7 },
    drive: {
      mass: 1560, wheelbase: 2.63, frontWeight: 0.52, trackWidth: 1.64, cgHeight: 0.46, wheelRadius: 0.345,
      frontDrive: 0.3, torque: 640, curve: TURBO_CURVE, idle: 850, redline: 7200,
      gears: [3.4, 2.25, 1.64, 1.27, 1.03, 0.84], finalDrive: 3.5, boost: 1.4, spool: 2.6,
      gripFront: 1.3, gripRear: 1.34, drag: 0.42, downforce: 0.75, brake: 8200,
    },
    voice: {
      firing: 3, harmonics: [0.35, 1, 0.28, 0.62, 0.2, 0.34, 0.14, 0.16], lope: 0.22, drive: 2.4, brightness: 0.85,
      turbo: 0.75, flutter: 0.6,
    },
    body: {
      length: 4.56, sill: 0.2,
      stations: [
        [2.28, 0.7, 0.5, 0.55], [2.1, 0.84, 0.62, 0.68], [1.7, 0.92, 0.72, 0.8], [1.1, 0.94, 0.78, 0.9],
        [0.5, 0.94, 0.84, 0.95], [-0.5, 0.95, 0.87, 0.96], [-1.2, 0.98, 0.89, 0.99], [-1.8, 0.96, 0.87, 0.99],
        [-2.12, 0.9, 0.83, 0.95], [-2.28, 0.82, 0.76, 0.87],
      ],
      crown: 3.4, flareFront: 0.045, flareRear: 0.06,
      cabin: [[0.98, 0.9], [0.1, 1.27], [-0.62, 1.28], [-1.92, 0.95]],
      beltWidth: 0.82, roofWidth: 0.54, axleFront: 1.34, wheelWidth: 0.27, spokes: 10, spokeStyle: 'split',
      rimColor: 0x24262a, headlights: 'oval', taillights: 'bar', wing: 'duck', exhausts: [-0.5, -0.4, 0.4, 0.5],
      vents: true,
    },
  },
  {
    id: 'rs86',
    name: 'RS-86',
    maker: 'Akina',
    layout: 'FR',
    engine: '1.6 twin-cam inline-4',
    blurb: 'Light, honest and always willing to rotate.',
    power: 228,
    paint: 0xe9e7df,
    ratings: { speed: 4, grip: 6, drift: 10, boost: 1 },
    drive: {
      mass: 960, wheelbase: 2.4, frontWeight: 0.53, trackWidth: 1.46, cgHeight: 0.47, wheelRadius: 0.305,
      frontDrive: 0, torque: 232, curve: REV_CURVE, idle: 950, redline: 8200,
      gears: [3.59, 2.3, 1.68, 1.32, 1.08], finalDrive: 4.6, boost: 0, spool: 0,
      gripFront: 1.2, gripRear: 1.12, drag: 0.4, downforce: 0.2, brake: 4900,
    },
    voice: {
      firing: 2, harmonics: [0.2, 1, 0.16, 0.5, 0.1, 0.42, 0.08, 0.3], lope: 0.08, drive: 1.9, brightness: 1.1,
      turbo: 0, flutter: 0,
    },
    body: {
      length: 4.18, sill: 0.2,
      stations: [
        [2.09, 0.74, 0.56, 0.6], [1.98, 0.79, 0.66, 0.7], [1.5, 0.81, 0.73, 0.78], [0.9, 0.82, 0.8, 0.86],
        [0.4, 0.82, 0.83, 0.88], [-0.6, 0.82, 0.85, 0.9], [-1.3, 0.82, 0.86, 0.91], [-1.9, 0.8, 0.84, 0.89],
        [-2.09, 0.77, 0.8, 0.85],
      ],
      crown: 7, flareFront: 0.05, flareRear: 0.05,
      cabin: [[0.72, 0.85], [0.06, 1.3], [-0.82, 1.3], [-1.82, 0.9]],
      beltWidth: 0.74, roofWidth: 0.57, axleFront: 1.24, wheelWidth: 0.21, spokes: 8, spokeStyle: 'mesh',
      rimColor: 0xb9a36a, headlights: 'popup', taillights: 'blocks', wing: 'duck', exhausts: [0.5],
      vents: false,
    },
  },
  {
    id: 'r340',
    name: 'R-340',
    maker: 'Shuto',
    layout: 'AWD',
    engine: '2.8 twin-turbo inline-6',
    blurb: 'Waits for boost, then leaves the corner flat.',
    power: 640,
    paint: 0x1f4fa8,
    ratings: { speed: 9, grip: 8, drift: 6, boost: 10 },
    drive: {
      mass: 1540, wheelbase: 2.66, frontWeight: 0.55, trackWidth: 1.6, cgHeight: 0.48, wheelRadius: 0.34,
      frontDrive: 0.26, torque: 660, curve: [[0, 0.3], [0.14, 0.36], [0.38, 0.7], [0.55, 1], [0.82, 1], [1, 0.84]],
      idle: 900, redline: 8000,
      gears: [3.83, 2.36, 1.69, 1.31, 1.06, 0.86], finalDrive: 3.7, boost: 1.9, spool: 1.7,
      gripFront: 1.27, gripRear: 1.3, drag: 0.46, downforce: 0.9, brake: 8000,
    },
    voice: {
      firing: 3, harmonics: [0.1, 1, 0.1, 0.72, 0.08, 0.5, 0.05, 0.3], lope: 0.05, drive: 2.8, brightness: 0.95,
      turbo: 1, flutter: 1,
    },
    body: {
      length: 4.6, sill: 0.19,
      stations: [
        [2.3, 0.82, 0.62, 0.66], [2.2, 0.87, 0.7, 0.74], [1.7, 0.9, 0.77, 0.84], [1.0, 0.9, 0.85, 0.92],
        [0.5, 0.9, 0.89, 0.95], [-0.7, 0.9, 0.92, 0.97], [-1.4, 0.91, 0.94, 1.0], [-2.1, 0.89, 0.93, 0.99],
        [-2.3, 0.86, 0.88, 0.94],
      ],
      crown: 6, flareFront: 0.06, flareRear: 0.07,
      cabin: [[0.86, 0.92], [0.12, 1.35], [-0.76, 1.35], [-1.5, 0.98]],
      beltWidth: 0.8, roofWidth: 0.58, axleFront: 1.36, wheelWidth: 0.27, spokes: 6, spokeStyle: 'blade',
      rimColor: 0xc9ccd0, headlights: 'square', taillights: 'rings', wing: 'gt', exhausts: [0.48], vents: true,
    },
  },
  {
    id: 'rx70',
    name: 'RX-70',
    maker: 'Sakura',
    layout: 'FR',
    engine: '1.3 twin-rotor turbo',
    blurb: 'Low and light. Lives near 9,000 rpm.',
    power: 395,
    paint: 0xb3122a,
    ratings: { speed: 7, grip: 7, drift: 9, boost: 6 },
    drive: {
      mass: 1250, wheelbase: 2.43, frontWeight: 0.5, trackWidth: 1.56, cgHeight: 0.43, wheelRadius: 0.325,
      frontDrive: 0, torque: 385, curve: REV_CURVE, idle: 1100, redline: 9000,
      gears: [3.48, 2.2, 1.56, 1.2, 0.97, 0.8], finalDrive: 4.3, boost: 1.1, spool: 3,
      gripFront: 1.25, gripRear: 1.19, drag: 0.37, downforce: 0.45, brake: 6500,
    },
    voice: {
      firing: 2, harmonics: [0.5, 1, 0.62, 0.7, 0.5, 0.55, 0.4, 0.4], lope: 0.35, drive: 3.6, brightness: 1.25,
      turbo: 0.55, flutter: 0.7,
    },
    body: {
      length: 4.3, sill: 0.17,
      stations: [
        [2.15, 0.66, 0.44, 0.48], [2.0, 0.8, 0.54, 0.6], [1.6, 0.88, 0.66, 0.72], [1.1, 0.89, 0.72, 0.8],
        [0.5, 0.86, 0.78, 0.86], [-0.4, 0.86, 0.81, 0.89], [-1.1, 0.9, 0.83, 0.92], [-1.7, 0.88, 0.8, 0.91],
        [-2.0, 0.82, 0.76, 0.87], [-2.15, 0.74, 0.68, 0.79],
      ],
      crown: 2.7, flareFront: 0.05, flareRear: 0.06,
      cabin: [[0.72, 0.81], [-0.02, 1.2], [-0.5, 1.21], [-1.7, 0.88]],
      beltWidth: 0.76, roofWidth: 0.48, axleFront: 1.2, wheelWidth: 0.25, spokes: 5, spokeStyle: 'split',
      rimColor: 0xe8e6e0, headlights: 'slim', taillights: 'ovals', wing: 'loop', exhausts: [-0.42, 0.42],
      vents: true,
    },
  },
  {
    id: 'v10gt',
    name: 'V10-GT',
    maker: 'Apex',
    layout: 'MR',
    engine: '5.2 naturally aspirated V10',
    blurb: 'Blistering in a straight line. Respect the throttle.',
    power: 650,
    paint: 0xd9a300,
    ratings: { speed: 10, grip: 9, drift: 5, boost: 0 },
    drive: {
      mass: 1420, wheelbase: 2.65, frontWeight: 0.43, trackWidth: 1.68, cgHeight: 0.42, wheelRadius: 0.35,
      frontDrive: 0, torque: 590, curve: REV_CURVE, idle: 1000, redline: 8700,
      gears: [3.13, 2.19, 1.65, 1.3, 1.07, 0.88], finalDrive: 3.9, boost: 0, spool: 0,
      gripFront: 1.34, gripRear: 1.42, drag: 0.39, downforce: 1.15, brake: 8600,
    },
    voice: {
      firing: 5, harmonics: [0.42, 1, 0.2, 0.8, 0.15, 0.52, 0.1, 0.36], lope: 0.12, drive: 2.2, brightness: 1.35,
      turbo: 0, flutter: 0,
    },
    body: {
      length: 4.5, sill: 0.16,
      stations: [
        [2.25, 0.74, 0.38, 0.42], [2.1, 0.88, 0.48, 0.53], [1.7, 0.94, 0.64, 0.66], [1.25, 0.95, 0.73, 0.76],
        [0.8, 0.94, 0.77, 0.84], [0, 0.93, 0.8, 0.88], [-0.8, 0.98, 0.86, 0.94], [-1.4, 1.0, 0.89, 0.97],
        [-2.0, 0.97, 0.87, 0.95], [-2.25, 0.92, 0.82, 0.9],
      ],
      crown: 4.4, flareFront: 0.04, flareRear: 0.05,
      cabin: [[1.22, 0.78], [0.22, 1.16], [-0.4, 1.17], [-1.75, 0.95]],
      beltWidth: 0.8, roofWidth: 0.5, axleFront: 1.38, wheelWidth: 0.29, spokes: 5, spokeStyle: 'blade',
      rimColor: 0x1b1c1f, headlights: 'blade', taillights: 'slash', wing: 'swan', exhausts: [-0.16, 0.16],
      vents: true,
    },
  },
];

export const PAINTS: readonly { name: string; color: number }[] = [
  { name: 'Graphite', color: 0x3a3f46 },
  { name: 'Panda white', color: 0xe9e7df },
  { name: 'Wangan blue', color: 0x1f4fa8 },
  { name: 'Ember red', color: 0xb3122a },
  { name: 'Apex yellow', color: 0xd9a300 },
  { name: 'Pine green', color: 0x0f4a36 },
  { name: 'Copper', color: 0xb0521c },
  { name: 'Obsidian', color: 0x0a0b0d },
];

export const UNDERGLOWS: readonly { name: string; color: number | null }[] = [
  { name: 'Off', color: null },
  { name: 'Ice', color: 0x35c8ff },
  { name: 'Ember', color: 0xff4a1c },
  { name: 'Lime', color: 0x7dff3a },
  { name: 'Magenta', color: 0xff2f9a },
];

export function carById(id: string): CarSpec {
  const car = CARS.find((c) => c.id === id);
  if (!car) throw new Error(`Unknown car: ${id}`);
  return car;
}

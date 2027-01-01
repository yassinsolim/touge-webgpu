import type { CarSpec } from '../cars/catalog';
import { DEG, clamp } from '../math';
import { STOCK_CHASSIS } from '../physics/vehicle';

/** The garage sliders, in the units they show. */
export interface Tuning {
  /** Extra boost pressure, percent. */
  boost: number;
  /** Share of braking done by the front wheels, percent. */
  bias: number;
  /** Most the front wheels can turn, degrees. */
  lock: number;
  /** 0 is soft, 50 as delivered, 100 track. */
  stiffness: number;
  /** Final drive, percent taller than stock. Negative is shorter: more pull, lower gear speeds. */
  gearing: number;
}

export interface Range { min: number; max: number; step: number }

export const RANGES: Record<keyof Tuning, Range> = {
  boost: { min: 0, max: 30, step: 1 },
  bias: { min: 40, max: 75, step: 1 },
  lock: { min: 35, max: 58, step: 1 },
  stiffness: { min: 0, max: 100, step: 5 },
  gearing: { min: -20, max: 20, step: 1 },
};

const KEYS = Object.keys(RANGES) as (keyof Tuning)[];

export type PresetId = 'stock' | 'drift' | 'grip';

export const PRESETS: Record<PresetId, { name: string; tuning: Tuning }> = {
  stock: { name: 'Stock Balanced', tuning: { boost: 0, bias: 64, lock: 41, stiffness: 50, gearing: 0 } },
  drift: { name: 'Pro Drift Angle', tuning: { boost: 15, bias: 54, lock: 56, stiffness: 65, gearing: -8 } },
  grip: { name: 'Time-Attack Grip', tuning: { boost: 20, bias: 62, lock: 38, stiffness: 90, gearing: 4 } },
};

export const PRESET_IDS = Object.keys(PRESETS) as PresetId[];
export const STOCK = PRESETS.stock.tuning;

/** The preset these settings match, if any. */
export const presetOf = (t: Tuning): PresetId | null =>
  PRESET_IDS.find((id) => KEYS.every((k) => PRESETS[id].tuning[k] === t[k])) ?? null;

/** Reads a saved tune. Anything missing is stock, and anything out of range is brought back in. */
export function parseTuning(raw: unknown): Tuning {
  const out = { ...STOCK };
  if (typeof raw !== 'object' || raw === null) return out;
  for (const k of KEYS) {
    const v = (raw as Record<string, unknown>)[k];
    if (typeof v === 'number' && Number.isFinite(v)) out[k] = clamp(v, RANGES[k].min, RANGES[k].max);
  }
  return out;
}

/** The car as it leaves the garage: everything that drives, draws or plays it reads these numbers. */
export function tuneCar(car: CarSpec, t: Tuning): CarSpec {
  const d = car.drive;
  const more = t.boost / 100;
  // Torque follows the air in the cylinders: absolute pressure, not boost alone. A car
  // without a turbo gets a small kit, worth about half a bar at the top of the slider.
  const air = d.boost > 0 ? (1 + d.boost * (1 + more)) / (1 + d.boost) : 1 + more * 0.5;
  return {
    ...car,
    drive: {
      ...d,
      torque: d.torque * air,
      boost: d.boost * (1 + more),
      finalDrive: d.finalDrive * (1 - t.gearing / 100),
      chassis: {
        frontBrake: t.bias / 100,
        lock: t.lock === STOCK.lock ? STOCK_CHASSIS.lock : t.lock / DEG,
        compliance: 1.8 ** ((50 - t.stiffness) / 50),
      },
    },
    voice: { ...car.voice, turbo: car.voice.turbo * (1 + more * 1.5), flutter: Math.min(1.5, car.voice.flutter * (1 + more * 1.5)) },
  };
}

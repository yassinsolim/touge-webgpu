import { CARS, PAINTS, UNDERGLOWS, type CarId } from './cars/catalog';
import { PERSONALITY_IDS } from './game/humanRival';
import type { Mode, RivalId } from './game/session';
import type { QualityChoice } from './render/quality';
import { ATMOSPHERE_IDS, type AtmosphereId } from './render/atmosphere';
import { CAMERA_MODES, type CameraMode } from './render/rig';
import { COURSE_IDS } from './world/courses';
import { STOCK, parseTuning, type Tuning } from './tuning/tuning';
import type { CourseId } from './world/track';

export interface Settings {
  car: CarId;
  paint: number;
  underglow: number | null;
  tuning: Tuning;
  course: CourseId;
  atmosphere: AtmosphereId;
  mode: Mode;
  rival: RivalId;
  handling: 'arcade' | 'pro';
  camera: CameraMode;
  quality: QualityChoice;
  volume: number;
  muted: boolean;
}

export const DEFAULTS: Settings = {
  car: 'gt43', paint: CARS[0]!.paint, underglow: null, tuning: STOCK, course: 'hakone', atmosphere: 'rain', mode: 'drift', rival: 'takumi', handling: 'arcade',
  camera: 'chase', quality: 'auto', volume: 0.7, muted: false,
};

const KEY = 'nightfall.settings';

/** Reads saved settings, dropping anything that is no longer a valid choice. */
export function parseSettings(text: string | null): Settings {
  const out = { ...DEFAULTS };
  if (!text) return out;
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return out;
  }
  if (typeof raw !== 'object' || raw === null) return out;
  const pick = <K extends keyof Settings>(key: K, allowed: readonly Settings[K][]): void => {
    if (allowed.includes(raw[key] as Settings[K])) out[key] = raw[key] as Settings[K];
  };
  pick('car', CARS.map((c) => c.id));
  pick('paint', PAINTS.map((p) => p.color));
  pick('underglow', UNDERGLOWS.map((u) => u.color));
  pick('course', COURSE_IDS);
  pick('atmosphere', ATMOSPHERE_IDS);
  pick('mode', ['drift', 'chase']);
  pick('rival', [...PERSONALITY_IDS, 'stock']);
  pick('handling', ['arcade', 'pro']);
  pick('camera', CAMERA_MODES);
  pick('quality', ['auto', 'high', 'medium', 'low']);
  pick('muted', [true, false]);
  if (typeof raw.volume === 'number' && raw.volume >= 0 && raw.volume <= 1) out.volume = raw.volume;
  out.tuning = parseTuning(raw.tuning);
  return out;
}

export function loadSettings(): Settings {
  try {
    return parseSettings(localStorage.getItem(KEY));
  } catch {
    return { ...DEFAULTS };
  }
}

export function saveSettings(s: Settings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    // Private windows can refuse storage; the choices still hold for this visit.
  }
}

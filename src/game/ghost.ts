import { clamp, lerp, lerpAngle } from '../math';
import type { CarId } from '../cars/catalog';
import { CARS } from '../cars/catalog';
import { COURSE_IDS } from '../world/courses';
import type { CourseId } from '../world/track';

export const GHOST_INTERVAL = 1 / 20;
const MAX_FRAMES = 20 * 60 * 15;
const FIELDS = 7;

/** x, y, z, heading, pitch, roll, front wheel angle. */
export type GhostFrame = [number, number, number, number, number, number, number];

export interface GhostRun {
  version: 1;
  course: CourseId;
  car: CarId;
  paint: number;
  score: number;
  /** Seconds. */
  time: number;
  interval: number;
  frames: GhostFrame[];
}

export class GhostRecorder {
  frames: GhostFrame[] = [];
  private clock = 0;

  reset(): void {
    this.frames = [];
    this.clock = 0;
  }

  /** Samples at a fixed interval, whatever the caller's step is. */
  record(dt: number, x: number, y: number, z: number, heading: number, pitch: number, roll: number, steer: number): void {
    if (this.frames.length === 0 || this.clock >= GHOST_INTERVAL - 1e-9) {
      if (this.frames.length > 0) this.clock -= GHOST_INTERVAL;
      if (this.frames.length < MAX_FRAMES) this.frames.push([x, y, z, heading, pitch, roll, steer]);
    }
    this.clock += dt;
  }
}

/** Pose at a time in the run: Catmull-Rom for position, shortest arc for heading. */
export function sampleGhost(run: GhostRun, time: number, out: GhostFrame): GhostFrame {
  const frames = run.frames;
  const last = frames.length - 1;
  const f = clamp(time / run.interval, 0, last);
  const i = Math.min(Math.floor(f), Math.max(last - 1, 0));
  const t = f - i;
  const p0 = frames[Math.max(i - 1, 0)]!;
  const p1 = frames[i]!;
  const p2 = frames[Math.min(i + 1, last)]!;
  const p3 = frames[Math.min(i + 2, last)]!;
  for (let a = 0; a < 3; a++) {
    out[a] =
      0.5 *
      (2 * p1[a]! +
        (p2[a]! - p0[a]!) * t +
        (2 * p0[a]! - 5 * p1[a]! + 4 * p2[a]! - p3[a]!) * t * t +
        (3 * p1[a]! - p0[a]! - 3 * p2[a]! + p3[a]!) * t * t * t);
  }
  out[3] = lerpAngle(p1[3], p2[3], t);
  for (let a = 4; a < FIELDS; a++) out[a] = lerp(p1[a]!, p2[a]!, t);
  return out;
}

export function exportGhost(run: GhostRun): string {
  return JSON.stringify({ ...run, frames: run.frames.map((f) => f.map((v) => Math.round(v * 1000) / 1000)) });
}

/** Parses an untrusted file. Throws an Error whose message can be shown to the player. */
export function importGhost(text: string): GhostRun {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('That file is not JSON.');
  }
  if (typeof raw !== 'object' || raw === null) throw new Error('That file is not a ghost.');
  const g = raw as Record<string, unknown>;
  if (g.version !== 1) throw new Error('That ghost is from another version.');
  const course = COURSE_IDS.find((id) => id === g.course);
  const car = CARS.find((c) => c.id === g.car);
  if (!course || !car) throw new Error('That ghost uses an unknown course or car.');
  const finite = (v: unknown, lo: number, hi: number): v is number =>
    typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;
  if (!finite(g.score, 0, 1e9) || !finite(g.time, 1, 3600) || !finite(g.interval, 0.01, 1) || !finite(g.paint, 0, 0xffffff)) {
    throw new Error('That ghost has damaged run details.');
  }
  if (!Array.isArray(g.frames) || g.frames.length < 2 || g.frames.length > MAX_FRAMES) {
    throw new Error('That ghost has no usable recording.');
  }
  const frames = g.frames.map((f: unknown): GhostFrame => {
    if (!Array.isArray(f) || f.length !== FIELDS || !f.every((v) => finite(v, -1e5, 1e5))) {
      throw new Error('That ghost has a damaged frame.');
    }
    return f as GhostFrame;
  });
  return {
    version: 1, course, car: car.id, paint: Math.round(g.paint), score: g.score, time: g.time, interval: g.interval, frames,
  };
}

const key = (course: CourseId): string => `nightfall.ghost.${course}`;

export function loadGhost(store: Storage, course: CourseId): GhostRun | null {
  const text = store.getItem(key(course));
  if (!text) return null;
  try {
    return importGhost(text);
  } catch {
    store.removeItem(key(course));
    return null;
  }
}

export function saveGhost(store: Storage, run: GhostRun): void {
  try {
    store.setItem(key(run.course), exportGhost(run));
  } catch (error) {
    // Storage can be full or blocked. The run still counts for this visit.
    console.info('Ghost not saved:', error);
  }
}

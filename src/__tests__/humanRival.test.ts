import { describe, expect, it } from 'vitest';
import { CARS } from '../cars/catalog';
import { PERSONALITIES, PERSONALITY_IDS, type PersonalityId } from '../game/humanRival';
import { racingLine } from '../game/racingLine';
import { Session, type RivalId } from '../game/session';
import { DEFAULTS, parseSettings } from '../settings';
import { STEP, type Controls } from '../physics/vehicle';
import { COURSES, COURSE_IDS } from '../world/courses';
import { Track, type CourseId } from '../world/track';

const IDLE: Controls = { throttle: 0, brake: 0, steer: 0, handbrake: false };
const TRACKS = { hakone: new Track(COURSES.hakone), bayshore: new Track(COURSES.bayshore), akina: new Track(COURSES.akina) };

interface Run { time: number; steer: number[]; slide: number; worstHit: number; finite: boolean }

function race(rival: RivalId, course: CourseId, rivalSeed = 1, grip = 1, rivalCar = CARS[2]!.id): Session {
  return new Session({
    track: TRACKS[course], mode: 'chase', car: 'gt43', paint: 0, handling: 'arcade', grip, rivalCar, rival, rivalSeed, ghost: null,
  });
}

const wheel = (s: Session): Controls => (s as unknown as { rivalControls: Controls }).rivalControls;

/** One lap with the player held `gap` metres from the rival. */
function lap(s: Session, gap: number): Run {
  const run: Run = { time: 0, steer: [], slide: 0, worstHit: 0, finite: true };
  const rival = s.rival!;
  while (rival.progress < s.track.length - 5 && run.time < 260) {
    s.player.progress = rival.progress + gap;
    s.step(IDLE);
    if (s.phase === 'countdown') continue;
    run.time += STEP;
    run.steer.push(wheel(s).steer);
    run.worstHit = Math.max(run.worstHit, rival.rail.impact);
    if (rival.car.speed > 8) run.slide = Math.max(run.slide, Math.abs(rival.car.slipAngle));
    run.finite &&= Number.isFinite(rival.car.x + rival.car.z + rival.car.speed + wheel(s).throttle + wheel(s).steer);
  }
  return run;
}

const fastestTurn = (steer: number[]): number =>
  steer.reduce((worst, v, i) => (i === 0 ? 0 : Math.max(worst, Math.abs(v - steer[i - 1]!) / STEP)), 0);

/**
 * Seconds until the rival's controls first show that the player has appeared 10 m ahead:
 * two identical races, where the player appears in only one.
 */
function reaction(rival: RivalId, seed: number): number {
  const [a, b] = [race(rival, 'hakone', seed), race(rival, 'hakone', seed)];
  const appears = Math.round((9 + seed * 0.37) / STEP);
  for (let i = 0; i < appears + 2 / STEP; i++) {
    for (const s of [a, b]) {
      // The gap is measured after the cars move, so this is what the driver sees next step.
      s.step(IDLE);
      const gap = s === b && i >= appears ? 10 : -70;
      s.player.progress = s.rival!.progress + gap;
      s.gap = gap;
    }
    const [p, q] = [wheel(a), wheel(b)];
    if (Math.abs(p.steer - q.steer) + Math.abs(p.throttle - q.throttle) + Math.abs(p.brake - q.brake) > 1e-4) {
      return (i - appears) * STEP;
    }
  }
  return Infinity;
}

// Whole laps of simulation: slow on a busy CI machine.
describe('human-like rivals', { timeout: 60_000 }, () => {
  it.each(PERSONALITY_IDS)('%s laps every course in the dry and the wet without hitting anything hard', (id) => {
    for (const course of COURSE_IDS) {
      for (const grip of [1, 0.86]) {
        for (const car of CARS) {
          const run = lap(race(id, course, 3, grip, car.id), -20);
          const label = `${course} ${grip} ${car.id}`;
          expect(run.finite, label).toBe(true);
          expect(run.time, label).toBeLessThan(200);
          expect(run.worstHit, label).toBeLessThan(3);
        }
      }
    }
  });

  it.each(PERSONALITY_IDS)('%s is quicker than the stock rival on level terms, and as quick on ice', (id) => {
    for (const course of ['hakone', 'bayshore'] as const) {
      expect(lap(race(id, course), 0).time).toBeLessThan(lap(race('stock', course), 0).time);
    }
    expect(lap(race(id, 'akina'), 0).time).toBeLessThan(lap(race('stock', 'akina'), 0).time * 1.01);
  });

  it.each(PERSONALITY_IDS)('%s turns the wheel no faster than hands can', (id) => {
    expect(fastestTurn(lap(race(id, 'hakone'), -8).steer)).toBeLessThan(7);
  });

  it.each(PERSONALITY_IDS)('%s answers the player only after a human reaction time', (id) => {
    const times = Array.from({ length: 24 }, (_, i) => reaction(id, i + 1)).sort((a, b) => a - b);
    const [, , shortest, longest] = PERSONALITIES[id].reaction;
    expect(times[0]).toBeGreaterThanOrEqual(shortest - STEP);
    expect(times[12]).toBeLessThan(longest + 0.05);
    expect(new Set(times).size).toBeGreaterThan(5);
    expect(reaction('stock', 1)).toBeLessThanOrEqual(2 * STEP);
  });

  it('gives each personality its own way through the corners', () => {
    const slides = (id: PersonalityId): number => lap(race(id, 'hakone'), -50).slide;
    expect(slides('keisuke')).toBeGreaterThan(1.5 * slides('takumi'));
  });

  it('repeats a race exactly for one seed and varies it for another', () => {
    const run = (seed: number): number => lap(race('ren', 'hakone', seed), -8).time;
    expect(run(5)).toBe(run(5));
    expect(run(5)).not.toBe(run(6));
  });
});

describe('racing line', () => {
  it.each(COURSE_IDS)('%s: stays on the road and opens up the tightest corners', (course) => {
    const track = TRACKS[course];
    const room = track.def.halfWidth - 1.5;
    const line = racingLine(track, room);
    const tightest = (k: Float64Array): number => k.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
    expect(tightest(line.lateral)).toBeLessThanOrEqual(room + 1e-9);
    expect(tightest(line.curvature)).toBeLessThan(tightest(track.curvature));
  });
});

describe('rival setting', () => {
  it('keeps a saved driver and drops an unknown one', () => {
    expect(parseSettings('{"rival":"keisuke"}').rival).toBe('keisuke');
    expect(parseSettings('{"rival":"stock"}').rival).toBe('stock');
    expect(parseSettings('{"rival":"bunta"}').rival).toBe(DEFAULTS.rival);
  });
});

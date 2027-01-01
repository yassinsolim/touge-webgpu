import { describe, expect, it } from 'vitest';
import { CARS, PAINTS } from '../cars/catalog';
import { CHAIN_GRACE, DriftScorer, MAX_MULTIPLIER, type DriftInput } from '../game/drift';
import { GHOST_INTERVAL, GhostRecorder, exportGhost, importGhost, sampleGhost, type GhostFrame, type GhostRun } from '../game/ghost';
import { RivalDriver, pursue, speedProfile } from '../game/rival';
import { Session, type SessionEvent } from '../game/session';
import { STEP, Vehicle, type Controls } from '../physics/vehicle';
import { COURSES, COURSE_IDS } from '../world/courses';
import { Track, newProjection, type CourseId } from '../world/track';

const slide = (over: Partial<DriftInput> = {}): DriftInput => ({
  slipAngle: 0.6, speed: 20, clearance: 4, impact: 0, ...over,
});
const feed = (s: DriftScorer, seconds: number, i: DriftInput): void => {
  for (let k = 0; k < Math.round(seconds / STEP); k++) s.update(STEP, i);
};

describe('drift scoring', () => {
  it('ignores grip driving and slow rotation', () => {
    const s = new DriftScorer();
    feed(s, 2, slide({ slipAngle: 0.1 }));
    feed(s, 2, slide({ speed: 4 }));
    expect(s.chain).toBe(0);
    expect(s.angle).toBe(0);
  });

  it('scores both directions alike, and more for angle, speed and the wall', () => {
    const score = (i: Partial<DriftInput>): number => {
      const s = new DriftScorer();
      feed(s, 1, slide(i));
      return s.chain;
    };
    expect(score({ slipAngle: -0.6 })).toBe(score({}));
    expect(score({ slipAngle: 0.8 })).toBeGreaterThan(score({}));
    expect(score({ speed: 35 })).toBeGreaterThan(score({}));
    expect(score({ clearance: 1 })).toBeGreaterThan(score({}));
  });

  it('climbs one step at a time to x8 and stops there', () => {
    const s = new DriftScorer();
    feed(s, 90, slide({ speed: 40 }));
    const steps = s.drain().flatMap((e) => (e.type === 'multiplier' ? [e.value] : []));
    expect(steps).toEqual([2, 3, 4, 5, 6, 7, 8]);
    expect(s.multiplier).toBe(MAX_MULTIPLIER);
  });

  it('links slides within the grace period and banks chain x multiplier after it', () => {
    const s = new DriftScorer();
    feed(s, 3, slide());
    feed(s, CHAIN_GRACE * 0.8, slide({ slipAngle: 0 }));
    expect(s.total).toBe(0);
    feed(s, 3, slide({ slipAngle: -0.6 }));
    const expected = Math.round(s.chain * s.multiplier);
    feed(s, CHAIN_GRACE + 0.1, slide({ slipAngle: 0 }));
    expect(s.total).toBe(expected);
    expect(s.multiplier).toBe(1);
  });

  it('loses the chain on a hard hit, but not on a light brush', () => {
    const s = new DriftScorer();
    feed(s, 2, slide());
    s.update(STEP, slide({ impact: 1, clearance: 0 }));
    expect(s.chain).toBeGreaterThan(0);
    s.update(STEP, slide({ impact: 9, clearance: 0 }));
    expect(s.chain).toBe(0);
    expect(s.total).toBe(0);
    expect(s.drain().some((e) => e.type === 'broken')).toBe(true);
  });

  it('awards a wall kiss once per cooldown', () => {
    const s = new DriftScorer();
    feed(s, 1.5, slide({ clearance: 0.4 }));
    expect(s.drain().filter((e) => e.type === 'kiss')).toHaveLength(1);
    feed(s, 2, slide({ clearance: 0.4 }));
    expect(s.drain().filter((e) => e.type === 'kiss')).toHaveLength(1);
  });

  it('pays clipping points only while sliding', () => {
    const s = new DriftScorer();
    s.clip();
    expect(s.chain).toBe(0);
    feed(s, 0.5, slide());
    const before = s.chain;
    s.clip();
    expect(s.chain).toBe(before + 250);
  });
});

const frame = (): GhostFrame => [0, 0, 0, 0, 0, 0, 0];
const ghost = (frames: GhostFrame[]): GhostRun => ({
  version: 1, course: 'hakone', car: 'gt43', paint: 0x3a3f46, score: 1200, time: 90, interval: GHOST_INTERVAL, frames,
});

describe('ghost', () => {
  it('records at a fixed rate whatever the step', () => {
    for (const dt of [1 / 120, 1 / 60, 1 / 47]) {
      const r = new GhostRecorder();
      for (let t = 0; t < 10; t += dt) r.record(dt, t, 0, 0, 0, 0, 0, 0);
      expect(Math.abs(r.frames.length - 200)).toBeLessThanOrEqual(2);
    }
  });

  it('follows the recorded curve between frames', () => {
    const frames = Array.from({ length: 60 }, (_, i): GhostFrame => {
      const t = i * GHOST_INTERVAL;
      return [Math.sin(t) * 30, t, Math.cos(t) * 30, t, 0, 0, 0];
    });
    const out = frame();
    for (let t = 0.1; t < 2.8; t += 0.0137) {
      sampleGhost(ghost(frames), t, out);
      expect(Math.hypot(out[0] - Math.sin(t) * 30, out[2] - Math.cos(t) * 30)).toBeLessThan(0.02);
      expect(out[3]).toBeCloseTo(t, 3);
    }
  });

  it('turns the short way through the heading seam and holds the last frame', () => {
    const run = ghost([[0, 0, 0, 3.1, 0, 0, 0], [1, 0, 0, -3.1, 0, 0, 0]]);
    const out = sampleGhost(run, GHOST_INTERVAL / 2, frame());
    expect(Math.abs(Math.cos(out[3]) + 1)).toBeLessThan(0.001);
    expect(sampleGhost(run, 999, out)[0]).toBe(1);
  });

  it('survives export and import', () => {
    const run = ghost([[1.23456, 2, 3, 0.5, 0, 0, 0.1], [2, 2, 3, 0.5, 0, 0, 0.1]]);
    const back = importGhost(exportGhost(run));
    expect(back.frames[0]![0]).toBeCloseTo(1.235, 6);
    expect({ ...back, frames: [] }).toEqual({ ...run, frames: [] });
  });

  it.each([
    ['not json', '{'],
    ['another type', '[]'],
    ['an unknown course', JSON.stringify({ ...ghost([frame(), frame()]), course: 'nowhere' })],
    ['too few frames', JSON.stringify(ghost([frame()]))],
    ['a short frame', JSON.stringify({ ...ghost([]), frames: [[1], [2]] })],
    ['text in a frame', JSON.stringify({ ...ghost([]), frames: [frame(), ['x', 0, 0, 0, 0, 0, 0]] })],
    ['no interval', JSON.stringify({ ...ghost([frame(), frame()]), interval: 0 })],
  ])('rejects %s', (_name, text) => {
    expect(() => importGhost(text)).toThrow(/^That/);
  });
});

describe('rival', () => {
  it('steers toward its target from either side', () => {
    const car = new Vehicle(CARS[0]!.drive);
    car.place(0, 0, 0, 20);
    expect(pursue(car, 3, 20)).toBeGreaterThan(0);
    expect(pursue(car, -3, 20)).toBeLessThan(0);
    expect(pursue(car, 0, 20)).toBeCloseTo(0);
  });

  it('plans speeds it can brake down to', () => {
    const track = new Track(COURSES.hakone);
    const profile = speedProfile(track, 0.86, 70);
    const slowest = Math.min(...profile);
    expect(slowest).toBeGreaterThan(10);
    expect(slowest).toBeLessThan(22);
    for (let i = 0; i < track.n; i++) {
      const next = profile[(i + 1) % track.n]!;
      expect((profile[i]! ** 2 - next ** 2) / (2 * track.step)).toBeLessThan(0.75 * 9.81 * 0.86);
    }
  });

  it('moves over to pass a slower car ahead', () => {
    const track = new Track(COURSES.bayshore);
    const driver = new RivalDriver(track, 1, 70);
    const car = new Vehicle(CARS[2]!.drive, 'rival');
    const [x, , z] = track.place(40, 1);
    car.place(x, z, track.heading[20]!, 40);
    const road = track.project(x, z, -1, newProjection());
    const c: Controls = { throttle: 0, brake: 0, steer: 0, handbrake: false };
    for (let i = 0; i < 400; i++) driver.drive(car, road, 12, 1, c);
    expect(Math.abs(driver.lane - 1)).toBeGreaterThan(2.2);
  });

  it.each(COURSE_IDS)('laps %s without hitting the guardrail hard', (id) => {
    const session = makeSession(id, 'chase');
    const idle: Controls = { throttle: 0, brake: 0, steer: 0, handbrake: false };
    let worst = 0;
    let t = 0;
    while (session.rival!.progress < session.track.length - 5 && t < 260) {
      session.player.progress = session.rival!.progress - 50;
      session.step(idle);
      worst = Math.max(worst, session.rival!.rail.impact);
      t += STEP;
    }
    expect(t).toBeLessThan(200);
    expect(worst).toBeLessThan(6);
  });
});

function makeSession(course: CourseId, mode: 'drift' | 'chase'): Session {
  return new Session({
    track: new Track(COURSES[course]), mode, car: 'gt43', paint: 0, handling: 'arcade', grip: 0.86, ghost: null,
  });
}

/** Drives the player with the rival's own steering and a fixed speed. */
function autopilot(session: Session, speed: number, until: () => boolean, limit: number): SessionEvent[] {
  const seen: SessionEvent[] = [];
  const c: Controls = { throttle: 0, brake: 0, steer: 0, handbrake: false };
  for (let t = 0; t < limit && !until(); t += STEP) {
    const { car, road } = session.player;
    const [x, , z] = session.track.place(road.s + 5 + car.speed * 0.42, 0);
    c.steer = pursue(car, x, z);
    c.throttle = car.speed < speed ? 0.8 : 0;
    c.brake = car.speed > speed + 2 ? 0.5 : 0;
    session.step(c);
    seen.push(...session.drain());
  }
  return seen;
}

describe('session', () => {
  it('holds both cars still until the start', () => {
    const s = makeSession('hakone', 'chase');
    const full: Controls = { throttle: 1, brake: 0, steer: 0, handbrake: false };
    for (let i = 0; i < 2.9 / STEP; i++) s.step(full);
    expect(s.phase).toBe('countdown');
    expect(s.player.car.speed).toBeLessThan(0.3);
    expect(s.rival!.car.speed).toBeLessThan(0.3);
    for (let i = 0; i < 1.5 / STEP; i++) s.step(full);
    expect(s.phase).toBe('running');
    expect(s.player.car.speed).toBeGreaterThan(3);
  });

  it('times sectors and a full lap in order, then starts the next lap', () => {
    const s = makeSession('hakone', 'drift');
    const events = autopilot(s, 14, () => s.lap > 1, 400);
    expect(events.flatMap((e) => (e.type === 'sector' ? [e.index] : []))).toEqual([1, 2, 3, 4]);
    const lap = events.find((e) => e.type === 'lap');
    expect(lap && lap.time > 100).toBe(true);
    expect(s.time).toBeLessThan(0.1);
  });

  it('reports the rival passing the line first as a loss', () => {
    const s = makeSession('hakone', 'chase');
    const events = autopilot(s, 8, () => s.phase === 'finished', 400);
    const finish = events.find((e) => e.type === 'finish');
    expect(finish).toMatchObject({ won: false });
    expect(s.gap).toBeLessThan(-100);
  });

  it('reports an overtake once when the player gets ahead', () => {
    const s = makeSession('bayshore', 'chase');
    autopilot(s, 30, () => s.phase === 'running', 10);
    s.rival!.progress -= 60;
    const events = autopilot(s, 30, () => false, 1);
    expect(events.filter((e) => e.type === 'overtake')).toEqual([{ type: 'overtake', leading: true }]);
  });

  it('gives the same run for the same input at any frame rate', () => {
    const drive = (fps: number): number => {
      const s = makeSession('hakone', 'drift');
      const c: Controls = { throttle: 1, brake: 0, steer: 0.05, handbrake: false };
      for (let i = 0; i < 6 * fps; i++) s.advance(1 / fps, c);
      return s.player.progress;
    };
    expect(Math.abs(drive(60) - drive(144))).toBeLessThan(0.5);
  });

  it('lays expressway markers inside the guardrails only', () => {
    const s = makeSession('bayshore', 'drift');
    expect(s.cones.length).toBeGreaterThan(40);
    for (const c of s.cones) expect(Math.abs(c.lateral)).toBeLessThan(s.track.def.halfWidth);
    expect(makeSession('hakone', 'drift').cones).toHaveLength(0);
  });
});

describe('catalog', () => {
  it('has five distinct cars and defaults to the graphite GT-43', () => {
    expect(CARS).toHaveLength(5);
    expect(new Set(CARS.map((c) => c.id)).size).toBe(5);
    expect(CARS[0]).toMatchObject({ id: 'gt43', paint: PAINTS[0]!.color });
  });

  it.each(CARS.map((c) => [c.name, c] as const))('%s has a consistent specification', (_n, c) => {
    const { drive, body } = c;
    for (let i = 1; i < drive.gears.length; i++) expect(drive.gears[i]!).toBeLessThan(drive.gears[i - 1]!);
    for (let i = 1; i < body.stations.length; i++) expect(body.stations[i]![0]).toBeLessThan(body.stations[i - 1]![0]);
    expect(body.stations[0]![0]).toBeCloseTo(body.length / 2);
    expect(body.stations.at(-1)![0]).toBeCloseTo(-body.length / 2);
    // Both axles sit inside the body, clear of the bumpers.
    expect(body.axleFront + drive.wheelRadius).toBeLessThan(body.length / 2);
    expect(body.axleFront - drive.wheelbase - drive.wheelRadius).toBeGreaterThan(-body.length / 2);
    for (const r of Object.values(c.ratings)) expect(r).toBeLessThanOrEqual(10);
    expect(c.voice.turbo > 0).toBe(drive.boost > 0);
  });

  it('matches the layouts on the badge', () => {
    for (const c of CARS) expect(c.drive.frontDrive > 0).toBe(c.layout === 'AWD');
    expect(CARS.find((c) => c.id === 'rx70')!.drive.redline).toBe(9000);
  });
});

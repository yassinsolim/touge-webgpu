import { describe, expect, it } from 'vitest';
import { pursue, speedProfile } from '../game/rival';
import { Session } from '../game/session';
import { TELEMETRY_COLUMNS, telemetryCsv } from '../game/telemetry';
import { STEP, type Controls } from '../physics/vehicle';
import { COURSES } from '../world/courses';
import { Track, newTrackSample } from '../world/track';

const track = new Track(COURSES.akina);

/** Drives until `done` along the centre line at a modest pace. */
function drive(s: Session, done: () => boolean): void {
  const controls: Controls = { throttle: 0, brake: 0, steer: 0, handbrake: false };
  const pace = speedProfile(track, 0.5, 40);
  const point = newTrackSample();
  for (let t = 0; t < 300 && !done(); t += STEP) {
    const { car, road } = s.player;
    const aim = track.sample(road.s + 5 + car.speed * 0.42, point);
    controls.steer = pursue(car, aim.x, aim.z);
    const error = pace[Math.floor(road.s / track.step) % track.n]! - car.speed;
    controls.throttle = Math.min(1, Math.max(0, error * 0.35));
    controls.brake = Math.min(1, Math.max(0, -error * 0.28));
    s.step(controls);
  }
}

const start = (): Session => new Session({
  track, mode: 'drift', car: 'rs86', paint: 0, handling: 'arcade', grip: 0.86, ghost: null,
});

describe('telemetry export', () => {
  const session = start();
  drive(session, () => session.lap > 1);
  const lines = telemetryCsv(session.telemetry).trimEnd().split('\n');
  const rows = lines.slice(1).map((l) => l.split(',').map(Number));
  const column = (name: (typeof TELEMETRY_COLUMNS)[number]): number[] => rows.map((r) => r[TELEMETRY_COLUMNS.indexOf(name)]!);

  it('has the header apex-telemetry-web reads and only finite, complete rows', () => {
    expect(lines[0]).toBe('distance,time,speed,throttle,brake,steer,gear,rpm,x,y');
    expect(rows.length).toBeGreaterThan(1000);
    expect(rows.every((r) => r.length === 10 && r.every(Number.isFinite))).toBe(true);
  });

  it('covers one whole lap with distance and time always rising', () => {
    const [distance, time] = [column('distance'), column('time')];
    expect(distance[0]).toBeLessThan(10);
    expect(distance.at(-1)).toBeGreaterThan(track.length - 5);
    expect(distance.at(-1)).toBeLessThanOrEqual(track.length + 2);
    for (let i = 1; i < rows.length; i++) {
      expect(distance[i]).toBeGreaterThan(distance[i - 1]!);
      expect(time[i]).toBeGreaterThan(time[i - 1]!);
    }
  });

  it('speed agrees with distance over time, and pedals are percentages', () => {
    const [distance, time, speed] = [column('distance'), column('time'), column('speed')];
    const mean = (distance.at(-1)! - distance[0]!) / (time.at(-1)! - time[0]!) * 3.6;
    const sampled = speed.reduce((a, b) => a + b, 0) / speed.length;
    expect(Math.abs(mean - sampled) / mean).toBeLessThan(0.05);
    for (const v of [...column('throttle'), ...column('brake')]) expect(v >= 0 && v <= 100).toBe(true);
    expect(Math.max(...column('throttle'))).toBeGreaterThan(20);
  });

  it('draws the course the right way round, with right-hand steer positive', () => {
    const [x, y, steer] = [column('x'), column('y'), column('steer')];
    let right = 0;
    for (let i = 10; i < rows.length - 10; i += 5) {
      const [ax, ay, bx, by] = [x[i]! - x[i - 10]!, y[i]! - y[i - 10]!, x[i + 10]! - x[i]!, y[i + 10]! - y[i]!];
      // Clockwise turning on a map with y up is a right-hand bend.
      right += -(ax * by - ay * bx) * steer[i]!;
    }
    expect(right).toBeGreaterThan(0);
  });

  it('offers the lap under way before one is complete', () => {
    const s = start();
    expect(s.telemetry).toHaveLength(0);
    drive(s, () => s.player.progress > 100);
    expect(s.telemetry.length).toBeGreaterThan(20);
  });
});

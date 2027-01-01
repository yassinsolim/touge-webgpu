import { describe, expect, it } from 'vitest';
import { COURSES, COURSE_IDS } from '../world/courses';
import { Track, newProjection, newTrackSample } from '../world/track';

describe.each(COURSE_IDS)('%s spline', (id) => {
  const track = new Track(COURSES[id]);

  it('closes without a step in position, heading, height or camber', () => {
    const a = track.sample(track.length - 0.001, newTrackSample());
    const b = track.sample(0.001, newTrackSample());
    expect(Math.hypot(a.x - b.x, a.z - b.z)).toBeLessThan(0.01);
    expect(Math.abs(a.y - b.y)).toBeLessThan(0.01);
    expect(Math.cos(a.heading - b.heading)).toBeGreaterThan(0.99999);
    expect(Math.abs(a.bank - b.bank)).toBeLessThan(0.002);
  });

  it('has even spacing and continuous slope', () => {
    for (let i = 0; i < track.n; i++) {
      const j = (i + 1) % track.n;
      const d = Math.hypot(track.x[j]! - track.x[i]!, track.z[j]! - track.z[i]!);
      expect(Math.abs(d - track.step)).toBeLessThan(0.05);
      expect(Math.abs(track.grade[j]! - track.grade[i]!)).toBeLessThan(0.01);
      expect(Math.abs(track.grade[i]!)).toBeLessThan(0.14);
    }
  });

  it('never bends tighter than the inside guardrail allows', () => {
    const tightest = Math.max(...Array.from(track.curvature, Math.abs));
    expect(1 / tightest).toBeGreaterThan(track.railOffset + 4);
  });

  it('keeps separate stretches of road clear of each other', () => {
    let nearest = Infinity;
    for (let i = 0; i < track.n; i += 3) {
      for (let j = i + 60; j < track.n - Math.max(0, 60 - i); j += 3) {
        nearest = Math.min(nearest, Math.hypot(track.x[j]! - track.x[i]!, track.z[j]! - track.z[i]!));
      }
    }
    expect(nearest).toBeGreaterThan(track.railOffset * 2 + 8);
  });

  it('projects a placed point back to the same distance, offset and height', () => {
    const p = newProjection();
    for (let s = 1; s < track.length; s += 37.3) {
      for (const lateral of [-track.def.halfWidth, 0, track.def.halfWidth]) {
        const [x, y, z] = track.place(s, lateral);
        track.project(x, z, -1, p);
        expect(Math.abs(track.gap(s, p.s))).toBeLessThan(0.35);
        expect(p.lateral).toBeCloseTo(lateral, 1);
        expect(Math.abs(p.height - y)).toBeLessThan(0.08);
      }
    }
  });
});

describe('course character', () => {
  it('Hakone climbs a mountain and has hairpins in both directions', () => {
    const t = new Track(COURSES.hakone);
    expect(Math.max(...t.y) - Math.min(...t.y)).toBeGreaterThan(80);
    expect(Math.max(...t.curvature)).toBeGreaterThan(1 / 40);
    expect(Math.min(...t.curvature)).toBeLessThan(-1 / 40);
    expect(t.length).toBeGreaterThan(2800);
  });
  it('Bayshore is a fast course with no corner under 120 m', () => {
    const t = new Track(COURSES.bayshore);
    expect(1 / Math.max(...Array.from(t.curvature, Math.abs))).toBeGreaterThan(120);
    expect(t.length).toBeGreaterThan(5000);
  });
  it('raises the outside of a bend', () => {
    const t = new Track(COURSES.hakone);
    for (let i = 0; i < t.n; i++) {
      if (Math.abs(t.curvature[i]!) > 0.02) expect(t.bank[i]! * t.curvature[i]!).toBeLessThan(0);
    }
  });
  it('measures gaps across the start line', () => {
    const t = new Track(COURSES.hakone);
    expect(t.gap(t.length - 5, 5)).toBeCloseTo(10);
    expect(t.gap(5, t.length - 5)).toBeCloseTo(-10);
  });
});

describe('Mt. Akina', () => {
  const t = new Track(COURSES.akina);
  it('drops down a mountain through hairpins in both directions', () => {
    expect(Math.max(...t.y) - Math.min(...t.y)).toBeGreaterThan(90);
    expect(Math.max(...t.curvature)).toBeGreaterThan(1 / 30);
    expect(Math.min(...t.curvature)).toBeLessThan(-1 / 30);
  });
  it('ice takes grip down to 0.68 in the middle of a patch and leaves the rest of the road alone', () => {
    expect(t.ice.length).toBeGreaterThan(5);
    for (const [at, lateral, halfLength, halfWidth] of t.ice) {
      expect(t.inTunnel(at)).toBe(false);
      expect(t.gripAt(at, lateral)).toBeCloseTo(0.68, 9);
      expect(t.gripAt(at + halfLength + 1, lateral)).toBe(1);
      // There is always a dry way past.
      const clear = lateral > 0 ? lateral - halfWidth + t.def.halfWidth : t.def.halfWidth - lateral - halfWidth;
      expect(clear).toBeGreaterThan(2.3);
      expect(t.gripAt(at, lateral > 0 ? 1.15 - t.def.halfWidth : t.def.halfWidth - 1.15)).toBe(1);
    }
  });
  it('other courses have no ice', () => {
    const hakone = new Track(COURSES.hakone);
    for (let s = 0; s < hakone.length; s += 25) expect(hakone.gripAt(s, 0)).toBe(1);
  });
});

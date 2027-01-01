import { BufferGeometry, Float32BufferAttribute } from 'three';
import { clamp01, lerp, monotone, smoothstep } from '../math';
import type { CarSpec } from './catalog';

export type Point = [number, number, number];
/** A surface over (u, v): u runs nose to tail, v from -1 (right sill) over the top to 1 (left sill). */
export type Surface = (u: number, v: number) => Point;

/**
 * Sheet metal for one car, as two continuous surfaces. Panels, lamps and glass are
 * cut from these, so every part follows the same curves.
 */
export class BodySurfaces {
  readonly front: number;
  readonly rear: number;
  private readonly zs: number[];
  private readonly rows: number[][];

  constructor(readonly spec: CarSpec) {
    const b = spec.body;
    this.front = b.axleFront;
    this.rear = b.axleFront - spec.drive.wheelbase;
    const ascending = [...b.stations].reverse();
    this.zs = ascending.map((s) => s[0]);
    this.rows = [1, 2, 3].map((k) => ascending.map((s) => s[k]!));
  }

  /** Half width, shoulder height and centre height at a station. */
  at(z: number): { width: number; shoulder: number; top: number } {
    const [w, s, t] = this.rows.map((r) => monotone(this.zs, r, z)) as [number, number, number];
    return { width: w, shoulder: s, top: t };
  }

  /** Lower edge of the side: the sill, lifted over the wheels. */
  private lower(z: number): number {
    const { sill } = this.spec.body;
    const R = this.archRadius;
    let y = sill;
    for (const axle of [this.front, this.rear]) {
      const d = Math.abs(z - axle);
      if (d < R) y = Math.max(y, this.spec.drive.wheelRadius + Math.sqrt(R * R - d * d));
    }
    // Bumpers sweep up a little at both ends.
    const end = smoothstep(0.55, 1, Math.abs(z) / (this.spec.body.length / 2));
    return y + end * end * 0.035;
  }

  get archRadius(): number {
    return this.spec.drive.wheelRadius + 0.055;
  }

  z(u: number): number {
    return this.spec.body.length * (0.5 - u);
  }

  u(z: number): number {
    return 0.5 - z / this.spec.body.length;
  }

  flare(z: number): number {
    const { flareFront, flareRear } = this.spec.body;
    const bump = (axle: number): number => Math.exp(-(((z - axle) / 0.46) ** 2));
    return flareFront * bump(this.front) + flareRear * bump(this.rear);
  }

  readonly shell: Surface = (u, v) => {
    const z = this.z(u);
    const a = Math.abs(v);
    const sign = Math.sign(v);
    const { width, shoulder, top } = this.at(z);
    const inset = 0.05;
    const flare = this.flare(z);
    if (a <= 0.5) {
      const t = a / 0.5;
      const crown = this.spec.body.crown;
      // Fenders rise slightly above the hood line over the wheels.
      const fender = flare * 0.55 * smoothstep(0.45, 0.8, t) * smoothstep(1.05, 0.85, t);
      return [sign * (width - inset + flare * 0.5) * t, top - (top - shoulder) * t ** crown + fender, z];
    }
    const q = (a - 0.5) / 0.5;
    const low = Math.min(this.lower(z), shoulder - 0.03);
    const y = lerp(shoulder, low, q);
    const level = clamp01((shoulder - y) / Math.max(shoulder - this.spec.body.sill, 0.05));
    const bulge = inset * Math.sin(Math.min(1, level * 2.6) * (Math.PI / 2));
    // A crease below the belt and a tuck toward the sill catch the light.
    const crease = -0.014 * Math.exp(-(((level - 0.3) / 0.07) ** 2));
    const tuck = -0.07 * level ** 3;
    const x = width - inset + bulge + crease + tuck + flare * (0.5 + 0.5 * smoothstep(0, 0.35, level) - 0.35 * level ** 3);
    return [sign * x, y, z];
  };

  /** Cabin: u from the base of the windscreen to the base of the rear glass. */
  readonly cabin: Surface = (u, v) => {
    const b = this.spec.body;
    const keys = b.cabin;
    const us = [0, 0.34, 0.62, 1];
    const z = keys[0][0] + (keys[3][0] - keys[0][0]) * u;
    const marks = us.map((_, i) => (keys[i]![0] - keys[0][0]) / (keys[3][0] - keys[0][0]));
    // Glass bows gently; the roof stays nearly flat.
    const arc = 0.02 * Math.sin(Math.PI * clamp01(u));
    const centre = monotone(marks, keys.map((k) => k[1]), u) + arc;
    const roof = Math.max(keys[1][1], keys[2][1]);
    const belt = lerp(keys[0][1], keys[3][1], u) - 0.03;
    const rise = clamp01((centre - belt) / (roof - belt));
    const a = Math.abs(v);
    const sign = Math.sign(v);
    const plan = b.beltWidth * (1 - 0.1 * smoothstep(0.55, 1, u) - 0.06 * smoothstep(0.35, 0, u));
    const edge = lerp(plan - 0.03, b.roofWidth, rise);
    const drop = 0.045 * rise;
    if (a <= 0.5) {
      const t = a / 0.5;
      return [sign * edge * t, centre - drop * t ** 2.6, z - 0.05 * t * t * smoothstep(0.35, 0, u) + 0.05 * t * t * smoothstep(0.65, 1, u)];
    }
    const q = (a - 0.5) / 0.5;
    const x = lerp(edge, plan + 0.015, q) + 0.022 * Math.sin(Math.PI * q) * rise;
    const ends = (1 - q) * 0.05;
    return [sign * x, lerp(centre - drop, belt, q), z - ends * smoothstep(0.35, 0, u) + ends * smoothstep(0.65, 1, u)];
  };

  /** Position along the cabin, 0 to 1, of its key points. */
  cabinMark(i: number): number {
    const k = this.spec.body.cabin;
    return (k[i]![0] - k[0][0]) / (k[3][0] - k[0][0]);
  }

  /** Lengthwise divisions with extra rows at the wheel arches, where the outline turns. */
  divisions(): number[] {
    const out = new Set<number>();
    const n = 64;
    for (let i = 0; i <= n; i++) out.add(this.z(i / n));
    for (const axle of [this.front, this.rear]) {
      for (let i = 0; i <= 22; i++) out.add(axle + Math.cos((i / 22) * Math.PI) * this.archRadius);
      out.add(axle + this.archRadius + 0.002);
      out.add(axle - this.archRadius - 0.002);
    }
    return [...out].sort((a, b) => b - a).map((z) => this.u(z));
  }
}

/** Drops the triangles whose centre `inside` accepts, such as the deck beneath the cabin. */
export function cut(g: BufferGeometry, inside: (x: number, y: number, z: number) => boolean): BufferGeometry {
  const p = g.getAttribute('position');
  const index = g.getIndex()!;
  const kept: number[] = [];
  for (let i = 0; i < index.count; i += 3) {
    const a = index.getX(i);
    const b = index.getX(i + 1);
    const c = index.getX(i + 2);
    const mean = (f: (k: number) => number): number => (f(a) + f(b) + f(c)) / 3;
    if (!inside(mean((k) => p.getX(k)), mean((k) => p.getY(k)), mean((k) => p.getZ(k)))) kept.push(a, b, c);
  }
  g.setIndex(kept);
  return g;
}

/** Mesh over a surface between the given u and v stations, pushed out by `offset` along its normal. */
export function sheet(surface: Surface, us: readonly number[], vs: readonly number[], offset = 0): BufferGeometry {
  const rows = us.length;
  const columns = vs.length;
  const position = new Float32Array(rows * columns * 3);
  const uv = new Float32Array(rows * columns * 2);
  us.forEach((u, i) => {
    vs.forEach((v, j) => {
      const at = i * columns + j;
      const p = surface(u, v);
      if (offset !== 0) {
        const e = 0.004;
        const a = surface(u + e, v);
        const b = surface(u - e, v);
        const c = surface(u, v + e);
        const d = surface(u, v - e);
        const ux = a[0] - b[0];
        const uy = a[1] - b[1];
        const uz = a[2] - b[2];
        const vx = c[0] - d[0];
        const vy = c[1] - d[1];
        const vz = c[2] - d[2];
        const nx = vy * uz - vz * uy;
        const ny = vz * ux - vx * uz;
        const nz = vx * uy - vy * ux;
        const l = Math.hypot(nx, ny, nz) || 1;
        p[0] += (nx / l) * offset;
        p[1] += (ny / l) * offset;
        p[2] += (nz / l) * offset;
      }
      position.set(p, at * 3);
      uv.set([j / (columns - 1), i / (rows - 1)], at * 2);
    });
  });
  const index: number[] = [];
  for (let i = 0; i < rows - 1; i++) {
    for (let j = 0; j < columns - 1; j++) {
      const a = i * columns + j;
      const b = a + columns;
      // v runs right to left and u nose to tail, which makes this winding face out.
      index.push(a, a + 1, b, a + 1, b + 1, b);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(position, 3));
  g.setAttribute('uv', new Float32BufferAttribute(uv, 2));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}

export const range = (a: number, b: number, n: number): number[] => Array.from({ length: n + 1 }, (_, i) => a + ((b - a) * i) / n);

/** Flat end of the body (nose or tail), closing the shell. */
export function endCap(surface: Surface, u: number, facing: 1 | -1): BufferGeometry {
  const vs = range(-1, 1, 40);
  const rim = vs.map((v) => surface(u, v));
  const centre: Point = [0, (Math.min(...rim.map((p) => p[1])) + Math.max(...rim.map((p) => p[1]))) / 2, rim[0]![2] + facing * 0.045];
  const position: number[] = [];
  const index: number[] = [];
  // Two rings give the bumper a rounded face instead of a flat cut.
  const rings = 5;
  for (let r = 0; r <= rings; r++) {
    const t = r / rings;
    const bulge = Math.sqrt(1 - t * t) * 0.045 * facing;
    for (const p of rim) position.push(lerp(centre[0], p[0], t), lerp(centre[1], p[1], t), p[2] + bulge);
  }
  const n = rim.length;
  for (let r = 0; r < rings; r++) {
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const a = r * n + i;
      const b = r * n + j;
      const c = (r + 1) * n + i;
      const d = (r + 1) * n + j;
      if (facing > 0) index.push(a, b, c, b, d, c);
      else index.push(a, c, b, b, c, d);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(position, 3));
  g.setAttribute('uv', new Float32BufferAttribute(new Float32Array((position.length / 3) * 2), 2));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}

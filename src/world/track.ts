import { clamp, lerp, mod, smoothstep } from '../math';

/** Grip left on glazed asphalt. */
export const ICE_GRIP = 0.68;

/** An oval of ice: middle as a fraction of a lap, metres left of centre, half length and half width in metres. */
export type IcePatch = readonly [at: number, lateral: number, halfLength: number, halfWidth: number];

export interface CourseDef {
  id: CourseId;
  name: string;
  kanji: string;
  tagline: string;
  kind: 'touge' | 'highway';
  /** Half of the paved width, metres. Guardrails stand `railGap` outside it. */
  halfWidth: number;
  railGap: number;
  /** Control points [x, z, elevation], metres. */
  points: readonly (readonly [number, number, number])[];
  /** Gaussian radius used to round the control polygon, metres. */
  smoothing: number;
  /** Radians of camber per unit of curvature, and its limit. */
  bankGain: number;
  maxBank: number;
  /** Tunnel sections as fractions of a lap. */
  tunnels: readonly (readonly [number, number])[];
  sectors: number;
  /** Snow on the ground, and where the road is iced over. */
  winter?: { ice: readonly IcePatch[] };
}
export type CourseId = 'hakone' | 'bayshore' | 'akina';

export interface TrackSample {
  x: number;
  y: number;
  z: number;
  /** Heading of the centre line: forward = (sin h, cos h) in (x, z). */
  heading: number;
  /** dy/ds of the centre line. */
  grade: number;
  /** Camber, radians. Positive raises the left edge. */
  bank: number;
  /** Signed curvature, 1/m. Positive bends left. */
  curvature: number;
}

export interface Projection {
  index: number;
  s: number;
  /** Signed offset from the centre line, metres. Positive is left. */
  lateral: number;
  /** Road surface height under the point. */
  height: number;
  heading: number;
  grade: number;
  bank: number;
  curvature: number;
}

const SAMPLE_STEP = 2;

/**
 * A closed road: a smoothed Catmull-Rom loop resampled at equal arc length, with
 * elevation, camber and curvature per sample. Pure data, shared by the physics,
 * the rival and the renderer.
 */
export class Track {
  readonly def: CourseDef;
  readonly n: number;
  readonly step: number;
  readonly length: number;
  readonly x: Float64Array;
  readonly y: Float64Array;
  readonly z: Float64Array;
  /** Unwrapped heading, so neighbouring samples interpolate without a seam. */
  readonly heading: Float64Array;
  readonly grade: Float64Array;
  readonly bank: Float64Array;
  readonly curvature: Float64Array;
  /** Distance from the centre line to the guardrail face. */
  readonly railOffset: number;
  /** Ice patches with their middles in metres along the lap. */
  readonly ice: readonly IcePatch[];

  constructor(def: CourseDef) {
    this.def = def;
    this.railOffset = def.halfWidth + def.railGap;

    let pts = resample(catmullRom(def.points, 24), SAMPLE_STEP);
    pts = smoothLoop(pts, def.smoothing / SAMPLE_STEP, 30 / SAMPLE_STEP);
    pts = resample(pts, SAMPLE_STEP);
    const n = pts.length;
    this.n = n;
    this.x = new Float64Array(n);
    this.y = new Float64Array(n);
    this.z = new Float64Array(n);
    this.heading = new Float64Array(n + 1);
    this.grade = new Float64Array(n);
    this.bank = new Float64Array(n);
    this.curvature = new Float64Array(n);

    let length = 0;
    for (let i = 0; i < n; i++) {
      const p = pts[i]!;
      const q = pts[(i + 1) % n]!;
      this.x[i] = p[0];
      this.z[i] = p[1];
      this.y[i] = p[2];
      length += Math.hypot(q[0] - p[0], q[1] - p[1]);
    }
    this.length = length;
    this.step = length / n;
    this.ice = (def.winter?.ice ?? []).map(([at, ...oval]) => [at * length, ...oval]);

    let previous = 0;
    for (let i = 0; i <= n; i++) {
      const a = mod(i - 1, n);
      const b = mod(i + 1, n);
      const raw = Math.atan2(this.x[b]! - this.x[a]!, this.z[b]! - this.z[a]!);
      const delta = Math.atan2(Math.sin(raw - previous), Math.cos(raw - previous));
      previous = i === 0 ? raw : previous + delta;
      this.heading[i] = previous;
      if (i < n) this.grade[i] = (this.y[b]! - this.y[a]!) / (2 * this.step);
    }
    const turn = this.heading[n]! - this.heading[0]!;
    for (let i = 0; i < n; i++) {
      const before = i === 0 ? this.heading[n - 1]! - turn : this.heading[i - 1]!;
      this.curvature[i] = (this.heading[i + 1]! - before) / (2 * this.step);
    }
    // Camber eases in and out over about 20 m so the road never twists abruptly.
    const ease = 10;
    for (let i = 0; i < n; i++) {
      let sum = 0;
      for (let k = -ease; k <= ease; k++) sum += this.curvature[mod(i + k, n)]!;
      this.bank[i] = clamp((-sum / (2 * ease + 1)) * def.bankGain, -def.maxBank, def.maxBank);
    }
  }

  sample(s: number, out: TrackSample): TrackSample {
    const f = mod(s, this.length) / this.step;
    const i = Math.min(Math.floor(f), this.n - 1);
    const t = f - i;
    const j = (i + 1) % this.n;
    out.x = lerp(this.x[i]!, this.x[j]!, t);
    out.y = lerp(this.y[i]!, this.y[j]!, t);
    out.z = lerp(this.z[i]!, this.z[j]!, t);
    out.heading = lerp(this.heading[i]!, this.heading[i + 1]!, t);
    out.grade = lerp(this.grade[i]!, this.grade[j]!, t);
    out.bank = lerp(this.bank[i]!, this.bank[j]!, t);
    out.curvature = lerp(this.curvature[i]!, this.curvature[j]!, t);
    return out;
  }

  /**
   * Closest point on the road. `hint` is the last known sample: the search then only
   * walks outward from it, which keeps a car on its own level of a switchback.
   */
  project(x: number, z: number, hint: number, out: Projection): Projection {
    let best = hint;
    if (hint < 0) {
      let d = Infinity;
      for (let i = 0; i < this.n; i++) {
        const q = this.distance2(i, x, z);
        if (q < d) {
          d = q;
          best = i;
        }
      }
    } else {
      let d = this.distance2(best, x, z);
      const origin = best;
      for (let k = 1; k <= 24; k++) {
        for (const i of [mod(origin + k, this.n), mod(origin - k, this.n)]) {
          const q = this.distance2(i, x, z);
          if (q < d) {
            d = q;
            best = i;
          }
        }
      }
    }
    const h0 = this.heading[best]!;
    const along = (x - this.x[best]!) * Math.sin(h0) + (z - this.z[best]!) * Math.cos(h0);
    const s = mod(best * this.step + clamp(along, -this.step, this.step), this.length);
    const c = this.sample(s, scratch);
    const lateral = (x - c.x) * Math.cos(c.heading) - (z - c.z) * Math.sin(c.heading);
    out.index = best;
    out.s = s;
    out.lateral = lateral;
    out.height = c.y + lateral * Math.sin(c.bank);
    out.heading = c.heading;
    out.grade = c.grade;
    out.bank = c.bank;
    out.curvature = c.curvature;
    return out;
  }

  /** World position `lateral` metres left of the centre line and `up` metres above the road. */
  place(s: number, lateral: number, up = 0): [number, number, number] {
    const c = this.sample(s, scratch);
    return [
      c.x + Math.cos(c.heading) * lateral,
      c.y + Math.sin(c.bank) * lateral + up,
      c.z - Math.sin(c.heading) * lateral,
    ];
  }

  /** Signed shortest distance from `a` to `b` along the loop. */
  gap(a: number, b: number): number {
    const d = mod(b - a, this.length);
    return d > this.length / 2 ? d - this.length : d;
  }

  inTunnel(s: number): boolean {
    const f = mod(s, this.length) / this.length;
    return this.def.tunnels.some(([a, b]) => f >= a && f <= b);
  }

  /** Share of the surface's normal grip at a point on the road. The road shader draws ice with the same formula. */
  gripAt(s: number, lateral: number): number {
    let ice = 0;
    for (const [at, side, halfLength, halfWidth] of this.ice) {
      const d = Math.hypot(this.gap(at, s) / halfLength, (lateral - side) / halfWidth);
      ice = Math.max(ice, smoothstep(1, 0.8, d));
    }
    return lerp(1, ICE_GRIP, ice);
  }

  private distance2(i: number, x: number, z: number): number {
    const dx = x - this.x[i]!;
    const dz = z - this.z[i]!;
    return dx * dx + dz * dz;
  }
}

const scratch = newTrackSample();

export function newTrackSample(): TrackSample {
  return { x: 0, y: 0, z: 0, heading: 0, grade: 0, bank: 0, curvature: 0 };
}

export function newProjection(): Projection {
  return { index: -1, s: 0, lateral: 0, height: 0, heading: 0, grade: 0, bank: 0, curvature: 0 };
}

type Point = [number, number, number];

function catmullRom(points: CourseDef['points'], perSegment: number): Point[] {
  const n = points.length;
  const out: Point[] = [];
  for (let i = 0; i < n; i++) {
    const p0 = points[mod(i - 1, n)]!;
    const p1 = points[i]!;
    const p2 = points[(i + 1) % n]!;
    const p3 = points[(i + 2) % n]!;
    for (let k = 0; k < perSegment; k++) {
      const t = k / perSegment;
      const axis = (a: 0 | 1 | 2): number =>
        0.5 *
        (2 * p1[a] +
          (p2[a] - p0[a]) * t +
          (2 * p0[a] - 5 * p1[a] + 4 * p2[a] - p3[a]) * t * t +
          (3 * p1[a] - p0[a] - 3 * p2[a] + p3[a]) * t * t * t);
      out.push([axis(0), axis(1), axis(2)]);
    }
  }
  return out;
}

/** Equal spacing along the closed loop, measured in the horizontal plane. */
function resample(points: readonly Point[], step: number): Point[] {
  const n = points.length;
  const at = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    const a = points[i]!;
    const b = points[(i + 1) % n]!;
    at[i + 1] = at[i]! + Math.hypot(b[0] - a[0], b[1] - a[1]);
  }
  const total = at[n]!;
  const count = Math.round(total / step);
  const out: Point[] = [];
  let i = 0;
  for (let k = 0; k < count; k++) {
    const s = (k / count) * total;
    while (at[i + 1]! <= s) i++;
    const t = (s - at[i]!) / (at[i + 1]! - at[i]!);
    const a = points[i]!;
    const b = points[(i + 1) % n]!;
    out.push([lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)]);
  }
  return out;
}

/** Gaussian low-pass around the loop; elevation uses its own, wider radius. */
function smoothLoop(points: readonly Point[], planRadius: number, heightRadius: number): Point[] {
  const n = points.length;
  const filter = (axis: 0 | 1 | 2, radius: number): Float64Array => {
    const out = new Float64Array(n);
    const reach = Math.ceil(radius * 3);
    let weight = 0;
    const kernel = new Float64Array(reach + 1);
    for (let k = 0; k <= reach; k++) {
      kernel[k] = Math.exp(-(k * k) / (2 * radius * radius));
      weight += k === 0 ? kernel[k]! : 2 * kernel[k]!;
    }
    for (let i = 0; i < n; i++) {
      let sum = points[i]![axis] * kernel[0]!;
      for (let k = 1; k <= reach; k++) {
        sum += (points[mod(i + k, n)]![axis] + points[mod(i - k, n)]![axis]) * kernel[k]!;
      }
      out[i] = sum / weight;
    }
    return out;
  };
  const x = filter(0, planRadius);
  const z = filter(1, planRadius);
  const y = filter(2, heightRadius);
  return points.map((_, i) => [x[i]!, z[i]!, y[i]!]);
}

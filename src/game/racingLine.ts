import { clamp, lerp, mod } from '../math';
import type { Track } from '../world/track';

/** Spacings solved in turn, metres: the coarse passes carry the line across whole corners. */
const LEVELS = [16, 8, 4];
const SWEEPS = 240;

export interface RacingLine {
  /** Offset from the centre line at each track sample, metres left. */
  lateral: Float64Array;
  /** Curvature of the path the car then follows, 1/m. */
  curvature: Float64Array;
}

/**
 * The path through the lap that bends least within `room` metres of the centre line:
 * wide entry, inside apex, wide exit. Minimises the summed squared curvature by
 * projected Gauss-Seidel, which converges because the problem is convex.
 */
export function racingLine(track: Track, room: number): RacingLine {
  let line: Float64Array = new Float64Array(1);
  for (const spacing of LEVELS) {
    const n = Math.round(track.length / spacing);
    const h2 = (track.length / n) ** 2;
    const road = Float64Array.from({ length: n }, (_, i) => at(track.curvature, i / n));
    const next = Float64Array.from({ length: n }, (_, i) => at(line, i / n));
    const bend = (i: number): number =>
      road[i]! + (next[(i + 1) % n]! - 2 * next[i]! + next[i === 0 ? n - 1 : i - 1]!) / h2;
    for (let sweep = 0; sweep < SWEEPS; sweep++) {
      for (let i = 0; i < n; i++) {
        const move = (-(bend(i === 0 ? n - 1 : i - 1) - 2 * bend(i) + bend((i + 1) % n)) * h2) / 6;
        next[i] = clamp(next[i]! + move, -room, room);
      }
    }
    line = next;
  }
  const { n, step } = track;
  const lateral = Float64Array.from({ length: n }, (_, i) => at(line, i / n));
  const curvature = new Float64Array(n);
  const reach = Math.max(1, Math.round(LEVELS.at(-1)! / step));
  for (let i = 0; i < n; i++) {
    const d = lateral[i]!;
    const k = track.curvature[i]!;
    const second = (lateral[(i + reach) % n]! - 2 * d + lateral[mod(i - reach, n)]!) / (reach * step) ** 2;
    curvature[i] = k / (1 - d * k) + second;
  }
  return { lateral, curvature };
}

/** Value of a closed, evenly spaced series at a fraction of the lap. */
function at(series: Float64Array, fraction: number): number {
  const f = fraction * series.length;
  const i = Math.floor(f);
  return lerp(series[i % series.length]!, series[(i + 1) % series.length]!, f - i);
}

import { describe, expect, it } from 'vitest';
import type { BufferGeometry } from 'three';
import { BodySurfaces, endCap, range, sheet } from '../cars/body';
import { CARS } from '../cars/catalog';

/** Share of a mesh's area whose front face points away from the car's core. */
function facingOut(g: BufferGeometry): number {
  const p = g.getAttribute('position');
  const index = g.getIndex()!;
  let out = 0;
  let total = 0;
  for (let i = 0; i < index.count; i += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => {
      const v = index.getX(i + k);
      return [p.getX(v), p.getY(v), p.getZ(v)] as const;
    }) as [readonly [number, number, number], readonly [number, number, number], readonly [number, number, number]];
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]] as const;
    const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]] as const;
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]] as const;
    const area = Math.hypot(...n);
    const centre = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3 - 0.45, 0] as const;
    total += area;
    if (n[0] * centre[0] + n[1] * centre[1] > -1e-9) out += area;
  }
  return out / total;
}

describe.each(CARS.map((c) => [c.name, c] as const))('%s bodywork', (_, car) => {
  const surfaces = new BodySurfaces(car);

  it('faces outward, so back-face culling keeps the panels', () => {
    expect(facingOut(sheet(surfaces.shell, surfaces.divisions(), range(-1, 1, 40)))).toBeGreaterThan(0.93);
    expect(facingOut(sheet(surfaces.cabin, range(0, 1, 30), range(-1, 1, 24)))).toBeGreaterThan(0.93);
    const mean = (g: BufferGeometry): number => {
      const n = g.getAttribute('normal');
      let sum = 0;
      for (let i = 0; i < n.count; i++) sum += n.getZ(i);
      return sum / n.count;
    };
    expect(mean(endCap(surfaces.shell, 0, 1))).toBeGreaterThan(0.5);
    expect(mean(endCap(surfaces.shell, 1, -1))).toBeLessThan(-0.5);
  });

  it('lifts trim off the surface it is cut from', () => {
    const at = (offset: number): number => sheet(surfaces.shell, [0.3, 0.31], [-0.05, 0, 0.05], offset).getAttribute('position').getY(1);
    expect(at(0.01) - at(0)).toBeCloseTo(0.01, 3);
  });
});

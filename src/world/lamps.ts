import { Color } from 'three';

export interface Lamp {
  x: number;
  y: number;
  z: number;
  color: Color;
  /** Luminous intensity in the scene's own units. */
  power: number;
}

const CELL = 24;
const REACH = 44;

/**
 * Every street and tunnel lamp on a course. Real-time lights would cost far too much,
 * so their light is evaluated once per vertex at load time and stored in the meshes.
 */
export class LampField {
  readonly lamps: Lamp[] = [];
  private readonly found: Lamp[] = [];
  private readonly grid = new Map<number, Lamp[]>();

  add(x: number, y: number, z: number, color: Color, power: number): void {
    const lamp = { x, y, z, color, power };
    this.lamps.push(lamp);
    const key = cellKey(Math.floor(x / CELL), Math.floor(z / CELL));
    const cell = this.grid.get(key);
    if (cell) cell.push(lamp);
    else this.grid.set(key, [lamp]);
  }

  /** The closest lamps in plan view, nearest first. The returned array is reused. */
  nearest(x: number, z: number, count: number): readonly Lamp[] {
    const found = this.found;
    found.length = 0;
    const distance = (l: Lamp): number => (l.x - x) ** 2 + (l.z - z) ** 2;
    const cx = Math.floor(x / CELL);
    const cz = Math.floor(z / CELL);
    for (let i = -2; i <= 2; i++) {
      for (let j = -2; j <= 2; j++) {
        for (const l of this.grid.get(cellKey(cx + i, cz + j)) ?? []) {
          const d = distance(l);
          let k = found.length;
          while (k > 0 && distance(found[k - 1]!) > d) k--;
          if (k >= count) continue;
          found.splice(k, 0, l);
          if (found.length > count) found.length = count;
        }
      }
    }
    return found;
  }

  /** Light arriving at a point; pass a zero normal for a surface facing every way. */
  light(x: number, y: number, z: number, nx: number, ny: number, nz: number, out: Color): Color {
    out.setRGB(0, 0, 0);
    const reach = Math.ceil(REACH / CELL);
    const cx = Math.floor(x / CELL);
    const cz = Math.floor(z / CELL);
    const facing = nx !== 0 || ny !== 0 || nz !== 0;
    for (let i = -reach; i <= reach; i++) {
      for (let j = -reach; j <= reach; j++) {
        const cell = this.grid.get(cellKey(cx + i, cz + j));
        if (!cell) continue;
        for (const l of cell) {
          const dx = l.x - x;
          const dy = l.y - y;
          const dz = l.z - z;
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 > REACH * REACH) continue;
          const d = Math.sqrt(d2);
          const incidence = facing ? 0.12 + 0.88 * Math.max((dx * nx + dy * ny + dz * nz) / d, 0) : 0.55;
          // Street lamps throw their light down, so little reaches anything above the head.
          const down = dy > 0 ? 1 : Math.max(0, 1 + dy * 0.35);
          const fade = 1 - d2 / (REACH * REACH);
          const e = (l.power * incidence * down * fade * fade) / (d2 + 6);
          out.r += l.color.r * e;
          out.g += l.color.g * e;
          out.b += l.color.b * e;
        }
      }
    }
    return out;
  }
}

const cellKey = (x: number, z: number): number => (x + 4096) * 8192 + (z + 4096);

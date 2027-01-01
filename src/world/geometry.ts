import { BoxGeometry, BufferGeometry, Color, Float32BufferAttribute, type Matrix4, InstancedBufferAttribute, InstancedMesh, type Material } from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { mod } from '../math';
import type { LampField } from './lamps';
import type { Track } from './track';

/** Cross-section points as [metres left of centre, metres above the road], listed left to right. */
export type Profile = readonly (readonly [number, number])[];

interface RibbonOptions {
  /** Keep a crease at every profile point instead of smoothing across it. */
  hard?: boolean;
  /** Per-vertex [lateral, distance, curb, tunnel] for the road shader. */
  road?: boolean;
  /** Heights are absolute world heights rather than relative to the road. */
  absolute?: boolean;
}

/** Sweeps a cross-section along samples `from` to `to` of the track and bakes lamp light into it. */
export function ribbon(
  track: Track, from: number, to: number, profile: Profile | ((index: number) => Profile), lamps: LampField, options: RibbonOptions = {},
): BufferGeometry {
  const rows = to - from + 1;
  const at = typeof profile === 'function' ? profile : (): Profile => profile;
  const columns = at(mod(from, track.n)).length;
  const strips = options.hard ? Array.from({ length: columns - 1 }, (_, k) => [k, k + 1]) : [Array.from({ length: columns }, (_, k) => k)];
  const across = strips.reduce((n, s) => n + s.length, 0);

  const position = new Float32Array(rows * across * 3);
  const uv = new Float32Array(rows * across * 2);
  const extra = options.road ? new Float32Array(rows * across * 4) : null;
  const index: number[] = [];
  let v = 0;
  for (let r = 0; r < rows; r++) {
    const i = mod(from + r, track.n);
    const p = at(i);
    const h = track.heading[i]!;
    const cos = Math.cos(h);
    const sin = Math.sin(h);
    const tilt = Math.sin(track.bank[i]!);
    let travelled = 0;
    const along: number[] = [0];
    for (let c = 1; c < p.length; c++) {
      travelled += Math.hypot(p[c]![0] - p[c - 1]![0], p[c]![1] - p[c - 1]![1]);
      along.push(travelled);
    }
    for (const strip of strips) {
      for (const c of strip) {
        const [lat, up] = p[c]!;
        position[v * 3] = track.x[i]! + cos * lat;
        position[v * 3 + 1] = options.absolute ? up : track.y[i]! + tilt * lat + up;
        position[v * 3 + 2] = track.z[i]! - sin * lat;
        uv[v * 2] = along[c]!;
        uv[v * 2 + 1] = (from + r) * track.step;
        if (extra) {
          extra[v * 4] = lat;
          extra[v * 4 + 1] = (from + r) * track.step;
          extra[v * 4 + 2] = track.curvature[i]!;
          extra[v * 4 + 3] = track.inTunnel(i * track.step) ? 1 : 0;
        }
        v++;
      }
    }
    if (r === rows - 1) break;
    let base = r * across;
    for (const strip of strips) {
      for (let c = 0; c < strip.length - 1; c++) {
        const a = base + c;
        const b = a + across;
        index.push(a, a + 1, b, a + 1, b + 1, b);
      }
      base += strip.length;
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(position, 3));
  g.setAttribute('uv', new Float32BufferAttribute(uv, 2));
  if (extra) g.setAttribute('aRoad', new Float32BufferAttribute(extra, 4));
  g.setIndex(index);
  g.computeVertexNormals();
  bakeLight(g, lamps);
  return g;
}

/** Stores lamp light per vertex in `aLight`. */
export function bakeLight(g: BufferGeometry, lamps: LampField): void {
  const p = g.getAttribute('position');
  const n = g.getAttribute('normal');
  const light = new Float32Array(p.count * 3);
  const c = new Color();
  for (let i = 0; i < p.count; i++) {
    lamps.light(p.getX(i), p.getY(i), p.getZ(i), n.getX(i), n.getY(i), n.getZ(i), c);
    light[i * 3] = c.r;
    light[i * 3 + 1] = c.g;
    light[i * 3 + 2] = c.b;
  }
  g.setAttribute('aLight', new Float32BufferAttribute(light, 3));
}

/** Instances split into spatial tiles, so the ones out of view are culled. */
export function instanceTiles(
  geometry: BufferGeometry, material: Material, transforms: readonly Matrix4[], tile: number, lamps: LampField | null,
  lightHeight = 1,
): InstancedMesh[] {
  const tiles = new Map<string, Matrix4[]>();
  for (const m of transforms) {
    const key = `${Math.floor(m.elements[12]! / tile)}:${Math.floor(m.elements[14]! / tile)}`;
    const list = tiles.get(key);
    if (list) list.push(m);
    else tiles.set(key, [m]);
  }
  const c = new Color();
  return [...tiles.values()].map((list) => {
    const g = lamps ? geometry.clone() : geometry;
    const mesh = new InstancedMesh(g, material, list.length);
    const light = new Float32Array(list.length * 3);
    list.forEach((m, i) => {
      mesh.setMatrixAt(i, m);
      if (!lamps) return;
      const e = m.elements;
      lamps.light(e[12]!, e[13]! + lightHeight, e[14]!, 0, 0, 0, c);
      light[i * 3] = c.r;
      light[i * 3 + 1] = c.g;
      light[i * 3 + 2] = c.b;
    });
    if (lamps) g.setAttribute('aLight', new InstancedBufferAttribute(light, 3));
    mesh.computeBoundingSphere();
    return mesh;
  });
}

/** Box centred at (x, y, z), ready to merge. */
export function box(w: number, h: number, d: number, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0): BufferGeometry {
  const g = new BoxGeometry(w, h, d);
  if (rx) g.rotateX(rx);
  if (ry) g.rotateY(ry);
  if (rz) g.rotateZ(rz);
  return g.translate(x, y, z);
}

export function merge(parts: BufferGeometry[]): BufferGeometry {
  // Mixed inputs: some primitives are indexed and some are not.
  const plain = parts.map((p) => (p.index ? p.toNonIndexed() : p));
  const out = mergeGeometries(plain, false);
  if (!out) throw new Error('Geometries have different attributes');
  return out;
}

/** Moves geometry into world space by a transform and bakes lamp light there. */
export function placeLit(g: BufferGeometry, m: Matrix4, lamps: LampField): BufferGeometry {
  g.applyMatrix4(m);
  bakeLight(g, lamps);
  return g;
}


import {
  BoxGeometry, BufferGeometry, Color, ConeGeometry, CylinderGeometry, DoubleSide, Euler, Float32BufferAttribute, Group,
  InstancedBufferAttribute, InstancedMesh, Matrix4, Mesh, MeshStandardMaterial, PlaneGeometry, Quaternion, ShapeUtils, Vector2, Vector3,
  type CanvasTexture, type Texture,
} from 'three';
import { SIGN_FONT, canvasTexture } from '../render/textures';
import { LAYER_GROUND } from '../render/uniforms';
import { mod } from '../math';
import { box, instanceTiles, merge, placeLit, ribbon, type Profile } from './geometry';
import type { LampField } from './lamps';
import { beamMaterial, glowMaterial, lampLit, reflectorMaterial, towerMaterial } from './materials';
import { newTrackSample, type Track } from './track';

const CHUNK = 50;
const scratch = newTrackSample();
const UP = new Vector3(0, 1, 0);

/** Transform for an object standing beside the road, its +Z along the road. */
export function roadside(track: Track, s: number, lateral: number, up = 0, turn = 0, scale = 1): Matrix4 {
  const [x, y, z] = track.place(s, lateral, up);
  const h = track.sample(s, scratch).heading;
  return new Matrix4().compose(
    new Vector3(x, y, z), new Quaternion().setFromAxisAngle(UP, h + turn), new Vector3(scale, scale, scale),
  );
}

/** Calls back with consecutive sample ranges that together cover the loop. */
export function forChunks(track: Track, run: (from: number, to: number) => void): void {
  for (let i = 0; i < track.n; i += CHUNK) run(i, Math.min(i + CHUNK, track.n));
}

/** Sample ranges of each tunnel. */
export function tunnelRanges(track: Track): [number, number][] {
  return track.def.tunnels.map(([a, b]) => [Math.round(a * track.n), Math.round(b * track.n)]);
}

const STEEL = new Color(0x8d9398);

/** W-beam barrier, its posts and the amber reflectors on top. */
export function guardrails(track: Track, lamps: LampField, group: Group): void {
  const r = track.railOffset;
  const beam = (side: number): Profile => {
    const points: [number, number][] = [
      [r + 0.03, 0.76], [r - 0.045, 0.71], [r - 0.045, 0.66], [r + 0.02, 0.6], [r - 0.045, 0.54], [r - 0.045, 0.49], [r + 0.03, 0.44],
    ];
    return side > 0 ? points : points.map(([a, b]) => [-a, b]);
  };
  const metal = lampLit({ color: STEEL, metalness: 0.55, roughness: 0.42, side: DoubleSide });
  forChunks(track, (a, b) => {
    group.add(new Mesh(merge([ribbon(track, a, b, beam(1), lamps), ribbon(track, a, b, beam(-1), lamps)]), metal));
  });
  const posts: Matrix4[] = [];
  const reflectors: Matrix4[] = [];
  const count = Math.floor(track.length / 4);
  for (let i = 0; i < count; i++) {
    const s = (i / count) * track.length;
    for (const side of [1, -1]) {
      posts.push(roadside(track, s, side * (r + 0.1)));
      if (i % 3 === 0) reflectors.push(roadside(track, s, side * (r + 0.02), 0.83));
    }
  }
  for (const m of instanceTiles(box(0.11, 1, 0.13, 0, 0.3, 0), metal, posts, 120, lamps, 0.5)) group.add(m);
  for (const m of instanceTiles(new BoxGeometry(0.1, 0.12, 0.04), reflectorMaterial(), reflectors, 160, null)) group.add(m);
}

const arrowTexture = (flip: boolean): CanvasTexture =>
  canvasTexture(128, 128, (g, w, h) => {
    g.fillStyle = '#d9480f';
    g.fillRect(0, 0, w, h);
    g.fillStyle = '#fff4d6';
    if (flip) {
      g.translate(w, 0);
      g.scale(-1, 1);
    }
    g.beginPath();
    for (const [x, y] of [[22, 12], [62, 12], [108, 64], [62, 116], [22, 116], [68, 64]] as const) g.lineTo(x, y);
    g.fill();
  });

/** Chevron boards on the outside of tight bends. */
export function chevrons(track: Track, group: Group): void {
  const sets: [Matrix4[], Matrix4[]] = [[], []];
  for (let s = 0; s < track.length; s += 9) {
    const k = track.sample(s, scratch).curvature;
    if (Math.abs(k) < 1 / 70 || track.inTunnel(s)) continue;
    const outside = k > 0 ? -1 : 1;
    sets[k > 0 ? 0 : 1].push(roadside(track, s, outside * (track.railOffset + 0.5), 1.25, Math.PI + outside * 0.25));
  }
  // Seen from the driver's seat the board faces back along the road, so left is +X flipped.
  sets.forEach((list, i) => {
    if (list.length === 0) return;
    const map = arrowTexture(i === 0);
    const material = new MeshStandardMaterial({ map, emissive: 0xffffff, emissiveMap: map, emissiveIntensity: 0.55, roughness: 0.6, side: DoubleSide });
    for (const m of instanceTiles(new PlaneGeometry(0.85, 0.85), material, list, 160, null)) group.add(m);
  });
}

export interface LampStyle {
  spacing: number;
  height: number;
  reach: number;
  colors: readonly number[];
  power: number;
  /** Both sides of the road instead of alternating. */
  pairs: boolean;
}

/** Decides lamp positions and registers their light. Call before any geometry is baked. */
export function layLamps(track: Track, style: LampStyle, lamps: LampField): LampPlan {
  const plan: LampPlan = { poles: [], heads: [], tints: [], tubes: [], tubeTints: [], style };
  const count = Math.round(track.length / style.spacing);
  for (let i = 0; i < count; i++) {
    const s = ((i + 0.5) / count) * track.length;
    if (track.inTunnel(s)) continue;
    const k = track.sample(s, scratch).curvature;
    const sides = style.pairs ? [1, -1] : [Math.abs(k) > 0.008 ? -Math.sign(k) : i % 2 === 0 ? 1 : -1];
    for (const side of sides) {
      const color = new Color(style.colors[(style.pairs ? i + (side > 0 ? 0 : 1) : i) % style.colors.length]!);
      const stand = side * (track.railOffset + 0.75);
      plan.poles.push(roadside(track, s, stand, 0, side > 0 ? 0 : Math.PI));
      const over = side * (track.railOffset + 0.75 - style.reach);
      plan.heads.push(roadside(track, s, over, style.height));
      plan.tints.push(color);
      const [x, y, z] = track.place(s, over, style.height);
      lamps.add(x, y, z, color, style.power);
    }
  }
  const sodium = new Color(0xff8a2b);
  const spacing = 10;
  for (let s = 0; s < track.length; s += spacing) {
    if (!track.inTunnel(s)) continue;
    for (const side of [1, -1]) {
      const lateral = side * (track.def.halfWidth - 0.7);
      plan.tubes.push(roadside(track, s, lateral, 5.05));
      plan.tubeTints.push(sodium);
      const [x, y, z] = track.place(s, lateral, 4.9);
      lamps.add(x, y, z, sodium, 30);
    }
  }
  return plan;
}

export interface LampPlan {
  poles: Matrix4[];
  heads: Matrix4[];
  tints: Color[];
  tubes: Matrix4[];
  tubeTints: Color[];
  style: LampStyle;
}

export function buildLamps(plan: LampPlan, lamps: LampField, group: Group): void {
  const { height, reach } = plan.style;
  const pole = merge([
    new CylinderGeometry(0.06, 0.1, height + 0.15, 8).translate(0, height / 2, 0),
    // Local -X points from a left-hand pole toward the road.
    box(reach, 0.07, 0.09, -reach / 2, height + 0.16, 0),
    box(0.9, 0.12, 0.3, -reach, height + 0.12, 0),
  ]);
  const metal = lampLit({ color: 0x5c6268, metalness: 0.5, roughness: 0.5 });
  for (const m of instanceTiles(pole, metal, plan.poles, 200, lamps, 2)) group.add(m);
  addTinted(group, new BoxGeometry(0.74, 0.07, 0.24), glowMaterial(0xffffff, 14), plan.heads, plan.tints);
  const cone = new ConeGeometry(3.4, height, 24, 1, true).translate(0, -height / 2, 0);
  const shafts = addTinted(group, cone, beamMaterial(0xffffff, 0.2, true), plan.heads, plan.tints);
  shafts.renderOrder = 6;
  if (plan.tubes.length > 0) {
    addTinted(group, new BoxGeometry(0.22, 0.1, 2.6), glowMaterial(0xffffff, 9, false), plan.tubes, plan.tubeTints);
  }
}

function addTinted(
  group: Group, g: BufferGeometry, material: ReturnType<typeof glowMaterial>, at: readonly Matrix4[], tints: readonly Color[],
): InstancedMesh {
  const mesh = new InstancedMesh(g, material, at.length);
  at.forEach((m, i) => {
    mesh.setMatrixAt(i, m);
    mesh.setColorAt(i, tints[i]!);
  });
  mesh.frustumCulled = false;
  group.add(mesh);
  return mesh;
}

/** Concrete tube over each tunnel section, with tiled walls and lit portals. */
export function tunnels(track: Track, lamps: LampField, group: Group): void {
  const w = track.railOffset + 0.55;
  const arch: [number, number][] = [[w, -0.3], [w, 1.2], [w, 3.6]];
  const steps = 12;
  for (let i = 1; i < steps; i++) {
    const a = (i / steps) * Math.PI;
    arch.push([Math.cos(a) * w, 3.6 + Math.sin(a) * 3]);
  }
  arch.push([-w, 3.6], [-w, 1.2], [-w, -0.3]);
  const outer = arch.map(([x, y]): [number, number] => [x * 1.14, y <= 3.6 ? y : 3.6 + (y - 3.6) * 1.35 + 0.3]);
  const inside = lampLit({ color: 0x8d8a84, roughness: 0.62, side: DoubleSide });
  const shell = lampLit({ color: 0x4f5250, roughness: 0.95, side: DoubleSide });
  const stripe = glowMaterial(0xff6a1a, 1.6, false);
  stripe.side = DoubleSide;
  for (const [from, to] of tunnelRanges(track)) {
    for (let a = from; a < to; a += CHUNK) {
      const b = Math.min(a + CHUNK, to);
      group.add(new Mesh(ribbon(track, a, b, arch, lamps), inside));
      group.add(new Mesh(ribbon(track, a, b, outer, lamps), shell));
      for (const side of [1, -1]) {
        const g = ribbon(track, a, b, [[side * (w - 0.02), 1.32], [side * (w - 0.02), 1.2]], lamps);
        group.add(new Mesh(g, stripe));
      }
    }
    for (const index of [from, to]) group.add(new Mesh(portal(track, index, arch, outer, lamps), shell));
  }
}

function portal(track: Track, index: number, inner: Profile, outer: Profile, lamps: LampField): BufferGeometry {
  const position: number[] = [];
  const indices: number[] = [];
  const s = mod(index, track.n) * track.step;
  inner.forEach((p, i) => {
    const q = outer[i]!;
    position.push(...track.place(s, p[0], p[1]), ...track.place(s, q[0] * 1.05, q[1] + (q[1] > 1 ? 0.5 : 0)));
    if (i > 0) {
      const b = i * 2;
      indices.push(b - 2, b - 1, b, b - 1, b + 1, b);
    }
  });
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(position, 3));
  g.setAttribute('uv', new Float32BufferAttribute(new Float32Array((position.length / 3) * 2), 2));
  g.setIndex(indices);
  g.computeVertexNormals();
  return placeLit(g, new Matrix4(), lamps);
}

interface SignText {
  main: string;
  sub: string;
  distance?: string;
}

function signTexture(text: SignText, color: string): CanvasTexture {
  return canvasTexture(1024, 384, (g, w, h) => {
    g.fillStyle = color;
    g.fillRect(0, 0, w, h);
    g.strokeStyle = '#f4f6f2';
    g.lineWidth = 9;
    g.beginPath();
    g.roundRect(16, 16, w - 32, h - 32, 26);
    g.stroke();
    g.fillStyle = '#f4f6f2';
    g.textBaseline = 'alphabetic';
    g.font = `700 168px ${SIGN_FONT}`;
    g.fillText(text.main, 70, 210, 560);
    g.font = `600 62px ${SIGN_FONT}`;
    g.fillText(text.sub, 74, 312, 600);
    if (text.distance) {
      g.textAlign = 'right';
      g.font = `700 150px ${SIGN_FONT}`;
      g.fillText(text.distance, w - 120, 214);
      g.font = `600 62px ${SIGN_FONT}`;
      g.fillText('km', w - 62, 214);
    }
    g.textAlign = 'right';
    g.font = `700 120px ${SIGN_FONT}`;
    g.fillText('↑', w - 70, 330);
  });
}

/** Steel frame over the whole road, carrying a lit direction sign. */
export function gantry(track: Track, s: number, text: SignText, color: string, lamps: LampField, group: Group): void {
  const r = track.railOffset + 0.9;
  const steel = lampLit({ color: 0x70777c, metalness: 0.5, roughness: 0.5 });
  const parts = [
    new CylinderGeometry(0.16, 0.2, 7.6, 10).translate(r, 3.4, 0),
    new CylinderGeometry(0.16, 0.2, 7.6, 10).translate(-r, 3.4, 0),
    box(r * 2 + 0.6, 0.14, 0.14, 0, 7.1, 0.24), box(r * 2 + 0.6, 0.14, 0.14, 0, 6.2, 0.24),
  ];
  const bays = Math.round(r);
  for (let i = 0; i < bays; i++) {
    const x = -r + ((i + 0.5) / bays) * r * 2;
    parts.push(box(0.06, 1.24, 0.06, x, 6.65, 0.24, 0, 0, i % 2 === 0 ? 0.8 : -0.8));
  }
  const at = roadside(track, s, 0);
  group.add(new Mesh(placeLit(merge(parts), at, lamps), steel));

  const map = signTexture(text, color);
  const panel = new Mesh(
    new PlaneGeometry(6.4, 2.4),
    new MeshStandardMaterial({ map, emissive: 0xffffff, emissiveMap: map, emissiveIntensity: 0.7, roughness: 0.5 }),
  );
  panel.applyMatrix4(at);
  panel.translateY(6.5);
  panel.rotateY(Math.PI);
  panel.translateZ(0.02);
  group.add(panel);
  const back = new Mesh(new BoxGeometry(6.5, 2.5, 0.08), new MeshStandardMaterial({ color: 0x4a4f53, metalness: 0.4, roughness: 0.6 }));
  back.applyMatrix4(at);
  back.translateY(6.5);
  back.translateZ(0.08);
  group.add(back);
}

/** Start line: chequered band on a frame, with light bars that mark it from afar. */
export function startGate(track: Track, kanji: string, lamps: LampField, group: Group): void {
  const s = 24;
  const r = track.railOffset + 0.7;
  const at = roadside(track, s, 0);
  const frame = merge([box(0.34, 6.4, 0.34, r, 3.1, 0), box(0.34, 6.4, 0.34, -r, 3.1, 0), box(r * 2 + 0.34, 1.3, 0.3, 0, 6.4, 0)]);
  group.add(new Mesh(placeLit(frame, at, lamps), lampLit({ color: 0x15171a, roughness: 0.5, metalness: 0.4 })));
  const map = canvasTexture(2048, 180, (g, w, h) => {
    g.fillStyle = '#0c0d10';
    g.fillRect(0, 0, w, h);
    const q = h / 4;
    for (let x = 0; x < w; x += q) {
      for (const row of [0, 3]) {
        g.fillStyle = (Math.round(x / q) + row) % 2 === 0 ? '#f3efe6' : '#0c0d10';
        g.fillRect(x, row * q, q, q);
      }
    }
    g.fillStyle = '#0c0d10';
    g.fillRect(w * 0.27, 0, w * 0.46, h);
    g.fillStyle = '#ffb03b';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.font = `800 118px ${SIGN_FONT}`;
    g.fillText(`${kanji}  NIGHTFALL`, w / 2, h / 2 + 6, w * 0.44);
  });
  const panel = new Mesh(
    new PlaneGeometry(r * 2, 1.15),
    new MeshStandardMaterial({ map, emissive: 0xffffff, emissiveMap: map, emissiveIntensity: 1.5, roughness: 0.6, side: DoubleSide }),
  );
  panel.applyMatrix4(at);
  panel.translateY(6.4);
  panel.rotateY(Math.PI);
  panel.translateZ(0.17);
  group.add(panel);
  const bars = merge([
    box(0.07, 5.2, 0.07, r - 0.2, 2.9, -0.2), box(0.07, 5.2, 0.07, -r + 0.2, 2.9, -0.2), box(r * 2 - 0.5, 0.07, 0.07, 0, 5.68, -0.2),
  ]);
  bars.applyMatrix4(at);
  group.add(new Mesh(bars, glowMaterial(0xff3d14, 5, false)));
}

/** Vermilion gate that spans the road. */
export function torii(track: Track, s: number, lamps: LampField, group: Group): void {
  const r = track.railOffset + 1.3;
  const at = roadside(track, s, 0);
  const column = (x: number): BufferGeometry => new CylinderGeometry(0.34, 0.42, 9, 20).translate(x, 4.2, 0);
  const red = merge([
    column(r), column(-r), box(r * 2 + 2.2, 0.5, 0.42, 0, 7.1, 0), box(0.4, 1.3, 0.3, 0, 7.9, 0),
  ]);
  const lintel = new BoxGeometry(r * 2 + 5, 0.62, 0.8, 24, 1, 1);
  const p = lintel.getAttribute('position');
  for (let i = 0; i < p.count; i++) p.setY(i, p.getY(i) + 8.85 + (p.getX(i) / (r + 2.5)) ** 2 * 0.75);
  lintel.computeVertexNormals();
  const cap = lintel.clone().translate(0, 0.42, 0).scale(1.02, 1, 1.25);
  const warm = new Color(0xffa25a);
  for (const side of [1, -1]) {
    const [lx, ly, lz] = track.place(s - 2.5, side * (r + 0.4), 0.8);
    lamps.add(lx, ly, lz, warm, 26);
  }
  group.add(new Mesh(placeLit(merge([red, lintel]), at, lamps), lampLit({ color: 0xc8321a, roughness: 0.45 })));
  group.add(new Mesh(placeLit(merge([cap]), at, lamps), lampLit({ color: 0x15100e, roughness: 0.6 })));
}

/** Drinks machines glowing beside the road. */
export function vendingMachine(): Group {
  const g = new Group();
  const hues = ['#d83a2b', '#2b66d8', '#e8e6df'];
  hues.forEach((hue, i) => {
    const map = canvasTexture(256, 480, (c, w, h) => {
      c.fillStyle = hue;
      c.fillRect(0, 0, w, h);
      c.fillStyle = '#eef6ff';
      c.fillRect(18, 26, w - 36, 240);
      const cans = ['#d23b2f', '#1f7a4d', '#f0b429', '#2c5fb3', '#f5f5f0', '#7a3b1d'];
      for (let row = 0; row < 3; row++) {
        for (let k = 0; k < 7; k++) {
          c.fillStyle = cans[(row * 3 + k * 5 + i) % cans.length]!;
          c.fillRect(30 + k * 29, 40 + row * 76, 19, 48);
          c.fillStyle = '#9fd0ff';
          c.fillRect(30 + k * 29, 94 + row * 76, 19, 7);
        }
      }
      c.fillStyle = '#11151c';
      c.fillRect(w - 78, 290, 52, 96);
      c.fillRect(26, 404, 150, 42);
      c.fillStyle = '#7dffb0';
      c.fillRect(w - 70, 300, 36, 14);
    });
    const side = new MeshStandardMaterial({ color: hue, roughness: 0.4 });
    const front = new MeshStandardMaterial({ map, emissive: 0xffffff, emissiveMap: map, emissiveIntensity: 1.5, roughness: 0.3 });
    const m = new Mesh(new BoxGeometry(1.05, 1.9, 0.75), [side, side, side, side, front, side]);
    m.position.set((i - 1) * 1.14, 0.95, 0);
    m.castShadow = true;
    g.add(m);
  });
  return g;
}

export interface TowerPlace {
  x: number;
  z: number;
  base: number;
  width: number;
  depth: number;
  height: number;
  turn: number;
  lit: number;
}

export function towers(places: readonly TowerPlace[], haze: number, random: () => number): InstancedMesh {
  const g = new BoxGeometry(1, 1, 1);
  const data = new Float32Array(places.length * 4);
  const mesh = new InstancedMesh(g, towerMaterial(haze), places.length);
  const m = new Matrix4();
  places.forEach((t, i) => {
    m.compose(
      new Vector3(t.x, t.base + t.height / 2, t.z), new Quaternion().setFromEuler(new Euler(0, t.turn, 0)),
      new Vector3(t.width, t.height, t.depth),
    );
    mesh.setMatrixAt(i, m);
    data.set([random(), t.lit, random(), random()], i * 4);
  });
  g.setAttribute('aTower', new InstancedBufferAttribute(data, 4));
  mesh.frustumCulled = false;
  return mesh;
}

/** Filled outline of the loop, for the ground inside it. */
export function loopFill(track: Track, y: number): BufferGeometry {
  const outline: Vector2[] = [];
  for (let i = 0; i < track.n; i += 8) outline.push(new Vector2(track.x[i]!, track.z[i]!));
  const faces = ShapeUtils.triangulateShape(outline, []);
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(outline.flatMap((p) => [p.x, y, p.y]), 3));
  g.setIndex(faces.flatMap(([a, b, c]) => [a!, c!, b!]));
  g.computeVertexNormals();
  return g;
}

/** Puts ground geometry on the layer the wet-road mirror skips. */
export function asGround<T extends Mesh>(mesh: T): T {
  mesh.layers.set(LAYER_GROUND);
  mesh.receiveShadow = true;
  return mesh;
}

export function disposeGroup(group: Group): void {
  const seen = new Set<Texture>();
  group.traverse((o) => {
    if (!(o instanceof Mesh)) return;
    (o.geometry as BufferGeometry).dispose();
    if (o instanceof InstancedMesh) o.dispose();
    for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
      const map = (m as MeshStandardMaterial).map;
      if (map && !map.userData.keep && !seen.has(map)) {
        seen.add(map);
        map.dispose();
      }
      m.dispose();
    }
  });
}

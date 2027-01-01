import {
  AdditiveBlending, BufferGeometry, Color, CylinderGeometry, DoubleSide, Float32BufferAttribute, Group, InstancedMesh,
  Matrix4, Mesh, PlaneGeometry, Points, Quaternion, ShaderMaterial, Vector3, type MeshStandardMaterial, type Object3D,
} from 'three';
import { TAU, clamp, lerp, mod, noise2, rng, smoothstep } from '../math';
import { FOG_GLSL, HASH_GLSL, fogUniforms, shared } from '../render/uniforms';
import { snowyPine, textures } from '../render/textures';
import type { QualitySettings } from '../render/quality';
import type { Cone } from '../game/session';
import { box, instanceTiles, merge, placeLit, ribbon, type Profile } from './geometry';
import { LampField } from './lamps';
import { glowMaterial, lampLit, roadMaterial } from './materials';
import {
  asGround, buildLamps, chevrons, disposeGroup, forChunks, gantry, guardrails, layLamps, loopFill, roadside, startGate, torii, towers,
  tunnels, vendingMachine, type LampStyle, type TowerPlace,
} from './props';
import type { Track } from './track';

const TOUGE_LAMPS: LampStyle = { spacing: 52, height: 7.2, reach: 2.6, colors: [0xff9440, 0xff9440, 0xffe2b8, 0xff9440, 0xbfe0ff], power: 210, pairs: false };
/** Warm sodium light only, closer together: it has to carry through falling snow. */
const WINTER_LAMPS: LampStyle = { ...TOUGE_LAMPS, spacing: 46, colors: [0xff9440, 0xffa04c, 0xff8a34], power: 120 };
const HIGHWAY_LAMPS: LampStyle = { spacing: 44, height: 9.5, reach: 3.4, colors: [0xff9238, 0x49d6ff], power: 300, pairs: true };

/** A course built around its track: road, roadside, scenery and the baked light between them. */
export class World {
  readonly group = new Group();
  readonly lamps = new LampField();
  private readonly cones: InstancedMesh | null = null;
  private readonly spinners: Object3D[] = [];
  private readonly thinned: { mesh: InstancedMesh; full: number }[] = [];

  constructor(readonly track: Track, cones: readonly Cone[], quality: QualitySettings) {
    const style = track.def.winter ? WINTER_LAMPS : track.def.kind === 'touge' ? TOUGE_LAMPS : HIGHWAY_LAMPS;
    const plan = layLamps(track, style, this.lamps);
    if (track.def.kind === 'touge') this.buildMountain();
    else this.buildExpressway();
    this.buildRoad();
    buildLamps(plan, this.lamps, this.group);
    tunnels(track, this.lamps, this.group);
    startGate(track, track.def.kanji, this.lamps, this.group);
    if (cones.length > 0) {
      this.cones = this.buildCones(cones.length);
      this.group.add(this.cones);
    }
    this.setScenery(quality.scenery);
  }

  setScenery(share: number): void {
    for (const { mesh, full } of this.thinned) mesh.count = Math.max(1, Math.round(full * share));
  }

  update(dt: number, cones: readonly Cone[]): void {
    for (const s of this.spinners) s.rotation.z += dt * 0.05;
    if (!this.cones) return;
    cones.forEach((c, i) => {
      const standing = c.down > 0 ? Math.max(0, 1 - (6 - c.down) * 6) : 1;
      const k = Math.max(standing, 0.001) * (c.clipped ? 1.25 : 1);
      scratch.makeScale(k, k, k).setPosition(c.x, c.y, c.z);
      this.cones!.setMatrixAt(i, scratch);
    });
    this.cones.instanceMatrix.needsUpdate = true;
  }

  /** Lamp light at a point near the ground, for cars and smoke. */
  lightAt(x: number, y: number, z: number, out: Color): Color {
    this.lamps.light(x, y + 1, z, 0, 0, 0, out);
    return out.multiplyScalar(shared.uLampGain.value);
  }

  dispose(): void {
    disposeGroup(this.group);
  }

  private buildRoad(): void {
    const { track } = this;
    const edge = track.railOffset + 0.5;
    const columns = track.def.kind === 'touge' ? 12 : 18;
    const profile: [number, number][] = Array.from({ length: columns + 1 }, (_, i) => [edge - (i / columns) * 2 * edge, 0]);
    const material = roadMaterial({
      halfWidth: track.def.halfWidth, highway: track.def.kind === 'highway', ice: track.def.winter ? track.ice : undefined,
    });
    forChunks(track, (a, b) => this.group.add(asGround(new Mesh(ribbon(track, a, b, profile, this.lamps, { road: true }), material))));
  }

  private buildMountain(): void {
    const { track, group, lamps } = this;
    guardrails(track, lamps, group);
    chevrons(track, group);
    torii(track, 190, lamps, group);
    const signs: [number, string, string, string, string][] = track.def.winter
      ? [[470, '秋名山', 'Mt. Akina', '4', '#0b5a3c'], [track.length * 0.5, '榛名湖', 'Lake Haruna', '6', '#0b5a3c'], [track.length * 0.9, '渋川', 'Shibukawa', '11', '#123f8a']]
      : [[470, '箱根峠', 'Hakone Pass', '4', '#0b5a3c'], [track.length * 0.5, '芦ノ湖', 'Lake Ashi', '7', '#0b5a3c'], [track.length * 0.84, '小田原', 'Odawara', '12', '#123f8a']];
    for (const [s, main, sub, distance, color] of signs) gantry(track, s, { main, sub, distance }, color, lamps, group);

    const ground = new Ground(track);
    // Shoulder: blends the road edge into the hillside.
    const r = track.railOffset;
    const offsets = [0.35, 1.4, 3.5, 7, 12, 18];
    const earth = lampLit({ color: track.def.winter ? 0xa9b6cb : 0x1c2117, roughness: 1 });
    const skirt = (side: number) => (i: number): Profile => {
      const h = track.heading[i]!;
      const tilt = Math.sin(track.bank[i]!);
      const row = offsets.map((o, k): [number, number] => {
        const lat = side * (r + o);
        const roadY = track.y[i]! + tilt * side * r - 0.06;
        const x = track.x[i]! + Math.cos(h) * lat;
        const z = track.z[i]! - Math.sin(h) * lat;
        const t = smoothstep(0.35, 15, o);
        return [lat, lerp(roadY, ground.height(x, z), t) - (k === offsets.length - 1 ? 3 : 0)];
      });
      return side > 0 ? row.reverse() : row;
    };
    forChunks(track, (a, b) => {
      for (const side of [1, -1]) {
        group.add(asGround(new Mesh(ribbon(track, a, b, skirt(side), lamps, { absolute: true }), earth)));
      }
    });
    group.add(asGround(new Mesh(ground.mesh(lamps), earth)));
    this.plantTrees(ground);

    const stops = [[120, 1], [track.length * 0.43, -1]] as const;
    if (track.def.winter) this.snowbanks(earth, stops);
    for (const [s, side] of stops) {
      const machines = vendingMachine();
      machines.applyMatrix4(roadside(track, s, side * (r + 1.7), 0, side > 0 ? -Math.PI / 2 : Math.PI / 2));
      group.add(machines);
      const [x, y, z] = track.place(s, side * (r + 0.9), 1.3);
      lamps.add(x, y, z, new Color(0xd8ebff), 9);
    }
    this.distantCity();
    this.ridges();
  }

  /** Ploughed snow: a low berm inside each guardrail and a lumpy bank behind it, open at the vending machines. */
  private snowbanks(snow: MeshStandardMaterial, stops: readonly (readonly [number, number])[]): void {
    const { track, group, lamps } = this;
    const r = track.railOffset;
    const bank = (side: number) => (i: number): Profile => {
      const s = i * track.step;
      const open = Math.max(0, ...stops.map(([at, where]) => (where === side ? smoothstep(9, 5, Math.abs(track.gap(at, s))) : 0)));
      const lump = noise2(s * 0.09, side * 7) * 0.55 + noise2(s * 0.31, side * 19) * 0.3;
      const high = track.inTunnel(s) ? -0.4 : (0.4 + lump * 0.5) * (1 - open) - open * 0.2;
      const low = track.inTunnel(s) ? -0.4 : 0.05 + lump * 0.16;
      const row: [number, number][] = [
        [r - 0.75, -0.05], [r - 0.35, low], [r + 0.02, low + 0.06], [r + 0.1, high * 0.72], [r + 0.5, high], [r + 1.1, high * 0.92], [r + 2.1, -0.1],
      ];
      return side > 0 ? row.reverse() : row.map(([a, b]): [number, number] => [-a, b]);
    };
    forChunks(track, (a, b) => {
      for (const side of [1, -1]) group.add(asGround(new Mesh(ribbon(track, a, b, bank(side), lamps), snow)));
    });
  }

  private plantTrees(ground: Ground): void {
    const { track, lamps, group } = this;
    const random = rng(404);
    const at: Matrix4[] = [];
    const turn = new Quaternion();
    const up = new Vector3(0, 1, 0);
    for (let k = 0; k < 11000 && at.length < 5600; k++) {
      const i = Math.floor(random() * track.n);
      const side = random() < 0.5 ? 1 : -1;
      const lat = side * (track.railOffset + 3.4 + random() ** 1.7 * 95);
      const h = track.heading[i]!;
      const x = track.x[i]! + Math.cos(h) * lat;
      const z = track.z[i]! - Math.sin(h) * lat;
      const d = ground.distance(x, z);
      if (d < track.railOffset + 3) continue;
      // Clearings open the view on the valley side.
      if (noise2(x * 0.012 + 40, z * 0.012) < 0.34) continue;
      const size = lerp(7, 15, random()) * lerp(0.75, 1, smoothstep(8, 30, d));
      turn.setFromAxisAngle(up, random() * TAU);
      const y = d < 24 ? Math.min(ground.height(x, z), track.y[i]! + 6) : ground.height(x, z);
      at.push(new Matrix4().compose(new Vector3(x, y - 0.9, z), turn, new Vector3(size * 0.52, size, size * 0.52)));
    }
    const card = new PlaneGeometry(1, 1, 1, 3).translate(0, 0.5, 0);
    const tree = merge([card, card.clone().rotateY(Math.PI / 3), card.clone().rotateY(-Math.PI / 3)]);
    // Normals lean up and out, so a card lights like a round crown rather than a flat sheet.
    const p = tree.getAttribute('position');
    const n = tree.getAttribute('normal');
    for (let i = 0; i < n.count; i++) {
      const v = new Vector3(p.getX(i) * 1.6, 0.55, p.getZ(i) * 1.6).normalize();
      n.setXYZ(i, v.x, v.y, v.z);
    }
    const map = track.def.winter ? snowyPine() : textures().pine;
    map.userData.keep = true;
    const needles = lampLit({ map, alphaTest: 0.42, side: DoubleSide, roughness: 1, color: 0xb9c7bb }, true);
    for (const mesh of instanceTiles(tree, needles, at, 130, lamps, 3)) {
      this.thinned.push({ mesh, full: mesh.count });
      group.add(mesh);
    }
  }

  /** Tokyo Bay far below: lights on the plain, a skyline, and the water beyond. */
  private distantCity(): void {
    const random = rng(81);
    const count = 7000;
    const position = new Float32Array(count * 3);
    const tint = new Float32Array(count * 4);
    const palette = [0xffa64d, 0xffc27a, 0xfff0d8, 0xbfd9ff, 0xff6a3a, 0x58e0ff].map((c) => new Color(c));
    for (let i = 0; i < count; i++) {
      const angle = CITY_ANGLE + (random() - 0.5) * 2;
      const d = 1050 + random() ** 0.8 * 1900;
      // Streets: most lights line up on a loose grid.
      let x = Math.sin(angle) * d;
      let z = Math.cos(angle) * d;
      if (random() < 0.7) {
        if (random() < 0.5) x = Math.round(x / 90) * 90 + random() * 6;
        else z = Math.round(z / 90) * 90 + random() * 6;
      }
      position.set([CENTRE_X + x, -118 + random() * 9, CENTRE_Z + z], i * 3);
      const c = palette[Math.floor(random() ** 1.6 * palette.length)]!;
      tint.set([c.r, c.g, c.b, 0.5 + random() * 1.8], i * 4);
    }
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(position, 3));
    g.setAttribute('aTint', new Float32BufferAttribute(tint, 4));
    const points = new Points(g, pointLightMaterial(0.22, 2.2));
    points.frustumCulled = false;
    this.group.add(points);

    const places: TowerPlace[] = [];
    for (let i = 0; i < 260; i++) {
      const angle = CITY_ANGLE + (random() + random() - 1) * 0.85;
      const d = 1900 + random() * 700;
      const tall = Math.exp(-(((angle - CITY_ANGLE) / 0.3) ** 2));
      places.push({
        x: CENTRE_X + Math.sin(angle) * d, z: CENTRE_Z + Math.cos(angle) * d, base: -125, width: 24 + random() * 30, depth: 24 + random() * 30,
        height: 35 + random() * 70 + tall * random() * 190, turn: random() * 3, lit: 0.25 + random() * 0.35,
      });
    }
    this.group.add(towers(places, 0.22, random));
    this.group.add(asGround(new Mesh(new PlaneGeometry(9000, 9000).rotateX(-Math.PI / 2).translate(0, -126, 0), waterMaterial(0.25))));
  }

  private ridges(): void {
    const position: number[] = [];
    const index: number[] = [];
    const segments = 160;
    for (const [layer, radius, height] of [[0, 1250, 210], [1, 1900, 380]] as const) {
      const base = position.length / 3;
      for (let i = 0; i <= segments; i++) {
        const a = (i / segments) * TAU;
        const away = smoothstep(0.55, 1.5, Math.abs(Math.atan2(Math.sin(a - CITY_ANGLE), Math.cos(a - CITY_ANGLE))));
        const n = noise2(Math.sin(a) * 4 + layer * 9, Math.cos(a) * 4) * 0.7 + noise2(Math.sin(a) * 13, Math.cos(a) * 13 + layer) * 0.3;
        const x = CENTRE_X + Math.sin(a) * radius;
        const z = CENTRE_Z + Math.cos(a) * radius;
        position.push(x, -140, z, x, -130 + (n * 0.9 + 0.35) * (height + 130) * away, z);
        if (i > 0) index.push(base + i * 2 - 2, base + i * 2, base + i * 2 - 1, base + i * 2 - 1, base + i * 2, base + i * 2 + 1);
      }
    }
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(position, 3));
    g.setIndex(index);
    const ridge = new ShaderMaterial({
      side: DoubleSide, uniforms: fogUniforms(),
      vertexShader: 'varying float vHeight; varying float vDepth; void main() { vHeight = position.y; vec4 p = modelViewMatrix * vec4(position, 1.0); vDepth = -p.z; gl_Position = projectionMatrix * p; }',
      fragmentShader: `${FOG_GLSL} varying float vHeight; varying float vDepth;
        void main() { float haze = mix(0.62, 0.3, smoothstep(-100.0, 260.0, vHeight)) + vDepth * 0.00008;
        gl_FragColor = vec4(uFogColor * haze, 1.0); }`,
    });
    const mesh = new Mesh(g, ridge);
    mesh.frustumCulled = false;
    this.group.add(mesh);
  }

  private buildExpressway(): void {
    const { track, group, lamps } = this;
    const random = rng(2049);
    const r = track.railOffset;
    const concrete = lampLit({ color: 0x777a7c, roughness: 0.85 });
    const barrier = (side: number): Profile => {
      const points: [number, number][] = [[r, -0.1], [r + 0.02, 0.28], [r + 0.2, 0.55], [r + 0.26, 1.05], [r + 0.52, 1.05], [r + 0.55, -1.6]];
      return side > 0 ? [...points].reverse() : points.map(([a, b]): [number, number] => [-a, b]);
    };
    const neon = [glowMaterial(0x19c8ff, 3.4), glowMaterial(0xff7a1c, 3.4)];
    for (const m of neon) m.side = DoubleSide;
    forChunks(track, (a, b) => {
      group.add(new Mesh(ribbon(track, a, b, barrier(1), lamps, { hard: true }), concrete));
      group.add(new Mesh(ribbon(track, a, b, barrier(-1), lamps, { hard: true }), concrete));
      group.add(asGround(new Mesh(ribbon(track, a, b, [[-r - 0.55, -1.6], [r + 0.55, -1.6]], lamps), concrete)));
      // Light lines along the parapets; they change colour by stretch of road.
      const stretch = Math.floor(a / 250) % 2;
      const strips = [1, -1].map((side) => ribbon(track, a, b, [[side * (r + 0.24), 0.98], [side * (r + 0.24), 0.9]], lamps));
      group.add(new Mesh(merge(strips), neon[stretch]!));
    });

    const piers: Matrix4[] = [];
    for (let s = 0; s < track.length; s += 42) {
      const m = roadside(track, s, 0);
      m.elements[13] = 0;
      const height = track.y[Math.floor(s / track.step) % track.n]! - 1.6;
      m.scale(new Vector3(1, height, 1));
      piers.push(m);
    }
    const pier = merge([box(3.4, 1, 2.2, 0, 0.5, 0), box(r * 1.9, 0.09, 2.6, 0, 0.955, 0)]);
    for (const m of instanceTiles(pier, concrete, piers, 260, lamps, 6)) group.add(m);

    const signs: [number, string, string, string][] = [
      [0.06, '湾岸線', 'Bayshore Route', '3'], [0.16, '横浜', 'Yokohama', '18'], [0.33, '銀座', 'Ginza', '9'], [0.45, '東京', 'Tokyo', '12'],
      [0.57, '羽田', 'Haneda', '5'], [0.74, '大黒', 'Daikoku', '2'], [0.88, '有明', 'Ariake', '6'],
    ];
    for (const [f, main, sub, distance] of signs) {
      gantry(track, f * track.length, { main, sub, distance }, f === 0.16 || f === 0.57 ? '#0b5a3c' : '#123f8a', lamps, group);
    }

    this.bridge(560);
    this.wheel();
    const inside = loopFill(track, 0.4);
    group.add(asGround(new Mesh(inside, streetMaterial())));
    group.add(asGround(new Mesh(new PlaneGeometry(9000, 9000).rotateX(-Math.PI / 2), waterMaterial(1))));

    const ground = new Ground(track);
    const places: TowerPlace[] = [];
    for (let k = 0; k < 9000 && places.length < 620; k++) {
      const x = lerp(-700, 1900, random());
      const z = lerp(-1350, 1800, random());
      const width = 16 + random() * 26;
      const depth = 16 + random() * 26;
      const d = ground.distance(x, z);
      if (d < r + 14 + Math.hypot(width, depth) / 2) continue;
      // The west side stays open water.
      if (x < -60 || d > 480) continue;
      const near = smoothstep(260, 30, d);
      const height = 22 + random() ** 2.2 * 150 * (1 - near * 0.3) + (noise2(x * 0.004, z * 0.004) > 0.6 ? 70 * random() : 0);
      places.push({ x, z, base: 0, width, depth, height, turn: Math.round(random() * 3) * 0.4, lit: 0.2 + random() * 0.4 });
    }
    for (let i = 0; i < 180; i++) {
      const a = lerp(-2.9, -0.5, random());
      const d = 1500 + random() * 800;
      places.push({
        x: 500 + Math.sin(a) * d, z: 200 + Math.cos(a) * d, base: 0, width: 26 + random() * 34, depth: 26 + random() * 34,
        height: 40 + random() ** 2 * 190, turn: random() * 3, lit: 0.3 + random() * 0.3,
      });
    }
    const mesh = towers(places, 0.42, random);
    this.thinned.push({ mesh, full: mesh.count });
    group.add(mesh);
    this.beacons(places);
  }

  /** Cable-stayed towers that the road passes between, with lit cables. */
  private bridge(s: number): void {
    const { track, group, lamps } = this;
    const r = track.railOffset + 2;
    const white = lampLit({ color: 0xb9bec2, roughness: 0.6 });
    const lights: number[] = [];
    const tint: number[] = [];
    const span = 190;
    const top = 74;
    for (const at of [s, s + span * 2]) {
      const m = roadside(track, at, 0);
      for (const side of [1, -1]) {
        const [x, y, z] = track.place(at - 6, side * r, 3);
        lamps.add(x, y, z, new Color(0x9fd8ff), 150);
      }
      const legs = merge([
        box(2.2, top + 24, 3, r, top / 2 - 12, 0), box(2.2, top + 24, 3, -r, top / 2 - 12, 0),
        box(r * 2, 2.4, 2, 0, 16, 0), box(r * 2, 2.4, 2, 0, top * 0.62, 0), box(r * 2 + 2, 2.8, 2.4, 0, top - 2, 0),
      ]);
      const mesh = new Mesh(placeLit(legs, m, lamps), white);
      group.add(mesh);
      const glow = merge([box(0.3, top - 4, 0.3, r - 1.2, top / 2, -1.6), box(0.3, top - 4, 0.3, -r + 1.2, top / 2, -1.6)]);
      glow.applyMatrix4(m);
      group.add(new Mesh(glow, glowMaterial(0x8fd4ff, 2.2)));
    }
    const warm = new Color(0xfff0cf);
    for (const side of [1, -1]) {
      for (let d = -span; d <= span * 3; d += 7) {
        const phase = (mod(d, span * 2) - span) / span;
        const h = 6 + (top - 8) * phase * phase;
        lights.push(...track.place(s + d, side * r, h));
        tint.push(warm.r, warm.g, warm.b, 2.4);
      }
    }
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(lights, 3));
    g.setAttribute('aTint', new Float32BufferAttribute(tint, 4));
    const points = new Points(g, pointLightMaterial(0.5, 2.4));
    points.frustumCulled = false;
    group.add(points);
    const hangers: BufferGeometry[] = [];
    for (const side of [1, -1]) {
      for (let d = -span; d < span * 3; d += 14) {
        const phase = (mod(d, span * 2) - span) / span;
        const h = 6 + (top - 8) * phase * phase;
        const [x, y, z] = track.place(s + d, side * r, h / 2);
        hangers.push(box(0.1, h, 0.1, x, y, z));
        const [ax, ay, az] = track.place(s + d, side * r, h);
        const next = (mod(d + 14, span * 2) - span) / span;
        const [bx, by, bz] = track.place(s + d + 14, side * r, 6 + (top - 8) * next * next);
        const length = Math.hypot(bx - ax, by - ay, bz - az);
        const cable = new CylinderGeometry(0.16, 0.16, length, 5, 1);
        const q = new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), new Vector3(bx - ax, by - ay, bz - az).normalize());
        cable.applyMatrix4(new Matrix4().compose(new Vector3((ax + bx) / 2, (ay + by) / 2, (az + bz) / 2), q, new Vector3(1, 1, 1)));
        hangers.push(cable);
      }
    }
    group.add(new Mesh(placeLit(merge(hangers), new Matrix4(), lamps), white));
  }

  /** Waterfront observation wheel with running lights. */
  private wheel(): void {
    const position: number[] = [];
    const tint: number[] = [];
    const radius = 56;
    const c = new Color();
    for (let ring = 0; ring < 3; ring++) {
      const count = 180;
      for (let i = 0; i < count; i++) {
        const a = (i / count) * TAU;
        const q = radius - ring * 3.2;
        position.push(Math.cos(a) * q, Math.sin(a) * q, 0);
        c.setHSL(mod(0.52 + (i / count) * 0.5, 1), 0.9, 0.55);
        tint.push(c.r, c.g, c.b, 2.2);
      }
    }
    for (let spoke = 0; spoke < 24; spoke++) {
      const a = (spoke / 24) * TAU;
      for (let k = 2; k < 15; k++) {
        position.push((Math.cos(a) * k * radius) / 16, (Math.sin(a) * k * radius) / 16, 0);
        c.setHSL(mod(0.9 + k * 0.02, 1), 0.85, 0.55);
        tint.push(c.r, c.g, c.b, 1.2);
      }
    }
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(position, 3));
    g.setAttribute('aTint', new Float32BufferAttribute(tint, 4));
    const points = new Points(g, pointLightMaterial(0.55, 2));
    points.position.set(-170, 64, 430);
    points.rotation.y = 0.9;
    points.frustumCulled = false;
    this.spinners.push(points);
    this.group.add(points);
  }

  /** Red aircraft-warning lights on the tall roofs. */
  private beacons(places: readonly TowerPlace[]): void {
    const tall = places.filter((t) => t.height > 95);
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(tall.flatMap((t) => [t.x, t.base + t.height + 1.5, t.z]), 3));
    g.setAttribute('aTint', new Float32BufferAttribute(tall.flatMap(() => [1, 0.08, 0.04, 3]), 4));
    const points = new Points(g, pointLightMaterial(0.45, 3, true));
    points.frustumCulled = false;
    this.group.add(points);
  }

  private buildCones(count: number): InstancedMesh {
    const g = merge([new CylinderGeometry(0.05, 0.3, 0.85, 20, 1, true).translate(0, 0.46, 0), box(0.72, 0.05, 0.72, 0, 0.03, 0)]);
    const material = new ShaderMaterial({
      transparent: true, depthWrite: false, blending: AdditiveBlending, side: DoubleSide,
      uniforms: { ...fogUniforms(), uTime: shared.uTime },
      vertexShader: /* glsl */ `
        varying vec3 vLocal, vNormalView, vView;
        void main() {
          vLocal = position;
          vec4 mv = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
          vView = mv.xyz;
          vNormalView = normalMatrix * mat3(instanceMatrix) * normal;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        ${FOG_GLSL}
        uniform float uTime;
        varying vec3 vLocal, vNormalView, vView;
        void main() {
          float rim = pow(max(1.0 - abs(dot(normalize(vNormalView), normalize(vView))), 0.0), 1.5);
          float scan = 0.65 + 0.35 * sin(vLocal.y * 70.0 - uTime * 6.0);
          float band = step(0.42, vLocal.y) * step(vLocal.y, 0.6);
          vec3 color = mix(vec3(0.1, 0.8, 1.0), vec3(1.0, 0.55, 0.15), band);
          gl_FragColor = vec4(color * (0.35 + rim * 1.8 + band * 0.9) * scan * fogLeft(-vView.z), 1.0);
        }`,
    });
    const mesh = new InstancedMesh(g, material, count);
    mesh.frustumCulled = false;
    mesh.renderOrder = 7;
    return mesh;
  }
}

const scratch = new Matrix4();
/** Direction of the bay as seen from the mountain, and the middle of the course. */
const CITY_ANGLE = -2.2;
const CENTRE_X = 190;
const CENTRE_Z = 90;

/** Terrain heights derived from the road, so hills always meet it. */
class Ground {
  private readonly cells = new Map<number, number[]>();
  private readonly coarse: { x: number; z: number; y: number }[] = [];

  constructor(private readonly track: Track) {
    for (let i = 0; i < track.n; i += 2) {
      const key = this.key(Math.floor(track.x[i]! / 50), Math.floor(track.z[i]! / 50));
      const cell = this.cells.get(key);
      if (cell) cell.push(i);
      else this.cells.set(key, [i]);
    }
    for (let i = 0; i < track.n; i += 8) this.coarse.push({ x: track.x[i]!, z: track.z[i]!, y: track.y[i]! });
  }

  /** Distance to the nearest centre line, capped at 50 m unless nothing closer exists. */
  distance(x: number, z: number): number {
    const cx = Math.floor(x / 50);
    const cz = Math.floor(z / 50);
    let best = Infinity;
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) {
        for (const k of this.cells.get(this.key(cx + i, cz + j)) ?? []) {
          best = Math.min(best, (this.track.x[k]! - x) ** 2 + (this.track.z[k]! - z) ** 2);
        }
      }
    }
    if (best === Infinity) for (const p of this.coarse) best = Math.min(best, (p.x - x) ** 2 + (p.z - z) ** 2);
    return Math.sqrt(best);
  }

  height(x: number, z: number): number {
    let sum = 0;
    let weight = 0;
    for (const p of this.coarse) {
      const d2 = (p.x - x) ** 2 + (p.z - z) ** 2;
      const w = 1 / (d2 * d2 + 900);
      sum += p.y * w;
      weight += w;
    }
    const d = this.distance(x, z);
    const ridge = noise2(x * 0.009, z * 0.009) * 0.65 + noise2(x * 0.026 + 9, z * 0.026) * 0.35;
    // The bay side falls away for the view; the other side climbs.
    const toward = ((x - CENTRE_X) * Math.sin(CITY_ANGLE) + (z - CENTRE_Z) * Math.cos(CITY_ANGLE)) / 400;
    const open = smoothstep(-0.2, 0.9, toward);
    const lift = smoothstep(14, 150, d) * lerp(62, 8, open) * (ridge * 1.9 - 0.55);
    const drop = smoothstep(20, 420, d) * open * 190;
    return sum / weight - 0.4 + lift - drop;
  }

  mesh(lamps: LampField): BufferGeometry {
    const { track } = this;
    const margin = 420;
    const cell = 12;
    const x0 = Math.min(...track.x) - margin;
    const z0 = Math.min(...track.z) - margin;
    const nx = Math.ceil((Math.max(...track.x) + margin - x0) / cell);
    const nz = Math.ceil((Math.max(...track.z) + margin - z0) / cell);
    const position = new Float32Array((nx + 1) * (nz + 1) * 3);
    const index: number[] = [];
    for (let j = 0; j <= nz; j++) {
      for (let i = 0; i <= nx; i++) {
        const x = x0 + i * cell;
        const z = z0 + j * cell;
        const d = this.distance(x, z);
        // Under the road and its shoulder the hill stays well below the surface.
        const sink = clamp((26 - d) / 10, 0, 1) * 5;
        position.set([x, this.height(x, z) - sink, z], (j * (nx + 1) + i) * 3);
        if (i < nx && j < nz) {
          const a = j * (nx + 1) + i;
          index.push(a, a + nx + 1, a + 1, a + 1, a + nx + 1, a + nx + 2);
        }
      }
    }
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(position, 3));
    g.setIndex(index);
    g.computeVertexNormals();
    return placeLit(g, new Matrix4(), lamps);
  }

  private key(x: number, z: number): number {
    return (x + 4096) * 8192 + z + 4096;
  }
}

/** Far-off light sources drawn as small round glows with a steady apparent size. */
function pointLightMaterial(haze: number, size: number, blink = false): ShaderMaterial {
  return new ShaderMaterial({
    transparent: true, depthWrite: false, blending: AdditiveBlending,
    uniforms: { ...fogUniforms(), uHaze: { value: haze }, uSize: { value: size }, uTime: shared.uTime, uLampGain: shared.uLampGain },
    vertexShader: /* glsl */ `
      attribute vec4 aTint;
      uniform float uHaze, uSize, uTime, uLampGain;
      varying vec3 vTint;
      ${FOG_GLSL}
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        float seed = fract(position.x * 0.137 + position.z * 0.071);
        float pulse = ${blink ? 'smoothstep(0.2, 0.9, sin(uTime * 2.2 + seed * 3.0))' : '0.82 + 0.18 * sin(uTime * (1.5 + seed * 4.0) + seed * 60.0)'};
        vTint = aTint.rgb * aTint.a * pulse * fogLeft(-mv.z * uHaze) * uLampGain;
        gl_PointSize = uSize * (1.0 + 90.0 / max(-mv.z, 1.0));
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      varying vec3 vTint;
      void main() {
        float d = length(gl_PointCoord - 0.5) * 2.0;
        gl_FragColor = vec4(vTint * smoothstep(1.0, 0.1, d), 1.0);
      }`,
  });
}

/** Dark bay water with broken reflections of the city glow. */
function waterMaterial(haze: number): ShaderMaterial {
  return new ShaderMaterial({
    uniforms: { ...fogUniforms(), uNoise: { value: textures().noise }, uTime: shared.uTime, uHaze: { value: haze }, uLampGain: shared.uLampGain },
    vertexShader: 'varying vec3 vWorld; varying float vDepth; void main() { vWorld = (modelMatrix * vec4(position, 1.0)).xyz; vec4 p = modelViewMatrix * vec4(position, 1.0); vDepth = -p.z; gl_Position = projectionMatrix * p; }',
    fragmentShader: /* glsl */ `
      ${FOG_GLSL}
      uniform sampler2D uNoise;
      uniform float uTime, uHaze, uLampGain;
      varying vec3 vWorld;
      varying float vDepth;
      void main() {
        vec2 p = vWorld.xz;
        float a = texture2D(uNoise, p * 0.011 + uTime * 0.008).r;
        float b = texture2D(uNoise, p * 0.037 - uTime * 0.013).g;
        float crest = smoothstep(0.62, 0.95, a * 0.5 + b * 0.62);
        vec3 glint = mix(vec3(1.0, 0.5, 0.2), vec3(0.3, 0.7, 1.0), texture2D(uNoise, p * 0.0023).b);
        vec3 color = uFogColor * (0.22 + 0.5 * a) + glint * crest * 0.35 * min(uLampGain, 1.0) + uFogColor * crest * 0.6;
        gl_FragColor = vec4(applyFog(color, vDepth * uHaze), 1.0);
      }`,
  });
}

/** City floor inside the expressway: dark blocks between lit streets. */
function streetMaterial(): ShaderMaterial {
  return new ShaderMaterial({
    uniforms: { ...fogUniforms(), uLampGain: shared.uLampGain, uNoise: { value: textures().noise }, uTime: shared.uTime },
    side: DoubleSide,
    vertexShader: 'varying vec3 vWorld; varying float vDepth; void main() { vWorld = (modelMatrix * vec4(position, 1.0)).xyz; vec4 p = modelViewMatrix * vec4(position, 1.0); vDepth = -p.z; gl_Position = projectionMatrix * p; }',
    fragmentShader: /* glsl */ `
      ${FOG_GLSL}
      ${HASH_GLSL}
      uniform float uLampGain, uTime;
      uniform sampler2D uNoise;
      varying vec3 vWorld;
      varying float vDepth;
      float street(float a, float b, float period, float flow) {
        float d = abs(mod(a, period) - period * 0.5);
        float lamps = smoothstep(7.0, 0.0, abs(mod(b, 26.0) - 13.0)) * smoothstep(13.0, 2.0, d);
        float cars = smoothstep(0.9, 0.2, abs(d - 2.2)) * smoothstep(0.86, 0.95, hash12(vec2(floor((b + flow * uTime * 11.0) / 7.0), floor(a / period))));
        return lamps * 0.32 + cars * 1.7;
      }
      void main() {
        vec2 p = vWorld.xz;
        vec3 color = vec3(0.012, 0.014, 0.019) * (0.6 + texture2D(uNoise, p * 0.01).r);
        color = mix(uFogColor * 0.35, color, smoothstep(0.3, 0.8, uLampGain));
        float glow = street(p.x, p.y, 84.0, 1.0) + street(p.y, p.x, 112.0, -1.0);
        color += vec3(1.0, 0.56, 0.24) * glow * uLampGain;
        gl_FragColor = vec4(applyFog(color, vDepth * 0.6), 1.0);
      }`,
  });
}

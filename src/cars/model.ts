import {
  AdditiveBlending, BufferGeometry, CanvasTexture, CircleGeometry, Color, ConeGeometry, CylinderGeometry, DoubleSide, Group,
  LatheGeometry, Mesh, MeshBasicMaterial, MeshPhysicalMaterial, MeshStandardMaterial, PlaneGeometry, ShaderMaterial, SphereGeometry,
  TorusGeometry, Vector2, Vector3, type Material,
} from 'three';
import { clamp, clamp01, damp, lerp, mod } from '../math';
import { FOG_GLSL, HASH_GLSL, LAYER_GROUND, fogUniforms, shared } from '../render/uniforms';
import { SIGN_FONT, canvasTexture, textures } from '../render/textures';
import { box, merge } from '../world/geometry';
import { beamMaterial } from '../world/materials';
import { BodySurfaces, cut, endCap, range, sheet } from './body';
import type { CarSpec } from './catalog';
import { litByLamps } from './lighting';
import { Windscreen } from './windscreen';

export interface CarVisualState {
  /** Front wheel angle and steering wheel position, radians, positive left. */
  steer: number;
  /** Wheel turn rates, rad/s: front, rear. */
  spinFront: number;
  spinRear: number;
  brake: boolean;
  reverse: boolean;
  heatFront: number;
  heatRear: number;
  rpm: number;
  boost: number;
}

export const IDLE_STATE: CarVisualState = {
  steer: 0, spinFront: 0, spinRear: 0, brake: false, reverse: false, heatFront: 0, heatRear: 0, rpm: 0, boost: 0,
};

/** Driver's eye and hood camera points in car space. The driver sits on the right. */
export interface CarViewpoints {
  eye: Vector3;
  hood: Vector3;
}

export class CarModel {
  readonly group = new Group();
  readonly views: CarViewpoints;
  readonly headlight = new Vector3();
  readonly exhausts: Vector3[];
  private readonly paint: MeshPhysicalMaterial;
  private readonly wheels: { steer: Group; spin: Group; rear: boolean }[] = [];
  private readonly discs: [MeshStandardMaterial, MeshStandardMaterial];
  private readonly tail: MeshStandardMaterial;
  private readonly head: MeshStandardMaterial;
  private readonly reverse: MeshStandardMaterial;
  private readonly beams: Mesh;
  private readonly flames: { mesh: Mesh; life: number }[] = [];
  private readonly flameMaterial: ShaderMaterial;
  private readonly glow: Mesh<PlaneGeometry, ShaderMaterial>;
  private readonly steeringWheel = new Group();
  private readonly cabin = new Group();
  private readonly needles: Mesh[] = [];
  private readonly outerGlass: Mesh;
  /** Rain or snow on the glass and the wipers, for the view from the seats. */
  readonly windscreen: Windscreen;

  constructor(readonly spec: CarSpec, paint: number, underglow: number | null) {
    const b = spec.body;
    const surfaces = new BodySurfaces(spec);
    const { shell, cabin } = surfaces;
    const group = this.group;
    const length = b.length;
    const nose = length / 2;
    const R = spec.drive.wheelRadius;

    this.paint = new MeshPhysicalMaterial({
      metalness: 0.55, roughness: 0.34, clearcoat: 1, clearcoatRoughness: 0.035, envMapIntensity: 1.25,
    });
    this.setPaint(paint);
    const dark = new MeshStandardMaterial({ color: 0x0b0c0e, roughness: 0.55, metalness: 0.2, side: DoubleSide });
    const gloss = new MeshPhysicalMaterial({ color: 0x08090a, roughness: 0.16, metalness: 0.3, clearcoat: 1, side: DoubleSide });
    const metal = new MeshStandardMaterial({ color: 0xb8bcc2, roughness: 0.22, metalness: 1 });
    const glass = new MeshPhysicalMaterial({
      color: 0x05080b, roughness: 0.04, metalness: 0, transparent: true, opacity: 0.78, envMapIntensity: 1.9, specularIntensity: 1, side: DoubleSide,
    });
    this.head = new MeshStandardMaterial({ color: 0xd8e6ff, emissive: 0xe6f0ff, emissiveIntensity: 7, roughness: 0.1 });
    this.tail = new MeshStandardMaterial({ color: 0x3a0404, emissive: 0xff1408, emissiveIntensity: 2.2, roughness: 0.25 });
    this.reverse = new MeshStandardMaterial({ color: 0xb9bcc0, emissive: 0xffffff, emissiveIntensity: 0, roughness: 0.3 });
    const lens = new MeshPhysicalMaterial({ color: 0x0c1014, roughness: 0.05, metalness: 0.4, clearcoat: 1, side: DoubleSide });

    const painted: BufferGeometry[] = [];
    const darks: BufferGeometry[] = [];
    const glossy: BufferGeometry[] = [];
    const bright: BufferGeometry[] = [];
    const heads: BufferGeometry[] = [];
    const tails: BufferGeometry[] = [];
    const lenses: BufferGeometry[] = [];
    const reverses: BufferGeometry[] = [];

    // Shell. Samples bunch up at the shoulder, where the surface turns.
    const half = [0, 0.1, 0.2, 0.3, 0.36, 0.41, 0.45, 0.48, 0.5, 0.515, 0.54, 0.57, 0.6, 0.63, 0.66, 0.7, 0.76, 0.84, 0.92, 1];
    const vs = [...half.slice(1).reverse().map((v) => -v), ...half];
    // The cabin is open to the seats, so the deck stops at the base of the glass.
    const deck = cut(sheet(shell, surfaces.divisions(), vs), (x, y, z) =>
      z < b.cabin[0][0] - 0.16 && z > b.cabin[3][0] + 0.2 && Math.abs(x) < b.beltWidth - 0.1 && y > 0.6);
    painted.push(deck, endCap(shell, 0, 1), endCap(shell, 1, -1));

    // Cabin: one glass shell, with roof, pillars and rails laid over it in paint.
    const roofA = surfaces.cabinMark(1);
    const roofB = surfaces.cabinMark(2);
    this.outerGlass = new Mesh(sheet(cabin, range(0, 1, 30), [-1, -0.9, -0.8, -0.7, -0.6, -0.52, -0.5, -0.45, -0.3, 0, 0.3, 0.45, 0.5, 0.52, 0.6, 0.7, 0.8, 0.9, 1]), glass);
    const lift = 0.007;
    painted.push(sheet(cabin, range(roofA + 0.02, roofB, 10), [-0.55, -0.5, -0.47, -0.4, -0.2, 0, 0.2, 0.4, 0.47, 0.5, 0.55], lift));
    for (const side of [1, -1]) {
      const strip = (u0: number, u1: number, v0: number, v1: number, n = 12): BufferGeometry =>
        sheet(cabin, range(u0, u1, n), side > 0 ? range(v0, v1, 3) : range(-v1, -v0, 3), lift);
      painted.push(strip(0.0, 1, 0.455, 0.58, 30));
      painted.push(strip(roofB + (1 - roofB) * 0.42, 1, 0.56, 1, 8));
      glossy.push(strip(lerp(roofA, roofB, 0.78), lerp(roofA, roofB, 0.95) + 0.02, 0.56, 1, 3));
      glossy.push(strip(0.01, 0.97, 0.965, 1.0, 24));
    }
    glossy.push(sheet(cabin, range(0, 0.035, 2), range(-0.5, 0.5, 12), lift * 0.6));

    // Shut lines and trim cut from the shell itself.
    const seam = (u0: number, u1: number, v0: number, v1: number, n: number, m: number): void => {
      darks.push(sheet(shell, range(u0, u1, n), range(v0, v1, m), 0.0022));
    };
    const doorFront = surfaces.u(surfaces.front - surfaces.archRadius - 0.16);
    const doorRear = surfaces.u(lerp(b.cabin[1][0], b.cabin[2][0], b.headlights === 'blade' ? 0.9 : 1.05));
    const hoodEdge = surfaces.u(b.cabin[0][0] + 0.06);
    const noseSeam = surfaces.u(nose - 0.3);
    const line = 0.0011;
    for (const side of [1, -1]) {
      for (const u of [doorFront, doorRear]) seam(u - line, u + line, side * 0.53, side * 0.97, 1, 16);
      seam(doorFront, doorRear, side * 0.962, side * 0.975, 16, 1);
      seam(noseSeam, hoodEdge, side * 0.398, side * 0.404, 20, 1);
      // Door handle.
      const u = lerp(doorFront, doorRear, 0.82);
      const p = shell(u, side * 0.6);
      glossy.push(box(0.02, 0.022, 0.17, p[0] + side * 0.006, p[1], p[2]));
    }
    seam(noseSeam - line, noseSeam + line, -0.4, 0.4, 1, 16);

    // Wheel arches: lip, liner.
    for (const axle of [surfaces.front, surfaces.rear]) {
      for (const side of [1, -1]) {
        const at = surfaces.at(axle);
        const x = side * (at.width + surfaces.flare(axle) * 0.72 - 0.008);
        darks.push(new TorusGeometry(surfaces.archRadius, 0.011, 6, 30, Math.PI).rotateY(Math.PI / 2).translate(x, R, axle));
        darks.push(
          new CylinderGeometry(surfaces.archRadius, surfaces.archRadius, 0.42, 26, 1, true, 0, Math.PI)
            .rotateZ(Math.PI / 2).translate(x - side * 0.215, R, axle),
        );
      }
    }
    darks.push(box((surfaces.at(0).width - 0.14) * 2, 0.03, length - 0.5, 0, b.sill + 0.03, 0));
    // Everything between the wheels is closed off in black, so no daylight shows through.
    darks.push(box((surfaces.at(0).width - 0.3) * 2, 0.42, length - 0.9, 0, b.sill + 0.24, 0));

    this.buildNose(surfaces, { painted, darks, glossy, heads, lenses, bright });
    this.buildTail(surfaces, { darks, glossy, tails, lenses, reverses, bright, painted });

    // Side skirts and splitter.
    for (const side of [1, -1]) {
      const from = surfaces.front - surfaces.archRadius - 0.02;
      const to = surfaces.rear + surfaces.archRadius + 0.02;
      const x = surfaces.at((from + to) / 2).width - 0.055;
      glossy.push(box(0.09, 0.055, from - to, side * x, b.sill - 0.005, (from + to) / 2));
      // Mirror on a short stalk.
      const k = surfaces.cabinMark(1) * 0.52;
      const m = cabin(k, side * 0.97);
      const house = new SphereGeometry(0.1, 18, 12).scale(1.1, 0.66, 0.72).translate(m[0] + side * 0.17, m[1] + 0.085, m[2] - 0.02);
      painted.push(house);
      darks.push(box(0.17, 0.02, 0.05, m[0] + side * 0.07, m[1] + 0.035, m[2]));
    }

    this.buildWing(surfaces, { painted, glossy, darks });
    this.exhausts = b.exhausts.map((x) => new Vector3(x, b.sill + 0.075, -nose - 0.05));
    for (const e of this.exhausts) {
      const r = b.exhausts.length > 2 ? 0.045 : 0.06;
      bright.push(new CylinderGeometry(r, r, 0.16, 22, 1, true).rotateX(Math.PI / 2).translate(e.x, e.y, e.z + 0.03));
      darks.push(new CircleGeometry(r * 0.9, 18).rotateY(Math.PI).translate(e.x, e.y, e.z + 0.01));
    }
    metal.side = DoubleSide;
    for (const m of [this.paint, dark, gloss, metal, glass]) litByLamps(m);

    const add = (parts: BufferGeometry[], material: Material, shadow = false): void => {
      if (parts.length === 0) return;
      const mesh = new Mesh(merge(parts.map((p) => (p.index ? p.toNonIndexed() : p))), material);
      mesh.castShadow = shadow;
      group.add(mesh);
    };
    add(painted, this.paint, true);
    add(darks, dark, true);
    add(glossy, gloss, true);
    add(bright, metal);
    add(heads, this.head);
    add(lenses, lens);
    add(tails, this.tail);
    add(reverses, this.reverse);
    // Headliner and pillars as seen from the seats.
    const lining: BufferGeometry[] = [sheet(cabin, range(roofA, roofB + 0.03, 10), range(-0.56, 0.56, 14), -0.012)];
    for (const side of [1, -1]) {
      const strip = (u0: number, u1: number, v0: number, v1: number): BufferGeometry =>
        sheet(cabin, range(u0, u1, 16), side > 0 ? range(v0, v1, 3) : range(-v1, -v0, 3), -0.012);
      lining.push(strip(0, 1, 0.45, 0.6), strip(roofB, 1, 0.55, 1), strip(0, 1, 0.94, 1));
      const from = b.cabin[0][0] + 0.1;
      const to = b.cabin[2][0] - 0.3;
      lining.push(box(0.03, b.cabin[0][1] - b.sill, from - to, side * (b.beltWidth - 0.03), (b.cabin[0][1] + b.sill) / 2, (from + to) / 2));
    }
    add(lining, new MeshStandardMaterial({ color: 0x141518, roughness: 0.95, side: DoubleSide }));
    this.outerGlass.renderOrder = 3;
    group.add(this.outerGlass);
    this.windscreen = new Windscreen(cabin, roofA);
    group.add(this.windscreen.mesh);
    group.add(numberPlate(b.sill + 0.28, -nose - 0.058));

    this.discs = [discMaterial(), discMaterial()];
    this.buildWheels(surfaces);
    this.buildInterior(dark);

    const lampX = surfaces.at(nose - 0.25).width * 0.68;
    this.headlight.set(0, b.headlights === 'popup' ? 0.8 : surfaces.at(nose - 0.2).shoulder - 0.04, nose + 0.05);
    const cone = (x: number): BufferGeometry =>
      new ConeGeometry(1.55, 11, 28, 1, true).translate(0, -5.5, 0).rotateX(-Math.PI / 2 + 0.035).translate(x, this.headlight.y, nose);
    this.beams = new Mesh(merge([cone(lampX), cone(-lampX)]), beamMaterial(0xcfe0ff, 0.085, false));
    this.beams.renderOrder = 6;
    group.add(this.beams);

    this.flameMaterial = makeFlame();
    for (const e of this.exhausts) {
      const mesh = new Mesh(new PlaneGeometry(0.34, 1.05, 1, 1).translate(0, -0.525, 0), this.flameMaterial.clone());
      (mesh.material as ShaderMaterial).uniforms.uTime = shared.uTime;
      const cross = mesh.clone();
      cross.material = mesh.material;
      cross.rotation.y = Math.PI / 2;
      mesh.add(cross);
      cross.position.set(0, 0, 0);
      mesh.position.copy(e);
      mesh.rotation.x = Math.PI / 2;
      mesh.visible = false;
      mesh.renderOrder = 8;
      group.add(mesh);
      this.flames.push({ mesh, life: 0 });
    }

    this.glow = makeUnderglow(length);
    this.group.add(this.glow);
    this.setUnderglow(underglow);
    this.group.add(contactShadow(length, surfaces.at(0).width));

    const eye = cabin(lerp(roofA, roofB, 0.42), 0);
    this.views = {
      eye: new Vector3(-0.36, eye[1] - 0.2, eye[2] - 0.02),
      hood: new Vector3(0, surfaces.at(b.cabin[0][0] + 0.25).top + 0.2, b.cabin[0][0] + 0.25),
    };
  }

  setPaint(color: number): void {
    this.paint.color.set(color);
    // Very light and very dark paints are solid colours; the rest carry metallic flake.
    const { r, g, b } = this.paint.color;
    const luma = r * 0.21 + g * 0.72 + b * 0.07;
    this.paint.metalness = luma > 0.6 ? 0.05 : 0.55;
    this.paint.roughness = luma > 0.6 ? 0.42 : 0.33;
  }

  setUnderglow(color: number | null): void {
    this.glow.visible = color !== null;
    if (color !== null) this.glow.material.uniforms.uColor!.value.set(color);
  }

  /** First-person views hide the outside of the glass and show the instruments. */
  setInside(inside: boolean): void {
    this.outerGlass.visible = !inside;
    this.windscreen.mesh.visible = inside;
  }

  setLights(on: boolean): void {
    this.head.emissiveIntensity = on ? 7 : 0.6;
    this.beams.visible = on;
  }

  backfire(): void {
    for (const f of this.flames) f.life = 1;
  }

  update(dt: number, s: CarVisualState): void {
    for (const w of this.wheels) {
      if (!w.rear) w.steer.rotation.y = s.steer;
      w.spin.rotation.x = mod(w.spin.rotation.x + (w.rear ? s.spinRear : s.spinFront) * dt, Math.PI * 2);
    }
    this.steeringWheel.rotation.z = -s.steer * 4.2;
    heat(this.discs[0], s.heatFront);
    heat(this.discs[1], s.heatRear);
    this.tail.emissiveIntensity += ((s.brake ? 13 : 2.4) - this.tail.emissiveIntensity) * damp(30, dt);
    this.reverse.emissiveIntensity = s.reverse ? 5 : 0;
    const rev = clamp01(s.rpm / (this.spec.drive.redline * 1.08));
    if (this.needles[0]) this.needles[0].rotation.z = lerp(2.3, -2.3, rev);
    if (this.needles[1]) {
      this.needles[1].rotation.z = lerp(2.3, -2.3, this.spec.drive.boost > 0 ? clamp01(s.boost / (this.spec.drive.boost * 1.15)) : 0);
    }
    for (const f of this.flames) {
      f.life = Math.max(0, f.life - dt * 7);
      f.mesh.visible = f.life > 0;
      if (!f.mesh.visible) continue;
      const k = Math.sin(Math.sqrt(f.life) * Math.PI);
      f.mesh.scale.set(0.5 + k * 0.7, 0.25 + k * 0.95, 1);
      (f.mesh.material as ShaderMaterial).uniforms.uLife!.value = f.life;
    }
  }

  dispose(): void {
    const seen = new Set<Material>();
    this.group.traverse((o) => {
      if (!(o instanceof Mesh)) return;
      (o.geometry as BufferGeometry).dispose();
      for (const m of (Array.isArray(o.material) ? o.material : [o.material]) as Material[]) {
        if (seen.has(m)) continue;
        seen.add(m);
        (m as MeshStandardMaterial).map?.dispose();
        m.dispose();
      }
    });
    this.flameMaterial.dispose();
  }

  private buildNose(s: BodySurfaces, out: Record<'painted' | 'darks' | 'glossy' | 'heads' | 'lenses' | 'bright', BufferGeometry[]>): void {
    const b = this.spec.body;
    const nose = b.length / 2;
    const face = s.at(nose);
    const low = b.sill;
    const height = face.shoulder - low;
    const z = nose + 0.038;
    const wide = face.width;
    // Lower intake with slats, side ducts, splitter.
    out.darks.push(box(wide * 1.12, height * 0.4, 0.05, 0, low + height * 0.3, z));
    for (let i = 0; i < 4; i++) out.glossy.push(box(wide * 1.1, 0.012, 0.035, 0, low + height * (0.16 + i * 0.09), z + 0.022));
    for (const side of [1, -1]) {
      out.darks.push(box(wide * 0.24, height * 0.46, 0.06, side * wide * 0.76, low + height * 0.34, z - 0.035, 0, side * 0.22));
      out.glossy.push(box(0.02, height * 0.5, 0.07, side * wide * 0.6, low + height * 0.32, z - 0.005));
    }
    out.glossy.push(box(wide * 2.02, 0.03, 0.3, 0, low - 0.01, nose - 0.06));

    const lampZ = nose - 0.25;
    const on = (u: number, v: number, offset = 0.012): [number, number, number] => {
      const p = s.shell(u, v);
      return [p[0], p[1] + offset, p[2]];
    };
    for (const side of [1, -1]) {
      const patch = (z0: number, z1: number, v0: number, v1: number, lift: number, into: BufferGeometry[]): void => {
        into.push(sheet(s.shell, range(s.u(z0), s.u(z1), 8), side > 0 ? range(v0, v1, 8) : range(-v1, -v0, 8), lift));
      };
      switch (b.headlights) {
        case 'oval':
        case 'slim': {
          const deep = b.headlights === 'oval' ? 0.42 : 0.3;
          patch(nose - 0.1, nose - 0.1 - deep, 0.36, 0.53, 0.004, out.lenses);
          for (const k of [0.3, 0.68]) {
            const p = on(s.u(nose - 0.1 - deep * k), side * 0.455);
            out.heads.push(new SphereGeometry(b.headlights === 'oval' ? 0.052 : 0.04, 14, 10).scale(1, 0.62, 1).translate(...p));
          }
          patch(nose - 0.1 - deep * 0.96, nose - 0.1 - deep, 0.37, 0.52, 0.009, out.heads);
          break;
        }
        case 'blade': {
          patch(nose - 0.16, nose - 0.62, 0.39, 0.52, 0.004, out.lenses);
          patch(nose - 0.18, nose - 0.58, 0.485, 0.5, 0.01, out.heads);
          patch(nose - 0.2, nose - 0.26, 0.4, 0.49, 0.01, out.heads);
          break;
        }
        case 'square': {
          const w = wide * 0.46;
          const y = face.shoulder - 0.06;
          const x = side * (wide - w / 2 - 0.05);
          out.lenses.push(box(w, 0.13, 0.05, x, y, z - 0.012));
          for (const k of [-0.25, 0.25]) {
            out.heads.push(new CylinderGeometry(0.046, 0.046, 0.03, 20).rotateX(Math.PI / 2).translate(x + k * w, y, z + 0.008));
          }
          break;
        }
        case 'popup': {
          const x = side * wide * 0.72;
          const base = s.shell(s.u(lampZ), side * 0.38);
          out.painted.push(box(0.32, 0.15, 0.2, x, base[1] + 0.075, lampZ - 0.02, -0.06));
          out.lenses.push(box(0.285, 0.115, 0.02, x, base[1] + 0.078, lampZ + 0.085));
          out.heads.push(box(0.24, 0.08, 0.02, x, base[1] + 0.078, lampZ + 0.094));
          // Amber markers in the bumper.
          out.bright.push(box(0.26, 0.05, 0.02, side * wide * 0.72, low + height * 0.78, z - 0.01));
          break;
        }
      }
    }
    if (b.headlights === 'square' || b.headlights === 'popup') {
      out.darks.push(box(wide * 0.84, 0.1, 0.045, 0, face.shoulder - 0.055, z - 0.005));
      for (let i = 0; i < 3; i++) out.glossy.push(box(wide * 0.82, 0.01, 0.03, 0, face.shoulder - 0.09 + i * 0.033, z + 0.014));
    }
    if (b.headlights === 'oval' || b.headlights === 'slim' || b.headlights === 'blade') {
      // One wide mouth with a mesh of thin bars, and a bright lower edge.
      const mouth = b.headlights === 'oval' ? 0.5 : 0.36;
      const y = low + height * 0.56;
      out.darks.push(box(wide * mouth * 2, height * 0.4, 0.05, 0, y, z + 0.004));
      for (let i = -2; i <= 2; i++) out.glossy.push(box(wide * mouth * 1.96, 0.008, 0.02, 0, y + i * height * 0.07, z + 0.03));
      for (let i = -4; i <= 4; i++) out.glossy.push(box(0.008, height * 0.38, 0.02, i * wide * mouth * 0.21, y, z + 0.028));
    }
    if (b.vents) {
      for (const side of [1, -1]) {
        const mid = s.u(lerp(s.front, b.cabin[0][0], b.headlights === 'blade' ? 0.1 : 0.42));
        for (let i = 0; i < 3; i++) {
          const u = mid + i * 0.018;
          out.darks.push(sheet(s.shell, range(u, u + 0.009, 1), side > 0 ? range(0.12, 0.3, 5) : range(-0.3, -0.12, 5), 0.003));
        }
      }
    }
    // Side intakes ahead of the rear wheels on the mid-engine car.
    if (this.spec.layout === 'MR') {
      for (const side of [1, -1]) {
        const u0 = s.u(s.rear + s.archRadius + 0.46);
        const u1 = s.u(s.rear + s.archRadius + 0.06);
        out.darks.push(sheet(s.shell, range(u0, u1, 8), side > 0 ? range(0.56, 0.74, 6) : range(-0.74, -0.56, 6), 0.004));
        out.glossy.push(sheet(s.shell, range(u0 - 0.004, u0 + 0.01, 2), side > 0 ? range(0.54, 0.8, 6) : range(-0.8, -0.54, 6), 0.018));
      }
      const engine = range(0.68, 0.96, 1);
      for (let i = 0; i < 5; i++) {
        const u = lerp(engine[0]!, engine[1]!, i / 5);
        out.darks.push(sheet(s.cabin, range(u, u + 0.028, 2), range(-0.36, 0.36, 8), 0.01));
      }
    }
  }

  private buildTail(
    s: BodySurfaces, out: Record<'darks' | 'glossy' | 'tails' | 'lenses' | 'reverses' | 'bright' | 'painted', BufferGeometry[]>,
  ): void {
    const b = this.spec.body;
    const tail = -b.length / 2;
    const face = s.at(tail);
    const z = tail - 0.036;
    const wide = face.width;
    const y = face.shoulder - 0.085;
    const tall = face.shoulder - b.sill;
    // Diffuser with fins, and a bumper recess for the plate.
    out.darks.push(box(wide * 1.62, tall * 0.3, 0.07, 0, b.sill + tall * 0.13, z + 0.005, 0.16));
    for (let i = -3; i <= 3; i++) out.glossy.push(box(0.014, tall * 0.24, 0.15, i * wide * 0.2, b.sill + tall * 0.08, z - 0.01));
    out.darks.push(box(0.62, 0.17, 0.02, 0, b.sill + 0.28, z - 0.006));
    switch (b.taillights) {
      case 'bar':
        out.lenses.push(box(wide * 1.78, 0.1, 0.03, 0, y, z + 0.002));
        out.tails.push(box(wide * 1.72, 0.026, 0.02, 0, y + 0.012, z - 0.016));
        for (const side of [1, -1]) out.tails.push(box(wide * 0.3, 0.062, 0.02, side * wide * 0.72, y, z - 0.015));
        break;
      case 'blocks':
        for (const side of [1, -1]) {
          out.lenses.push(box(wide * 0.56, 0.16, 0.03, side * wide * 0.66, y - 0.02, z));
          out.tails.push(box(wide * 0.34, 0.12, 0.02, side * wide * 0.74, y - 0.02, z - 0.016));
          out.reverses.push(box(wide * 0.1, 0.12, 0.02, side * wide * 0.47, y - 0.02, z - 0.016));
        }
        out.darks.push(box(wide * 0.74, 0.14, 0.02, 0, y - 0.02, z));
        break;
      case 'rings':
        out.darks.push(box(wide * 1.86, 0.19, 0.02, 0, y - 0.03, z + 0.008));
        for (const side of [1, -1]) {
          for (const [x, r] of [[0.8, 0.084], [0.5, 0.07]] as const) {
            out.tails.push(new TorusGeometry(r * 0.78, r * 0.2, 10, 30).translate(side * wide * x, y - 0.03, z - 0.012));
            out.tails.push(new CircleGeometry(r * 0.3, 18).rotateY(Math.PI).translate(side * wide * x, y - 0.03, z - 0.018));
            out.lenses.push(new CylinderGeometry(r * 1.08, r * 1.08, 0.02, 28).rotateX(Math.PI / 2).translate(side * wide * x, y - 0.03, z - 0.002));
          }
        }
        break;
      case 'ovals':
        out.lenses.push(box(wide * 1.7, 0.15, 0.02, 0, y - 0.01, z + 0.004));
        for (const side of [1, -1]) {
          for (const x of [0.73, 0.47]) {
            out.tails.push(new TorusGeometry(0.052, 0.014, 8, 26).scale(1.25, 1, 1).translate(side * wide * x, y - 0.01, z - 0.012));
          }
        }
        break;
      case 'slash':
        out.darks.push(box(wide * 1.8, 0.2, 0.02, 0, y - 0.03, z + 0.006));
        for (const side of [1, -1]) {
          out.tails.push(box(wide * 0.52, 0.026, 0.03, side * wide * 0.66, y + 0.02, z - 0.012, 0, 0, side * 0.1));
          out.tails.push(box(wide * 0.3, 0.02, 0.03, side * wide * 0.76, y - 0.05, z - 0.012, 0, 0, side * -0.3));
        }
        break;
    }
    if (b.taillights !== 'blocks') for (const side of [1, -1]) out.reverses.push(box(0.1, 0.028, 0.02, side * 0.42, b.sill + 0.3, z - 0.012));
    // High-level brake light at the base of the rear glass.
    const p = s.cabin(0.965, 0);
    out.tails.push(box(0.34, 0.014, 0.03, 0, p[1] + 0.02, p[2]));
  }

  private buildWing(s: BodySurfaces, out: Record<'painted' | 'glossy' | 'darks', BufferGeometry[]>): void {
    const b = this.spec.body;
    const tail = -b.length / 2;
    const deck = s.at(tail + 0.2);
    const foil = (span: number, chord: number, thick: number, y: number, z: number, pitch: number): BufferGeometry => {
      // Cambered section swept across the span, bending down toward the tips.
      const g = box(span, thick, chord);
      const p = g.getAttribute('position');
      for (let i = 0; i < p.count; i++) if (p.getZ(i) < 0) p.setY(i, p.getY(i) * 0.3);
      g.computeVertexNormals();
      return g.rotateX(pitch).translate(0, y, z);
    };
    const span = deck.width * 1.9;
    switch (b.wing) {
      case 'none':
        break;
      case 'duck': {
        const us = range(s.u(tail + 0.3), s.u(tail + 0.012), 6);
        const lip: BufferGeometry = sheet(
          (u, v) => {
            const q = s.shell(u, v);
            const k = clamp01((s.z(u) - (tail + 0.3)) / (0.012 - 0.3));
            return [q[0], q[1] + k * k * 0.085, q[2] - k * 0.03];
          },
          us, range(-0.47, 0.47, 24), 0.003,
        );
        out.painted.push(lip);
        out.glossy.push(sheet((u, v) => {
          const q = s.shell(s.u(tail + 0.012), v);
          return [q[0], q[1] + 0.088 * (1 - u), q[2] - 0.03 * (1 - u) - 0.002];
        }, [0, 1], range(-0.47, 0.47, 24)));
        break;
      }
      case 'gt': {
        const y = deck.top + 0.3;
        out.glossy.push(foil(span, 0.3, 0.035, y, tail + 0.17, 0.13));
        for (const side of [1, -1]) {
          out.glossy.push(box(0.02, 0.19, 0.36, side * (span / 2), y - 0.035, tail + 0.17));
          out.darks.push(box(0.025, 0.31, 0.13, side * span * 0.3, y - 0.16, tail + 0.22, -0.16));
        }
        break;
      }
      case 'loop': {
        const y = deck.top + 0.2;
        out.painted.push(foil(span * 0.92, 0.23, 0.04, y, tail + 0.13, 0.1));
        for (const side of [1, -1]) out.painted.push(box(0.05, 0.22, 0.2, side * span * 0.45, y - 0.1, tail + 0.15, -0.1, 0, side * 0.14));
        break;
      }
      case 'swan': {
        const y = deck.top + 0.26;
        out.glossy.push(foil(span * 0.98, 0.27, 0.03, y, tail + 0.1, 0.1));
        for (const side of [1, -1]) {
          out.glossy.push(box(0.018, 0.15, 0.32, side * span * 0.49, y - 0.02, tail + 0.1));
          out.darks.push(box(0.03, 0.3, 0.09, side * span * 0.22, y - 0.11, tail + 0.28, -0.42));
          out.darks.push(box(0.03, 0.035, 0.2, side * span * 0.22, y + 0.035, tail + 0.18, 0.1));
        }
        break;
      }
    }
  }

  private buildWheels(s: BodySurfaces): void {
    const b = this.spec.body;
    const R = this.spec.drive.wheelRadius;
    const w = b.wheelWidth;
    const rim = R * 0.74;
    const rubber = new MeshStandardMaterial({ color: 0x0d0d0e, roughness: 0.86 });
    const alloy = new MeshStandardMaterial({ color: b.rimColor, roughness: 0.28, metalness: 0.9, envMapIntensity: 1.5 });
    const barrel = new MeshStandardMaterial({ color: 0x1a1b1d, roughness: 0.5, metalness: 0.7, side: DoubleSide });
    const caliperMaterial = new MeshStandardMaterial({ color: 0xc22516, roughness: 0.35, metalness: 0.2 });
    for (const m of [rubber, alloy, caliperMaterial]) litByLamps(m);
    const profile = [
      [rim, -w / 2 + 0.01], [rim + 0.02, -w / 2], [R - 0.022, -w / 2 + 0.006], [R - 0.004, -w / 2 + 0.03], [R, -w / 4],
      [R, w / 4], [R - 0.004, w / 2 - 0.03], [R - 0.022, w / 2 - 0.006], [rim + 0.02, w / 2], [rim, w / 2 - 0.01],
    ].map(([r, y]) => new Vector2(r, y));
    // Built around local Y, then turned so +X is the outer face.
    const tyre = new LatheGeometry(profile, 48).rotateZ(-Math.PI / 2);
    const hoop = merge([
      new CylinderGeometry(rim, rim * 0.95, w - 0.03, 40, 1, true),
      new CircleGeometry(rim * 0.95, 30).rotateX(Math.PI / 2).translate(0, -w / 2 + 0.05, 0),
    ]).rotateZ(-Math.PI / 2);
    const face: BufferGeometry[] = [
      new TorusGeometry(rim - 0.008, 0.012, 8, 48).rotateY(Math.PI / 2).translate(w / 2 - 0.012, 0, 0),
      new CylinderGeometry(0.052, 0.062, 0.05, 20).rotateZ(-Math.PI / 2).translate(w / 2 - 0.055, 0, 0),
    ];
    const spoke = (angle: number, width: number, twist: number): void => {
      const reach = rim - 0.05;
      const g = box(0.032, reach, width, 0, reach / 2 + 0.035, 0);
      const p = g.getAttribute('position');
      for (let i = 0; i < p.count; i++) {
        const t = clamp01((p.getY(i) - 0.035) / reach);
        // Spokes dish inward at the hub and taper to the rim.
        p.setX(i, p.getX(i) + w / 2 - 0.035 - (1 - t) ** 2 * 0.045);
        p.setZ(i, p.getZ(i) * lerp(1.25, 0.8, t) + twist * t);
      }
      g.computeVertexNormals();
      face.push(g.rotateX(angle));
    };
    for (let i = 0; i < b.spokes; i++) {
      const a = (i / b.spokes) * Math.PI * 2;
      if (b.spokeStyle === 'split') {
        const spread = b.spokes > 8 ? 0.02 : 0.05;
        spoke(a, 0.018, spread);
        spoke(a, 0.018, -spread);
      } else if (b.spokeStyle === 'mesh') {
        spoke(a, 0.02, 0.06);
        spoke(a, 0.02, -0.06);
      } else {
        spoke(a, 0.056, 0.03);
      }
    }
    const spokes = merge(face.map((g) => (g.index ? g.toNonIndexed() : g)));
    const disc = merge([
      new CylinderGeometry(rim * 0.8, rim * 0.8, 0.026, 40).rotateZ(Math.PI / 2),
    ]);
    const caliper = new TorusGeometry(rim * 0.66, 0.045, 8, 14, 0.95).rotateY(Math.PI / 2).scale(1.3, 1, 1);

    for (const [axle, rear] of [[s.front, false], [s.rear, true]] as const) {
      for (const side of [1, -1]) {
        const steer = new Group();
        const spin = new Group();
        const at = s.at(axle);
        steer.position.set(side * (at.width + s.flare(axle) * 0.75 - w / 2 - 0.012), R, axle);
        const hub = new Group();
        // Mirror the right-hand wheels so the dished face always looks outward.
        hub.rotation.y = side > 0 ? 0 : Math.PI;
        hub.add(new Mesh(tyre, rubber), new Mesh(hoop, barrel), new Mesh(spokes, alloy));
        const rotor = new Mesh(disc, this.discs[rear ? 1 : 0]);
        rotor.position.x = w / 2 - 0.115;
        hub.add(rotor);
        for (const m of hub.children) m.castShadow = true;
        spin.add(hub);
        const clamp = new Mesh(caliper, caliperMaterial);
        clamp.position.x = side * (w / 2 - 0.115);
        clamp.rotation.x = rear ? -0.5 : 2.2;
        steer.add(spin, clamp);
        this.group.add(steer);
        this.wheels.push({ steer, spin, rear });
      }
    }
  }

  private buildInterior(dark: Material): void {
    const b = this.spec.body;
    const c = this.cabin;
    const cowl = b.cabin[0][0];
    const roofFront = b.cabin[1][0];
    const dashZ = lerp(cowl, roofFront, 0.42);
    const belt = b.cabin[0][1];
    const dashY = belt - 0.05;
    const leather = new MeshStandardMaterial({ color: 0x121317, roughness: 0.8 });
    const suede = new MeshStandardMaterial({ color: 0x1b1c20, roughness: 0.95 });
    const width = b.beltWidth - 0.05;
    const top = box(width * 2, 0.07, 0.56, 0, dashY, dashZ + 0.06, 0.05);
    const front = box(width * 2, 0.3, 0.06, 0, dashY - 0.17, dashZ - 0.2, -0.22);
    const hoodOver = new CylinderGeometry(0.2, 0.2, 0.2, 24, 1, false, -Math.PI / 2, Math.PI)
      .rotateX(Math.PI / 2).scale(1, 0.55, 1).translate(-0.36, dashY + 0.03, dashZ - 0.16);
    const tunnel = box(0.24, 0.24, 1.3, 0, dashY - 0.42, dashZ - 0.8);
    const mesh = new Mesh(merge([top, front, hoodOver, tunnel].map((g) => (g.index ? g.toNonIndexed() : g))), leather);
    c.add(mesh);
    const seats: BufferGeometry[] = [];
    const seatZ = lerp(b.cabin[1][0], b.cabin[2][0], 0.72);
    for (const x of [-0.36, 0.36]) {
      seats.push(box(0.46, 0.13, 0.5, x, b.sill + 0.24, seatZ + 0.24), box(0.45, 0.58, 0.13, x, b.sill + 0.56, seatZ - 0.07, -0.2));
      seats.push(box(0.24, 0.15, 0.1, x, b.sill + 0.9, seatZ - 0.15, -0.2));
    }
    c.add(new Mesh(merge(seats), suede));
    c.add(new Mesh(box(width * 2 - 0.1, 0.02, 1.9, 0, b.sill + 0.1, dashZ - 0.9), dark));

    // Instruments: two lit dials with moving needles.
    const dial = (x: number, r: number, map: CanvasTexture): void => {
      const face = new Mesh(new CircleGeometry(r, 32), new MeshBasicMaterial({ map, color: 0xd8d8d8 }));
      face.position.set(x, dashY + 0.045, dashZ - 0.235);
      face.rotation.y = Math.PI;
      const needle = new Mesh(new PlaneGeometry(0.006, r * 0.82).translate(0, r * 0.36, 0.003), new MeshBasicMaterial({ color: new Color(4, 0.5, 0.12) }));
      face.add(needle);
      this.needles.push(needle);
      c.add(face);
    };
    const red = this.spec.drive.redline / 1000;
    dial(-0.41, 0.074, dialTexture(Math.ceil(red * 1.08), red, 'x1000 rpm'));
    dial(-0.272, 0.056, dialTexture(this.spec.drive.boost > 0 ? 2 : 1, 99, this.spec.drive.boost > 0 ? 'bar' : 'load'));

    const column = new Group();
    column.position.set(-0.36, dashY - 0.005, dashZ - 0.42);
    column.rotation.x = 0.32;
    const grip = new MeshStandardMaterial({ color: 0x1d1d21, roughness: 0.6 });
    this.steeringWheel.add(new Mesh(new TorusGeometry(0.172, 0.0165, 12, 48), grip));
    const arms: BufferGeometry[] = [new CylinderGeometry(0.045, 0.045, 0.03, 20).rotateX(Math.PI / 2)];
    for (const a of [0, Math.PI, -Math.PI / 2]) {
      arms.push(box(0.15, 0.028, 0.008, 0.085, 0, 0).rotateZ(a));
    }
    this.steeringWheel.add(new Mesh(merge(arms), new MeshStandardMaterial({ color: 0x6d7075, metalness: 0.9, roughness: 0.35 })));
    const mark = new Mesh(new TorusGeometry(0.1725, 0.0172, 10, 6, 0.16).rotateZ(Math.PI / 2 - 0.08), new MeshStandardMaterial({ color: 0xffb03b, roughness: 0.6 }));
    this.steeringWheel.add(mark);
    column.add(this.steeringWheel);
    c.add(column);
    this.group.add(c);
  }
}

function discMaterial(): MeshStandardMaterial {
  return new MeshStandardMaterial({ color: 0x8b8e92, roughness: 0.4, metalness: 0.9, emissive: 0xff4a0a, emissiveIntensity: 0 });
}

function heat(m: MeshStandardMaterial, amount: number): void {
  const t = clamp((amount - 0.16) / 0.84, 0, 1);
  m.emissiveIntensity = t * t * 9;
  m.emissive.setRGB(1, 0.09 + 0.3 * t, 0.01 + 0.06 * t * t);
}

function dialTexture(marks: number, red: number, label: string): CanvasTexture {
  return canvasTexture(256, 256, (g, w) => {
    const r = w / 2;
    g.fillStyle = '#07080a';
    g.fillRect(0, 0, w, w);
    g.translate(r, r);
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.font = `600 26px ${SIGN_FONT}`;
    for (let i = 0; i <= marks * 2; i++) {
      const a = lerp(-2.3, 2.3, i / (marks * 2));
      const hot = i / 2 >= red;
      g.strokeStyle = hot ? '#ff3b20' : '#f2ead8';
      g.lineWidth = i % 2 === 0 ? 5 : 2;
      g.beginPath();
      g.moveTo(Math.sin(a) * 120, -Math.cos(a) * 120);
      g.lineTo(Math.sin(a) * (i % 2 === 0 ? 100 : 108), -Math.cos(a) * (i % 2 === 0 ? 100 : 108));
      g.stroke();
      if (i % 2 === 0) {
        g.fillStyle = g.strokeStyle;
        g.fillText(String(i / 2), Math.sin(a) * 80, -Math.cos(a) * 80);
      }
    }
    g.fillStyle = '#a99f8a';
    g.font = `500 18px ${SIGN_FONT}`;
    g.fillText(label, 0, 62);
  });
}

function numberPlate(y: number, z: number): Mesh {
  const map = canvasTexture(256, 128, (g, w, h) => {
    g.fillStyle = '#e9ece6';
    g.fillRect(0, 0, w, h);
    g.fillStyle = '#14502f';
    g.textAlign = 'center';
    g.font = `600 30px ${SIGN_FONT}`;
    g.fillText('夜  330', w / 2, 36);
    g.font = `800 66px ${SIGN_FONT}`;
    g.fillText('21-07', w / 2, 104);
  });
  const mesh = new Mesh(new PlaneGeometry(0.33, 0.165), new MeshStandardMaterial({ map, emissive: 0xffffff, emissiveMap: map, emissiveIntensity: 0.22, roughness: 0.5 }));
  mesh.position.set(0, y, z);
  mesh.rotation.y = Math.PI;
  return mesh;
}

/** Backfire: a blue core that burns out into orange. */
function makeFlame(): ShaderMaterial {
  return new ShaderMaterial({
    transparent: true, depthWrite: false, blending: AdditiveBlending, side: DoubleSide,
    uniforms: { uTime: shared.uTime, uLife: { value: 1 } },
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: /* glsl */ `
      ${HASH_GLSL}
      uniform float uTime, uLife;
      varying vec2 vUv;
      float noise(vec2 p) {
        vec2 i = floor(p), f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash12(i), hash12(i + vec2(1.0, 0.0)), f.x), mix(hash12(i + vec2(0.0, 1.0)), hash12(i + 1.0), f.x), f.y);
      }
      void main() {
        float along = 1.0 - vUv.y;
        float wobble = noise(vec2(vUv.x * 4.0, along * 5.0 - uTime * 26.0)) - 0.5;
        float across = abs(vUv.x - 0.5 + wobble * 0.3 * along) * 2.0;
        float body = smoothstep(0.75 * (1.0 - along * 0.75), 0.0, across) * smoothstep(1.0, 0.35, along + wobble * 0.5);
        vec3 color = mix(vec3(0.25, 0.5, 3.2), vec3(3.4, 1.15, 0.18), smoothstep(0.08, 0.5, along + (1.0 - uLife) * 0.3));
        color += vec3(2.4, 2.2, 2.0) * smoothstep(0.35, 0.0, across) * smoothstep(0.45, 0.0, along);
        gl_FragColor = vec4(color * body * 2.6 * smoothstep(0.0, 0.3, uLife), 1.0);
      }`,
  });
}

function makeUnderglow(length: number): Mesh<PlaneGeometry, ShaderMaterial> {
  const g = new PlaneGeometry(4.4, length + 2.4).rotateX(-Math.PI / 2);
  const m = new ShaderMaterial({
    transparent: true, depthWrite: false, blending: AdditiveBlending, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
    uniforms: { ...fogUniforms(), uColor: { value: new Color() }, uNoise: { value: textures().asphalt } },
    vertexShader: 'varying vec2 vUv; varying vec3 vWorld; varying float vDepth; void main() { vUv = uv * 2.0 - 1.0; vWorld = (modelMatrix * vec4(position, 1.0)).xyz; vec4 p = modelViewMatrix * vec4(position, 1.0); vDepth = -p.z; gl_Position = projectionMatrix * p; }',
    fragmentShader: /* glsl */ `
      ${FOG_GLSL}
      uniform vec3 uColor;
      uniform sampler2D uNoise;
      varying vec2 vUv;
      varying vec3 vWorld;
      varying float vDepth;
      void main() {
        vec2 q = abs(vUv) * vec2(2.2, ${((length + 2.4) / 2).toFixed(3)});
        vec2 edge = max(q - vec2(0.72, ${(length / 2 - 0.25).toFixed(3)}), 0.0);
        float d = length(edge);
        float fall = exp(-d * 2.6) * smoothstep(1.15, 0.5, d);
        float stones = 0.55 + texture2D(uNoise, vWorld.xz * 0.42).b;
        gl_FragColor = vec4(uColor * fall * stones * 0.85 * fogLeft(vDepth), 1.0);
      }`,
  });
  const mesh = new Mesh(g, m);
  mesh.position.y = 0.022;
  mesh.layers.set(LAYER_GROUND);
  mesh.renderOrder = 4;
  return mesh;
}

/** Soft darkening where the body blocks the sky, so the car always sits on the road. */
function contactShadow(length: number, width: number): Mesh {
  const g = new PlaneGeometry(width * 2 + 1, length + 1).rotateX(-Math.PI / 2);
  const m = new ShaderMaterial({
    transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    vertexShader: 'varying vec2 vAt; void main() { vAt = position.xz; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: /* glsl */ `
      varying vec2 vAt;
      void main() {
        vec2 q = abs(vAt) - vec2(${(width - 0.22).toFixed(3)}, ${(length / 2 - 0.25).toFixed(3)});
        float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0);
        gl_FragColor = vec4(0.0, 0.0, 0.0, smoothstep(0.55, -0.25, d) * 0.86);
      }`,
  });
  const mesh = new Mesh(g, m);
  mesh.position.y = 0.014;
  mesh.layers.set(LAYER_GROUND);
  mesh.renderOrder = 2;
  return mesh;
}

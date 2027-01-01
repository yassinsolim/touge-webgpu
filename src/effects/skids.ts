import { BufferAttribute, BufferGeometry, DynamicDrawUsage, Mesh, ShaderMaterial } from 'three';
import { FOG_GLSL, LAYER_GROUND, fogUniforms, shared } from '../render/uniforms';

const QUADS = 3600;
/** Shortest piece laid, metres squared. */
const SEGMENT = 0.16;

interface Trail {
  live: boolean;
  x: number; y: number; z: number;
  lx: number; ly: number; lz: number;
  rx: number; ry: number; rz: number;
  strength: number;
}

/** Rubber on the road. One ring buffer for every wheel: marks stay until the ring comes round. */
export class SkidMarks {
  readonly mesh: Mesh<BufferGeometry, ShaderMaterial>;
  /** Pieces laid since the last clear. */
  laid = 0;
  private readonly position = new Float32Array(QUADS * 12);
  private readonly look = new Float32Array(QUADS * 12);
  private readonly trails: Trail[];
  private next = 0;
  private dirtyFrom = QUADS;
  private dirtyTo = 0;

  constructor(wheels: number) {
    this.trails = Array.from({ length: wheels }, () => ({
      live: false, x: 0, y: 0, z: 0, lx: 0, ly: 0, lz: 0, rx: 0, ry: 0, rz: 0, strength: 0,
    }));
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(this.position, 3).setUsage(DynamicDrawUsage));
    g.setAttribute('aLook', new BufferAttribute(this.look, 3).setUsage(DynamicDrawUsage));
    const index = new Uint32Array(QUADS * 6);
    for (let i = 0; i < QUADS; i++) index.set([0, 1, 2, 2, 1, 3].map((v) => v + i * 4), i * 6);
    g.setIndex(new BufferAttribute(index, 1));
    this.mesh = new Mesh(
      g,
      new ShaderMaterial({
        transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3, side: 2,
        uniforms: { ...fogUniforms(), uWet: shared.uWet },
        vertexShader: /* glsl */ `
          attribute vec3 aLook;
          varying vec3 vLook;
          varying float vDepth;
          void main() {
            vLook = aLook;
            vec4 p = modelViewMatrix * vec4(position, 1.0);
            vDepth = -p.z;
            gl_Position = projectionMatrix * p;
          }`,
        fragmentShader: /* glsl */ `
          ${FOG_GLSL}
          uniform float uWet;
          varying vec3 vLook;
          varying float vDepth;
          void main() {
            float edge = smoothstep(1.0, 0.72, abs(vLook.x));
            float tread = 0.82 + 0.18 * cos(vLook.x * 19.0);
            float a = vLook.y * edge * tread * mix(0.8, 0.5, uWet) * fogLeft(vDepth);
            gl_FragColor = vec4(vec3(0.0035), a);
          }`,
      }),
    );
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
    this.mesh.layers.set(LAYER_GROUND);
  }

  clear(): void {
    this.look.fill(0);
    for (const t of this.trails) t.live = false;
    this.laid = 0;
    this.dirtyFrom = 0;
    this.dirtyTo = QUADS;
    this.flush();
  }

  /** Extends one wheel's mark. `rise` is the height gained per metre to the left, from road camber. */
  lay(wheel: number, x: number, y: number, z: number, width: number, strength: number, rise: number): void {
    const t = this.trails[wheel]!;
    if (strength <= 0.02) {
      t.live = false;
      return;
    }
    const dx = x - t.x;
    const dz = z - t.z;
    const d2 = dx * dx + dz * dz;
    if (t.live && d2 < SEGMENT) return;
    const jumped = d2 > 36;
    const d = Math.sqrt(d2) || 1;
    // Left of the direction of travel.
    const nx = (dz / d) * width * 0.5;
    const nz = (-dx / d) * width * 0.5;
    const dy = rise * width * 0.5;
    const lx = x + nx;
    const lz = z + nz;
    const rx = x - nx;
    const rz = z - nz;
    if (t.live && !jumped) {
      const i = this.next;
      this.next = (this.next + 1) % QUADS;
      this.position.set([t.lx, t.ly, t.lz, t.rx, t.ry, t.rz, lx, y + dy, lz, rx, y - dy, rz], i * 12);
      this.look.set([-1, t.strength, 0, 1, t.strength, 0, -1, strength, 0, 1, strength, 0], i * 12);
      this.dirtyFrom = Math.min(this.dirtyFrom, i);
      this.dirtyTo = Math.max(this.dirtyTo, i + 1);
      this.laid++;
    }
    Object.assign(t, { live: true, x, y, z, lx, ly: y + dy, lz, rx, ry: y - dy, rz, strength: t.live ? strength : 0 });
  }

  /** Sends the pieces laid this frame to the GPU. */
  flush(): void {
    if (this.dirtyTo <= this.dirtyFrom) return;
    for (const name of ['position', 'aLook']) {
      const a = this.mesh.geometry.getAttribute(name) as BufferAttribute;
      a.clearUpdateRanges();
      a.addUpdateRange(this.dirtyFrom * 12, (this.dirtyTo - this.dirtyFrom) * 12);
      a.needsUpdate = true;
    }
    this.dirtyFrom = QUADS;
    this.dirtyTo = 0;
  }
}

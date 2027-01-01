import {
  AdditiveBlending, CustomBlending, DynamicDrawUsage, Float32BufferAttribute, InstancedBufferAttribute, InstancedBufferGeometry, Mesh,
  OneFactor, OneMinusSrcAlphaFactor, ShaderMaterial,
} from 'three';
import { FOG_GLSL, fogUniforms, shared } from '../render/uniforms';
import { textures } from '../render/textures';

function quads(capacity: number, names: readonly string[]): { geometry: InstancedBufferGeometry; data: InstancedBufferAttribute[] } {
  const geometry = new InstancedBufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute([-1, -1, 0, 1, -1, 0, -1, 1, 0, 1, 1, 0], 3));
  geometry.setIndex([0, 1, 2, 2, 1, 3]);
  const data = names.map((name) => {
    const a = new InstancedBufferAttribute(new Float32Array(capacity * 4), 4);
    a.setUsage(DynamicDrawUsage);
    geometry.setAttribute(name, a);
    return a;
  });
  geometry.instanceCount = 0;
  return { geometry, data };
}

export interface Puff {
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  size: number;
  grow: number;
  life: number;
  alpha: number;
  r: number; g: number; b: number;
  /** Share of the colour added as light rather than laid over: 0 smoke, 1 backlit water. */
  glow: number;
}

const STRIDE = 15;

/** Tyre smoke and water spray: soft lit billboards in a fixed pool. The oldest puff is reused first. */
export class Smoke {
  readonly mesh: Mesh<InstancedBufferGeometry, ShaderMaterial>;
  limit: number;
  alive = 0;
  private readonly pool: Float32Array;
  private readonly data: InstancedBufferAttribute[];
  private next = 0;

  constructor(private readonly capacity: number) {
    this.limit = capacity;
    this.pool = new Float32Array(capacity * STRIDE);
    const { geometry, data } = quads(capacity, ['aPlace', 'aColor', 'aLook']);
    this.data = data;
    this.mesh = new Mesh(
      geometry,
      new ShaderMaterial({
        transparent: true, depthWrite: false, blending: CustomBlending, blendSrc: OneFactor, blendDst: OneMinusSrcAlphaFactor,
        uniforms: { ...fogUniforms(), uNoise: { value: textures().noise } },
        vertexShader: /* glsl */ `
          attribute vec4 aPlace, aColor, aLook;
          varying vec2 vUv;
          varying vec4 vColor;
          varying vec3 vLook;
          varying float vDepth;
          void main() {
            float c = cos(aLook.x), s = sin(aLook.x);
            vUv = position.xy;
            vColor = aColor;
            vLook = aLook.yzw;
            vec4 p = viewMatrix * vec4(aPlace.xyz, 1.0);
            p.xy += mat2(c, s, -s, c) * position.xy * aPlace.w;
            vDepth = -p.z;
            gl_Position = projectionMatrix * p;
          }`,
        fragmentShader: /* glsl */ `
          ${FOG_GLSL}
          uniform sampler2D uNoise;
          varying vec2 vUv;
          varying vec4 vColor;
          varying vec3 vLook;
          varying float vDepth;
          void main() {
            float r = length(vUv);
            float n = texture2D(uNoise, vUv * 0.16 + vLook.x).r * 0.7 + texture2D(uNoise, vUv * 0.42 - vLook.x).g * 0.3;
            float body = smoothstep(1.0, 0.1, r + (n - 0.5) * 1.0) * smoothstep(1.0, 0.8, r);
            float a = body * vColor.a * smoothstep(0.5, 2.2, vDepth);
            vec3 lit = vColor.rgb * (0.62 + 0.7 * n);
            lit = applyFog(lit, vDepth);
            gl_FragColor = vec4(lit * a, a * (1.0 - vLook.y));
          }`,
      }),
    );
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 7;
  }

  emit(p: Puff): void {
    const o = this.next * STRIDE;
    this.next = (this.next + 1) % this.limit;
    this.pool.set([p.x, p.y, p.z, p.vx, p.vy, p.vz, p.size, p.grow, p.life, p.life, p.alpha, p.r, p.g, p.b, p.glow], o);
  }

  clear(): void {
    this.pool.fill(0);
    this.mesh.geometry.instanceCount = 0;
  }

  update(dt: number): void {
    const [place, color, look] = this.data.map((d) => d.array as Float32Array) as [Float32Array, Float32Array, Float32Array];
    const p = this.pool;
    const drag = Math.exp(-dt * 1.9);
    let n = 0;
    for (let i = 0; i < this.capacity; i++) {
      const o = i * STRIDE;
      if (p[o + 8]! <= 0) continue;
      p[o + 8]! -= dt;
      const left = p[o + 8]! / p[o + 9]!;
      if (left <= 0) continue;
      p[o + 3]! *= drag;
      p[o + 5]! *= drag;
      p[o + 4] = p[o + 4]! * drag + dt * 0.35;
      p[o]! += p[o + 3]! * dt;
      p[o + 1]! += p[o + 4]! * dt;
      p[o + 2]! += p[o + 5]! * dt;
      p[o + 6]! += p[o + 7]! * dt * left;
      const k = n * 4;
      place[k] = p[o]!;
      place[k + 1] = p[o + 1]!;
      place[k + 2] = p[o + 2]!;
      place[k + 3] = p[o + 6]!;
      color[k] = p[o + 11]!;
      color[k + 1] = p[o + 12]!;
      color[k + 2] = p[o + 13]!;
      color[k + 3] = p[o + 10]! * left * left * Math.min(1, (1 - left) * 9 + 0.25);
      look[k] = i * 2.4 + (1 - left) * (i % 2 === 0 ? 0.8 : -0.8);
      look[k + 1] = (i * 0.137) % 1;
      look[k + 2] = p[o + 14]!;
      n++;
    }
    this.alive = n;
    upload(this.data, n);
    this.mesh.geometry.instanceCount = n;
  }
}

const SPARK = 8;

/** Sparks from the guardrail: bright streaks that fall and bounce. */
export class Sparks {
  readonly mesh: Mesh<InstancedBufferGeometry, ShaderMaterial>;
  private readonly pool: Float32Array;
  private readonly data: InstancedBufferAttribute[];
  private next = 0;

  constructor(private readonly capacity: number) {
    this.pool = new Float32Array(capacity * SPARK);
    const { geometry, data } = quads(capacity, ['aPlace', 'aVelocity']);
    this.data = data;
    this.mesh = new Mesh(
      geometry,
      new ShaderMaterial({
        transparent: true, depthWrite: false, blending: AdditiveBlending,
        uniforms: { uTime: shared.uTime },
        vertexShader: /* glsl */ `
          attribute vec4 aPlace, aVelocity;
          varying vec2 vUv;
          varying float vHeat;
          void main() {
            vec4 a = viewMatrix * vec4(aPlace.xyz, 1.0);
            vec4 b = viewMatrix * vec4(aPlace.xyz - aVelocity.xyz * 0.022, 1.0);
            vec2 side = normalize(vec2(-(a.y - b.y), a.x - b.x) + 1e-5);
            vec4 p = mix(b, a, position.y * 0.5 + 0.5);
            p.xy += side * position.x * (0.007 + 0.0009 * -p.z);
            vUv = position.xy;
            vHeat = aPlace.w;
            gl_Position = projectionMatrix * p;
          }`,
        fragmentShader: /* glsl */ `
          varying vec2 vUv;
          varying float vHeat;
          void main() {
            vec3 color = mix(vec3(3.0, 0.7, 0.08), vec3(9.0, 6.0, 3.0), vHeat * vHeat);
            gl_FragColor = vec4(color * (1.0 - vUv.x * vUv.x) * smoothstep(-1.0, 0.8, vUv.y) * min(vHeat * 3.0, 1.0), 1.0);
          }`,
      }),
    );
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 8;
  }

  burst(count: number, x: number, y: number, z: number, vx: number, vz: number, energy: number): void {
    for (let i = 0; i < count; i++) {
      const o = this.next * SPARK;
      this.next = (this.next + 1) % this.capacity;
      const a = Math.random() * Math.PI * 2;
      const r = Math.random() * energy;
      const life = 0.25 + Math.random() * 0.55;
      this.pool.set([
        x, y, z, vx * (0.4 + Math.random() * 0.5) + Math.cos(a) * r, Math.random() * energy * 0.9, vz * (0.4 + Math.random() * 0.5) + Math.sin(a) * r,
        life, y - 0.42,
      ], o);
    }
  }

  clear(): void {
    this.pool.fill(0);
    this.mesh.geometry.instanceCount = 0;
  }

  update(dt: number): void {
    const place = this.data[0]!.array as Float32Array;
    const velocity = this.data[1]!.array as Float32Array;
    const p = this.pool;
    let n = 0;
    for (let i = 0; i < this.capacity; i++) {
      const o = i * SPARK;
      if (p[o + 6]! <= 0) continue;
      p[o + 6]! -= dt;
      p[o + 4]! -= 9.8 * dt;
      p[o]! += p[o + 3]! * dt;
      p[o + 1]! += p[o + 4]! * dt;
      p[o + 2]! += p[o + 5]! * dt;
      if (p[o + 1]! < p[o + 7]!) {
        p[o + 1] = p[o + 7]!;
        p[o + 4] = Math.abs(p[o + 4]!) * 0.45;
      }
      const k = n * 4;
      for (let a = 0; a < 3; a++) {
        place[k + a] = p[o + a]!;
        velocity[k + a] = p[o + 3 + a]!;
      }
      place[k + 3] = Math.max(0, Math.min(1, p[o + 6]! * 2));
      n++;
    }
    upload(this.data, n);
    this.mesh.geometry.instanceCount = n;
  }
}

function upload(data: readonly InstancedBufferAttribute[], count: number): void {
  if (count === 0) return;
  for (const d of data) {
    d.clearUpdateRanges();
    d.addUpdateRange(0, count * 4);
    d.needsUpdate = true;
  }
}

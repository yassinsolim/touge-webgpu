import { DoubleSide, Float32BufferAttribute, Mesh, ShaderMaterial, type BufferGeometry, type Color } from 'three';
import { WIPER_PERIOD, type Wipers } from '../effects/wipers';
import { damp, lerp, smoothstep } from '../math';
import { HASH_GLSL, LAYER_GROUND, shared } from '../render/uniforms';
import { range, sheet, type Surface } from './body';

/** Radians from parked to the top of a stroke. */
const SWEEP = 1.85;

/**
 * The windscreen seen from the seats: drops or flakes that gather and run, and two blades
 * that clear them. Every point works out for itself when a blade last passed over it, so
 * the picture needs no texture to remember the glass.
 */
export class Windscreen {
  readonly mesh: Mesh<BufferGeometry, ShaderMaterial>;
  private flow = 0;
  private amount = 0;

  /** `top` is where the glass meets the roof along the cabin surface. */
  constructor(cabin: Surface, top: number) {
    const us = range(0.01, top * 0.99, 16);
    const vs = range(-0.455, 0.455, 24);
    const g = sheet(cabin, us, vs, -0.004);
    // Flat coordinates in metres: across the car, and up the glass from its base.
    const p = g.getAttribute('position');
    const at = new Float32Array(p.count * 2);
    for (let i = 0; i < p.count; i++) {
      const below = i - vs.length;
      const rise = below < 0 ? 0 : at[below * 2 + 1]! + Math.hypot(p.getY(i) - p.getY(below), p.getZ(i) - p.getZ(below));
      at[i * 2] = p.getX(i);
      at[i * 2 + 1] = rise;
    }
    g.setAttribute('aGlass', new Float32BufferAttribute(at, 2));
    this.mesh = new Mesh(g, material());
    this.mesh.visible = false;
    this.mesh.renderOrder = 12;
    // The road mirror must not see it.
    this.mesh.layers.set(LAYER_GROUND);
  }

  /** `falling` is the rain or snow outside, `lamp` the street light at the car. */
  update(dt: number, wipers: Wipers, falling: number, snow: boolean, speed: number, lamp: Color): void {
    const u = this.mesh.material.uniforms;
    // Glass stays wet for a while after the car drives under cover.
    this.amount = lerp(this.amount, falling, damp(falling > this.amount ? 1.5 : 0.35, dt));
    // Standing still, drops run down. At speed the air pushes them up.
    this.flow += dt * lerp(-0.3, 1.5, smoothstep(6, 30, speed));
    u.uPhase!.value = wipers.phase;
    u.uIdle!.value = Math.min(wipers.idle, 30);
    u.uAmount!.value = this.amount;
    u.uSnow!.value = snow ? 1 : 0;
    u.uFlow!.value = this.flow;
    u.uLamp!.value.copy(lamp);
  }
}

function material(): ShaderMaterial {
  return new ShaderMaterial({
    transparent: true, depthWrite: false, premultipliedAlpha: true, side: DoubleSide,
    uniforms: {
      uPhase: { value: 0 }, uIdle: { value: 0 }, uAmount: { value: 0 }, uSnow: { value: 0 }, uFlow: { value: 0 },
      uLamp: { value: shared.uFogColor.value.clone() },
    },
    vertexShader: 'attribute vec2 aGlass; varying vec2 vGlass; void main() { vGlass = aGlass; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: /* glsl */ `
      ${HASH_GLSL}
      uniform float uPhase, uIdle, uAmount, uSnow, uFlow;
      uniform vec3 uLamp;
      varying vec2 vGlass;
      const float SWEEP = ${SWEEP.toFixed(3)};
      const float PERIOD = ${WIPER_PERIOD.toFixed(3)};
      const float REACH = 0.58;
      float blade = 0.0;
      // Seconds since the blade on this pivot passed here; large outside its arc.
      float wiped(vec2 pivot) {
        vec2 d = vec2(pivot.x - vGlass.x, vGlass.y - pivot.y);
        float r = length(d);
        float now = SWEEP * (0.5 - 0.5 * cos(uPhase * 6.2831853));
        vec2 along = vec2(cos(now), sin(now));
        float s = dot(d, along);
        float t = abs(d.y * along.x - d.x * along.y);
        float aa = fwidth(vGlass.x) + 1e-5;
        blade = max(blade, smoothstep(0.0065 + aa, 0.0065 - aa, t) * step(0.1, s) * step(s, REACH));
        blade = max(blade, smoothstep(0.011 + aa, 0.011 - aa, t) * step(0.0, s) * step(s, 0.36));
        float q = atan(d.y, d.x) / SWEEP;
        if (r < 0.1 || r > REACH || q < 0.0 || q > 1.0) return 60.0;
        float up = acos(1.0 - 2.0 * q) / 6.2831853;
        float down = 1.0 - up;
        if (uPhase >= down) return (uPhase - down) * PERIOD;
        if (uPhase >= up) return (uPhase - up) * PERIOD;
        return (uPhase + up) * PERIOD + uIdle;
      }
      void main() {
        float since = min(wiped(vec2(0.5, 0.05)), wiped(vec2(-0.06, 0.05)));
        float wet = uAmount * mix(0.1, 1.0, smoothstep(0.0, mix(2.2, 3.2, uSnow), since));
        float cover = 0.0;
        float shine = 0.0;
        // Drops that sit still, in two sizes.
        for (int k = 0; k < 2; k++) {
          vec2 p = vGlass * (k == 0 ? 42.0 : 78.0) + float(k) * 31.7;
          vec2 cell = floor(p);
          vec2 h = hash22(cell);
          float r = mix(0.1 + 0.2 * h.x, 0.16 + 0.26 * h.x, uSnow);
          vec2 o = fract(p) - 0.5 - (h - 0.5) * 0.5;
          float here = smoothstep(0.0, 0.12, wet * 0.62 - hash12(cell + 9.1));
          float body = here * smoothstep(r, r * mix(0.72, 0.15, uSnow), length(o * vec2(1.0, 0.86)));
          cover = max(cover, body);
          shine += here * smoothstep(r * 0.5, 0.0, length(o + vec2(0.3, -0.34) * r));
        }
        // Drops that run, each column at its own pace, leaving a thin trail.
        float x = vGlass.x * 24.0 + 0.22 * sin(vGlass.y * 17.0 + floor(vGlass.x * 24.0));
        float column = floor(x);
        float own = hash12(vec2(column, 3.7));
        float y = vGlass.y * 2.4 - uFlow * (0.5 + own);
        float f = fract(y);
        float runs = smoothstep(0.0, 0.2, wet * mix(0.75, 0.4, uSnow) - hash12(vec2(column, floor(y))));
        float trail = smoothstep(0.1, 0.9, f) * smoothstep(0.97, 0.92, f);
        float width = mix(0.05, 0.13, smoothstep(0.84, 0.93, f));
        float streak = runs * trail * smoothstep(width, width * 0.3, abs(fract(x) - 0.5));
        cover = max(cover, streak * 0.7);
        shine += streak * 0.35;

        vec3 light = uLamp * 0.11 + vec3(0.045, 0.055, 0.075);
        vec3 rain = light * (cover * 0.3 + shine * 1.5);
        vec3 flakes = light * cover * 1.5;
        vec3 color = mix(rain, flakes, uSnow);
        float alpha = cover * mix(0.3, 0.62, uSnow);
        gl_FragColor = vec4(mix(color, vec3(0.004), blade), mix(alpha, 1.0, blade));
      }`,
  });
}

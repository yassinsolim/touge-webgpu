import {
  Color, HalfFloatType, LinearFilter, Mesh, NoBlending, OrthographicCamera, PerspectiveCamera, PlaneGeometry, ShaderMaterial,
  Vector2, Vector3, Vector4, WebGLRenderTarget, type Scene, type WebGLRenderer,
} from 'three';
import { LAYER_GROUND, shared } from './uniforms';
import type { QualitySettings } from './quality';

const FULLSCREEN_VERTEX = /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

const DOWN_FRAGMENT = /* glsl */ `
uniform sampler2D uSource;
uniform vec2 uTexel;
uniform float uFirst;
varying vec2 vUv;
vec3 tap(vec2 o) { return texture2D(uSource, vUv + o * uTexel).rgb; }
vec3 soften(vec3 c) {
  // Weighs fireflies down and keeps only light above the knee on the first level.
  float peak = max(c.r, max(c.g, c.b));
  float knee = smoothstep(0.75, 2.4, peak);
  return c * mix(1.0, knee / (1.0 + peak * 0.06), uFirst);
}
void main() {
  vec3 c = soften(tap(vec2(0.0))) * 4.0;
  c += soften(tap(vec2(-1.0, -1.0))) + soften(tap(vec2(1.0, -1.0)));
  c += soften(tap(vec2(-1.0, 1.0))) + soften(tap(vec2(1.0, 1.0)));
  gl_FragColor = vec4(min(c / 8.0, vec3(60.0)), 1.0);
}
`;

const UP_FRAGMENT = /* glsl */ `
uniform sampler2D uSource;
uniform sampler2D uBase;
uniform vec2 uTexel;
uniform float uMix;
varying vec2 vUv;
vec3 tap(vec2 o) { return texture2D(uSource, vUv + o * uTexel).rgb; }
void main() {
  vec3 c = (tap(vec2(-1.0, 0.0)) + tap(vec2(1.0, 0.0)) + tap(vec2(0.0, -1.0)) + tap(vec2(0.0, 1.0))) * 2.0;
  c += tap(vec2(-0.5, 0.5)) + tap(vec2(0.5, 0.5)) + tap(vec2(-0.5, -0.5)) + tap(vec2(0.5, -0.5));
  gl_FragColor = vec4(texture2D(uBase, vUv).rgb + c / 12.0 * uMix, 1.0);
}
`;

const FINAL_FRAGMENT = /* glsl */ `
uniform sampler2D uSource;
uniform sampler2D uBloom;
uniform float uBloomGain;
uniform float uExposure;
uniform float uSpeed;
uniform float uTime;
uniform float uSaturation;
uniform vec3 uShadowTint;
uniform vec3 uHighTint;
uniform vec2 uResolution;
uniform float uSmear;
varying vec2 vUv;

float hash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
// ACES fit by Stephen Hill: keeps hot sodium light from clipping to flat orange.
vec3 aces(vec3 c) {
  c = mat3(0.59719, 0.07600, 0.02840, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777) * c;
  c = (c * (c + 0.0245786) - 0.000090537) / (c * (0.983729 * c + 0.4329510) + 0.238081);
  c = mat3(1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602) * c;
  return clamp(c, 0.0, 1.0);
}
void main() {
  vec2 toCentre = vUv - vec2(0.5, 0.47);
  float edge = dot(toCentre, toCentre);
  vec3 color;
  float smear = uSpeed * edge * uSmear;
  if (smear > 0.0006) {
    color = vec3(0.0);
    float jitter = hash(gl_FragCoord.xy + fract(uTime) * 61.0);
    for (int i = 0; i < 6; i++) {
      float k = (float(i) + jitter) / 6.0;
      color += texture2D(uSource, vUv - toCentre * smear * k).rgb;
    }
    color /= 6.0;
  } else {
    color = texture2D(uSource, vUv).rgb;
  }
  color += texture2D(uBloom, vUv).rgb * uBloomGain;
  color *= uExposure;
  color = aces(color);
  float luma = dot(color, vec3(0.2126, 0.7152, 0.0722));
  color = mix(vec3(luma), color, uSaturation);
  color += uShadowTint * (1.0 - luma) * (1.0 - luma) * 0.03;
  color *= mix(vec3(1.0), uHighTint, luma);
  float aspect = uResolution.x / uResolution.y;
  float v = dot(toCentre * vec2(min(aspect, 1.6) * 0.72, 1.0), toCentre * vec2(min(aspect, 1.6) * 0.72, 1.0));
  color *= 1.0 - smoothstep(0.12, 0.75, v) * 0.62;
  color = max(color, 0.0);
  color = mix(color * 12.92, 1.055 * pow(color, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, color));
  color += (hash(gl_FragCoord.xy + fract(uTime * 1.37) * 191.0) - 0.5) * 0.022;
  gl_FragColor = vec4(color, 1.0);
}
`;

const LEVELS = 6;

/**
 * Renders a frame: mirrored pass for wet ground, HDR scene, bloom pyramid, then tone
 * mapping, grading and grain straight to the canvas.
 */
export class Pipeline {
  exposure = 1;
  /** 0 to 1, drives the edge smear. */
  speed = 0;
  bloomGain = 0.9;
  saturation = 1.08;
  readonly shadowTint = new Color(0.2, 0.5, 1);
  readonly highTint = new Color(1, 0.99, 0.96);
  /** Plane the mirror reflects in, in world space. */
  readonly mirrorPoint = new Vector3();
  readonly mirrorNormal = new Vector3(0, 1, 0);

  private settings: QualitySettings;
  private scene: WebGLRenderTarget;
  private mirror: WebGLRenderTarget;
  private bloomLevels: WebGLRenderTarget[] = [];
  private bloomUps: WebGLRenderTarget[] = [];
  private readonly flat = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly quad = new Mesh(new PlaneGeometry(2, 2));
  private readonly down: ShaderMaterial;
  private readonly up: ShaderMaterial;
  private readonly final: ShaderMaterial;
  private readonly mirrorCamera = new PerspectiveCamera();
  private width = 1;
  private height = 1;

  constructor(private readonly renderer: WebGLRenderer, settings: QualitySettings) {
    this.settings = settings;
    this.scene = this.makeScene();
    this.mirror = target(1, 1, true);
    const pass = (fragmentShader: string, uniforms: ShaderMaterial['uniforms']): ShaderMaterial =>
      new ShaderMaterial({
        vertexShader: FULLSCREEN_VERTEX, fragmentShader, uniforms, depthTest: false, depthWrite: false, blending: NoBlending,
      });
    this.down = pass(DOWN_FRAGMENT, { uSource: { value: null }, uTexel: { value: new Vector2() }, uFirst: { value: 0 } });
    this.up = pass(UP_FRAGMENT, {
      uSource: { value: null }, uBase: { value: null }, uTexel: { value: new Vector2() }, uMix: { value: 1 },
    });
    this.final = pass(FINAL_FRAGMENT, {
      uSource: { value: null }, uBloom: { value: null }, uBloomGain: { value: 1 }, uExposure: { value: 1 }, uSpeed: { value: 0 },
      uTime: shared.uTime, uSaturation: { value: 1 }, uShadowTint: { value: this.shadowTint }, uHighTint: { value: this.highTint },
      uResolution: { value: new Vector2() }, uSmear: { value: 1 },
    });
    this.quad.frustumCulled = false;
  }

  configure(settings: QualitySettings): void {
    const samples = this.settings.samples;
    this.settings = settings;
    if (samples !== settings.samples) {
      this.scene.dispose();
      this.scene = this.makeScene();
    }
    this.resize(this.width, this.height);
  }

  /** Drawing buffer size in physical pixels. */
  resize(width: number, height: number): void {
    this.width = Math.max(2, Math.floor(width));
    this.height = Math.max(2, Math.floor(height));
    this.scene.setSize(this.width, this.height);
    const m = Math.max(this.settings.mirror, 0.05);
    this.mirror.setSize(Math.max(2, Math.floor(this.width * m)), Math.max(2, Math.floor(this.height * m)));
    for (const t of [...this.bloomLevels, ...this.bloomUps]) t.dispose();
    this.bloomLevels = [];
    this.bloomUps = [];
    let w = this.width;
    let h = this.height;
    const first = this.settings.bloomScale;
    for (let i = 0; i < LEVELS; i++) {
      w = Math.max(2, Math.floor(w * (i === 0 ? first : 0.5)));
      h = Math.max(2, Math.floor(h * (i === 0 ? first : 0.5)));
      this.bloomLevels.push(target(w, h, false));
      if (i < LEVELS - 1) this.bloomUps.push(target(w, h, false));
    }
  }

  render(scene: Scene, camera: PerspectiveCamera): void {
    const { renderer } = this;
    const mirrored = this.settings.mirror > 0 && shared.uWet.value > 0.02;
    shared.uReflectionOn.value = 0;
    if (mirrored) this.renderMirror(scene, camera);
    shared.uReflectionOn.value = mirrored ? 1 : 0;
    shared.uReflection.value = this.mirror.texture;

    camera.layers.enable(LAYER_GROUND);
    renderer.setRenderTarget(this.scene);
    renderer.render(scene, camera);

    let source = this.scene;
    for (let i = 0; i < LEVELS; i++) {
      const u = this.down.uniforms;
      u.uSource!.value = source.texture;
      u.uTexel!.value.set(1 / source.width, 1 / source.height);
      u.uFirst!.value = i === 0 ? 1 : 0;
      source = this.bloomLevels[i]!;
      this.draw(this.down, source);
    }
    for (let i = LEVELS - 2; i >= 0; i--) {
      const u = this.up.uniforms;
      u.uSource!.value = source.texture;
      u.uBase!.value = this.bloomLevels[i]!.texture;
      u.uTexel!.value.set(1 / source.width, 1 / source.height);
      u.uMix!.value = 0.95;
      source = this.bloomUps[i]!;
      this.draw(this.up, source);
    }
    const f = this.final.uniforms;
    f.uSource!.value = this.scene.texture;
    f.uBloom!.value = source.texture;
    f.uBloomGain!.value = (this.bloomGain / LEVELS) * 1.35;
    f.uExposure!.value = this.exposure;
    f.uSpeed!.value = this.speed;
    f.uSmear!.value = this.settings.smear ? 0.16 : 0;
    f.uSaturation!.value = this.saturation;
    f.uResolution!.value.set(this.width, this.height);
    this.draw(this.final, null);
  }

  private makeScene(): WebGLRenderTarget {
    const t = target(this.width || 2, this.height || 2, true);
    t.samples = this.settings.samples;
    return t;
  }

  private draw(material: ShaderMaterial, to: WebGLRenderTarget | null): void {
    this.quad.material = material;
    this.renderer.setRenderTarget(to);
    this.renderer.render(this.quad, this.flat);
  }

  private renderMirror(scene: Scene, camera: PerspectiveCamera): void {
    const normal = this.mirrorNormal;
    const point = this.mirrorPoint;
    camera.updateMatrixWorld();
    const eye = scratchA.setFromMatrixPosition(camera.matrixWorld);
    const toPlane = scratchB.copy(point).sub(eye);
    if (toPlane.dot(normal) > -0.05) return;
    const view = this.mirrorCamera;
    const look = scratchC.set(0, 0, -1).transformDirection(camera.matrixWorld).add(eye);
    const up = scratchD.set(0, 1, 0).transformDirection(camera.matrixWorld).reflect(normal);
    const height = scratchB.copy(eye).sub(point).dot(normal);
    view.position.copy(eye).addScaledVector(normal, -2 * height);
    const below = scratchB.copy(look).sub(point).dot(normal);
    look.addScaledVector(normal, -2 * below);
    view.up.copy(up);
    view.lookAt(look);
    view.near = camera.near;
    view.far = camera.far;
    view.updateMatrixWorld();
    view.projectionMatrix.copy(camera.projectionMatrix);

    shared.uReflectionMatrix.value
      .set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1)
      .multiply(view.projectionMatrix)
      .multiply(view.matrixWorldInverse);

    // Clip at the road plane (oblique near plane) so nothing under the road leaks in.
    const inverse = view.matrixWorldInverse;
    const n = scratchB.copy(normal).transformDirection(inverse);
    const q = scratchA.copy(point).addScaledVector(normal, -0.06).applyMatrix4(inverse);
    clip.set(n.x, n.y, n.z, -n.dot(q));
    const e = view.projectionMatrix.elements;
    const x = (Math.sign(clip.x) + e[8]!) / e[0]!;
    const y = (Math.sign(clip.y) + e[9]!) / e[5]!;
    const w = (1 + e[10]!) / e[14]!;
    clip.multiplyScalar(2 / (clip.x * x + clip.y * y - clip.z + clip.w * w));
    e[2] = clip.x;
    e[6] = clip.y;
    e[10] = clip.z + 1;
    e[14] = clip.w;
    view.projectionMatrixInverse.copy(view.projectionMatrix).invert();

    const shadows = this.renderer.shadowMap.autoUpdate;
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.setRenderTarget(this.mirror);
    this.renderer.render(scene, view);
    this.renderer.shadowMap.autoUpdate = shadows;
  }
}

const scratchA = new Vector3();
const scratchB = new Vector3();
const scratchC = new Vector3();
const scratchD = new Vector3();
const clip = new Vector4();

function target(width: number, height: number, depth: boolean): WebGLRenderTarget {
  return new WebGLRenderTarget(width, height, {
    type: HalfFloatType, minFilter: LinearFilter, magFilter: LinearFilter, depthBuffer: depth, generateMipmaps: false,
  });
}

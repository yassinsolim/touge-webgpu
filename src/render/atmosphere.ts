import {
  BackSide, Color, DirectionalLight, FogExp2, HemisphereLight, Mesh, PMREMGenerator, Scene, ShaderMaterial, SphereGeometry, Vector3,
  type Texture, type WebGLRenderer,
} from 'three';
import { HASH_GLSL, shared } from './uniforms';
import { textures } from './textures';
import type { Pipeline } from './pipeline';

export type AtmosphereId = 'rain' | 'snow' | 'night' | 'sunset';

interface AtmospherePreset {
  name: string;
  note: string;
  zenith: number;
  horizon: number;
  /** City glow or afterglow near the vista side. */
  glow: number;
  glowGain: number;
  cloud: number;
  cloudColor: number;
  stars: number;
  /** Direction toward the moon or sun. */
  lightFrom: [number, number, number];
  disc: number;
  discGain: number;
  light: number;
  lightGain: number;
  skyFill: number;
  groundFill: number;
  fillGain: number;
  fog: number;
  fogDensity: number;
  lampGain: number;
  wet: number;
  rain: number;
  snow: number;
  grip: number;
  exposure: number;
  saturation: number;
  bloom: number;
  environment: number;
}

export const ATMOSPHERES: Record<AtmosphereId, AtmospherePreset> = {
  rain: {
    name: 'Midnight Rain', note: 'Wet road, less grip',
    zenith: 0x0a101d, horizon: 0x26344e, glow: 0xff9a52, glowGain: 0.3, cloud: 1, cloudColor: 0x2a3040, stars: 0,
    lightFrom: [0.4, 0.8, -0.35], disc: 0xffffff, discGain: 0, light: 0x8fb0dd, lightGain: 1,
    skyFill: 0x40587c, groundFill: 0x0a0c10, fillGain: 2, fog: 0x1a2436, fogDensity: 0.0042,
    lampGain: 1.15, wet: 1, rain: 1, snow: 0, grip: 0.86, exposure: 1.45, saturation: 1.1, bloom: 1, environment: 1.7,
  },
  snow: {
    name: 'Midnight Snowfall', note: 'Cold, slick road and drifting snow',
    zenith: 0x0b1120, horizon: 0x303c58, glow: 0xff9a52, glowGain: 0.25, cloud: 1, cloudColor: 0x343b4e, stars: 0,
    lightFrom: [0.4, 0.8, -0.35], disc: 0xffffff, discGain: 0, light: 0x9db6e0, lightGain: 0.9,
    skyFill: 0x4a5f88, groundFill: 0x1a2030, fillGain: 1.6, fog: 0x222c42, fogDensity: 0.0046,
    lampGain: 1.1, wet: 0.35, rain: 0, snow: 1, grip: 0.86, exposure: 1.35, saturation: 1.1, bloom: 1, environment: 1.5,
  },
  night: {
    name: 'Clear Neon Night', note: 'Cold air, damp patches',
    zenith: 0x070c1f, horizon: 0x25365f, glow: 0xff7a48, glowGain: 0.75, cloud: 0.25, cloudColor: 0x1b2440, stars: 1,
    lightFrom: [-0.45, 0.62, 0.5], disc: 0xdfe9ff, discGain: 5, light: 0x9db8ee, lightGain: 1.5,
    skyFill: 0x4a68a0, groundFill: 0x0b0d14, fillGain: 2, fog: 0x141f3c, fogDensity: 0.0017,
    lampGain: 1.1, wet: 0.42, rain: 0, snow: 0, grip: 0.97, exposure: 1.4, saturation: 1.16, bloom: 1, environment: 1.7,
  },
  sunset: {
    name: 'Golden Sunset', note: 'Dry and warm, full grip',
    zenith: 0x27406f, horizon: 0xf0a060, glow: 0xff7a30, glowGain: 1.1, cloud: 0.55, cloudColor: 0xe08a66, stars: 0,
    lightFrom: [-0.86, 0.2, -0.42], disc: 0xffd9a0, discGain: 30, light: 0xffb070, lightGain: 8,
    skyFill: 0x8e9cc4, groundFill: 0x3a2c22, fillGain: 3.6, fog: 0xc08a68, fogDensity: 0.00125,
    lampGain: 0.3, wet: 0, rain: 0, snow: 0, grip: 1, exposure: 1.05, saturation: 1.08, bloom: 0.7, environment: 1.5,
  },
};

export const ATMOSPHERE_IDS: readonly AtmosphereId[] = ['rain', 'snow', 'night', 'sunset'];

const SKY_VERTEX = /* glsl */ `
varying vec3 vDirection;
void main() {
  vDirection = normalize(position);
  vec4 p = projectionMatrix * mat4(mat3(modelViewMatrix)) * vec4(position, 1.0);
  gl_Position = p.xyww;
}
`;

const SKY_FRAGMENT = /* glsl */ `
uniform vec3 uZenith, uHorizon, uGlow, uCloudColor, uDisc, uLightFrom;
uniform float uGlowGain, uCloud, uStars, uDiscGain, uTime;
uniform sampler2D uNoise;
varying vec3 vDirection;
${HASH_GLSL}
void main() {
  vec3 d = normalize(vDirection);
  float up = max(d.y, 0.0);
  vec3 color = mix(uHorizon, uZenith, pow(up, 0.42));
  float toSun = max(dot(d, normalize(uLightFrom)), 0.0);
  // Glow hugs the horizon and leans toward the city.
  float side = 0.45 + 0.55 * max(dot(normalize(d.xz + 1e-4), normalize(vec2(-0.8, -0.6))), 0.0);
  color += uGlow * uGlowGain * exp(-abs(d.y) * 9.0) * side * 0.42;
  color += uDisc * pow(toSun, 9.0) * 0.045 * uDiscGain * 0.2;
  if (uStars > 0.0 && d.y > 0.0) {
    vec2 sphere = vec2(atan(d.x, d.z) * 90.0, asin(d.y) * 110.0);
    vec2 cell = floor(sphere);
    vec2 star = hash22(cell);
    float seed = hash12(cell + 7.7);
    float dist = length((fract(sphere) - 0.2 - star * 0.6) * vec2(cos(asin(d.y)), 1.0));
    float twinkle = 0.75 + 0.25 * sin(uTime * (1.0 + seed * 3.0) + seed * 40.0);
    color += vec3(0.8, 0.9, 1.0) * smoothstep(0.11, 0.0, dist) * step(0.87, seed) * (seed - 0.8) * 9.0 * twinkle * uStars * smoothstep(0.02, 0.3, d.y);
  }
  float disc = smoothstep(0.99962, 0.99978, toSun);
  color += uDisc * uDiscGain * (disc + pow(toSun, 900.0) * 0.14);
  if (d.y > 0.01) {
    vec2 uv = d.xz / (d.y + 0.16) * 0.11 + uTime * 0.0006;
    float n = texture2D(uNoise, uv).r * 0.65 + texture2D(uNoise, uv * 2.7 + 0.31).g * 0.35;
    float cover = smoothstep(1.02 - uCloud * 0.72, 1.3 - uCloud * 0.5, n + 0.28) * smoothstep(0.01, 0.16, d.y);
    vec3 lit = uCloudColor * (0.45 + 0.6 * n) + uGlow * uGlowGain * 0.14 * exp(-d.y * 3.2) + uDisc * pow(toSun, 5.0) * uDiscGain * 0.03;
    color = mix(color, lit, cover * 0.88);
  }
  gl_FragColor = vec4(color, 1.0);
}
`;

/** Sky, fog, sun or moon, fill light and image-based reflections for one scene. */
export class Atmosphere {
  id: AtmosphereId = 'rain';
  readonly key = new DirectionalLight();
  readonly fill = new HemisphereLight();
  readonly sky: Mesh<SphereGeometry, ShaderMaterial>;
  private readonly fog = new FogExp2(0, 0.001);
  private readonly lightFrom = new Vector3();
  private environment: Texture | null = null;

  constructor(private readonly renderer: WebGLRenderer, private readonly pipeline: Pipeline) {
    this.sky = new Mesh(
      new SphereGeometry(10, 48, 32),
      new ShaderMaterial({
        vertexShader: SKY_VERTEX, fragmentShader: SKY_FRAGMENT, side: BackSide, depthWrite: false,
        uniforms: {
          uZenith: { value: new Color() }, uHorizon: { value: new Color() }, uGlow: { value: new Color() },
          uCloudColor: { value: new Color() }, uDisc: { value: new Color() }, uLightFrom: { value: this.lightFrom },
          uGlowGain: { value: 0 }, uCloud: { value: 0 }, uStars: { value: 0 }, uDiscGain: { value: 0 }, uTime: shared.uTime,
          uNoise: { value: textures().noise },
        },
      }),
    );
    this.sky.frustumCulled = false;
    this.sky.renderOrder = 10;
    this.key.castShadow = true;
    this.key.shadow.mapSize.set(2048, 2048);
    this.key.shadow.bias = -0.0004;
    this.key.shadow.normalBias = 0.03;
    const c = this.key.shadow.camera;
    c.left = c.bottom = -22;
    c.right = c.top = 22;
    c.near = 1;
    c.far = 130;
  }

  get preset(): AtmospherePreset {
    return ATMOSPHERES[this.id];
  }

  attach(scene: Scene): void {
    scene.add(this.key, this.key.target, this.fill, this.sky);
    scene.fog = this.fog;
    scene.environment = this.environment;
    scene.environmentIntensity = this.preset.environment;
  }

  apply(id: AtmosphereId, scene: Scene): void {
    this.id = id;
    const p = this.preset;
    const u = this.sky.material.uniforms;
    u.uZenith!.value.set(p.zenith);
    u.uHorizon!.value.set(p.horizon);
    u.uGlow!.value.set(p.glow);
    u.uCloudColor!.value.set(p.cloudColor);
    u.uDisc!.value.set(p.disc);
    u.uGlowGain!.value = p.glowGain;
    u.uCloud!.value = p.cloud;
    u.uStars!.value = p.stars;
    u.uDiscGain!.value = p.discGain;
    this.lightFrom.set(...p.lightFrom).normalize();
    this.key.color.set(p.light);
    this.key.intensity = p.lightGain;
    this.fill.color.set(p.skyFill);
    this.fill.groundColor.set(p.groundFill);
    this.fill.intensity = p.fillGain;
    this.fog.color.set(p.fog);
    this.fog.density = p.fogDensity;
    shared.uFogColor.value.copy(this.fog.color);
    shared.uFogDensity.value = p.fogDensity;
    shared.uLampGain.value = p.lampGain;
    shared.uWet.value = p.wet;
    shared.uRain.value = p.rain;
    this.pipeline.exposure = p.exposure;
    this.pipeline.saturation = p.saturation;
    this.pipeline.bloomGain = p.bloom;
    this.pipeline.shadowTint.set(id === 'sunset' ? 0x5a3c7a : 0x2a66b8);

    // Reflections come from this very sky, so paint and glass always match it.
    const generator = new PMREMGenerator(this.renderer);
    const stage = new Scene();
    stage.add(this.sky);
    this.environment?.dispose();
    this.environment = generator.fromScene(stage, 0.01, 0.1, 50).texture;
    generator.dispose();
    this.attach(scene);
  }

  /** Keeps the shadow box around the car. */
  follow(x: number, y: number, z: number): void {
    // Snap to shadow texels, or edges crawl while driving.
    const texel = 44 / 2048;
    const sx = Math.round(x / texel) * texel;
    const sz = Math.round(z / texel) * texel;
    this.key.target.position.set(sx, y, sz);
    this.key.position.copy(this.key.target.position).addScaledVector(this.lightFrom, 60);
  }
}

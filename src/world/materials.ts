import {
  AdditiveBlending, Color, DoubleSide, MeshStandardMaterial, ShaderMaterial, Vector4, type IUniform, type MeshStandardMaterialParameters,
  type WebGLProgramParametersWithUniforms,
} from 'three';
import { FOG_GLSL, HASH_GLSL, fogUniforms, shared } from '../render/uniforms';
import { textures } from '../render/textures';
import type { IcePatch } from './track';

/** Adds the baked lamp light (`aLight`) to a standard material. */
export function lampLit(parameters: MeshStandardMaterialParameters, foliage = false): MeshStandardMaterial {
  const m = new MeshStandardMaterial(parameters);
  m.onBeforeCompile = (shader) => {
    addLampLight(shader);
    // Foliage cards share one rounded normal field, so their back faces must not flip it.
    if (foliage) {
      shader.fragmentShader = shader.fragmentShader.replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\nnormal *= faceDirection;');
    }
  };
  m.customProgramCacheKey = () => `lamp-lit-${foliage}`;
  return m;
}

function addLampLight(shader: WebGLProgramParametersWithUniforms): void {
  shader.uniforms.uLampGain = shared.uLampGain;
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', '#include <common>\nattribute vec3 aLight;\nvarying vec3 vLamp;')
    .replace('#include <begin_vertex>', '#include <begin_vertex>\nvLamp = aLight;');
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', '#include <common>\nuniform float uLampGain;\nvarying vec3 vLamp;')
    .replace(
      '#include <lights_fragment_end>',
      '#include <lights_fragment_end>\nreflectedLight.indirectDiffuse += diffuseColor.rgb * vLamp * uLampGain;',
    );
}

export interface RoadStyle {
  halfWidth: number;
  highway: boolean;
  /** Ice on a winter course, middles in metres along the lap. */
  ice?: readonly IcePatch[];
}

/**
 * Asphalt: aggregate normal map, tyre-polished tracks, painted lines and rumble strips,
 * puddles in the low spots with rain rings, and the blurred mirror of the scene.
 */
export function roadMaterial(style: RoadStyle): MeshStandardMaterial {
  const m = new MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, metalness: 0 });
  const { ice } = style;
  m.defines = { ...m.defines, ...(style.highway ? { HIGHWAY: '' } : {}), ...(ice ? { ICE_COUNT: ice.length } : {}) };
  m.customProgramCacheKey = () => `road-${style.highway}-${ice?.length ?? 0}`;
  m.onBeforeCompile = (shader) => {
    addLampLight(shader);
    Object.assign(shader.uniforms, {
      uAsphalt: { value: textures().asphalt },
      uNoise: { value: textures().noise },
      uTime: shared.uTime,
      uWet: shared.uWet,
      uRain: shared.uRain,
      uReflection: shared.uReflection,
      uReflectionMatrix: shared.uReflectionMatrix,
      uReflectionOn: shared.uReflectionOn,
      uHalf: { value: style.halfWidth },
      uIce: { value: ice?.map((p) => new Vector4(...p)) ?? [] },
    } satisfies Record<string, IUniform>);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 aRoad;\nvarying vec4 vRoad;\nvarying vec3 vWorld;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvRoad = aRoad;\nvWorld = (modelMatrix * vec4(position, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${ROAD_HEADER}`)
      .replace('#include <color_fragment>', ROAD_COLOR)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = roadRoughness;')
      .replace('#include <normal_fragment_maps>', ROAD_NORMAL)
      .replace('#include <opaque_fragment>', `${ROAD_MIRROR}\n#include <opaque_fragment>`);
  };
  return m;
}

const ROAD_HEADER = /* glsl */ `
varying vec4 vRoad;
varying vec3 vWorld;
uniform sampler2D uAsphalt, uNoise, uReflection;
uniform mat4 uReflectionMatrix;
uniform float uTime, uWet, uRain, uReflectionOn, uHalf;
#ifdef ICE_COUNT
uniform vec4 uIce[ICE_COUNT];
#endif
${HASH_GLSL}
// Painted line of half width w centred where d is zero, antialiased.
float line(float d, float w) {
  float aa = fwidth(d) + 1e-4;
  return smoothstep(w + aa, w - aa, abs(d)) * min(1.0, w * 2.0 / aa);
}
float dash(float s, float on, float period) {
  float d = abs(mod(s, period) - on * 0.5) - on * 0.5;
  float aa = fwidth(s) + 1e-4;
  return smoothstep(aa, -aa, d);
}
// Expanding rings from raindrops, as a surface slope.
vec2 rings(vec2 p, float t) {
  vec2 slope = vec2(0.0);
  for (int k = 0; k < 2; k++) {
    vec2 q = p * (k == 0 ? 2.3 : 3.7) + float(k) * 17.3;
    vec2 cell = floor(q);
    vec2 h = hash22(cell);
    float life = fract(t * (0.9 + 0.5 * h.x) + h.y);
    vec2 o = fract(q) - 0.25 - 0.5 * hash22(cell + floor(t * (0.9 + 0.5 * h.x) + h.y));
    float d = length(o);
    float wave = sin((d - life * 0.5) * 42.0) * smoothstep(0.1, 0.0, abs(d - life * 0.5)) * (1.0 - life);
    slope += o / max(d, 0.01) * wave;
  }
  return slope;
}
`;

const ROAD_COLOR = /* glsl */ `
float lateral = vRoad.x;
float along = vRoad.y;
float sheltered = vRoad.w;
float viewDistance = length(vViewPosition);
vec2 ground = vWorld.xz;
vec4 stones = texture2D(uAsphalt, ground * 0.42);
vec4 stonesWide = texture2D(uAsphalt, ground * 0.061 + 0.37);
float patches = texture2D(uNoise, vec2(lateral * 0.045, along * 0.008)).r;
float broad = texture2D(uNoise, ground * 0.021).g;

float tone = mix(0.030, 0.062, stones.b) * mix(0.72, 1.25, patches) * mix(0.85, 1.15, stonesWide.b);
// Two darker, smoother bands per lane where tyres run.
#ifdef HIGHWAY
  float lanePosition = mod(lateral + uHalf - 0.9, (2.0 * uHalf - 1.8) / 3.0) / ((2.0 * uHalf - 1.8) / 3.0);
#else
  float lanePosition = fract(abs(lateral) / (uHalf - 0.5));
#endif
float track = smoothstep(0.16, 0.0, abs(abs(lanePosition - 0.5) - 0.24));
tone *= 1.0 - 0.28 * track;
// Sealed cracks and joints.
float crack = texture2D(uNoise, ground * 0.06).b;
float seal = smoothstep(0.012, 0.004, abs(crack - 0.5)) * smoothstep(0.5, 0.62, patches);
tone *= 1.0 - 0.55 * seal;
vec3 surface = vec3(tone * 0.96, tone, tone * 1.05);

float wear = smoothstep(0.16, 0.5, stones.a + broad * 0.55);
float white = line(abs(lateral) - (uHalf - 0.42), 0.075);
vec3 paint = vec3(0.72);
#ifdef HIGHWAY
  float laneWidth = (2.0 * uHalf - 1.8) / 3.0;
  white += line(abs(lateral) - laneWidth * 0.5, 0.07) * dash(along, 6.0, 15.0);
#else
  float centre = line(abs(lateral) - 0.13, 0.055);
  surface = mix(surface, vec3(0.62, 0.27, 0.035), centre * mix(0.55, 1.0, wear));
#endif
surface = mix(surface, paint, clamp(white, 0.0, 1.0) * mix(0.5, 1.0, wear));
// Rumble strip on the inside of tight bends.
float inside = smoothstep(0.011, 0.016, abs(vRoad.z)) * step(0.0, lateral * vRoad.z);
float strip = smoothstep(0.0, 0.03, abs(lateral) - (uHalf - 0.3)) * inside;
float blocks = step(0.5, fract(along * 0.5));
surface = mix(surface, mix(vec3(0.6), vec3(0.42, 0.03, 0.02), blocks) * mix(0.6, 1.0, wear), strip);

float wetness = uWet * (1.0 - sheltered * 0.92);
float low = texture2D(uNoise, vec2(lateral * 0.07, along * 0.021) + 0.2).a * 0.62 + broad * 0.38;
low += track * 0.07 + smoothstep(uHalf - 1.6, uHalf, abs(lateral)) * 0.08;
float puddle = smoothstep(0.66 - wetness * 0.12, 0.78 - wetness * 0.12, low) * smoothstep(0.1, 0.5, wetness) * (1.0 - strip);
float damp = clamp(wetness * (0.75 + 0.6 * low), 0.0, 1.0);
surface *= mix(1.0, 0.5, max(damp, puddle));
#ifdef ICE_COUNT
  // Same ovals as Track.gripAt, so what looks slippery is.
  float ice = 0.0;
  for (int i = 0; i < ICE_COUNT; i++) {
    ice = max(ice, smoothstep(1.0, 0.8, length(vec2((along - uIce[i].x) / uIce[i].z, (lateral - uIce[i].y) / uIce[i].w))));
  }
  float frost = texture2D(uNoise, ground * 0.17).r;
  float veins = smoothstep(0.03, 0.0, abs(texture2D(uNoise, ground * 0.11 + 0.4).g - 0.5));
  // A white, frosted edge makes each patch readable from a distance.
  float rim = smoothstep(0.95, 0.35, ice) * (0.5 + frost);
  float drift = texture2D(uNoise, vec2(lateral * 0.06, along * 0.017)).b;
  float snow = smoothstep(uHalf - 1.9, uHalf - 0.2, abs(lateral) + (drift - 0.5) * 3.0);
  snow = max(snow, 0.5 * smoothstep(0.5, 0.72, frost) * (1.0 - track));
  snow *= (1.0 - ice) * (1.0 - sheltered);
  surface = mix(surface, vec3(0.5, 0.56, 0.66) * (0.8 + 0.4 * stones.b), snow);
  surface = mix(surface, vec3(0.2, 0.42, 0.56) + vec3(0.4, 0.42, 0.4) * max(veins, rim), ice * 0.92);
  puddle = max(puddle * (1.0 - snow), ice * 0.5);
  damp = max(damp * (1.0 - snow), ice);
#endif
diffuseColor.rgb = surface;
float roadRoughness = mix(mix(0.9, 0.74, track), 0.36, damp);
roadRoughness = mix(roadRoughness, 0.5, clamp(white, 0.0, 1.0) * (1.0 - damp));
roadRoughness = mix(roadRoughness, 0.05, puddle);
// Distant texture averages out, so its slope has to come back as roughness.
roadRoughness = clamp(roadRoughness + (1.0 - puddle) * smoothstep(8.0, 70.0, viewDistance) * 0.12, 0.05, 1.0);
`;

const ROAD_NORMAL = /* glsl */ `
vec2 bump = (stones.xy - 0.5) * 0.9 * (1.0 - puddle * 0.97) * mix(1.0, 0.45, damp);
bump += (stonesWide.xy - 0.5) * 0.14 * (1.0 - puddle);
float near = smoothstep(34.0, 6.0, viewDistance);
if (uRain * near * (1.0 - sheltered) > 0.01) {
  bump += rings(ground, uTime) * near * uRain * (0.05 + 0.1 * puddle);
}
// Wind on standing water.
bump += (texture2D(uNoise, ground * 0.35 + uTime * 0.05).rg - 0.5) * 0.02 * puddle;
normal = normalize(normal + (viewMatrix * vec4(bump.x, 0.0, bump.y, 0.0)).xyz);
`;

const ROAD_MIRROR = /* glsl */ `
if (uReflectionOn * wetness > 0.01) {
  vec4 clipPosition = uReflectionMatrix * vec4(vWorld, 1.0);
  vec2 at = clipPosition.xy / clipPosition.w;
  float facing = clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0);
  // Rough water film stretches lights into vertical streaks; puddles stay sharp.
  float blur = mix(0.085, 0.006, puddle) * mix(1.0, 0.55, smoothstep(10.0, 90.0, viewDistance));
  vec2 shift = bump * mix(0.05, 0.16, puddle);
  float grain = hash12(gl_FragCoord.xy + fract(uTime) * 37.0);
  vec3 mirrored = vec3(0.0);
  float total = 0.0;
  for (int i = 0; i < 9; i++) {
    float k = (float(i) + grain) / 9.0 * 2.0 - 1.0;
    float weight = exp(-k * k * 2.6);
    vec2 uvAt = at + shift + vec2(k * blur * 0.1 * sin(float(i) * 2.4), k * blur);
    mirrored += min(texture2D(uReflection, uvAt).rgb, vec3(14.0)) * weight;
    total += weight;
  }
  mirrored /= total;
  float fresnel = 0.035 + 0.965 * pow(1.0 - facing, 4.0);
  float strength = fresnel * mix(damp * 0.62, 1.0, puddle) * smoothstep(0.0, 0.25, wetness);
  float inFrame = step(0.0, clipPosition.w) * smoothstep(0.0, 0.05, at.y) * smoothstep(1.0, 0.95, at.y);
  outgoingLight = mix(outgoingLight, mirrored, clamp(strength * 1.25, 0.0, 0.94) * inFrame);
}
`;

/** Self-lit parts: lamp heads, tubes, neon. Instance colour multiplies when present. */
export function glowMaterial(color: number, gain: number, lampGain = true): ShaderMaterial {
  return new ShaderMaterial({
    uniforms: { ...fogUniforms(), uColor: { value: new Color(color) }, uGain: { value: gain }, uLampGain: lampGain ? shared.uLampGain : { value: 1 } },
    vertexShader: /* glsl */ `
      varying vec3 vTint;
      varying float vDepth;
      void main() {
        vTint = vec3(1.0);
        vec4 p = vec4(position, 1.0);
        #ifdef USE_INSTANCING
          p = instanceMatrix * p;
        #endif
        #ifdef USE_INSTANCING_COLOR
          vTint = instanceColor;
        #endif
        vec4 mv = modelViewMatrix * p;
        vDepth = -mv.z;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      ${FOG_GLSL}
      uniform vec3 uColor;
      uniform float uGain, uLampGain;
      varying vec3 vTint;
      varying float vDepth;
      void main() {
        gl_FragColor = vec4(applyFog(uColor * vTint * uGain * mix(0.25, 1.0, min(uLampGain, 1.0)), vDepth * 0.75), 1.0);
      }`,
  });
}

/** Soft cone of light hanging in the air under a lamp or in front of a headlight. */
export function beamMaterial(color: number, gain: number, followLamps: boolean): ShaderMaterial {
  return new ShaderMaterial({
    transparent: true, depthWrite: false, blending: AdditiveBlending, side: DoubleSide,
    uniforms: {
      ...fogUniforms(), uColor: { value: new Color(color) }, uGain: { value: gain }, uTime: shared.uTime, uRain: shared.uRain,
      uLampGain: followLamps ? shared.uLampGain : { value: 1 }, uNoise: { value: textures().noise },
    },
    vertexShader: /* glsl */ `
      varying vec3 vNormalView, vView, vTint, vWorldAt;
      varying float vAlong;
      void main() {
        vec4 p = vec4(position, 1.0);
        vec3 n = normal;
        vTint = vec3(1.0);
        #ifdef USE_INSTANCING
          p = instanceMatrix * p;
          n = mat3(instanceMatrix) * n;
        #endif
        #ifdef USE_INSTANCING_COLOR
          vTint = instanceColor;
        #endif
        vAlong = uv.y;
        vWorldAt = (modelMatrix * p).xyz;
        vec4 mv = modelViewMatrix * p;
        vView = mv.xyz;
        vNormalView = normalize(normalMatrix * n);
        gl_Position = projectionMatrix * mv;
      }`,
    // uv.y is 1 at the source and 0 at the open end.
    fragmentShader: /* glsl */ `
      ${FOG_GLSL}
      uniform vec3 uColor;
      uniform float uGain, uLampGain, uTime, uRain;
      uniform sampler2D uNoise;
      varying vec3 vNormalView, vView, vTint, vWorldAt;
      varying float vAlong;
      void main() {
        float facing = abs(dot(normalize(vNormalView), normalize(vView)));
        float body = pow(facing, 2.2);
        // Multisampled edges extrapolate varyings past their range, and pow of a negative is NaN.
        float along = clamp(vAlong, 0.0, 1.0);
        float fall = pow(along, 2.4) * smoothstep(1.0, 0.985, along);
        float mist = 0.55 + 0.9 * texture2D(uNoise, vWorldAt.xz * 0.06 + vec2(0.0, vWorldAt.y * 0.08 - uTime * 0.05)).r;
        float near = smoothstep(0.4, 3.5, -vView.z);
        float air = mix(0.4, 1.0, uRain);
        gl_FragColor = vec4(uColor * vTint * uGain * uLampGain * body * fall * mist * air * near * fogLeft(-vView.z), 1.0);
      }`,
  });
}

/** Amber roadside reflectors: nearly dark until the headlights find them. */
export function reflectorMaterial(): ShaderMaterial {
  return new ShaderMaterial({
    uniforms: {
      ...fogUniforms(), uBeamPosition: shared.uBeamPosition, uBeamDirection: shared.uBeamDirection, uBeamOn: shared.uBeamOn,
    },
    vertexShader: /* glsl */ `
      varying vec3 vAt;
      varying float vDepth;
      void main() {
        vec4 w = modelMatrix * instanceMatrix * vec4(position, 1.0);
        vAt = w.xyz;
        vec4 mv = viewMatrix * w;
        vDepth = -mv.z;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      ${FOG_GLSL}
      uniform vec3 uBeamPosition, uBeamDirection;
      uniform float uBeamOn;
      varying vec3 vAt;
      varying float vDepth;
      void main() {
        vec3 to = vAt - uBeamPosition;
        float d = length(to);
        float cone = smoothstep(0.72, 0.97, dot(to / max(d, 0.1), uBeamDirection));
        float back = 0.35 + 9.0 * cone * uBeamOn / (1.0 + d * d * 0.0009);
        gl_FragColor = vec4(applyFog(vec3(1.0, 0.42, 0.05) * back, vDepth), 1.0);
      }`,
  });
}

/** Towers: a lit-window grid that fades to its average before it can shimmer. */
export function towerMaterial(haze: number): ShaderMaterial {
  return new ShaderMaterial({
    uniforms: { ...fogUniforms(), uHaze: { value: haze }, uLampGain: shared.uLampGain, uTime: shared.uTime },
    vertexShader: /* glsl */ `
      attribute vec4 aTower;
      varying vec3 vLocal;
      // Flat: rounding while interpolating would feed noise to the hashes.
      flat varying vec3 vSize, vFace;
      flat varying vec4 vTower;
      varying float vDepth;
      void main() {
        vSize = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
        vLocal = position * vSize;
        vFace = normal;
        vTower = aTower;
        vec4 mv = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
        vDepth = -mv.z;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      ${FOG_GLSL}
      ${HASH_GLSL}
      uniform float uHaze, uLampGain, uTime;
      varying vec3 vLocal;
      // Flat: rounding while interpolating would feed noise to the hashes.
      flat varying vec3 vSize, vFace;
      flat varying vec4 vTower;
      varying float vDepth;
      void main() {
        float seed = vTower.x;
        float night = clamp(uLampGain, 0.0, 1.0);
        vec3 wall = mix(vec3(0.010, 0.013, 0.020), vec3(0.016, 0.014, 0.014), fract(seed * 7.3));
        // Daylight comes from the sky colour itself.
        wall = mix(uFogColor * (0.16 + 0.16 * abs(vFace.x)), wall, smoothstep(0.3, 0.8, night));
        vec3 color = wall;
        if (abs(vFace.y) < 0.5) {
          float u = abs(vFace.x) > 0.5 ? vLocal.z : vLocal.x;
          float width = abs(vFace.x) > 0.5 ? vSize.z : vSize.x;
          vec2 pitch = vec2(2.6 + 1.6 * fract(seed * 3.1), 3.5);
          vec2 grid = vec2(u, vLocal.y) / pitch;
          vec2 cell = floor(grid);
          vec2 f = fract(grid);
          float id = hash12(cell + seed * 191.0 + vFace.xz * 13.0);
          float floorLit = step(0.7, hash12(vec2(cell.y, seed * 77.0)));
          float lit = step(1.0 - mix(vTower.y, 0.9, floorLit * 0.6), id);
          vec2 aa = fwidth(grid);
          vec2 pane = smoothstep(vec2(0.14) - aa, vec2(0.14) + aa, f) * smoothstep(vec2(0.14) - aa, vec2(0.14) + aa, 1.0 - f);
          float sharp = smoothstep(0.9, 0.35, max(aa.x, aa.y));
          vec3 warm = mix(vec3(1.0, 0.66, 0.34), vec3(0.72, 0.86, 1.0), step(0.62, fract(id * 17.0 + seed)));
          float amount = mix(vTower.y * 0.55, lit * pane.x * pane.y * (0.35 + 0.9 * fract(id * 31.0)), sharp);
          color += warm * amount * 1.15 * mix(0.35, 1.0, night);
          // Vertical neon on some corners and a lit crown.
          float rim = smoothstep(0.55, 0.3, width * 0.5 - abs(u)) * step(0.72, fract(seed * 5.7));
          float crown = smoothstep(2.4, 1.4, vSize.y * 0.5 - vLocal.y) * step(0.5, fract(seed * 11.3));
          vec3 neon = fract(seed * 2.9) < 0.5 ? vec3(0.1, 0.75, 1.0) : vec3(1.0, 0.32, 0.12);
          color += neon * (rim * 2.0 + crown * 2.6) * night;
        }
        gl_FragColor = vec4(applyFog(color, vDepth * uHaze), 1.0);
      }`,
  });
}

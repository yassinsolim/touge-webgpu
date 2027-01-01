import {
  BoxGeometry, Color, Group, InstancedMesh, Matrix4, Mesh, MeshBasicMaterial, MeshStandardMaterial, PMREMGenerator, PlaneGeometry, Scene,
  ShaderMaterial, SpotLight, type Texture, type WebGLRenderer,
} from 'three';
import { FOG_GLSL, HASH_GLSL, LAYER_GROUND, carLamps, fogUniforms, shared } from '../render/uniforms';
import { textures } from '../render/textures';
import type { Pipeline } from '../render/pipeline';
import { box, merge } from './geometry';

const FRAMES = 9;
const SPACING = 6.5;
const WARM = new Color(0xff8a3c);
const COOL = new Color(0xbfe4ff);

/** The garage: a service tunnel of light frames over wet asphalt. */
export class Showroom {
  readonly scene = new Scene();
  private readonly environment: Texture;
  private readonly tubes: InstancedMesh;

  constructor(renderer: WebGLRenderer) {
    const tube = merge([
      box(0.07, 3.7, 0.07, -5.2, 1.9, 0), box(0.07, 3.7, 0.07, 5.2, 1.9, 0), box(10.47, 0.07, 0.07, 0, 3.78, 0),
    ]);
    this.tubes = new InstancedMesh(tube, new MeshBasicMaterial({ color: 0xffffff }), FRAMES);
    const m = new Matrix4();
    for (let i = 0; i < FRAMES; i++) {
      this.tubes.setMatrixAt(i, m.makeTranslation(0, 0, (i - (FRAMES - 1) / 2) * SPACING));
      const warm = i % 3 !== 1;
      this.tubes.setColorAt(i, (warm ? WARM : COOL).clone().multiplyScalar(warm ? 5.5 : 4.2));
    }
    this.tubes.frustumCulled = false;
    this.scene.add(this.tubes);

    const concrete = new MeshStandardMaterial({ color: 0x24272d, roughness: 0.82, metalness: 0.1 });
    const walls: BoxGeometry[] = [];
    const depth = FRAMES * SPACING + 20;
    for (const side of [1, -1]) {
      walls.push(new BoxGeometry(0.4, 4.6, depth).translate(side * 5.9, 2.3, 0));
      for (let i = 0; i <= FRAMES; i++) walls.push(new BoxGeometry(0.5, 4.4, 0.5).translate(side * 5.55, 2.2, (i - FRAMES / 2) * SPACING));
    }
    walls.push(new BoxGeometry(12, 0.3, depth).translate(0, 4.5, 0));
    const shell = new Mesh(merge(walls), concrete);
    this.scene.add(shell);

    const floor = new Mesh(new PlaneGeometry(14, depth).rotateX(-Math.PI / 2), floorMaterial());
    floor.layers.set(LAYER_GROUND);
    this.scene.add(floor);

    const key = new SpotLight(0xffe6cc, 120, 22, 0.75, 0.9, 2);
    key.position.set(3.6, 4.1, 5.4);
    const rim = new SpotLight(0xa9d4ff, 130, 22, 0.8, 0.9, 2);
    rim.position.set(-4, 3.9, -5.6);
    this.scene.add(key, key.target, rim, rim.target);

    // Light the environment map from the same frames, drawn as broad soft boxes.
    const stage = new Scene();
    const soft = new Group();
    for (let i = 0; i < FRAMES; i++) {
      const warm = i % 3 !== 1;
      const mesh = new Mesh(
        merge([box(9.6, 0.1, 0.55, 0, 3.7, 0), box(0.1, 3, 0.3, 5, 2, 0), box(0.1, 3, 0.3, -5, 2, 0)]),
        new MeshBasicMaterial({ color: (warm ? WARM : COOL).clone().multiplyScalar(warm ? 5 : 7) }),
      );
      mesh.position.set(0, -0.8, (i - (FRAMES - 1) / 2) * SPACING);
      soft.add(mesh);
    }
    const room = new Mesh(new BoxGeometry(12, 5.4, depth), new MeshBasicMaterial({ color: 0x0b0d12, side: 1 }));
    room.position.y = 1.1;
    stage.add(soft, room);
    const generator = new PMREMGenerator(renderer);
    this.environment = generator.fromScene(stage, 0.012, 0.1, 80).texture;
    generator.dispose();
    this.scene.environment = this.environment;
    this.scene.environmentIntensity = 1.15;
  }

  /** Takes over the values that the shaders share with the courses. */
  enter(pipeline: Pipeline): void {
    shared.uFogColor.value.set(0x070a10);
    shared.uFogDensity.value = 0.018;
    shared.uLampGain.value = 1;
    shared.uWet.value = 1;
    shared.uRain.value = 0;
    pipeline.exposure = 1.05;
    pipeline.saturation = 1.1;
    pipeline.bloomGain = 0.85;
    pipeline.speed = 0;
    pipeline.shadowTint.set(0x2a66b8);
    pipeline.mirrorPoint.set(0, 0, 0);
    pipeline.mirrorNormal.set(0, 1, 0);
    const at = carLamps.uLampAt.value;
    const color = carLamps.uLampColor.value;
    at[0]!.set(2.2, 3.7, 3.2);
    at[1]!.set(-2.2, 3.7, 3.2);
    at[2]!.set(2.4, 3.7, -3.2);
    at[3]!.set(-2.4, 3.7, -3.2);
    color.forEach((c, i) => c.copy(i % 2 === 0 ? WARM : COOL).multiplyScalar(12));
  }
}

function floorMaterial(): ShaderMaterial {
  return new ShaderMaterial({
    uniforms: {
      ...fogUniforms(), uTime: shared.uTime, uReflection: shared.uReflection, uReflectionMatrix: shared.uReflectionMatrix,
      uReflectionOn: shared.uReflectionOn, uAsphalt: { value: textures().asphalt }, uNoise: { value: textures().noise },
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorld;
      varying float vDepth;
      void main() {
        vWorld = (modelMatrix * vec4(position, 1.0)).xyz;
        vec4 p = viewMatrix * vec4(vWorld, 1.0);
        vDepth = -p.z;
        gl_Position = projectionMatrix * p;
      }`,
    fragmentShader: /* glsl */ `
      ${FOG_GLSL}
      ${HASH_GLSL}
      uniform sampler2D uReflection, uAsphalt, uNoise;
      uniform mat4 uReflectionMatrix;
      uniform float uTime, uReflectionOn;
      varying vec3 vWorld;
      varying float vDepth;
      void main() {
        vec2 g = vWorld.xz;
        vec4 stones = texture2D(uAsphalt, g * 0.45);
        float low = texture2D(uNoise, g * 0.055).r * 0.6 + texture2D(uNoise, g * 0.13 + 0.4).g * 0.4;
        float puddle = smoothstep(0.5, 0.6, low);
        float detail = smoothstep(26.0, 6.0, vDepth);
        vec2 bump = (stones.xy - 0.5) * (1.0 - puddle * 0.97) * detail;
        bump += (texture2D(uNoise, g * 0.3 + uTime * 0.03).rg - 0.5) * 0.02;
        // The frames' light falls off between their feet and the middle of the lane.
        float frame = abs(fract(g.y / ${SPACING.toFixed(1)}) - 0.5) * 2.0;
        vec3 fall = mix(vec3(0.5, 0.62, 0.8), vec3(1.0, 0.55, 0.26), 0.62) * (0.35 + 0.65 * frame);
        float tone = mix(0.022, 0.06, stones.b) * mix(1.0, 0.5, puddle);
        vec3 color = fall * tone * (0.75 + dot(bump, vec2(0.9, 0.6)));
        vec3 eye = normalize(cameraPosition - vWorld);
        float facing = clamp(eye.y, 0.0, 1.0);
        float fresnel = 0.05 + 0.95 * pow(1.0 - facing, 3.6);
        vec3 mirrored = fall * 0.22;
        if (uReflectionOn > 0.5) {
          vec4 clipPosition = uReflectionMatrix * vec4(vWorld, 1.0);
          vec2 at = clipPosition.xy / clipPosition.w + bump * mix(0.07, 0.1, puddle);
          float blur = mix(0.05, 0.003, puddle);
          float grain = hash12(gl_FragCoord.xy + fract(uTime) * 37.0);
          mirrored = vec3(0.0);
          float total = 0.0;
          for (int i = 0; i < 9; i++) {
            float k = (float(i) + grain) / 9.0 * 2.0 - 1.0;
            float w = exp(-k * k * 2.4);
            mirrored += min(texture2D(uReflection, at + vec2(k * blur * 0.16 * sin(float(i) * 2.4), k * blur)).rgb, vec3(12.0)) * w;
            total += w;
          }
          mirrored /= total;
        }
        color = mix(color, mirrored, clamp(fresnel * mix(0.75, 1.15, puddle), 0.0, 0.95));
        gl_FragColor = vec4(applyFog(color, vDepth), 1.0);
      }`,
  });
}

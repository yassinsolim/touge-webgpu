import { Float32BufferAttribute, InstancedBufferAttribute, InstancedBufferGeometry, Mesh, ShaderMaterial, Vector3 } from 'three';
import { rng } from '../math';
import { FOG_GLSL, LAYER_GROUND, fogUniforms, shared } from '../render/uniforms';

const BOX = new Vector3(32, 16, 32);
const FALL = new Vector3(0.9, -1.7, 0.5);

/** Flakes in a box that travels with the camera, each swaying on its own. They smear into streaks at speed. */
export class Snow {
  readonly mesh: Mesh<InstancedBufferGeometry, ShaderMaterial>;

  constructor(private readonly capacity: number) {
    const g = new InstancedBufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute([-1, -1, 0, 1, -1, 0, -1, 1, 0, 1, 1, 0], 3));
    g.setIndex([0, 1, 2, 2, 1, 3]);
    g.setAttribute('aSeed', new InstancedBufferAttribute(Float32Array.from({ length: capacity * 4 }, rng(911)), 4));
    const m = new ShaderMaterial({
      transparent: true, depthWrite: false,
      uniforms: {
        ...fogUniforms(), uTime: shared.uTime, uBox: { value: BOX }, uFall: { value: FALL }, uTravel: { value: new Vector3() },
        uAmount: { value: 0 }, uLamp: { value: new Vector3() }, uBeamPosition: shared.uBeamPosition,
        uBeamDirection: shared.uBeamDirection, uBeamOn: shared.uBeamOn,
      },
      vertexShader: /* glsl */ `
        attribute vec4 aSeed;
        uniform vec3 uBox, uFall, uTravel, uBeamPosition, uBeamDirection, uLamp;
        uniform float uTime, uBeamOn;
        varying vec3 vColor;
        varying vec2 vAt;
        varying float vDepth, vThin;
        void main() {
          vec3 velocity = uFall * (0.6 + 0.8 * aSeed.w);
          float beat = uTime * (0.7 + aSeed.x) + aSeed.y * 6.28;
          vec3 drift = vec3(sin(beat), 0.25 * sin(beat * 1.7), cos(beat * 0.8)) * 0.6;
          vec3 world = mod(aSeed.xyz * uBox + velocity * uTime + drift - cameraPosition, uBox) - uBox * 0.5 + cameraPosition;
          vec3 path = (velocity - uTravel) * 0.012;
          path *= min(1.0, 0.45 / max(length(path), 0.01));
          vec4 p = viewMatrix * vec4(world, 1.0);
          vec2 smear = (viewMatrix * vec4(path, 0.0)).xy * 0.5;
          float size = 0.014 + 0.016 * aSeed.w + 0.0007 * -p.z;
          float stretch = length(smear);
          vec2 along = stretch > 1e-4 ? smear / stretch : vec2(0.0, 1.0);
          p.xy += along * position.y * (size + stretch) + vec2(along.y, -along.x) * position.x * size;
          vec3 fromLamp = world - uBeamPosition;
          float reach = length(fromLamp);
          float cone = smoothstep(0.86, 0.985, dot(fromLamp / reach, uBeamDirection));
          vec3 light = uLamp * 0.32 + vec3(0.1, 0.12, 0.17);
          light += vec3(1.0, 1.05, 1.15) * cone * uBeamOn * 14.0 / (reach * reach + 30.0);
          vColor = light;
          vAt = position.xy;
          vDepth = -p.z;
          vThin = size / (size + stretch * 0.6);
          gl_Position = projectionMatrix * p;
        }`,
      fragmentShader: /* glsl */ `
        ${FOG_GLSL}
        uniform float uAmount;
        varying vec3 vColor;
        varying vec2 vAt;
        varying float vDepth, vThin;
        void main() {
          float shape = smoothstep(1.0, 0.25, length(vAt)) * vThin;
          float alpha = shape * uAmount * smoothstep(0.9, 2.2, vDepth) * smoothstep(16.0, 11.0, vDepth);
          gl_FragColor = vec4(applyFog(vColor, vDepth), alpha * 0.85);
        }`,
    });
    this.mesh = new Mesh(g, m);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 9;
    // Not worth drawing twice: the mirror skips this layer.
    this.mesh.layers.set(LAYER_GROUND);
  }

  setDensity(count: number): void {
    this.mesh.geometry.instanceCount = Math.min(count, this.capacity);
  }

  /** `amount` fades the snow out under cover; `travel` is the camera's velocity. */
  update(amount: number, travel: Vector3, lamp: { r: number; g: number; b: number }): void {
    const u = this.mesh.material.uniforms;
    u.uAmount!.value = amount;
    u.uTravel!.value.copy(travel);
    u.uLamp!.value.set(lamp.r, lamp.g, lamp.b);
    this.mesh.visible = amount > 0.01;
  }
}

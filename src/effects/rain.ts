import { AdditiveBlending, Float32BufferAttribute, InstancedBufferAttribute, InstancedBufferGeometry, Mesh, ShaderMaterial, Vector3 } from 'three';
import { rng } from '../math';
import { FOG_GLSL, fogUniforms, shared } from '../render/uniforms';

const BOX = new Vector3(34, 20, 34);
const FALL = new Vector3(1.2, -15, 0.5);

/** Streaks in a box that travels with the camera. All motion happens in the vertex shader. */
export class Rain {
  readonly mesh: Mesh<InstancedBufferGeometry, ShaderMaterial>;

  constructor(private readonly capacity: number) {
    const g = new InstancedBufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute([-1, 0, 0, 1, 0, 0, -1, 1, 0, 1, 1, 0], 3));
    g.setIndex([0, 1, 2, 2, 1, 3]);
    const random = rng(404);
    const seeds = Float32Array.from({ length: capacity * 4 }, random);
    g.setAttribute('aSeed', new InstancedBufferAttribute(seeds, 4));
    const m = new ShaderMaterial({
      transparent: true, depthWrite: false, blending: AdditiveBlending,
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
        varying float vEdge, vAlong, vDepth;
        void main() {
          vec3 velocity = uFall * (0.85 + 0.3 * aSeed.w);
          vec3 at = mod(aSeed.xyz * uBox + velocity * uTime - cameraPosition, uBox) - uBox * 0.5;
          vec3 world = at + cameraPosition;
          // A streak is the drop's path relative to the camera during one exposure.
          vec3 path = (velocity - uTravel) * 0.017;
          path *= min(1.0, 1.3 / max(length(path), 0.01));
          vec4 a = viewMatrix * vec4(world, 1.0);
          vec4 b = viewMatrix * vec4(world + path, 1.0);
          vec2 side = normalize(vec2(-(b.y - a.y), b.x - a.x) + 1e-5);
          vec4 p = mix(a, b, position.y);
          float width = 0.0042 + 0.0007 * -p.z;
          p.xy += side * position.x * width;
          vec3 fromLamp = world - uBeamPosition;
          float reach = length(fromLamp);
          float cone = smoothstep(0.86, 0.985, dot(fromLamp / reach, uBeamDirection));
          vec3 light = uLamp * 0.16 + vec3(0.05, 0.065, 0.09);
          light += vec3(1.0, 1.05, 1.2) * cone * uBeamOn * 16.0 / (reach * reach + 24.0);
          vColor = light * (0.6 + 0.6 * aSeed.w);
          vEdge = position.x;
          vAlong = position.y;
          vDepth = -p.z;
          gl_Position = projectionMatrix * p;
        }`,
      fragmentShader: /* glsl */ `
        ${FOG_GLSL}
        uniform float uAmount;
        varying vec3 vColor;
        varying float vEdge, vAlong, vDepth;
        void main() {
          float shape = (1.0 - vEdge * vEdge) * smoothstep(0.0, 0.2, vAlong) * smoothstep(1.0, 0.6, vAlong);
          gl_FragColor = vec4(vColor * shape * uAmount * smoothstep(1.1, 2.6, vDepth) * smoothstep(17.0, 11.0, vDepth) * fogLeft(vDepth), 1.0);
        }`,
    });
    this.mesh = new Mesh(g, m);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 9;
    // Not worth drawing twice: the mirror skips this layer.
    this.mesh.layers.set(1);
  }

  setDensity(count: number): void {
    this.mesh.geometry.instanceCount = Math.min(count, this.capacity);
  }

  /** `amount` fades the rain out under cover; `travel` is the camera's velocity. */
  update(amount: number, travel: Vector3, lamp: { r: number; g: number; b: number }): void {
    const u = this.mesh.material.uniforms;
    u.uAmount!.value = amount;
    u.uTravel!.value.copy(travel);
    u.uLamp!.value.set(lamp.r, lamp.g, lamp.b);
    this.mesh.visible = amount > 0.01;
  }
}

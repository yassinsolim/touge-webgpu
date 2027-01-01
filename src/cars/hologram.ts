import { AdditiveBlending, Color, Group, Mesh, ShaderMaterial } from 'three';
import { FOG_GLSL, LAYER_GROUND, fogUniforms, shared } from '../render/uniforms';
import type { GhostFrame } from '../game/ghost';
import { carById, type CarId } from './catalog';
import { CarModel, IDLE_STATE } from './model';

/** The best run, replayed as a neon scan of the car that set it. */
export class HologramCar {
  readonly group = new Group();
  private readonly model: CarModel;
  private readonly material: ShaderMaterial;

  constructor(car: CarId, color = 0x35d6ff) {
    this.model = new CarModel(carById(car), 0, null);
    this.material = new ShaderMaterial({
      transparent: true, depthWrite: false, blending: AdditiveBlending,
      uniforms: { ...fogUniforms(), uTime: shared.uTime, uColor: { value: new Color(color) }, uFade: { value: 1 } },
      vertexShader: /* glsl */ `
        varying vec3 vNormalView, vView;
        varying float vHeight;
        void main() {
          vec4 p = modelViewMatrix * vec4(position, 1.0);
          vNormalView = normalMatrix * normal;
          vView = -p.xyz;
          vHeight = (modelMatrix * vec4(position, 1.0)).y - modelMatrix[3].y;
          gl_Position = projectionMatrix * p;
        }`,
      fragmentShader: /* glsl */ `
        ${FOG_GLSL}
        uniform vec3 uColor;
        uniform float uTime, uFade;
        varying vec3 vNormalView, vView;
        varying float vHeight;
        void main() {
          float facing = abs(dot(normalize(vNormalView), normalize(vView)));
          float rim = pow(max(1.0 - facing, 0.0), 2.6);
          float scan = 0.72 + 0.28 * sin(vHeight * 150.0 - uTime * 5.0);
          float sweep = smoothstep(0.1, 0.0, abs(fract(vHeight * 0.55 - uTime * 0.35) - 0.5));
          gl_FragColor = vec4(uColor * (rim * 1.5 + 0.035 + sweep * 0.18) * scan * uFade * fogLeft(vView.z), 1.0);
        }`,
    });
    this.model.setLights(false);
    const unwanted: Mesh[] = [];
    this.model.group.traverse((o) => {
      if (!(o instanceof Mesh)) return;
      if (o.layers.mask === 1 << LAYER_GROUND || (o.material as ShaderMaterial).blending === AdditiveBlending) unwanted.push(o);
      else {
        (o.material as { dispose(): void }).dispose();
        o.material = this.material;
        o.castShadow = false;
        o.renderOrder = 5;
      }
    });
    for (const o of unwanted) o.removeFromParent();
    this.group.add(this.model.group);
    this.group.rotation.order = 'YXZ';
  }

  show(frame: GhostFrame, dt: number, distance: number): void {
    const g = this.group;
    g.visible = true;
    g.position.set(frame[0], frame[1], frame[2]);
    g.rotation.set(frame[4], frame[3], frame[5]);
    // Fade when it overlaps the player's own car, or it hides the road.
    this.material.uniforms.uFade!.value = Math.min(1, Math.max(0.12, (distance - 1.5) / 7));
    this.model.update(dt, { ...IDLE_STATE, steer: frame[6], spinFront: 60, spinRear: 60 });
  }

  dispose(): void {
    this.model.dispose();
    this.material.dispose();
  }
}

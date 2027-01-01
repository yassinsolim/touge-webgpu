import { Euler, PerspectiveCamera, Vector3 } from 'three';
import { clamp, damp, lerp, smoothstep, wrapAngle } from '../math';
import type { CarViewpoints } from '../cars/model';
import type { Pose } from '../game/session';
import { newProjection, type Track } from '../world/track';

export type CameraMode = 'chase' | 'hood' | 'cockpit';
export const CAMERA_MODES: readonly CameraMode[] = ['chase', 'hood', 'cockpit'];

export interface CameraSubject {
  pose: Pose;
  /** Direction of travel, radians. */
  course: number;
  speed: number;
  slip: number;
  boost: number;
  views: CarViewpoints;
}

/** Driving cameras. The chase camera hangs behind the direction of travel, so a slide shows the car's flank. */
export class CameraRig {
  mode: CameraMode = 'chase';
  readonly velocity = new Vector3();
  private heading = 0;
  private height = 0;
  private shake = 0;
  private fresh = true;
  private clock = 0;
  private readonly last = new Vector3();
  private readonly look = new Vector3();
  private readonly road = newProjection();

  constructor(private readonly camera: PerspectiveCamera) {}

  cut(): void {
    this.fresh = true;
  }

  kick(amount: number): void {
    this.shake = Math.min(1, this.shake + amount);
  }

  update(dt: number, s: CameraSubject, track: Track): void {
    const { camera } = this;
    const { pose } = s;
    this.clock += dt;
    this.shake *= Math.exp(-dt * 5.5);
    const fast = smoothstep(15, 75, s.speed);
    const tremor = this.shake * 0.16 + fast * fast * 0.006;
    const jx = (Math.sin(this.clock * 61) + Math.sin(this.clock * 37.3)) * 0.5 * tremor;
    const jy = (Math.sin(this.clock * 53.7) + Math.sin(this.clock * 71.1)) * 0.5 * tremor;
    const portrait = camera.aspect < 1;

    if (this.mode === 'chase') {
      const travelling = smoothstep(3, 9, s.speed);
      const blend = clamp(wrapAngle(s.course - pose.heading), -1.25, 1.25) * 0.72 * travelling;
      const want = pose.heading + blend;
      if (this.fresh) {
        this.heading = want;
        this.height = pose.y;
      }
      this.heading = wrapAngle(this.heading + wrapAngle(want - this.heading) * damp(7.5, dt));
      this.height = lerp(this.height, pose.y, damp(14, dt));
      const back = (portrait ? 7.2 : 5.5) + fast * 1.1;
      const sin = Math.sin(this.heading);
      const cos = Math.cos(this.heading);
      let x = pose.x - sin * back;
      let z = pose.z - cos * back;
      track.project(x, z, this.fresh ? -1 : this.road.index, this.road);
      // Stay between the guardrails: beyond them is rock, forest or air.
      const limit = track.railOffset - 0.35;
      if (Math.abs(this.road.lateral) > limit) {
        const over = this.road.lateral - clamp(this.road.lateral, -limit, limit);
        x -= Math.cos(this.road.heading) * over;
        z += Math.sin(this.road.heading) * over;
      }
      const y = Math.max(this.height + 1.52, this.road.height + 1.05);
      camera.position.set(x + cos * jx, y + jy, z - sin * jx);
      this.look.set(pose.x + sin * 2.6, this.height + 0.86, pose.z + cos * 2.6);
      camera.up.set(0, 1, 0);
      camera.lookAt(this.look);
      camera.rotateZ(clamp(s.slip, -0.7, 0.7) * 0.035);
      this.lens(portrait ? 68 : 54 + fast * 15 + s.boost * 1.5, 0.25, dt);
    } else {
      const inside = this.mode === 'cockpit';
      const p = inside ? s.views.eye : s.views.hood;
      camera.rotation.order = 'YXZ';
      camera.up.set(0, 1, 0);
      // The head turns a little into the slide, toward where the car is going.
      const glance = clamp(wrapAngle(s.course - pose.heading), -0.9, 0.9) * (inside ? 0.38 : 0.24) * smoothstep(5, 12, s.speed);
      const roll = pose.roll * 0.8;
      place(pose, p, this.look);
      camera.position.copy(this.look);
      camera.position.y += jy * 0.5;
      camera.rotation.set(-pose.pitch - (inside ? 0.045 : 0.05) + jx * 0.1, pose.heading + Math.PI + glance, -roll);
      this.lens((portrait ? 82 : inside ? 62 : 64) + fast * 9, inside ? 0.09 : 0.15, dt);
    }
    if (this.fresh || dt <= 0) this.velocity.set(0, 0, 0);
    else this.velocity.copy(camera.position).sub(this.last).divideScalar(dt);
    // A cut is not motion: it must not stretch the rain.
    if (this.velocity.lengthSq() > 130 * 130) this.velocity.set(0, 0, 0);
    this.last.copy(camera.position);
    this.fresh = false;
  }

  private lens(fov: number, near: number, dt: number): void {
    const { camera } = this;
    camera.fov = this.fresh ? fov : lerp(camera.fov, fov, damp(5, dt));
    camera.near = near;
    camera.updateProjectionMatrix();
  }
}

/** Car-space point to world space for a pose. */
export function place(pose: Pose, local: Vector3, out: Vector3): Vector3 {
  return out.copy(local).applyEuler(euler(pose)).add(offset.set(pose.x, pose.y, pose.z));
}
const offset = new Vector3();

const scratchEuler = new Euler(0, 0, 0, 'YXZ');
function euler(pose: Pose): Euler {
  return scratchEuler.set(pose.pitch, pose.heading, pose.roll);
}

/** Free orbit for photo mode: drag to turn, wheel or pinch to move in and out. */
export class OrbitRig {
  readonly target = new Vector3();
  yaw = 0.7;
  pitch = 0.18;
  distance = 6.2;
  fov = 42;
  roll = 0;
  floor = -Infinity;
  private readonly smooth = { yaw: 0.7, pitch: 0.18, distance: 6.2 };
  private readonly pointers = new Map<number, { x: number; y: number }>();
  private spread = 0;
  active = false;

  constructor(surface: HTMLElement) {
    surface.addEventListener('pointerdown', (e) => {
      if (!this.active) return;
      surface.setPointerCapture(e.pointerId);
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      this.spread = 0;
    });
    surface.addEventListener('pointermove', (e) => {
      const p = this.pointers.get(e.pointerId);
      if (!p) return;
      if (this.pointers.size === 1) {
        this.yaw -= (e.clientX - p.x) * 0.006;
        this.pitch = clamp(this.pitch + (e.clientY - p.y) * 0.005, -0.12, 1.3);
      }
      p.x = e.clientX;
      p.y = e.clientY;
      if (this.pointers.size === 2) {
        const [a, b] = [...this.pointers.values()] as [{ x: number; y: number }, { x: number; y: number }];
        const spread = Math.hypot(a.x - b.x, a.y - b.y);
        if (this.spread > 0) this.zoom(this.spread / spread);
        this.spread = spread;
      }
    });
    const end = (e: PointerEvent): void => {
      this.pointers.delete(e.pointerId);
      this.spread = 0;
    };
    surface.addEventListener('pointerup', end);
    surface.addEventListener('pointercancel', end);
    surface.addEventListener('wheel', (e) => {
      if (!this.active) return;
      e.preventDefault();
      this.zoom(Math.exp(e.deltaY * 0.001));
    }, { passive: false });
  }

  get dragging(): boolean {
    return this.pointers.size > 0;
  }

  zoom(k: number): void {
    this.distance = clamp(this.distance * k, 2.9, 24);
  }

  snap(): void {
    Object.assign(this.smooth, { yaw: this.yaw, pitch: this.pitch, distance: this.distance });
  }

  apply(camera: PerspectiveCamera, dt: number): void {
    const s = this.smooth;
    const k = damp(11, dt);
    s.yaw = lerp(s.yaw, this.yaw, k);
    s.pitch = lerp(s.pitch, this.pitch, k);
    s.distance = lerp(s.distance, this.distance, k);
    const flat = Math.cos(s.pitch) * s.distance;
    camera.position.set(
      this.target.x + Math.sin(s.yaw) * flat,
      Math.max(this.target.y + Math.sin(s.pitch) * s.distance, this.floor + 0.18),
      this.target.z + Math.cos(s.yaw) * flat,
    );
    camera.up.set(0, 1, 0);
    camera.lookAt(this.target);
    camera.rotateZ(this.roll);
    camera.fov = this.fov;
    camera.near = 0.15;
    camera.updateProjectionMatrix();
  }
}

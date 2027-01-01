import {
  NoToneMapping, Color, Group, PCFShadowMap, PerspectiveCamera, PointLight, Scene, SpotLight, Vector3, WebGLRenderer,
} from 'three';
import { Sound } from './audio/sound';
import { CARS, carById, type CarId } from './cars/catalog';
import { HologramCar } from './cars/hologram';
import { aimLamps } from './cars/lighting';
import { CarModel, IDLE_STATE, type CarVisualState } from './cars/model';
import { Smoke, Sparks } from './effects/particles';
import { Rain } from './effects/rain';
import { SkidMarks } from './effects/skids';
import { Snow } from './effects/snow';
import { Wipers } from './effects/wipers';
import { exportGhost, importGhost, loadGhost, sampleGhost, saveGhost, type GhostFrame, type GhostRun } from './game/ghost';
import { Session, blendPose, type Entrant, type Pose, type SessionEvent } from './game/session';
import { telemetryCsv } from './game/telemetry';
import { Input, type Action } from './input/input';
import { DEG, clamp, clamp01, damp, lerp, smoothstep } from './math';
import { ATMOSPHERES, Atmosphere } from './render/atmosphere';
import { Pipeline } from './render/pipeline';
import { QualityGovernor, TIERS, guessTier, type QualitySettings, type Tier } from './render/quality';
import { CAMERA_MODES, CameraRig, OrbitRig, place } from './render/rig';
import { CAR_LAMPS, shared } from './render/uniforms';
import { loadSettings, saveSettings, type Settings } from './settings';
import { tunePanel } from './tuning/panel';
import { h } from './ui/dom';
import { Hud } from './ui/hud';
import { Menu } from './ui/menu';
import { pausePanel, photoPanel, resultPanel, settingsPanel } from './ui/panels';
import { touchControls } from './ui/touch';
import { COURSES } from './world/courses';
import { Showroom } from './world/showroom';
import { Track, type CourseId } from './world/track';
import { World } from './world/world';

type View = 'showroom' | 'driving' | 'paused' | 'photo' | 'result';

const newPose = (): Pose => ({ x: 0, y: 0, z: 0, heading: 0, pitch: 0, roll: 0 });
const nextFrame = (): Promise<void> => new Promise((done) => requestAnimationFrame(() => done()));

/** A car on screen: the model plus the counters that trigger its one-off effects. */
interface Actor {
  root: Group;
  model: CarModel;
  pose: Pose;
  state: CarVisualState;
  backfires: number;
  blowOffs: number;
}

/** Figures for automated checks and bug reports. */
export interface Snapshot {
  view: View;
  ready: boolean;
  phase: string | null;
  speed: number;
  angle: number;
  lateral: number;
  headingError: number;
  curvatureAhead: number;
  progress: number;
  time: number;
  lap: number;
  score: number;
  chain: number;
  multiplier: number;
  gap: number | null;
  ghostVisible: boolean;
  smoke: number;
  skids: number;
  rpm: number;
  gear: number;
  boost: number;
  brakeHeat: number;
  backfires: number;
  tier: Tier;
  camera: string;
  fps: number;
  drawCalls: number;
  triangles: number;
  audio: boolean;
  renderer: string;
  /** Share of the surface's grip under the player: 1, or less on ice. */
  grip: number;
  rivalProgress: number | null;
  snowing: boolean;
  /** Wiper stroke, 0 parked. */
  wiper: number;
  steerAngle: number;
}

export class App {
  private readonly renderer: WebGLRenderer;
  private readonly pipeline: Pipeline;
  private readonly atmosphere: Atmosphere;
  private readonly showroom: Showroom;
  private readonly course = new Scene();
  private readonly camera = new PerspectiveCamera(50, 1, 0.2, 3600);
  private readonly rig = new CameraRig(this.camera);
  private readonly orbit: OrbitRig;
  private readonly input: Input;
  private readonly sound = new Sound();
  private readonly settings: Settings = loadSettings();
  private readonly governor: QualityGovernor;
  private readonly rendererName: string;

  private readonly rain = new Rain(TIERS.high.rain);
  private readonly snow = new Snow(TIERS.high.rain);
  private readonly wipers = new Wipers();
  private readonly wiperButton: HTMLElement;
  private readonly smoke = new Smoke(TIERS.high.particles);
  private readonly sparks = new Sparks(160);
  private readonly skids = new SkidMarks(8);
  private readonly beams = [new SpotLight(), new SpotLight()] as const;
  private readonly tailLight = new PointLight(0xff2210, 0, 9, 2);

  private readonly veil = h('div.veil.on', {}, h('p', {}, 'Warming up'));
  private readonly note = h('div.note', { role: 'status' });
  private readonly overlay = h('div');
  private readonly menu: Menu;
  private readonly hud: Hud;
  private readonly touch: HTMLElement;
  private readonly ui: HTMLElement;

  private view: View = 'showroom';
  private ready = false;
  private display: { root: Group; model: CarModel } | null = null;
  private world: World | null = null;
  private session: Session | null = null;
  private player: Actor | null = null;
  private rival: Actor | null = null;
  private hologram: HologramCar | null = null;
  private hologramRun: GhostRun | null = null;
  private importedGhost: GhostRun | null = null;
  private last = 0;
  private fps = 60;
  private photoExposure = 0;
  private cover = 0;
  private sprayDebt = 0;
  private beep = 4;
  private noteTimer = 0;
  private resultTimer = 0;
  private closeOverlay: (() => void) | null = null;
  private readonly ghostFrame: GhostFrame = [0, 0, 0, 0, 0, 0, 0];
  private readonly lampColor = new Color();
  private readonly at = new Vector3();

  constructor(canvas: HTMLCanvasElement, ui: HTMLElement) {
    this.ui = ui;
    this.renderer = new WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance', stencil: false });
    const r = this.renderer;
    // The pipeline tone maps at the end; materials must stay linear until then.
    r.toneMapping = NoToneMapping;
    r.shadowMap.enabled = true;
    r.shadowMap.type = PCFShadowMap;
    r.info.autoReset = false;
    const gl = r.getContext();
    const debug = gl.getExtension('WEBGL_debug_renderer_info');
    this.rendererName = String(debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
    const coarse = matchMedia('(pointer: coarse)').matches;
    const software = /swiftshader|llvmpipe|software|basic render/i.test(this.rendererName);
    this.governor = new QualityGovernor(guessTier(coarse, navigator.hardwareConcurrency || 4, software));

    this.pipeline = new Pipeline(r, this.quality);
    this.atmosphere = new Atmosphere(r, this.pipeline);
    this.showroom = new Showroom(r);
    this.orbit = new OrbitRig(canvas);
    this.input = new Input((a) => this.act(a));
    if (coarse) this.input.device = 'touch';

    for (const b of this.beams) {
      b.color.set(0xdfe9ff);
      b.angle = 0.5;
      b.penumbra = 0.85;
      b.decay = 1.25;
      b.distance = 130;
      b.intensity = 0;
      this.course.add(b, b.target);
    }
    this.course.add(this.tailLight, this.skids.mesh, this.smoke.mesh, this.sparks.mesh, this.rain.mesh, this.snow.mesh);

    this.menu = new Menu(this.settings, {
      change: (part) => this.changed(part),
      drive: () => void this.drive(),
      settings: () => this.openSettings(),
      tune: () => this.openTune(),
    });
    const icon = (label: string, text: string, a: Action): HTMLElement =>
      h('button.icon', { type: 'button', 'aria-label': label, onclick: () => this.act(a) }, text);
    this.wiperButton = icon('Change wiper speed', 'Wipers', 'wipers');
    this.hud = new Hud(h('div.topbar', {}, this.wiperButton, icon('Change camera', 'View', 'camera'), icon('Reset to the road', 'Reset', 'recover'), icon('Pause', 'Pause', 'pause')));
    this.touch = touchControls(this.input);
    ui.append(this.menu.el, this.hud.el, this.touch, this.overlay, this.note, this.veil);

    addEventListener('resize', () => this.resize());
    for (const e of ['pointerdown', 'keydown']) addEventListener(e, () => this.unlockSound(), { passive: true });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && this.view === 'driving') this.pause();
      this.sound.suspend(document.hidden || this.view === 'paused');
    });
    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      fatal(ui, 'The graphics driver stopped', 'Reload the page to carry on. If it happens again, choose a lower graphics setting.');
    });
  }

  async start(): Promise<void> {
    this.sound.setVolume(this.settings.volume);
    this.sound.setMuted(this.settings.muted);
    this.applyQuality();
    await nextFrame();
    this.enterShowroom();
    await this.renderer.compileAsync(this.showroom.scene, this.camera);
    this.last = performance.now();
    this.renderer.setAnimationLoop((t) => this.frame(t));
    await nextFrame();
    await nextFrame();
    this.ready = true;
    this.veil.classList.remove('on');
  }

  snapshot(): Snapshot {
    const s = this.session;
    const car = s?.player.car;
    const road = s?.player.road;
    const info = this.renderer.info.render;
    return {
      view: this.view, ready: this.ready, phase: s?.phase ?? null,
      speed: (car?.speed ?? 0) * 3.6, angle: (car?.slipAngle ?? 0) * DEG,
      lateral: road?.lateral ?? 0,
      headingError: car && road ? Math.atan2(Math.sin(car.heading - road.heading), Math.cos(car.heading - road.heading)) : 0,
      curvatureAhead: s && car && road ? s.track.sample(road.s + 8 + car.speed * 0.75, aheadSample).curvature : 0,
      progress: s?.player.progress ?? 0, rivalProgress: s?.rival?.progress ?? null, time: s?.time ?? 0, lap: s?.lap ?? 0,
      grip: s && road ? s.track.gripAt(road.s, road.lateral) : 1, snowing: this.snow.mesh.visible, wiper: this.wipers.phase,
      steerAngle: (car?.steerAngle ?? 0) * DEG,
      score: s?.scorer.total ?? 0, chain: s?.scorer.chain ?? 0, multiplier: s?.scorer.multiplier ?? 1,
      gap: s?.rival ? s.gap : null, ghostVisible: this.hologram?.group.visible ?? false,
      smoke: this.smoke.alive, skids: this.skids.laid,
      rpm: car?.rpm ?? 0, gear: car?.gear ?? 0, boost: car?.boost ?? 0, brakeHeat: car?.heatFront ?? 0, backfires: car?.backfires ?? 0,
      tier: this.tier, camera: this.rig.mode, fps: this.fps, drawCalls: info.calls, triangles: info.triangles,
      audio: this.sound.running, renderer: this.rendererName,
    };
  }

  private get tier(): Tier {
    return this.settings.quality === 'auto' ? this.governor.tier : this.settings.quality;
  }

  private get quality(): QualitySettings {
    return TIERS[this.tier];
  }

  // Showroom -----------------------------------------------------------------

  private enterShowroom(): void {
    this.view = 'showroom';
    this.input.driving = false;
    this.input.release();
    this.sound.stopEngines();
    this.sound.suspend(false);
    this.sound.ambience(0);
    this.leaveCourse();
    this.showroom.enter(this.pipeline);
    this.showCar();
    this.menu.el.hidden = false;
    this.hud.el.hidden = true;
    this.touch.hidden = true;
    this.ui.classList.remove('touching');
    this.orbit.yaw = 0.62;
    this.orbit.pitch = 0.13;
    this.orbit.snap();
    this.governor.settle();
  }

  private showCar(): void {
    const s = this.settings;
    if (this.display) {
      this.display.root.removeFromParent();
      this.display.model.dispose();
    }
    const model = new CarModel(carById(s.car), s.paint, s.underglow);
    const root = new Group();
    root.add(model.group);
    root.rotation.y = 0.12;
    model.setLights(true);
    this.showroom.scene.add(root);
    this.display = { root, model };
  }

  private changed(part: Partial<Settings>): void {
    saveSettings(this.settings);
    this.sound.chime(part.car ? 420 : 640, 0.07, 0.05);
    if (part.car) this.showCar();
    else if (part.paint !== undefined) this.display?.model.setPaint(part.paint);
    if (part.underglow !== undefined) this.display?.model.setUnderglow(part.underglow);
  }

  private frameShowroom(dt: number, now: number): void {
    const { orbit, camera } = this;
    const aspect = camera.aspect;
    const narrow = aspect < 1;
    orbit.active = true;
    if (!orbit.dragging) orbit.yaw += dt * 0.085;
    orbit.pitch = clamp(orbit.pitch, 0.03, 0.55);
    orbit.distance = narrow ? 8.6 : aspect < 1.5 ? 7.2 : 6.5;
    orbit.fov = narrow ? 50 : 38;
    orbit.roll = 0;
    orbit.floor = 0;
    // Leave room for the panels: below the car on a phone, either side on a desk.
    orbit.target.set(0, narrow ? -0.55 : 0.5, 0);
    orbit.apply(camera, dt);
    // The side walls are 5.7 m away.
    camera.position.x = clamp(camera.position.x, -5.1, 5.1);
    camera.lookAt(orbit.target);
    this.display?.model.update(dt, { ...IDLE_STATE, steer: Math.sin(now * 0.00035) * 0.3 });
    this.pipeline.render(this.showroom.scene, camera);
  }

  // Course -------------------------------------------------------------------

  private async drive(): Promise<void> {
    if (this.view !== 'showroom' || !this.ready) return;
    this.ready = false;
    this.unlockSound();
    this.veil.firstElementChild!.textContent = COURSES[this.settings.course].name;
    this.veil.classList.add('on');
    await new Promise((r) => setTimeout(r, 300));
    try {
      await this.buildRun();
    } catch (error) {
      console.error(error);
      fatal(this.ui, 'The course did not load', 'Reload the page and try again.');
      return;
    }
    this.ready = true;
    this.veil.classList.remove('on');
  }

  private async buildRun(): Promise<void> {
    const s = this.settings;
    this.view = 'driving';
    const track = this.world?.track.def.id === s.course ? this.world.track : new Track(COURSES[s.course]);
    const ghost = this.importedGhost?.course === s.course ? this.importedGhost : this.storedGhost(s.course);
    const session = new Session({
      track, mode: s.mode, car: s.car, paint: s.paint, tuning: s.tuning, handling: s.handling, grip: ATMOSPHERES[s.atmosphere].grip,
      rivalCar: rivalFor(s.car), rival: s.rival, rivalSeed: Math.floor(Math.random() * 2 ** 32), ghost,
    });
    this.session = session;
    if (this.world?.track !== track) {
      this.world?.group.removeFromParent();
      this.world?.dispose();
      this.world = new World(track, session.cones, this.quality);
      this.course.add(this.world.group);
    }
    this.atmosphere.apply(s.atmosphere, this.course);
    this.player = this.addActor(session.player, s.paint, s.underglow);
    if (session.rival) this.rival = this.addActor(session.rival, session.rival.spec.paint, null);
    this.updateHologram();
    this.skids.clear();
    this.smoke.clear();
    this.sparks.clear();
    this.cover = 0;
    this.beep = 4;

    this.menu.el.hidden = true;
    this.hud.el.hidden = false;
    const touching = this.input.device === 'touch';
    this.touch.hidden = !touching;
    this.ui.classList.toggle('touching', touching);
    this.hud.begin(session, !touching);
    this.rig.mode = s.camera;
    this.rig.cut();
    this.orbit.active = false;
    this.showInside(this.rig.mode === 'cockpit');
    this.sound.startEngines(session.player.spec.voice, session.rival?.spec.voice ?? null);
    await this.renderer.compileAsync(this.course, this.camera);
    // One frame behind the curtain uploads textures and buffers.
    this.frameCourse(0, true);
    this.input.driving = true;
    this.last = performance.now();
    this.governor.settle();
  }

  private addActor(entrant: Entrant, paint: number, underglow: number | null): Actor {
    const model = new CarModel(entrant.spec, paint, underglow);
    model.setLights(true);
    const root = new Group();
    root.rotation.order = 'YXZ';
    root.add(model.group);
    this.course.add(root);
    return { root, model, pose: newPose(), state: { ...IDLE_STATE }, backfires: entrant.car.backfires, blowOffs: entrant.car.blowOffs };
  }

  private leaveCourse(): void {
    for (const a of [this.player, this.rival]) {
      a?.root.removeFromParent();
      a?.model.dispose();
    }
    this.player = null;
    this.rival = null;
    this.session = null;
    this.hologram?.group.removeFromParent();
    this.hologram?.dispose();
    this.hologram = null;
    this.hologramRun = null;
    clearTimeout(this.resultTimer);
  }

  private storedGhost(course: CourseId): GhostRun | null {
    try {
      return loadGhost(localStorage, course);
    } catch {
      return null;
    }
  }

  private updateHologram(): void {
    const run = this.session?.ghost ?? null;
    if (run === this.hologramRun) return;
    this.hologram?.group.removeFromParent();
    this.hologram?.dispose();
    this.hologram = null;
    this.hologramRun = run;
    if (!run) return;
    this.hologram = new HologramCar(run.car);
    this.hologram.group.visible = false;
    this.course.add(this.hologram.group);
  }

  private frameCourse(dt: number, warm = false): void {
    const session = this.session!;
    const world = this.world!;
    const player = this.player!;
    const moving = this.view === 'driving' || this.view === 'result';
    const controls = this.input.poll();
    const t = moving && !warm ? session.advance(dt, controls) : 1;
    const step = moving ? dt : 0;

    if (moving) {
      this.pose(player, session.player, t, step);
      if (this.rival) this.pose(this.rival, session.rival!, t, step);
      for (const e of session.drain()) this.react(e);
      this.emit(session.player, player, 0, step);
      if (this.rival) this.emit(session.rival!, this.rival, 4, step);
      this.skids.flush();
      this.smoke.update(step);
      this.sparks.update(step);
      world.update(step, session.cones);
      this.playGhost(session, step);
    }
    const { car, road } = session.player;
    const { pose } = player;
    this.at.set(pose.x, pose.y, pose.z);
    const perCar = this.rival ? CAR_LAMPS / 2 : CAR_LAMPS;
    aimLamps(world.lamps, this.at, 0, perCar);
    if (this.rival) aimLamps(world.lamps, this.rival.root.position, perCar, perCar);

    const course = car.speed > 2 ? Math.atan2(car.vx, car.vz) : car.heading;
    const subject = {
      pose, course, speed: car.speed, slip: car.slipAngle, boost: car.spec.boost > 0 ? car.boost / car.spec.boost : 0, views: player.model.views,
    };
    if (this.view === 'photo') {
      this.orbit.floor = road.height - 0.05;
      this.orbit.apply(this.camera, dt);
      this.keepOnRoad();
      this.rig.velocity.set(0, 0, 0);
    } else this.rig.update(step, subject, session.track);

    this.light(player, this.rival);
    const covered = session.track.inTunnel(road.s) ? 1 : 0;
    this.cover = warm ? covered : lerp(this.cover, covered, damp(6, dt));
    const preset = this.atmosphere.preset;
    world.lightAt(this.camera.position.x, this.camera.position.y, this.camera.position.z, this.lampColor);
    this.rain.update(preset.rain * (1 - this.cover), this.rig.velocity, this.lampColor);
    this.snow.update(preset.snow * (1 - this.cover), this.rig.velocity, this.lampColor);
    const falling = Math.max(preset.rain, preset.snow) * (1 - this.cover);
    this.wipers.update(step, falling);
    player.model.windscreen.update(step, this.wipers, falling, preset.snow > 0, car.speed, this.lampColor);
    this.atmosphere.follow(pose.x, pose.y, pose.z);

    const p = this.pipeline;
    p.speed = this.view === 'photo' ? 0 : smoothstep(14, 72, car.speed) * (this.rig.mode === 'cockpit' ? 0.45 : 1);
    p.exposure = preset.exposure * 2 ** (this.view === 'photo' ? this.photoExposure : 0);
    p.mirrorPoint.set(pose.x, road.height, pose.z);
    const sin = Math.sin(road.heading);
    const cos = Math.cos(road.heading);
    const camber = Math.tan(road.bank);
    p.mirrorNormal.set(road.grade * -sin - camber * cos, 1, camber * sin - road.grade * cos).normalize();

    if (moving && !warm) {
      this.hud.update(dt, session);
      this.hear(session);
    }
    p.render(this.course, this.camera);
  }

  /** In photo mode the camera may wander, but not through the hillside. */
  private keepOnRoad(): void {
    const { track, player } = this.session!;
    const c = this.camera.position;
    track.project(c.x, c.z, player.road.index, photoRoad);
    const limit = track.railOffset + 0.6;
    const over = photoRoad.lateral - clamp(photoRoad.lateral, -limit, limit);
    if (over === 0) return;
    c.x -= Math.cos(photoRoad.heading) * over;
    c.z += Math.sin(photoRoad.heading) * over;
    c.y = Math.max(c.y, photoRoad.height + 0.3);
    this.camera.lookAt(this.orbit.target);
    this.camera.rotateZ(this.orbit.roll);
  }

  private pose(actor: Actor, entrant: Entrant, t: number, dt: number): void {
    const { car, spec } = entrant;
    const p = blendPose(entrant, t, actor.pose);
    actor.root.position.set(p.x, p.y, p.z);
    actor.root.rotation.set(p.pitch, p.heading, p.roll);
    const s = actor.state;
    s.steer = car.steerAngle;
    s.spinFront = (car.wheels[0]!.spin + car.wheels[1]!.spin) / 2;
    s.spinRear = (car.wheels[2]!.spin + car.wheels[3]!.spin) / 2;
    s.brake = car.brake > 0.05;
    s.reverse = car.gear === -1;
    s.heatFront = car.heatFront;
    s.heatRear = car.heatRear;
    s.rpm = car.rpm;
    s.boost = car.boost;
    if (car.backfires !== actor.backfires) {
      actor.backfires = car.backfires;
      actor.model.backfire();
      if (actor === this.player) {
        this.sound.pop();
        this.tailLight.userData.flash = 1;
      }
    }
    if (car.blowOffs !== actor.blowOffs) {
      actor.blowOffs = car.blowOffs;
      if (actor === this.player) this.sound.blowOff(spec.voice.turbo, spec.voice.flutter);
    }
    actor.model.update(dt, s);
  }

  /** Smoke, spray and rubber from each wheel. */
  private emit(entrant: Entrant, actor: Actor, firstTrail: number, dt: number): void {
    if (dt <= 0) return;
    const { car, road, spec } = entrant;
    const wet = shared.uWet.value * (1 - (actor === this.player ? this.cover : 0));
    const d = spec.drive;
    const sin = Math.sin(car.heading);
    const cos = Math.cos(car.heading);
    const rs = Math.sin(road.heading);
    const rc = Math.cos(road.heading);
    const camber = Math.tan(road.bank);
    const light = this.world!.lightAt(car.x, road.height, car.z, this.lampColor);
    const fill = this.atmosphere.fill;
    const r = light.r * 0.2 + fill.color.r * fill.intensity * 0.12 + 0.012;
    const g = light.g * 0.2 + fill.color.g * fill.intensity * 0.12 + 0.012;
    const b = light.b * 0.2 + fill.color.b * fill.intensity * 0.12 + 0.014;
    this.sprayDebt += dt * 60;
    const frames = Math.min(2, Math.floor(this.sprayDebt));
    if (actor === this.player) this.sprayDebt -= Math.floor(this.sprayDebt);
    for (let i = 0; i < 4; i++) {
      const w = car.wheels[i]!;
      const fore = i < 2 ? d.wheelbase * (1 - d.frontWeight) : -d.wheelbase * d.frontWeight;
      const side = (i % 2 === 0 ? 1 : -1) * (d.trackWidth / 2);
      const dx = sin * fore + cos * side;
      const dz = cos * fore - sin * side;
      const x = car.x + dx;
      const z = car.z + dz;
      const y = road.height + (dx * rs + dz * rc) * road.grade + (dx * rc - dz * rs) * camber;
      const slide = smoothstep(2.2, 9, w.slideSpeed) * clamp01(w.load / 2500);
      this.skids.lay(firstTrail + i, x, y + 0.012, z, spec.body.wheelWidth * 0.86, slide * 0.9, camber);

      const heat = smoothstep(4.5, 13, w.slideSpeed) * (1 - wet * 0.55);
      if (i >= 2 && Math.random() < heat * frames * 0.75) {
        this.smoke.emit({
          x: x + (Math.random() - 0.5) * 0.3, y: y + 0.16, z: z + (Math.random() - 0.5) * 0.3,
          vx: car.vx * 0.3 + (Math.random() - 0.5) * 1.6, vy: 0.5 + Math.random() * 0.8, vz: car.vz * 0.3 + (Math.random() - 0.5) * 1.6,
          size: 0.34, grow: 2.3 + Math.random() * 1.3, life: 1.1 + Math.random() * 0.9, alpha: 0.2 + 0.24 * heat,
          r: r * 0.85, g: g * 0.85, b: b * 0.85, glow: 0,
        });
      }
      const spray = wet * smoothstep(9, 42, car.speed) * (i >= 2 ? 1 : 0.35);
      if (Math.random() < spray * frames * 0.85) {
        this.smoke.emit({
          x, y: y + 0.12, z, vx: car.vx * 0.5 - sin * 2 + (Math.random() - 0.5) * 1.4, vy: 1 + Math.random() * 1.5,
          vz: car.vz * 0.5 - cos * 2 + (Math.random() - 0.5) * 1.4,
          size: 0.22, grow: 2.6, life: 0.42 + Math.random() * 0.4, alpha: 0.13 * spray + 0.03,
          r: r + (i >= 2 && car.brake > 0 ? 0.3 : 0.05), g, b, glow: 0.55,
        });
      }
    }
  }

  private light(player: Actor, rival: Actor | null): void {
    const gain = this.atmosphere.id === 'sunset' ? 0.25 : 1;
    [player, rival].forEach((a, i) => {
      const beam = this.beams[i]!;
      beam.intensity = a ? 460 * gain : 0;
      if (!a) return;
      place(a.pose, a.model.headlight, beam.position);
      place(a.pose, aim.set(0, a.model.headlight.y - 1.5, a.model.headlight.z + 22), beam.target.position);
    });
    shared.uBeamPosition.value.copy(this.beams[0].position);
    shared.uBeamDirection.value.copy(this.beams[0].target.position).sub(this.beams[0].position).normalize();
    shared.uBeamOn.value = gain;
    const l = this.tailLight;
    place(player.pose, aim.set(0, 0.55, -player.model.spec.body.length / 2 - 0.7), l.position);
    const flash = Number(l.userData.flash ?? 0);
    l.userData.flash = flash * 0.72;
    l.intensity = (player.state.brake ? 7 : 1.6) * gain + flash * 8;
    l.color.setRGB(1, 0.03 + flash * 0.34, 0.015 + flash * 0.1);
    if (this.rig.mode === 'cockpit' && !this.orbit.active) {
      // The rear lamp is out of sight from the seats, so its light serves as the instrument glow.
      const eye = player.model.views.eye;
      place(player.pose, aim.set(eye.x + 0.1, eye.y + 0.02, eye.z + 0.12), l.position);
      l.intensity = 0.35;
      l.color.setRGB(1, 0.62, 0.38);
    }
  }

  private playGhost(session: Session, dt: number): void {
    this.updateHologram();
    const { hologram, hologramRun: run } = this;
    if (!hologram || !run) return;
    if (session.phase !== 'running' || session.time > run.time) {
      hologram.group.visible = false;
      return;
    }
    const f = sampleGhost(run, session.time, this.ghostFrame);
    hologram.show(f, dt, Math.hypot(f[0] - session.player.car.x, f[2] - session.player.car.z));
  }

  private hear(session: Session): void {
    const engine = (e: Entrant): { rpm: number; redline: number; throttle: number; boost: number } => ({
      rpm: e.car.rpm, redline: e.spec.drive.redline, throttle: e.car.throttle,
      boost: e.spec.drive.boost > 0 ? e.car.boost / e.spec.drive.boost : 0,
    });
    const { car } = session.player;
    let slide = 0;
    for (const w of car.wheels) slide = Math.max(slide, smoothstep(1.6, 13, w.slideSpeed) * clamp01(w.load / 2200));
    let rival = null;
    if (session.rival) {
      const dx = session.rival.car.x - car.x;
      const dz = session.rival.car.z - car.z;
      const distance = Math.hypot(dx, dz);
      const left = dx * Math.cos(car.heading) - dz * Math.sin(car.heading);
      rival = { state: engine(session.rival), distance, pan: clamp(-left / Math.max(distance, 3), -0.9, 0.9) };
    }
    const wet = shared.uWet.value;
    this.sound.update(engine(session.player), slide, car.speed, wet, shared.uRain.value, this.cover, this.rig.mode === 'cockpit', rival);
    if (session.phase === 'countdown') {
      const n = Math.ceil(session.countdown);
      if (n < this.beep) {
        this.beep = n;
        this.sound.chime(440, 0.16, 0.16);
      }
    }
  }

  private react(e: SessionEvent): void {
    const session = this.session!;
    this.hud.on(e, session);
    switch (e.type) {
      case 'go':
        this.beep = 4;
        this.sound.chime(880, 0.5, 0.2);
        break;
      case 'impact': {
        const k = clamp01(e.speed / 9);
        this.sparks.burst(Math.round(10 + k * 46), e.x, e.y, e.z, session.player.car.vx, session.player.car.vz, 2 + k * 5);
        this.rig.kick(k * 0.85);
        this.sound.impact(k);
        this.input.rumble(0.25 + k * 0.75, 90 + k * 160);
        break;
      }
      case 'kiss':
        this.sound.chime(1320, 0.3, 0.1);
        this.input.rumble(0.35, 70);
        break;
      case 'clip':
      case 'multiplier':
        this.sound.chime(e.type === 'clip' ? 1100 : 560 + e.value * 70, 0.14, 0.07);
        break;
      case 'sector':
        this.sound.chime(e.delta !== null && e.delta < 0 ? 1046 : 784, 0.25, 0.1);
        break;
      case 'overtake':
        this.sound.chime(e.leading ? 990 : 330, 0.3, 0.12);
        break;
      case 'lap':
        if (e.record && session.ghost) {
          this.importedGhost = null;
          saveGhost(localStorage, session.ghost);
        }
        break;
      case 'finish':
        this.resultTimer = window.setTimeout(() => this.showResult(e), 1500);
        break;
      default:
        break;
    }
  }

  // Panels -------------------------------------------------------------------

  private open(panel: HTMLElement, close: () => void): void {
    this.overlay.replaceChildren(panel);
    this.closeOverlay = close;
    panel.querySelector<HTMLElement>('.first')?.focus({ preventScroll: true });
  }

  private close(): void {
    this.overlay.replaceChildren();
    this.closeOverlay = null;
  }

  private pause(): void {
    if (this.view !== 'driving') return;
    this.view = 'paused';
    this.input.driving = false;
    this.input.release();
    this.touch.hidden = true;
    this.sound.suspend(true);
    this.openPause();
  }

  private openPause(): void {
    const session = this.session!;
    this.open(
      pausePanel(session.ghost, session.mode === 'drift', session.telemetry.length > 0, {
        resume: () => this.resume(),
        restart: () => this.restart(),
        photo: () => this.enterPhoto(),
        settings: () => this.openSettings(),
        exportGhost: () => download(new Blob([exportGhost(session.ghost!)], { type: 'application/json' }), `nightfall-${session.ghost!.course}-${session.ghost!.score}.json`),
        exportTelemetry: () => this.saveTelemetry(),
        importGhost: (file) => void this.loadGhostFile(file),
        leave: () => { this.close(); this.enterShowroom(); },
      }),
      () => this.resume(),
    );
  }

  private resume(): void {
    this.close();
    this.view = 'driving';
    this.input.driving = true;
    this.input.release();
    this.hud.el.hidden = false;
    this.touch.hidden = this.input.device !== 'touch';
    this.ui.classList.toggle('touching', !this.touch.hidden);
    this.sound.suspend(false);
    this.governor.settle();
    (document.activeElement as HTMLElement | null)?.blur();
  }

  private restart(): void {
    this.session!.restart();
    this.skids.clear();
    this.smoke.clear();
    this.sparks.clear();
    this.rig.cut();
    this.beep = 4;
    this.hud.begin(this.session!, false);
    this.resume();
  }

  private showResult(e: { won: boolean; time: number; margin: number }): void {
    if (this.view !== 'driving') return;
    const session = this.session!;
    this.view = 'result';
    this.input.driving = false;
    this.input.release();
    this.touch.hidden = true;
    const again = (): void => this.restart();
    this.open(
      resultPanel({ ...e, score: session.scorer.total, longest: session.scorer.longest, rival: session.rivalName }, {
        again, exportTelemetry: () => this.saveTelemetry(), leave: () => { this.close(); this.enterShowroom(); },
      }),
      again,
    );
  }

  private saveTelemetry(): void {
    const { telemetry, track, player } = this.session!;
    download(new Blob([telemetryCsv(telemetry)], { type: 'text/csv' }), `nightfall-${track.def.id}-${player.spec.id}-telemetry.csv`);
  }

  private openTune(): void {
    const s = this.settings;
    const close = (): void => this.close();
    this.open(tunePanel(carById(s.car), s.tuning, { change: (t) => { s.tuning = t; saveSettings(s); }, close }), close);
  }

  private openSettings(): void {
    const s = this.settings;
    const back = (): void => {
      this.close();
      if (this.view === 'paused') this.openPause();
    };
    this.open(
      settingsPanel(s, this.tier, {
        volume: (v) => { s.volume = v; this.sound.setVolume(v); saveSettings(s); },
        muted: (m) => { s.muted = m; this.sound.setMuted(m); saveSettings(s); },
        quality: (q) => { s.quality = q; this.applyQuality(); saveSettings(s); },
        camera: (c) => { this.setCamera(c); },
        close: back,
      }),
      back,
    );
  }

  private enterPhoto(): void {
    if (this.view !== 'driving' && this.view !== 'paused') return;
    const { pose } = this.player!;
    this.view = 'photo';
    this.input.driving = false;
    this.input.release();
    this.sound.suspend(true);
    this.hud.el.hidden = true;
    this.touch.hidden = true;
    this.showInside(false);
    const o = this.orbit;
    o.active = true;
    o.target.set(pose.x, pose.y + 0.55, pose.z);
    o.yaw = pose.heading + Math.PI - 0.65;
    o.pitch = 0.14;
    o.distance = 6;
    o.fov = 42;
    o.roll = 0;
    o.snap();
    this.photoExposure = 0;
    const panel = photoPanel(o, 0, {
      exposure: (v) => { this.photoExposure = v; },
      save: () => this.savePicture(),
      hide: () => { panel.hidden = true; this.say('Press P, Esc or tap twice to bring the panel back.'); },
      close: () => this.leavePhoto(),
    });
    this.renderer.domElement.ondblclick = () => { panel.hidden = false; };
    this.open(panel, () => {
      if (panel.hidden) panel.hidden = false;
      else this.leavePhoto();
    });
  }

  private leavePhoto(): void {
    this.orbit.active = false;
    this.renderer.domElement.ondblclick = null;
    this.showInside(this.rig.mode === 'cockpit');
    this.rig.cut();
    this.resume();
  }

  private savePicture(): void {
    // The drawing buffer is only readable in the same task as the draw.
    this.frameCourse(0);
    this.renderer.domElement.toBlob((blob) => {
      if (blob) download(blob, `nightfall-${Date.now()}.png`);
      else this.say('The picture could not be saved.');
    });
  }

  private async loadGhostFile(file: File): Promise<void> {
    try {
      const run = importGhost(await file.text());
      const session = this.session;
      if (!session) return;
      if (run.course !== session.track.def.id) {
        this.importedGhost = run;
        this.say(`That ghost runs on ${COURSES[run.course].name}. It will appear when you drive there.`);
        return;
      }
      this.importedGhost = run;
      session.ghost = run;
      this.restart();
      this.say(`Ghost loaded: ${run.score.toLocaleString('en')} points in the ${carById(run.car).name}.`);
    } catch (error) {
      this.say(error instanceof Error ? error.message : 'That file could not be read.');
    }
  }

  private say(text: string): void {
    this.note.textContent = text;
    this.note.classList.add('on');
    clearTimeout(this.noteTimer);
    this.noteTimer = window.setTimeout(() => this.note.classList.remove('on'), 4200);
  }

  // Shared ------------------------------------------------------------------

  private act(a: Action): void {
    if (!this.ready) return;
    if (a === 'mute') {
      this.settings.muted = !this.settings.muted;
      this.sound.setMuted(this.settings.muted);
      saveSettings(this.settings);
      this.say(this.settings.muted ? 'Sound off' : 'Sound on');
      return;
    }
    if (this.view === 'photo') {
      if (a === 'photo' || a === 'pause') this.closeOverlay?.();
      return;
    }
    if (this.closeOverlay) {
      if (a === 'pause' || a === 'confirm') this.closeOverlay();
      return;
    }
    if (this.view === 'showroom') {
      if (a === 'confirm') void this.drive();
      if (a === 'next') this.menu.step(1);
      if (a === 'previous') this.menu.step(-1);
      return;
    }
    if (this.view !== 'driving') return;
    if (a === 'camera') this.setCamera(CAMERA_MODES[(CAMERA_MODES.indexOf(this.rig.mode) + 1) % CAMERA_MODES.length]!);
    else if (a === 'recover') {
      this.session!.recover();
      this.rig.cut();
    } else if (a === 'photo') this.enterPhoto();
    else if (a === 'wipers') this.say(`Wipers ${this.wipers.next()}`);
    else if (a === 'pause') this.pause();
  }

  private setCamera(mode: Settings['camera']): void {
    this.settings.camera = mode;
    saveSettings(this.settings);
    this.rig.mode = mode;
    this.rig.cut();
    this.showInside(mode === 'cockpit');
  }

  private showInside(inside: boolean): void {
    this.player?.model.setInside(inside);
    this.wiperButton.hidden = !inside;
  }

  private unlockSound(): void {
    this.sound.unlock();
    // The first gesture may come after a run has already started.
    if (this.session && !this.sound.hasEngine && this.view === 'driving') {
      this.sound.startEngines(this.session.player.spec.voice, this.session.rival?.spec.voice ?? null);
    }
  }

  private applyQuality(): void {
    const q = this.quality;
    this.pipeline.configure(q);
    this.renderer.shadowMap.enabled = q.shadows;
    this.atmosphere.key.castShadow = q.shadows;
    this.rain.setDensity(q.rain);
    this.snow.setDensity(q.rain);
    this.smoke.limit = q.particles;
    this.world?.setScenery(q.scenery);
    this.resize();
  }

  private resize(): void {
    const q = this.quality;
    const w = Math.max(innerWidth, 1);
    const hh = Math.max(innerHeight, 1);
    const ratio = Math.min(devicePixelRatio || 1, q.maxRatio) * q.scale;
    this.renderer.setSize(Math.round(w * ratio), Math.round(hh * ratio), false);
    this.pipeline.resize(w * ratio, hh * ratio);
    this.camera.aspect = w / hh;
    this.camera.updateProjectionMatrix();
  }

  private frame(now: number): void {
    const real = Math.max(0, (now - this.last) / 1000);
    this.last = now;
    const dt = Math.min(real, 0.1);
    if (real > 0) this.fps = lerp(this.fps, 1 / real, 0.06);
    if (this.view !== 'photo' && this.view !== 'paused') shared.uTime.value += dt;
    this.renderer.info.reset();
    if (this.view === 'showroom') this.frameShowroom(dt, now);
    else if (this.ready) this.frameCourse(dt);
    if (this.ready && this.settings.quality === 'auto' && (this.view === 'showroom' || this.view === 'driving')) {
      if (this.governor.sample(real)) this.applyQuality();
    }
  }
}

const aim = new Vector3();
const aheadSample = { x: 0, y: 0, z: 0, heading: 0, grade: 0, bank: 0, curvature: 0 };
const photoRoad = { index: -1, s: 0, lateral: 0, height: 0, heading: 0, grade: 0, bank: 0, curvature: 0 };

/** A rival of similar pace that is never the player's own model. */
function rivalFor(car: CarId): CarId {
  const own = carById(car).power;
  const others = CARS.filter((c) => c.id !== car);
  return others.reduce((a, b) => (Math.abs(b.power - own) < Math.abs(a.power - own) ? b : a)).id;
}

function download(blob: Blob, name: string): void {
  const a = h('a', { href: URL.createObjectURL(blob), download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

export function fatal(ui: HTMLElement, title: string, detail: string): void {
  ui.append(h('div.fatal', { role: 'alert' }, h('h2', {}, title), h('p', {}, detail)));
}

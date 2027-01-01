import type { EngineVoice } from '../cars/catalog';
import { clamp01, lerp } from '../math';

export interface EngineState {
  rpm: number;
  redline: number;
  throttle: number;
  /** Boost as a share of the car's peak, 0 to 1. */
  boost: number;
}

/** Glides a parameter to a value without clicks. */
function glide(p: AudioParam, value: number, at: number, time = 0.03): void {
  p.setTargetAtTime(value, at, time);
}

function noiseBuffer(context: BaseAudioContext, seconds: number): AudioBuffer {
  const b = context.createBuffer(1, Math.floor(context.sampleRate * seconds), context.sampleRate);
  const d = b.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  return b;
}

function loop(context: BaseAudioContext, buffer: AudioBuffer): AudioBufferSourceNode {
  const n = context.createBufferSource();
  n.buffer = buffer;
  n.loop = true;
  n.start(0, Math.random() * buffer.duration);
  return n;
}

function filter(context: BaseAudioContext, type: BiquadFilterType, frequency: number, q = 0.7): BiquadFilterNode {
  const f = context.createBiquadFilter();
  f.type = type;
  f.frequency.value = frequency;
  f.Q.value = q;
  return f;
}

/** One running engine: pulse train, half-order lope, intake roar and turbo, all tied to rpm. */
class EngineSynth {
  readonly out: GainNode;
  private readonly main: OscillatorNode;
  private readonly twin: OscillatorNode;
  private readonly sub: OscillatorNode;
  private readonly lope: OscillatorNode;
  private readonly lopeDepth: GainNode;
  private readonly pre: GainNode;
  private readonly tone: BiquadFilterNode;
  private readonly body: BiquadFilterNode;
  private readonly intake: GainNode;
  private readonly intakeTone: BiquadFilterNode;
  private readonly whine: OscillatorNode;
  private readonly whineHigh: OscillatorNode;
  private readonly whineLevel: GainNode;
  private readonly sources: AudioScheduledSourceNode[];

  constructor(private readonly context: AudioContext, noise: AudioBuffer, private readonly voice: EngineVoice, destination: AudioNode) {
    const c = context;
    const gain = (v: number): GainNode => {
      const g = c.createGain();
      g.gain.value = v;
      return g;
    };
    this.out = gain(0);
    this.out.connect(destination);

    const real = new Float32Array(voice.harmonics.length * 2 + 1);
    const imag = new Float32Array(real.length);
    voice.harmonics.forEach((h, i) => {
      // Scattered phases: pulses in step would sound like a plain sawtooth.
      const phase = (i * i * 1.7) % (Math.PI * 2);
      real[i + 1] = h * Math.cos(phase);
      imag[i + 1] = h * Math.sin(phase);
      // Quieter upper copy for edge.
      real[i + 1 + voice.harmonics.length] = h * 0.16 * voice.brightness * Math.cos(phase * 2);
      imag[i + 1 + voice.harmonics.length] = h * 0.16 * voice.brightness * Math.sin(phase * 2);
    });
    const wave = c.createPeriodicWave(real, imag);
    const oscillator = (detune: number): OscillatorNode => {
      const o = c.createOscillator();
      o.setPeriodicWave(wave);
      o.detune.value = detune;
      return o;
    };
    this.main = oscillator(0);
    this.twin = oscillator(9);
    this.sub = c.createOscillator();
    this.sub.type = 'triangle';
    this.lope = c.createOscillator();
    this.lopeDepth = gain(0);
    const pulse = gain(0.8);
    this.lope.connect(this.lopeDepth).connect(pulse.gain);

    this.pre = gain(0.5);
    const shaper = c.createWaveShaper();
    const curve = new Float32Array(1025);
    for (let i = 0; i < curve.length; i++) {
      const x = (i / 512 - 1) * voice.drive;
      // Slightly lopsided, which adds even harmonics like a real exhaust pulse.
      curve[i] = Math.tanh(x + 0.18 * x * x) * 0.8;
    }
    shaper.curve = curve;
    shaper.oversample = '2x';
    this.tone = filter(c, 'lowpass', 900, 0.9);
    this.body = filter(c, 'peaking', 180, 1.1);
    this.body.gain.value = 7;
    const block = filter(c, 'highpass', 38);
    const twinLevel = gain(0.55);
    const subLevel = gain(0.5);
    this.main.connect(pulse);
    this.twin.connect(twinLevel).connect(pulse);
    this.sub.connect(subLevel).connect(pulse);
    pulse.connect(this.pre).connect(shaper).connect(this.tone).connect(this.body).connect(block).connect(this.out);

    const air = loop(c, noise);
    this.intakeTone = filter(c, 'bandpass', 500, 0.8);
    this.intake = gain(0);
    air.connect(this.intakeTone).connect(this.intake).connect(this.out);

    this.whine = c.createOscillator();
    this.whineHigh = c.createOscillator();
    this.whineHigh.type = 'triangle';
    this.whineLevel = gain(0);
    const highLevel = gain(0.35);
    this.whine.connect(this.whineLevel);
    this.whineHigh.connect(highLevel).connect(this.whineLevel);
    this.whineLevel.connect(this.out);

    for (const o of [this.main, this.twin, this.sub, this.lope, this.whine, this.whineHigh]) o.start();
    this.sources = [this.main, this.twin, this.sub, this.lope, this.whine, this.whineHigh, air];
  }

  update(s: EngineState, level: number): void {
    const at = this.context.currentTime;
    const turn = s.rpm / 60;
    const rev = clamp01(s.rpm / s.redline);
    const fire = (turn * this.voice.firing) / 2;
    glide(this.main.frequency, fire, at, 0.018);
    glide(this.twin.frequency, fire, at, 0.022);
    glide(this.sub.frequency, turn, at, 0.02);
    glide(this.lope.frequency, turn / 2, at, 0.02);
    glide(this.lopeDepth.gain, this.voice.lope * (1.15 - rev), at);
    glide(this.pre.gain, lerp(0.26, 0.8, s.throttle) * lerp(0.75, 1.15, rev), at, 0.04);
    glide(this.tone.frequency, (260 + 4600 * rev ** 1.4 * lerp(0.32, 1, s.throttle)) * this.voice.brightness, at, 0.04);
    glide(this.body.frequency, 110 + rev * 260, at);
    glide(this.intakeTone.frequency, 300 + rev * 2100, at);
    glide(this.intake.gain, s.throttle * rev * 0.16, at, 0.05);
    const spool = s.boost ** 0.7;
    glide(this.whine.frequency, 1800 + spool * 6900, at, 0.06);
    glide(this.whineHigh.frequency, 2720 + spool * 9800, at, 0.06);
    glide(this.whineLevel.gain, this.voice.turbo * spool * spool * 0.034, at, 0.06);
    glide(this.out.gain, level * lerp(0.42, 1, Math.max(s.throttle, rev * 0.45)), at, 0.05);
  }

  dispose(): void {
    const at = this.context.currentTime;
    glide(this.out.gain, 0, at, 0.04);
    for (const s of this.sources) s.stop(at + 0.3);
    setTimeout(() => this.out.disconnect(), 400);
  }
}

/**
 * Everything heard in the game, made from oscillators and noise. Browsers only allow
 * audio after a gesture, so nothing exists until `unlock` is called from one.
 */
export class Sound {
  private context: AudioContext | null = null;
  private master!: GainNode;
  private bus!: GainNode;
  private echo!: GainNode;
  private noise!: AudioBuffer;
  private engine: EngineSynth | null = null;
  private rival: EngineSynth | null = null;
  private rivalPan!: StereoPannerNode;
  private screech!: GainNode;
  private screechTone!: BiquadFilterNode;
  private squeal!: OscillatorNode;
  private squealLevel!: GainNode;
  private hiss!: GainNode;
  private wind!: GainNode;
  private windTone!: BiquadFilterNode;
  private rain!: GainNode;
  private level = 0.7;
  private silent = false;

  get running(): boolean {
    return this.context?.state === 'running';
  }

  get muted(): boolean {
    return this.silent;
  }

  /** Call from a click, key or touch. */
  unlock(): void {
    if (this.context) {
      if (this.context.state === 'suspended') void this.context.resume();
      return;
    }
    if (typeof AudioContext === 'undefined') return;
    const c = new AudioContext({ latencyHint: 'interactive' });
    this.context = c;
    const gain = (v: number, to: AudioNode): GainNode => {
      const g = c.createGain();
      g.gain.value = v;
      g.connect(to);
      return g;
    };
    const limiter = c.createDynamicsCompressor();
    limiter.threshold.value = -14;
    limiter.ratio.value = 6;
    limiter.attack.value = 0.004;
    limiter.release.value = 0.18;
    limiter.connect(c.destination);
    this.master = gain(0, limiter);
    this.bus = gain(1, this.master);
    this.noise = noiseBuffer(c, 2.5);

    // Tunnel echo from a synthetic impulse.
    const impulse = c.createBuffer(2, c.sampleRate * 1.9, c.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = impulse.getChannelData(ch);
      let low = 0;
      for (let i = 0; i < d.length; i++) {
        low += (Math.random() * 2 - 1 - low) * 0.35;
        d[i] = low * Math.exp((-i / c.sampleRate) * 3.1);
      }
    }
    const hall = c.createConvolver();
    hall.buffer = impulse;
    hall.connect(this.master);
    this.echo = gain(0, hall);
    this.bus.connect(this.echo);

    this.rivalPan = c.createStereoPanner();
    this.rivalPan.connect(this.bus);

    const band = (type: BiquadFilterType, frequency: number, q: number, to: AudioNode): BiquadFilterNode => {
      const f = filter(c, type, frequency, q);
      loop(c, this.noise).connect(f).connect(to);
      return f;
    };
    this.screech = gain(0, this.bus);
    this.screechTone = band('bandpass', 1150, 5, this.screech);
    this.squealLevel = gain(0, this.bus);
    this.squeal = c.createOscillator();
    this.squeal.type = 'sawtooth';
    const wobble = c.createOscillator();
    wobble.frequency.value = 27;
    const wobbleDepth = c.createGain();
    wobbleDepth.gain.value = 46;
    wobble.connect(wobbleDepth).connect(this.squeal.frequency);
    this.squeal.connect(filter(c, 'bandpass', 1500, 2.5)).connect(this.squealLevel);
    this.squeal.start();
    wobble.start();
    this.hiss = gain(0, this.bus);
    band('highpass', 2600, 0.5, this.hiss);
    this.wind = gain(0, this.bus);
    this.windTone = band('bandpass', 400, 0.5, this.wind);
    this.rain = gain(0, this.master);
    band('bandpass', 5200, 0.3, this.rain);
    band('lowpass', 420, 0.3, this.rain);
    this.applyLevel();
  }

  setVolume(v: number): void {
    this.level = clamp01(v);
    this.applyLevel();
  }

  setMuted(m: boolean): void {
    this.silent = m;
    this.applyLevel();
  }

  /** Stops the clock while the page is hidden or paused. */
  suspend(hold: boolean): void {
    if (!this.context) return;
    if (hold) void this.context.suspend();
    else void this.context.resume();
  }

  startEngines(player: EngineVoice, rival: EngineVoice | null): void {
    this.stopEngines();
    if (!this.context) return;
    this.engine = new EngineSynth(this.context, this.noise, player, this.bus);
    if (rival) this.rival = new EngineSynth(this.context, this.noise, rival, this.rivalPan);
  }

  get hasEngine(): boolean {
    return this.engine !== null;
  }

  stopEngines(): void {
    this.engine?.dispose();
    this.rival?.dispose();
    this.engine = null;
    this.rival = null;
    if (!this.context) return;
    const at = this.context.currentTime;
    for (const g of [this.screech, this.squealLevel, this.hiss, this.wind, this.echo]) glide(g.gain, 0, at, 0.1);
  }

  /**
   * `slide` is how hard the tyres slip (0 to 1), `wet` turns the screech into hiss,
   * `cover` is 1 inside a tunnel.
   */
  update(
    player: EngineState, slide: number, speed: number, wet: number, rainfall: number, cover: number, inside: boolean,
    rival: { state: EngineState; distance: number; pan: number } | null,
  ): void {
    const c = this.context;
    if (!c) return;
    const at = c.currentTime;
    this.engine?.update(player, inside ? 0.4 : 0.34);
    if (rival && this.rival) {
      this.rival.update(rival.state, 0.34 / (1 + (rival.distance / 9) ** 1.5));
      glide(this.rivalPan.pan, rival.pan, at, 0.08);
    }
    const dry = 1 - wet * 0.72;
    const s = clamp01(slide);
    glide(this.screech.gain, s * 0.5 * dry, at, 0.05);
    glide(this.screechTone.frequency, 880 + s * 420 + speed * 4, at, 0.06);
    glide(this.squeal.frequency, 620 + s * 260 + speed * 2.5, at, 0.07);
    glide(this.squealLevel.gain, s * s * 0.1 * dry, at, 0.05);
    const roll = clamp01(speed / 55);
    glide(this.hiss.gain, wet * (roll * 0.07 + s * 0.12), at, 0.08);
    glide(this.wind.gain, roll * roll * (inside ? 0.16 : 0.3), at, 0.1);
    glide(this.windTone.frequency, 260 + speed * 11, at, 0.1);
    glide(this.rain.gain, rainfall * (1 - cover) * (inside ? 0.05 : 0.085), at, 0.25);
    glide(this.echo.gain, cover * 0.5, at, 0.2);
  }

  /** Rain heard in the showroom, where no car is running. */
  ambience(rainfall: number): void {
    if (this.context) glide(this.rain.gain, rainfall * 0.06, this.context.currentTime, 0.4);
  }

  /** Throttle lift on boost: compressor surge beating against the closed throttle, then the valve. */
  blowOff(strength: number, flutter: number): void {
    const c = this.context;
    if (!c || strength <= 0) return;
    let at = c.currentTime + 0.02;
    const beats = Math.round(3 + flutter * 7);
    for (let i = 0; i < beats; i++) {
      const fade = 1 - i / (beats + 1);
      this.hit(at, 0.036, 1900 - i * 95, 2.4, strength * 0.42 * fade * (0.35 + flutter * 0.65), 'bandpass');
      at += 0.042 + i * 0.0042;
    }
    this.hit(c.currentTime + 0.02, 0.34, 3400, 0.8, strength * 0.2 * (1.2 - flutter * 0.7), 'bandpass');
  }

  /** Unburnt fuel in the exhaust. */
  pop(): void {
    const c = this.context;
    if (!c) return;
    const at = c.currentTime;
    const size = 0.6 + Math.random() * 0.4;
    this.hit(at, 0.1, 520 + Math.random() * 500, 0.8, size * 0.95, 'lowpass');
    this.hit(at, 0.03, 2600, 0.7, size * 0.5, 'highpass');
    if (Math.random() < 0.5) this.hit(at + 0.05 + Math.random() * 0.04, 0.05, 1400, 1, size * 0.4, 'bandpass');
  }

  impact(strength: number): void {
    const c = this.context;
    if (!c) return;
    const at = c.currentTime;
    const k = clamp01(strength);
    this.hit(at, 0.22, 190, 0.8, 0.5 + k, 'lowpass');
    this.hit(at, 0.3, 2300, 3, 0.1 + k * 0.35, 'bandpass');
  }

  /** Short tone for the countdown, splits and menu moves. */
  chime(frequency: number, seconds = 0.12, volume = 0.12): void {
    const c = this.context;
    if (!c) return;
    const at = c.currentTime;
    const o = c.createOscillator();
    const g = c.createGain();
    o.type = 'triangle';
    o.frequency.value = frequency;
    g.gain.setValueAtTime(0, at);
    g.gain.linearRampToValueAtTime(volume, at + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0006, at + seconds);
    o.connect(g).connect(this.master);
    o.start(at);
    o.stop(at + seconds + 0.02);
  }

  private hit(at: number, seconds: number, frequency: number, q: number, volume: number, type: BiquadFilterType): void {
    const c = this.context!;
    const n = c.createBufferSource();
    n.buffer = this.noise;
    const f = filter(c, type, frequency, q);
    const g = c.createGain();
    g.gain.setValueAtTime(0, at);
    g.gain.linearRampToValueAtTime(volume, at + 0.003);
    g.gain.exponentialRampToValueAtTime(0.0008, at + seconds);
    n.connect(f).connect(g).connect(this.bus);
    n.start(at, Math.random() * 2);
    n.stop(at + seconds + 0.02);
  }

  private applyLevel(): void {
    if (this.context) glide(this.master.gain, this.silent ? 0 : this.level * this.level * 1.5, this.context.currentTime, 0.03);
  }
}

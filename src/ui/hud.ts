import type { CarSpec } from '../cars/catalog';
import type { Session, SessionEvent } from '../game/session';
import { clamp, clamp01, lerp } from '../math';
import type { Track } from '../world/track';
import { clock, h, put, signed } from './dom';

const ARC_FROM = Math.PI * 0.78;
const ARC_TO = Math.PI * 1.92;

/** Driving display. Text goes through the DOM; the dial and map are drawn on small canvases. */
export class Hud {
  readonly el: HTMLElement;
  private readonly time = h('div.time');
  private readonly split = h('p');
  private readonly best = h('p');
  private readonly total = h('b');
  private readonly totalNote = h('p');
  private readonly angle = h('div.angle');
  private readonly points = h('span.points');
  private readonly mult = h('span.mult');
  private readonly grace = h('div.grace');
  private readonly chain: HTMLElement;
  private readonly call = h('div.call', { role: 'status' });
  private readonly count = h('div.count');
  private readonly place = h('div.place');
  private readonly metres = h('div.metres');
  private readonly marker = h('i');
  private readonly gap: HTMLElement;
  private readonly keys: HTMLElement;
  private readonly dial = h('canvas.dial', { 'aria-hidden': 'true' });
  private readonly map = h('canvas.map', { 'aria-hidden': 'true' });
  private readonly timing: HTMLElement;
  private outline: Path2D | null = null;
  private mapScale = 1;
  private mapCentre = [0, 0];
  private splitUntil = 0;
  private callRank = 0;
  private callUntil = 0;
  private shownMultiplier = 1;
  private shownRpm = 0;

  constructor(buttons: HTMLElement) {
    this.chain = h('div.chain', {}, this.angle, h('div', {}, this.mult, this.points, this.grace));
    this.gap = h('div.gap', {}, this.place, this.metres, h('div.rail', {}, this.marker));
    this.keys = h('div.keys');
    this.keys.innerHTML = '<b>WASD</b> drive, <b>Space</b> handbrake, <b>C</b> camera, <b>V</b> wipers, <b>R</b> reset, <b>P</b> photo';
    this.timing = h('div.timing', {}, this.time, this.split, this.best);
    this.el = h('section.hud', { 'aria-label': 'Driving display', hidden: true },
      this.timing, h('div.total', {}, this.total, this.totalNote), this.map, this.dial, this.chain, this.call, this.count, this.gap, this.keys, buttons,
    );
  }

  begin(session: Session, showKeys: boolean): void {
    const { track } = session;
    this.gap.hidden = session.rival === null;
    this.keys.hidden = !showKeys;
    this.keys.classList.remove('gone');
    this.splitUntil = 0;
    this.callUntil = 0;
    this.call.className = 'call';
    this.shownMultiplier = 1;
    this.shownRpm = 0;
    put(this.split, '');
    this.layMap(track);
  }

  /** Shows a word in the middle. A call of lower rank does not interrupt a fresh one. */
  shout(text: string, kind = '', rank = 1): void {
    const now = performance.now();
    if (now < this.callUntil && rank < this.callRank) return;
    this.callRank = rank;
    this.callUntil = now + 900;
    this.call.textContent = text;
    this.call.className = `call ${kind}`;
    void this.call.offsetWidth;
    this.call.classList.add('show');
  }

  on(e: SessionEvent, session: Session): void {
    switch (e.type) {
      case 'go':
        this.shout('Go', '', 3);
        setTimeout(() => this.keys.classList.add('gone'), 5000);
        break;
      case 'kiss':
        this.shout(`Kiss the wall! +${e.points}`, 'kiss', 2);
        break;
      case 'clip':
        this.shout(`Clipping point +${e.points}`, 'kiss', 1);
        break;
      case 'banked':
        if (e.points >= 500) this.shout(`+${e.points.toLocaleString('en')}`, '', 2);
        break;
      case 'broken':
        if (e.points >= 200) this.shout('Chain lost', 'bad', 3);
        break;
      case 'overtake':
        this.shout(e.leading ? 'Overtake' : 'Passed', e.leading ? 'kiss' : 'bad', 3);
        break;
      case 'sector':
        this.splitUntil = session.time + 5;
        put(this.split, `Sector ${e.index}  ${clock(e.time)}${e.delta === null ? '' : `  ${signed(e.delta)}`}`);
        this.split.className = e.delta === null ? '' : e.delta < 0 ? 'good' : 'bad';
        break;
      case 'lap':
        this.splitUntil = 6;
        put(this.split, `Lap ${clock(e.time)}${e.record ? ', new best' : ''}`);
        this.split.className = e.record ? 'good' : '';
        this.shout(e.record ? `New best ${e.score.toLocaleString('en')}` : `Lap ${e.score.toLocaleString('en')}`, 'kiss', 4);
        break;
      default:
        break;
    }
  }

  update(dt: number, session: Session): void {
    const { player, scorer } = session;
    const counting = session.phase === 'countdown';
    put(this.count, counting ? String(Math.max(1, Math.ceil(session.countdown))) : '');
    put(this.time, clock(session.time));
    if (session.time > this.splitUntil) put(this.split, session.rival ? '' : `Lap ${session.lap}`);
    put(this.best, session.ghost ? `Best ${session.ghost.score.toLocaleString('en')}` : '');
    put(this.total, scorer.total.toLocaleString('en'));
    put(this.totalNote, session.wrongWay ? 'Wrong way' : 'Drift score');

    this.chain.classList.toggle('on', scorer.chain > 20 && !counting);
    put(this.angle, `${Math.round(scorer.angle)}°`);
    put(this.points, Math.round(scorer.chain).toLocaleString('en'));
    put(this.mult, `x${scorer.multiplier}`);
    if (scorer.multiplier !== this.shownMultiplier) {
      if (scorer.multiplier > this.shownMultiplier) {
        this.mult.classList.remove('pop');
        void this.mult.offsetWidth;
        this.mult.classList.add('pop');
      }
      this.shownMultiplier = scorer.multiplier;
    }
    this.grace.style.setProperty('--g', scorer.grace.toFixed(2));

    if (session.rival) {
      put(this.place, session.leading ? '1st' : '2nd');
      put(this.metres, `${Math.abs(session.gap).toFixed(0)} m ${session.leading ? 'ahead' : 'behind'}`);
      this.marker.style.setProperty('--gap', clamp(session.gap / 80, -1, 1).toFixed(3));
    }
    const car = player.car;
    this.shownRpm = lerp(this.shownRpm, car.rpm, 1 - Math.exp(-dt * 24));
    this.drawDial(player.spec, this.shownRpm, car.gear, car.speed * 3.6, car.boost);
    this.drawMap(session);
  }

  private context(canvas: HTMLCanvasElement): { g: CanvasRenderingContext2D; w: number; h: number } | null {
    const w = canvas.clientWidth;
    const hh = canvas.clientHeight;
    if (w === 0) return null;
    const ratio = Math.min(devicePixelRatio, 2);
    if (canvas.width !== Math.round(w * ratio)) {
      canvas.width = Math.round(w * ratio);
      canvas.height = Math.round(hh * ratio);
    }
    const g = canvas.getContext('2d')!;
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
    g.clearRect(0, 0, w, hh);
    return { g, w, h: hh };
  }

  private drawDial(spec: CarSpec, rpm: number, gear: number, speed: number, boost: number): void {
    const c = this.context(this.dial);
    if (!c) return;
    const { g } = c;
    const font = getComputedStyle(this.dial).fontFamily;
    const x = 138;
    const y = 126;
    const r = 104;
    const top = Math.ceil((spec.drive.redline * 1.06) / 1000) * 1000;
    const at = (v: number): number => lerp(ARC_FROM, ARC_TO, clamp01(v / top));
    const hot = rpm > spec.drive.redline * 0.93;
    g.fillStyle = 'rgb(6 8 12 / 0.5)';
    g.beginPath();
    g.arc(x, y, r + 14, 0, Math.PI * 2);
    g.fill();
    g.lineCap = 'butt';
    g.lineWidth = 9;
    g.strokeStyle = 'rgb(243 239 230 / 0.15)';
    g.beginPath();
    g.arc(x, y, r, ARC_FROM, ARC_TO);
    g.stroke();
    g.strokeStyle = 'rgb(255 74 48 / 0.6)';
    g.beginPath();
    g.arc(x, y, r, at(spec.drive.redline), ARC_TO);
    g.stroke();
    g.strokeStyle = hot ? '#ff4a30' : '#f3efe6';
    g.beginPath();
    g.arc(x, y, r, ARC_FROM, at(rpm));
    g.stroke();
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.font = `500 14px ${font}`;
    for (let v = 0; v <= top; v += 1000) {
      const a = at(v);
      g.strokeStyle = v >= spec.drive.redline ? '#ff4a30' : 'rgb(243 239 230 / 0.7)';
      g.lineWidth = 2;
      g.beginPath();
      g.moveTo(x + Math.cos(a) * (r - 8), y + Math.sin(a) * (r - 8));
      g.lineTo(x + Math.cos(a) * (r - 14), y + Math.sin(a) * (r - 14));
      g.stroke();
      g.fillStyle = g.strokeStyle;
      g.fillText(String(v / 1000), x + Math.cos(a) * (r - 25), y + Math.sin(a) * (r - 25));
    }
    const needle = at(rpm);
    g.strokeStyle = '#ff9a42';
    g.lineWidth = 3;
    g.beginPath();
    g.moveTo(x + Math.cos(needle) * 62, y + Math.sin(needle) * 62);
    g.lineTo(x + Math.cos(needle) * (r + 5), y + Math.sin(needle) * (r + 5));
    g.stroke();

    g.fillStyle = hot ? '#ff4a30' : '#ff9a42';
    g.font = `italic 700 38px ${font}`;
    g.fillText(gear === -1 ? 'R' : String(gear), x, y - 30);
    g.fillStyle = '#f3efe6';
    g.font = `italic 700 58px ${font}`;
    g.fillText(String(Math.round(speed)), x - 2, y + 17);
    g.font = `500 15px ${font}`;
    g.fillStyle = '#a7a69f';
    g.fillText('km/h', x, y + 50);

    if (spec.drive.boost > 0) {
      const from = Math.PI * 0.68;
      const to = Math.PI * 0.32;
      g.lineWidth = 6;
      g.strokeStyle = 'rgb(243 239 230 / 0.15)';
      g.beginPath();
      g.arc(x, y, r - 4, from, to, true);
      g.stroke();
      const k = clamp01(boost / spec.drive.boost);
      g.strokeStyle = '#6fdcff';
      g.beginPath();
      g.arc(x, y, r - 4, from, lerp(from, to, k), true);
      g.stroke();
      g.fillStyle = '#6fdcff';
      g.fillText(`${boost.toFixed(1)} bar`, x, y + 78);
    }
  }

  private layMap(track: Track): void {
    let x0 = Infinity;
    let x1 = -Infinity;
    let z0 = Infinity;
    let z1 = -Infinity;
    for (let i = 0; i < track.n; i++) {
      x0 = Math.min(x0, track.x[i]!);
      x1 = Math.max(x1, track.x[i]!);
      z0 = Math.min(z0, track.z[i]!);
      z1 = Math.max(z1, track.z[i]!);
    }
    this.mapCentre = [(x0 + x1) / 2, (z0 + z1) / 2];
    this.mapScale = 1 / Math.max(x1 - x0, z1 - z0);
    const path = new Path2D();
    for (let i = 0; i < track.n; i += 2) {
      const [px, py] = this.onMap(track.x[i]!, track.z[i]!);
      if (i === 0) path.moveTo(px, py);
      else path.lineTo(px, py);
    }
    path.closePath();
    this.outline = path;
  }

  /** World to map units, -0.5 to 0.5. World +x is left when facing +z, so x flips. */
  private onMap(x: number, z: number): [number, number] {
    return [-(x - this.mapCentre[0]!) * this.mapScale, -(z - this.mapCentre[1]!) * this.mapScale];
  }

  private drawMap(session: Session): void {
    const c = this.context(this.map);
    if (!c || !this.outline) return;
    const { g, w } = c;
    const size = w - 22;
    g.translate(w / 2, w / 2);
    g.scale(size, size);
    g.lineJoin = 'round';
    g.strokeStyle = 'rgb(6 8 12 / 0.6)';
    g.lineWidth = 9 / size;
    g.stroke(this.outline);
    g.strokeStyle = 'rgb(243 239 230 / 0.82)';
    g.lineWidth = 2.6 / size;
    g.stroke(this.outline);
    const dot = (x: number, z: number, color: string, r: number): void => {
      const [px, py] = this.onMap(x, z);
      g.fillStyle = color;
      g.beginPath();
      g.arc(px, py, r / size, 0, Math.PI * 2);
      g.fill();
    };
    dot(session.track.x[0]!, session.track.z[0]!, '#f3efe6', 3.6);
    if (session.rival) dot(session.rival.car.x, session.rival.car.z, '#ff4a30', 5);
    const { car } = session.player;
    const [px, py] = this.onMap(car.x, car.z);
    g.translate(px, py);
    g.rotate(-car.heading);
    g.fillStyle = '#ff9a42';
    g.beginPath();
    g.moveTo(0, -8.5 / size);
    g.lineTo(5.5 / size, 6 / size);
    g.lineTo(-5.5 / size, 6 / size);
    g.fill();
  }
}

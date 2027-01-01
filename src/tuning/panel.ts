import type { CarSpec } from '../cars/catalog';
import { choice, h, put, slider } from '../ui/dom';
import { dynoPull, roadTest, type DynoPoint, type DynoSheet } from './dyno';
import { PRESETS, PRESET_IDS, RANGES, STOCK, presetOf, tuneCar, type PresetId, type Tuning } from './tuning';

const W = 360;
const H = 176;
const LEFT = 34;
const BOTTOM = 152;
const TOP = 14;
const MAX_KMH = 320;

const ordinal = (n: number): string => `${n}${['th', 'st', 'nd', 'rd'][n] ?? 'th'}`;

/** The dyno sheet: power and wheel torque against road speed, over the stock car's faint lines. */
class DynoChart {
  readonly el = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  private readonly power: SVGPathElement;
  private readonly torque: SVGPathElement;
  private readonly peak: SVGElement;
  private readonly maxPower: number;
  private readonly maxTorque: number;

  constructor(car: CarSpec) {
    // Scales fit the strongest tune of this car, so a change in the curve is never hidden by a change of axis.
    const strongest = (gearing: number): DynoSheet => dynoPull(tuneCar(car, { ...STOCK, boost: RANGES.boost.max, gearing }).drive);
    this.maxPower = Math.ceil(strongest(0).peakPower / 100) * 100;
    this.maxTorque = strongest(RANGES.gearing.min).peakTorque * 1.02;
    this.el.setAttribute('viewBox', `0 0 ${W} ${H}`);
    this.el.setAttribute('role', 'img');
    this.el.setAttribute('aria-label', 'Dyno sheet');
    this.el.classList.add('dyno');
    for (let i = 0; i <= 4; i++) {
      const y = this.y(i / 4);
      this.add('line', { class: 'grid', x1: LEFT, x2: W, y1: y, y2: y });
      this.add('text', { x: LEFT - 6, y: y + 4, 'text-anchor': 'end' }, String(Math.round((this.maxPower * i) / 4)));
    }
    for (let v = 0; v <= MAX_KMH; v += 80) {
      this.add('text', { x: this.x(v), y: H - 8, 'text-anchor': v === 0 ? 'start' : v === MAX_KMH ? 'end' : 'middle' }, v === MAX_KMH ? `${v} km/h` : String(v));
    }
    const stock = dynoPull(tuneCar(car, STOCK).drive).points;
    this.add('path', { class: 'torque stock', d: this.trace(stock, (p) => p.torque / this.maxTorque) });
    this.add('path', { class: 'power stock', d: this.trace(stock, (p) => p.power / this.maxPower) });
    this.torque = this.add('path', { class: 'torque' });
    this.power = this.add('path', { class: 'power' });
    this.peak = this.add('circle', { class: 'peak', r: 3.5 });
  }

  draw(sheet: DynoSheet): void {
    this.torque.setAttribute('d', this.trace(sheet.points, (p) => p.torque / this.maxTorque));
    this.power.setAttribute('d', this.trace(sheet.points, (p) => p.power / this.maxPower));
    const top = sheet.points.reduce((a, b) => (b.power > a.power ? b : a));
    this.peak.setAttribute('cx', this.x(top.kmh).toFixed(1));
    this.peak.setAttribute('cy', this.y(top.power / this.maxPower).toFixed(1));
  }

  private x(kmh: number): number {
    return LEFT + (Math.min(kmh, MAX_KMH) / MAX_KMH) * (W - LEFT);
  }

  private y(share: number): number {
    return BOTTOM - share * (BOTTOM - TOP);
  }

  private trace(points: readonly DynoPoint[], share: (p: DynoPoint) => number): string {
    return points.map((p, i) => `${i === 0 ? 'M' : 'L'}${this.x(p.kmh).toFixed(1)} ${this.y(share(p)).toFixed(1)}`).join('');
  }

  private add<K extends keyof SVGElementTagNameMap>(tag: K, attributes: Record<string, string | number>, text = ''): SVGElementTagNameMap[K] {
    const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [k, v] of Object.entries(attributes)) el.setAttribute(k, String(v));
    el.textContent = text;
    this.el.append(el);
    return el;
  }
}

export function tunePanel(car: CarSpec, start: Tuning, on: { change(t: Tuning): void; close(): void }): HTMLElement {
  let tuning = start;
  const chart = new DynoChart(car);
  const figure = (label: string, name: string): [HTMLElement, HTMLElement] => {
    const value = h('b', { 'data-figure': name });
    return [h('div', {}, value, h('span', {}, label)), value];
  };
  const [powerBox, power] = figure('PS at the wheels', 'power');
  const [torqueBox, torque] = figure('', 'torque');
  const [sprintBox, sprint] = figure('0 to 100 km/h', 'sprint');
  const [topBox, top] = figure('Top speed, km/h', 'top');

  const turbo = car.drive.boost > 0;
  const control = (key: keyof Tuning, label: string, hint: string, format: (v: number) => string): { key: keyof Tuning; el: HTMLElement; set(v: number): void } => {
    const { min, max, step } = RANGES[key];
    const s = slider(label, min, max, step, tuning[key], format, (v) => update({ ...tuning, [key]: v }));
    return { key, el: h('div.tweak', {}, s.el, h('small', {}, hint)), set: s.set };
  };
  const controls = [
    control('boost', turbo ? 'Turbo boost' : 'Boost kit', turbo ? 'More power, louder flutter' : 'Small kit for a car without a turbo', (v) => `+${v}%`),
    control('gearing', 'Final drive', 'Short pulls harder, tall runs faster', (v) => (car.drive.finalDrive * (1 - v / 100)).toFixed(2)),
    control('bias', 'Brake bias', 'Rearward turns the car in on the brakes', (v) => `${v}% F`),
    control('lock', 'Steering lock', 'More lock holds more angle', (v) => `${v}°`),
    control('stiffness', 'Suspension', 'Soft leans and lags, track stays flat', (v) => (v < 20 ? 'Soft' : v < 45 ? 'Road' : v < 60 ? 'Stock' : v < 85 ? 'Firm' : 'Track')),
  ];
  const presets = choice<PresetId | 'custom'>(
    PRESET_IDS.map((id) => ({ id, label: PRESETS[id].name })), presetOf(tuning) ?? 'custom',
    (id) => { if (id !== 'custom') update(PRESETS[id].tuning); },
  );

  function update(t: Tuning): void {
    tuning = t;
    render();
    on.change(t);
  }

  function render(): void {
    const { drive } = tuneCar(car, tuning);
    const sheet = dynoPull(drive);
    chart.draw(sheet);
    const road = roadTest(drive);
    put(power, sheet.peakPower.toFixed(0));
    put(torque, sheet.peakTorque.toFixed(0));
    put(torqueBox.querySelector('span')!, `N·m at the wheels, ${ordinal(sheet.gear)} gear`);
    put(sprint, `${road.sprint.toFixed(2)} s`);
    put(top, road.top.toFixed(0));
    for (const c of controls) c.set(tuning[c.key]);
    presets.set(presetOf(tuning) ?? 'custom');
  }
  render();

  return h('div.panel.tune', { role: 'dialog', 'aria-label': 'Tune' },
    h('header', {}, h('h2', {}, 'Tune'), h('p', {}, car.name)),
    chart.el,
    h('div.figures', {}, powerBox, torqueBox, sprintBox, topBox),
    presets.el,
    ...controls.map((c) => c.el),
    h('div.stack', {}, h('button.first', { type: 'button', onclick: on.close }, 'Done')),
  );
}

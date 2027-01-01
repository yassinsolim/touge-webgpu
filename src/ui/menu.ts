import { CARS, PAINTS, UNDERGLOWS, carById, type CarId } from '../cars/catalog';
import { PERSONALITIES, PERSONALITY_IDS } from '../game/humanRival';
import type { RivalId } from '../game/session';
import { ATMOSPHERES, ATMOSPHERE_IDS, type AtmosphereId } from '../render/atmosphere';
import type { Settings } from '../settings';
import { COURSES, COURSE_IDS } from '../world/courses';
import type { CourseId } from '../world/track';
import { choice, h, put } from './dom';

export interface MenuEvents {
  change(part: Partial<Settings>): void;
  drive(): void;
  settings(): void;
  tune(): void;
}

const hex = (c: number): string => `#${c.toString(16).padStart(6, '0')}`;
const SHORT_SKY: Record<AtmosphereId, string> = { rain: 'Rain', snow: 'Snow', night: 'Night', sunset: 'Sunset' };
const SHORT_COURSE: Record<CourseId, string> = { hakone: 'Mt. Hakone', bayshore: 'Bayshore', akina: 'Mt. Akina' };

const CLASSIC = 'The original driver: steady and exact';

export class Menu {
  readonly el: HTMLElement;
  private readonly maker = h('p.maker');
  private readonly name = h('h2');
  private readonly spec = h('p.spec');
  private readonly blurb = h('p.blurb');
  private readonly bars: HTMLElement[] = [];
  private readonly tabs: HTMLButtonElement[];
  private readonly paints: HTMLButtonElement[];
  private readonly glows: HTMLButtonElement[];
  private readonly rivals: HTMLElement;
  private readonly rivalNote = h('small');
  private readonly driveNote = h('small');

  constructor(private readonly settings: Settings, private readonly events: MenuEvents) {
    const s = settings;
    const bars = h('div.bars');
    for (const label of ['Speed', 'Grip', 'Drift', 'Boost']) {
      const bar = h('i');
      this.bars.push(bar);
      bars.append(h('span', {}, label), bar);
    }
    this.tabs = CARS.map((c) => h('button', { type: 'button', onclick: () => this.pickCar(c.id) }, c.name));
    const swatch = (name: string, color: number | null, click: () => void): HTMLButtonElement =>
      h(color === null ? 'button.off' : 'button', { type: 'button', title: name, 'aria-label': name, '--c': color === null ? 'none' : hex(color), onclick: click });
    this.paints = PAINTS.map((p) => swatch(p.name, p.color, () => this.update({ paint: p.color })));
    this.glows = UNDERGLOWS.map((u) => swatch(u.name, u.color, () => this.update({ underglow: u.color })));

    const row = (label: string, body: HTMLElement): HTMLElement => h('div.row', {}, h('p', {}, label), body);
    const drivers: { id: RivalId; label: string; title: string }[] = [
      ...PERSONALITY_IDS.map((id) => ({ id, label: PERSONALITIES[id].name, title: PERSONALITIES[id].style })),
      { id: 'stock', label: 'Classic', title: CLASSIC },
    ];
    this.rivals = row('Rival', h('div', {}, choice(drivers, s.rival, (rival) => this.update({ rival })).el, this.rivalNote));
    this.rivals.classList.add('rivals');
    const sky = choice(
      ATMOSPHERE_IDS.map((id) => ({ id, label: SHORT_SKY[id], title: `${ATMOSPHERES[id].name}: ${ATMOSPHERES[id].note}` })), s.atmosphere,
      (atmosphere) => this.update({ atmosphere }),
    );
    // The snowy pass opens in falling snow, and the snow stays there. Any sky can still be picked after.
    const pickCourse = (course: CourseId): void => {
      const atmosphere = COURSES[course].winter ? 'snow' : s.atmosphere === 'snow' ? 'rain' : s.atmosphere;
      sky.set(atmosphere);
      this.update({ course, atmosphere });
    };
    this.el = h('section.showroom', { 'aria-label': 'Showroom' },
      h('header.mark', {}, h('span', { lang: 'ja', 'aria-hidden': 'true' }, '夜峠'), h('h1', {}, 'Nightfall', h('br'), 'Touge')),
      h('div.corner', {},
        h('button.icon', { type: 'button', onclick: () => events.tune() }, 'Tune'),
        h('button.icon', { type: 'button', onclick: () => events.settings() }, 'Settings'),
      ),
      h('div.car', {}, this.maker, this.name, this.spec, this.blurb, bars),
      h('nav.picker', { 'aria-label': 'Cars' }, h('div.tabs', {}, ...this.tabs)),
      h('div.setup', {},
        row('Paint', h('div.swatches', { role: 'group' }, ...this.paints)),
        row('Underglow', h('div.swatches', { role: 'group' }, ...this.glows)),
        row('Course', choice(COURSE_IDS.map((id) => ({ id, label: SHORT_COURSE[id], title: COURSES[id].tagline })), s.course, pickCourse).el),
        row('Sky', sky.el),
        row('Mode', choice([{ id: 'drift', label: 'Drift attack' }, { id: 'chase', label: 'Rival chase' }], s.mode, (mode) => this.update({ mode })).el),
        this.rivals,
        row('Handling', choice([
          { id: 'arcade', label: 'Arcade assist', title: 'Helps you hold a slide' }, { id: 'pro', label: 'Pro sim', title: 'No help at all' },
        ], s.handling, (handling) => this.update({ handling })).el),
        h('button.drive', { type: 'button', onclick: () => events.drive() }, 'Drive', this.driveNote),
      ),
    );
    this.render();
  }

  step(direction: 1 | -1): void {
    const i = CARS.findIndex((c) => c.id === this.settings.car);
    this.pickCar(CARS[(i + direction + CARS.length) % CARS.length]!.id);
  }

  private pickCar(id: CarId): void {
    // Each car arrives in its own colour; any paint can follow.
    this.update({ car: id, paint: carById(id).paint });
  }

  private update(part: Partial<Settings>): void {
    Object.assign(this.settings, part);
    this.events.change(part);
    this.render();
  }

  private render(): void {
    const s = this.settings;
    const c = carById(s.car);
    put(this.maker, c.maker);
    put(this.name, c.name);
    put(this.spec, `${c.power} PS, ${c.drive.mass.toLocaleString('en')} kg, ${c.layout}. ${c.engine}.`);
    put(this.blurb, c.blurb);
    [c.ratings.speed, c.ratings.grip, c.ratings.drift, c.ratings.boost].forEach((v, i) => this.bars[i]!.style.setProperty('--v', String(v)));
    const press = (list: HTMLButtonElement[], on: (i: number) => boolean): void =>
      list.forEach((b, i) => b.setAttribute('aria-pressed', String(on(i))));
    press(this.tabs, (i) => CARS[i]!.id === s.car);
    press(this.paints, (i) => PAINTS[i]!.color === s.paint);
    press(this.glows, (i) => UNDERGLOWS[i]!.color === s.underglow);
    this.rivals.hidden = s.mode !== 'chase';
    put(this.rivalNote, s.rival === 'stock' ? CLASSIC : PERSONALITIES[s.rival].style);
    put(this.driveNote, COURSES[s.course].name);
  }
}

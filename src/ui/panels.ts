import type { GhostRun } from '../game/ghost';
import type { QualityChoice } from '../render/quality';
import type { CameraMode, OrbitRig } from '../render/rig';
import type { Settings } from '../settings';
import { choice, clock, h, slider } from './dom';

const button = (label: string, click: () => void, first = false): HTMLButtonElement =>
  h(first ? 'button.first' : 'button', { type: 'button', onclick: click }, label);

export function settingsPanel(s: Settings, tier: string, on: {
  volume(v: number): void; muted(m: boolean): void; quality(q: QualityChoice): void; camera(c: CameraMode): void; close(): void;
}): HTMLElement {
  const row = (label: string, el: HTMLElement): HTMLElement => h('div.row', {}, h('p', {}, label), el);
  return h('div.panel.centre', { role: 'dialog', 'aria-label': 'Settings' },
    h('h2', {}, 'Settings'),
    slider('Volume', 0, 1, 0.01, s.volume, (v) => `${Math.round(v * 100)}%`, on.volume).el,
    row('Sound', choice([{ id: 'on', label: 'On' }, { id: 'off', label: 'Muted' }], s.muted ? 'off' : 'on', (v) => on.muted(v === 'off')).el),
    row(s.quality === 'auto' ? `Graphics, currently ${tier}` : 'Graphics', choice<QualityChoice>([
      { id: 'auto', label: 'Auto' }, { id: 'high', label: 'High' }, { id: 'medium', label: 'Medium' }, { id: 'low', label: 'Low' },
    ], s.quality, on.quality).el),
    row('Camera', choice<CameraMode>([
      { id: 'chase', label: 'Chase' }, { id: 'hood', label: 'Hood' }, { id: 'cockpit', label: 'Cockpit' },
    ], s.camera, on.camera).el),
    h('p.lede', {}, 'A gamepad works as soon as you press a button on it: triggers for the pedals, A to slide, Y for the camera.'),
    h('div.stack', {}, button('Done', on.close, true)),
  );
}

const CSV_LABEL = 'Export lap telemetry (.csv)';

export function pausePanel(ghost: GhostRun | null, drift: boolean, telemetry: boolean, on: {
  resume(): void; restart(): void; photo(): void; settings(): void; exportGhost(): void; importGhost(file: File): void; exportTelemetry(): void; leave(): void;
}): HTMLElement {
  const stack = h('div.stack', {}, button('Resume', on.resume, true), button('Restart', on.restart), button('Photo mode', on.photo), button('Settings', on.settings));
  if (drift) {
    const file = h('input', { type: 'file', accept: '.json,application/json', hidden: true, onchange: () => {
      const f = file.files?.[0];
      if (f) on.importGhost(f);
      file.value = '';
    } });
    if (ghost) stack.append(button('Save ghost to a file', on.exportGhost));
    stack.append(button('Load a ghost file', () => file.click()), file);
  }
  if (telemetry) stack.append(button(CSV_LABEL, on.exportTelemetry));
  stack.append(button('Back to showroom', on.leave));
  return h('div.panel.centre', { role: 'dialog', 'aria-label': 'Paused' }, h('h2', {}, 'Paused'), stack);
}

export function resultPanel(r: { won: boolean; time: number; margin: number; score: number; longest: number; rival: string }, on: {
  again(): void; exportTelemetry(): void; leave(): void;
}): HTMLElement {
  const row = (k: string, v: string): Node[] => [h('dt', {}, k), h('dd', {}, v)];
  return h('div.panel.centre', { role: 'dialog', 'aria-label': 'Result' },
    h('h2', {}, r.won ? 'You win' : `${r.rival} wins`),
    h('dl.result', {},
      ...row('Time', clock(r.time)), ...row('Gap at the line', `${r.margin.toFixed(1)} m`),
      ...row('Drift score', r.score.toLocaleString('en')), ...row('Longest slide', `${r.longest.toFixed(1)} s`),
    ),
    h('div.stack', {}, button('Race again', on.again, true), button(CSV_LABEL, on.exportTelemetry), button('Back to showroom', on.leave)),
  );
}

export function photoPanel(orbit: OrbitRig, exposure: number, on: {
  exposure(v: number): void; save(): void; close(): void; hide(): void;
}): HTMLElement {
  return h('div.panel.photo', { role: 'dialog', 'aria-label': 'Photo mode' },
    h('p.hint', {}, 'Drag to orbit, scroll or pinch to zoom.'),
    slider('Exposure', -2, 2, 0.05, exposure, (v) => `${v > 0 ? '+' : ''}${v.toFixed(1)}`, on.exposure).el,
    slider('Lens', 14, 90, 1, orbit.fov, (v) => `${v}°`, (v) => { orbit.fov = v; }).el,
    slider('Tilt', -30, 30, 1, 0, (v) => `${v}°`, (v) => { orbit.roll = (v * Math.PI) / 180; }).el,
    h('div.stack', {}, button('Save picture', on.save, true), button('Hide panel', on.hide), button('Back to driving', on.close)),
  );
}

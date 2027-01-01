import type { Input } from '../input/input';
import { clamp } from '../math';
import { h } from './dom';

/** On-screen controls: a sliding steering pad on the left, pedals on the right. */
export function touchControls(input: Input): HTMLElement {
  const t = input.touch;
  const use = (): void => { input.device = 'touch'; };

  const knob = h('i');
  const pad = h('div.pad', { 'aria-label': 'Steering' }, knob);
  let finger = -1;
  const steer = (e: PointerEvent): void => {
    const box = pad.getBoundingClientRect();
    const reach = box.width / 2 - 40;
    const x = clamp((e.clientX - box.left - box.width / 2) / reach, -1, 1);
    // Softer near the middle for small corrections. Left is positive.
    t.steer = -Math.sign(x) * Math.abs(x) ** 1.3;
    knob.style.setProperty('--x', `${x * reach}px`);
  };
  pad.addEventListener('pointerdown', (e) => {
    finger = e.pointerId;
    pad.setPointerCapture(finger);
    use();
    steer(e);
  });
  pad.addEventListener('pointermove', (e) => { if (e.pointerId === finger) steer(e); });
  const centre = (): void => {
    finger = -1;
    t.steer = 0;
    knob.style.setProperty('--x', '0px');
  };
  pad.addEventListener('pointerup', centre);
  pad.addEventListener('pointercancel', centre);

  const pedal = (name: string, label: string, set: (down: boolean) => void): HTMLElement => {
    const el = h(`div.pedal.${name}`, { role: 'button', 'aria-label': label }, label);
    const press = (down: boolean) => (e: PointerEvent): void => {
      if (down) el.setPointerCapture(e.pointerId);
      use();
      el.classList.toggle('down', down);
      set(down);
    };
    el.addEventListener('pointerdown', press(true));
    el.addEventListener('pointerup', press(false));
    el.addEventListener('pointercancel', press(false));
    return el;
  };
  const el = h('div.touch', { hidden: true },
    pad,
    pedal('gas', 'Gas', (d) => { t.throttle = d ? 1 : 0; }),
    pedal('stop', 'Brake', (d) => { t.brake = d ? 1 : 0; }),
    pedal('hand', 'Slide', (d) => { t.handbrake = d; }),
  );
  el.addEventListener('contextmenu', (e) => e.preventDefault());
  return el;
}

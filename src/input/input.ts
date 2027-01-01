import { clamp, clamp01 } from '../math';
import type { Controls } from '../physics/vehicle';

export type Action = 'camera' | 'recover' | 'photo' | 'pause' | 'mute' | 'wipers' | 'confirm' | 'next' | 'previous';
export type Device = 'keyboard' | 'gamepad' | 'touch';

const ACTION_KEYS: Record<string, Action> = {
  KeyC: 'camera', KeyR: 'recover', KeyP: 'photo', Escape: 'pause', KeyM: 'mute', KeyV: 'wipers', Enter: 'confirm', KeyE: 'next', KeyQ: 'previous',
};
const DRIVE_KEYS = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'KeyW', 'KeyA', 'KeyS', 'KeyD'];
/** Standard mapping: button index to action. */
const PAD_BUTTONS: readonly (readonly [number, Action])[] = [
  [0, 'confirm'], [3, 'camera'], [1, 'recover'], [9, 'pause'], [8, 'photo'], [12, 'wipers'], [14, 'previous'], [15, 'next'],
];
const DEAD_ZONE = 0.12;

/** Stick travel past the dead zone, with a soft centre. */
export function shapeAxis(v: number): number {
  const a = Math.abs(v);
  if (a < DEAD_ZONE) return 0;
  return Math.sign(v) * clamp01((a - DEAD_ZONE) / (1 - DEAD_ZONE)) ** 1.35;
}

export interface TouchInput {
  steer: number;
  throttle: number;
  brake: number;
  handbrake: boolean;
}

/** Merges keyboard, gamepad and touch into one set of controls. Whichever is used last is the active device. */
export class Input {
  readonly controls: Controls = { throttle: 0, brake: 0, steer: 0, handbrake: false };
  readonly touch: TouchInput = { steer: 0, throttle: 0, brake: 0, handbrake: false };
  device: Device = 'keyboard';
  /** When false, driving keys keep their normal meaning, such as scrolling or moving a slider. */
  driving = false;
  private readonly held = new Set<string>();
  private readonly padHeld = new Set<number>();
  private pad: Gamepad | null = null;

  constructor(private readonly onAction: (a: Action) => void) {
    addEventListener('keydown', (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      const field = target instanceof HTMLInputElement || target instanceof HTMLSelectElement;
      if (this.driving && DRIVE_KEYS.includes(e.code)) {
        e.preventDefault();
        this.device = 'keyboard';
        this.held.add(e.code);
        return;
      }
      const action = ACTION_KEYS[e.code];
      if (!action || e.repeat || (field && e.code !== 'Escape')) return;
      // Enter on a focused button already clicks it.
      if (action === 'confirm' && target instanceof HTMLButtonElement) return;
      this.device = 'keyboard';
      this.onAction(action);
    });
    addEventListener('keyup', (e) => this.held.delete(e.code));
    addEventListener('blur', () => this.release());
  }

  release(): void {
    this.held.clear();
    Object.assign(this.touch, { steer: 0, throttle: 0, brake: 0, handbrake: false });
  }

  poll(): Controls {
    const key = (...codes: string[]): number => (codes.some((c) => this.held.has(c)) ? 1 : 0);
    const out = this.controls;
    out.throttle = key('KeyW', 'ArrowUp');
    out.brake = key('KeyS', 'ArrowDown');
    out.steer = key('KeyA', 'ArrowLeft') - key('KeyD', 'ArrowRight');
    out.handbrake = key('Space') > 0;

    const t = this.touch;
    out.throttle = Math.max(out.throttle, t.throttle);
    out.brake = Math.max(out.brake, t.brake);
    out.steer = clamp(out.steer + t.steer, -1, 1);
    out.handbrake ||= t.handbrake;
    this.pollPad(out);
    return out;
  }

  rumble(strength: number, milliseconds: number): void {
    if (this.device === 'gamepad') {
      void this.pad?.vibrationActuator
        ?.playEffect('dual-rumble', { duration: milliseconds, strongMagnitude: clamp01(strength), weakMagnitude: clamp01(strength * 0.7) })
        .catch(() => undefined);
    } else if (this.device === 'touch' && strength > 0.4) {
      navigator.vibrate?.(Math.min(60, milliseconds));
    }
  }

  private pollPad(out: Controls): void {
    this.pad = null;
    for (const p of navigator.getGamepads?.() ?? []) {
      if (p?.connected && p.mapping === 'standard') {
        this.pad = p;
        break;
      }
    }
    const pad = this.pad;
    if (!pad) return;
    const steer = -shapeAxis(pad.axes[0] ?? 0);
    const throttle = pad.buttons[7]?.value ?? 0;
    const brake = pad.buttons[6]?.value ?? 0;
    const handbrake = Boolean(pad.buttons[0]?.pressed || pad.buttons[5]?.pressed);
    if (steer !== 0 || throttle > 0.05 || brake > 0.05 || handbrake) this.device = 'gamepad';
    out.throttle = Math.max(out.throttle, throttle);
    out.brake = Math.max(out.brake, brake);
    out.steer = clamp(out.steer + steer, -1, 1);
    out.handbrake ||= handbrake;
    for (const [button, action] of PAD_BUTTONS) {
      const down = Boolean(pad.buttons[button]?.pressed);
      if (down && !this.padHeld.has(button)) {
        this.padHeld.add(button);
        this.device = 'gamepad';
        this.onAction(action);
      } else if (!down) this.padHeld.delete(button);
    }
  }
}

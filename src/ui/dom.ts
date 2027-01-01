type Child = Node | string;

/** Small element builder: `h('p.lede', {}, 'text')`. */
export function h<K extends keyof HTMLElementTagNameMap>(
  spec: K | `${K}.${string}`, props: Partial<Record<string, unknown>> = {}, ...children: Child[]
): HTMLElementTagNameMap[K] {
  const [tag, ...classes] = spec.split('.');
  const el = document.createElement(tag as K);
  if (classes.length > 0) el.className = classes.join(' ');
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v as EventListener);
    else if (k.startsWith('--')) el.style.setProperty(k, String(v));
    else if (k in el && !k.includes('-')) (el as unknown as Record<string, unknown>)[k] = v;
    else el.setAttribute(k, String(v));
  }
  el.append(...children);
  return el;
}

/** Writes text only when it changed, so an idle HUD costs no layout. */
export function put(el: HTMLElement, text: string): void {
  if (el.textContent !== text) el.textContent = text;
}

export function clock(seconds: number): string {
  const s = Math.max(0, seconds);
  const m = Math.floor(s / 60);
  return `${m}:${(s - m * 60).toFixed(2).padStart(5, '0')}`;
}

export function signed(seconds: number): string {
  return `${seconds < 0 ? '−' : '+'}${Math.abs(seconds).toFixed(2)}`;
}

/** A row of mutually exclusive buttons. */
export function choice<T extends string>(
  options: readonly { id: T; label: string; title?: string }[], current: T, pick: (id: T) => void,
): { el: HTMLElement; set(id: T): void } {
  const buttons = options.map((o) =>
    h('button', { type: 'button', title: o.title ?? '', 'aria-pressed': String(o.id === current), onclick: () => { set(o.id); pick(o.id); } }, o.label),
  );
  const set = (id: T): void => buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(options[i]!.id === id)));
  return { el: h('div.choices', { role: 'group' }, ...buttons), set };
}

export function slider(
  label: string, min: number, max: number, step: number, value: number, format: (v: number) => string, change: (v: number) => void,
): { el: HTMLElement; set(v: number): void } {
  const output = h('output', {}, format(value));
  const input = h('input', {
    type: 'range', min: String(min), max: String(max), step: String(step), value: String(value), 'aria-label': label,
    oninput: () => { const v = Number(input.value); put(output, format(v)); change(v); },
  });
  // The value only sticks once the range is known.
  input.value = String(value);
  return {
    el: h('label.slider', {}, label, input, output),
    set: (v) => { input.value = String(v); put(output, format(v)); },
  };
}

// Shared by the browser checks: serves dist/, opens Chromium and drives the car from the page.
import { preview } from 'vite';
import { chromium } from 'playwright';

export async function launch() {
  const server = await preview({ preview: { port: 0, host: '127.0.0.1' }, logLevel: 'error' });
  const { port } = server.httpServer.address();
  const software = process.env.SOFTWARE_GL === '1';
  const browser = await chromium.launch({
    channel: 'chromium',
    headless: true,
    args: software
      ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist']
      : ['--enable-gpu', '--ignore-gpu-blocklist', ...(process.platform === 'win32' ? ['--use-angle=d3d11'] : [])],
  });
  return {
    browser,
    url: `http://127.0.0.1:${port}/`,
    close: async () => {
      await browser.close();
      await server.close();
    },
  };
}

/** Opens the game with saved settings and collects every console and page error. */
export async function openGame(browser, url, { settings = {}, ...context } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 }, ...context });
  const problems = [];
  const page = await ctx.newPage();
  page.on('console', (m) => {
    if (!['error', 'warning'].includes(m.type())) return;
    // Chromium logs its own readback advice when a screenshot is taken.
    if (/GPU stall due to ReadPixels/.test(m.text())) return;
    // SwiftShader has no parallel compile; three.js notes it and compiles in order.
    if (process.env.SOFTWARE_GL === '1' && /KHR_parallel_shader_compile extension not supported/.test(m.text())) return;
    problems.push(`${m.type()}: ${m.text()}`);
  });
  page.on('pageerror', (e) => problems.push(`page error: ${e.stack ?? e.message}`));
  page.on('requestfailed', (r) => problems.push(`request failed: ${r.url()}`));
  await page.addInitScript((s) => {
    if (!localStorage.getItem('nightfall.settings')) localStorage.setItem('nightfall.settings', JSON.stringify(s));
  }, settings);
  await page.goto(url);
  await ready(page);
  return { ctx, page, problems };
}

export const snap = (page) => page.evaluate(() => window.nightfall());
/** The page is ready once the veil has finished fading, so a picture taken now shows the game. */
export const ready = (page) => page.waitForFunction(() => window.nightfall?.().ready && getComputedStyle(document.querySelector('.veil')).opacity === '0', null, { timeout: 90_000 });

export async function drive(page) {
  await page.getByRole('button', { name: /^Drive/ }).click();
  await page.waitForFunction(() => window.nightfall().view === 'driving' && window.nightfall().ready, null, { timeout: 90_000 });
  await page.waitForFunction(() => window.nightfall().phase === 'running', null, { timeout: 60_000 });
}

/**
 * Plays with the keyboard events a person would send. `slide` taps the handbrake on
 * bends so the car drifts; `limit` is the cruising speed in km/h.
 */
export async function autopilot(page, { limit = 95, slide = false } = {}) {
  await page.evaluate(({ limit, slide }) => {
    window.stopPilot?.();
    const down = new Set();
    const key = (code, on) => {
      if (on === down.has(code)) return;
      on ? down.add(code) : down.delete(code);
      window.dispatchEvent(new KeyboardEvent(on ? 'keydown' : 'keyup', { code, bubbles: true }));
    };
    let timer = 0;
    let duty = 0;
    let handbrakeUntil = 0;
    let nextSlide = 0;
    const step = () => {
      const s = window.nightfall();
      const now = performance.now();
      const bend = s.curvatureAhead;
      const target = Math.min(limit, 3.6 * Math.sqrt((slide ? 13 : 9) / Math.max(Math.abs(bend), 1e-4)));
      // Positive is left throughout.
      const want = bend * 14 - s.headingError * 1.9 - s.lateral * 0.1;
      duty += Math.max(-1, Math.min(1, want));
      const turn = Math.abs(duty) >= 0.5 ? Math.sign(duty) : 0;
      duty -= turn;
      key('KeyA', turn > 0);
      key('KeyD', turn < 0);
      key('KeyW', s.speed < target);
      key('KeyS', s.speed > target + 14);
      if (slide && Math.abs(bend) > 0.012 && s.speed > 48 && Math.abs(s.angle) < 8 && now > nextSlide) {
        handbrakeUntil = now + 380;
        nextSlide = now + 1900;
      }
      key('Space', now < handbrakeUntil);
      timer = requestAnimationFrame(step);
    };
    step();
    window.stopPilot = () => {
      cancelAnimationFrame(timer);
      for (const code of [...down]) key(code, false);
      window.stopPilot = undefined;
    };
  }, { limit, slide });
}
export const stopPilot = (page) => page.evaluate(() => window.stopPilot?.());

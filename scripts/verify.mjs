// Plays the production build in Chromium through its own controls and checks what happens.
// SOFTWARE_GL=1 runs without a GPU: small window, lowest tier, no full lap and no frame-rate check.
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { autopilot, drive, launch, openGame, ready, snap, stopPilot } from './harness.mjs';

const software = process.env.SOFTWARE_GL === '1';
const shots = process.env.SHOTS ?? 'artifacts/shots';
mkdirSync(shots, { recursive: true });

/** Name of a single scene to run, for example `npm run test:e2e -- bayshore`. */
const only = process.argv[2];

let failures = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failures++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail === '' ? '' : ` (${detail})`}`);
};
const shot = (page, name) => page.screenshot({ path: join(shots, `${name}.png`), timeout: 120_000 });
const until = (page, test, arg, timeout = software ? 300_000 : 60_000) => page.waitForFunction(test, arg, { timeout });
const viewport = software ? { width: 640, height: 360 } : { width: 1600, height: 900 };
const settings = { quality: software ? 'low' : 'high' };

/** Share of distinct colours in a shot: a blank or single-colour canvas scores near zero. */
async function colours(page) {
  const png = (await page.screenshot({ timeout: 120_000 })).toString('base64');
  return page.evaluate(async (data) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const c = Object.assign(document.createElement('canvas'), { width: 160, height: 90 });
    const g = c.getContext('2d');
    g.drawImage(image, 0, 0, 160, 90);
    const p = g.getImageData(0, 0, 160, 90).data;
    const seen = new Set();
    for (let i = 0; i < p.length; i += 4) seen.add(((p[i] >> 3) << 10) | ((p[i + 1] >> 3) << 5) | (p[i + 2] >> 3));
    return seen.size;
  }, png);
}

/** Runs until `done` and returns the median and the lowest of the frame rates seen once a second. */
async function frameRate(page, done) {
  const frames = [];
  const sampling = setInterval(() => snap(page).then((s) => frames.push(s.fps)).catch(() => {}), 1000);
  try {
    await done();
  } finally {
    clearInterval(sampling);
  }
  frames.sort((a, b) => a - b);
  return { median: frames[frames.length >> 1], lowest: frames[0] };
}

const game = await launch();

async function scene(name, options, play) {
  if (only && name !== only) return;
  const opened = await openGame(game.browser, game.url, { viewport, ...options, settings: { ...settings, ...options.settings } });
  try {
    await play(opened.page);
  } catch (error) {
    check(`${name} ran to the end`, false, error.message.split('\n')[0]);
    await shot(opened.page, `failed-${name}`).catch(() => {});
  }
  check(`${name}: no console or page errors`, opened.problems.length === 0, opened.problems.slice(0, 3).join(' | '));
  await opened.ctx.close();
}

try {
  await scene('showroom', {}, async (page) => {
    console.log(`     renderer: ${(await snap(page)).renderer}`);
    check('showroom is drawn', (await colours(page)) > 120);
    await shot(page, '01-showroom');
    for (const [i, name] of ['Akina RS-86', 'Shuto R-340', 'Sakura RX-70', 'Apex V10-GT'].entries()) {
      await page.keyboard.press('KeyE');
      await ready(page);
      await page.waitForTimeout(500);
      const title = await page.locator('.showroom .car').innerText();
      check(`garage shows ${name}`, title.toLowerCase().replace(/\s+/g, ' ').includes(name.split(' ')[1].toLowerCase()));
      if (!software) await shot(page, `0${i + 2}-garage-${name.split(' ')[1].toLowerCase()}`);
    }
    await page.getByRole('button', { name: 'Bayshore', exact: true }).click();
    check('rivals stay out of drift mode', !(await page.getByRole('button', { name: 'Keisuke' }).isVisible()));
    await page.getByRole('button', { name: 'Rival chase' }).click();
    await page.getByRole('button', { name: 'Keisuke' }).click();
    await page.reload();
    await ready(page);
    const course = await page.getByRole('button', { name: 'Bayshore', exact: true }).getAttribute('aria-pressed');
    const rival = await page.getByRole('button', { name: 'Keisuke' }).getAttribute('aria-pressed');
    check('choices survive a reload', course === 'true' && rival === 'true');
  });

  await scene('hakone', { settings: { atmosphere: 'rain' } }, async (page) => {
    await drive(page);
    await page.keyboard.down('KeyW');
    await until(page, () => window.nightfall().speed > 40);
    await page.keyboard.up('KeyW');
    await autopilot(page, { slide: true, limit: 110 });
    await until(page, () => window.nightfall().progress > 60);
    const moving = await snap(page);
    check('the car drives', moving.speed > 20, `${moving.speed.toFixed(0)} km/h`);
    check('sound runs after the first click', moving.audio);
    await shot(page, '06-hakone-rain');
    const slide = await (await until(page, () => {
      const s = window.nightfall();
      return Math.abs(s.angle) > 12 && s.chain > 20 ? s : null;
    })).jsonValue();
    await shot(page, '07-hakone-drift');
    check('a slide scores', slide.chain > 20, `${slide.angle.toFixed(0)} degrees, chain ${slide.chain.toFixed(0)}`);
    await until(page, () => window.nightfall().score > 0);
    check('a finished slide is banked', true);
    check('tyres smoke and mark the road', slide.smoke > 0 && slide.skids > 0, `${slide.smoke} puffs, ${slide.skids} marks`);
    for (const camera of ['hood', 'cockpit', 'chase']) {
      await page.keyboard.press('KeyC');
      await page.waitForTimeout(700);
      check(`camera ${camera}`, (await snap(page)).camera === camera);
      if (camera !== 'chase') await shot(page, `08-${camera}`);
    }
    await stopPilot(page);
    await page.keyboard.press('KeyP');
    await until(page, () => window.nightfall().view === 'photo');
    const before = await snap(page);
    await page.waitForTimeout(900);
    const after = await snap(page);
    check('photo mode freezes the run', before.time === after.time && before.progress === after.progress);
    await shot(page, '09-photo-mode');
    const [picture] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save picture' }).click()]);
    check('photo mode saves a picture', readFileSync(await picture.path()).length > 20_000);
    await page.getByRole('button', { name: 'Back to driving' }).click();
    await until(page, (t) => window.nightfall().view === 'driving' && window.nightfall().time > t, after.time);
    check('driving resumes', true);
  });

  await scene('sunset', { settings: { atmosphere: 'sunset', car: 'rx70', paint: 0xb3122a } }, async (page) => {
    await drive(page);
    await autopilot(page, { limit: 120 });
    await until(page, () => window.nightfall().progress > 110);
    check('sunset is drawn', (await colours(page)) > 120);
    await shot(page, '10-hakone-sunset');
    await page.keyboard.press('Escape');
    await until(page, () => window.nightfall().view === 'paused');
    await page.getByRole('button', { name: 'Back to showroom' }).click();
    await until(page, () => window.nightfall().view === 'showroom' && window.nightfall().ready);
    check('back to the showroom', true);
  });

  await scene('bayshore', { settings: { course: 'bayshore', atmosphere: 'night', car: 'v10gt', paint: 0xd9a300, mode: 'chase', underglow: 0x35c8ff } }, async (page) => {
    await drive(page);
    await autopilot(page, { limit: 200 });
    const start = (await snap(page)).gap;
    await until(page, () => window.nightfall().progress > 40);
    await shot(page, '11-bayshore-rival');
    await until(page, () => window.nightfall().speed > 130);
    const racing = await snap(page);
    check('the rival races', racing.gap !== null && racing.gap !== start, `gap ${racing.gap?.toFixed(1)} m`);
    await shot(page, '12-bayshore-speed');
  });

  await scene('tuning', {}, async (page) => {
    await page.getByRole('button', { name: 'Tune', exact: true }).click();
    const power = async () => Number(await page.locator('[data-figure=power]').innerText());
    const curve = () => page.locator('.dyno path.power:not(.stock)').getAttribute('d');
    const stock = { power: await power(), curve: await curve() };
    await shot(page, '18-tune-stock');
    await page.getByRole('slider', { name: 'Turbo boost' }).fill('30');
    const boosted = { power: await power(), curve: await curve() };
    check('boost raises the dyno figure', boosted.power > stock.power * 1.1, `${stock.power} to ${boosted.power} PS`);
    check('boost redraws the curve', boosted.curve !== stock.curve);
    await page.getByRole('slider', { name: 'Final drive' }).fill('-20');
    check('final drive moves the curve and not the power', (await curve()) !== boosted.curve && (await power()) === boosted.power);
    await shot(page, '19-tune-boost');
    await page.getByRole('button', { name: 'Pro Drift Angle' }).click();
    check('a preset sets the sliders', (await page.getByRole('slider', { name: 'Steering lock' }).inputValue()) === '56');
    await page.getByRole('button', { name: 'Done' }).click();
    await page.reload();
    await ready(page);
    await page.getByRole('button', { name: 'Tune', exact: true }).click();
    check('the tune survives a reload', (await page.getByRole('button', { name: 'Pro Drift Angle' }).getAttribute('aria-pressed')) === 'true');
  });

  await scene('cockpit', { settings: { atmosphere: 'rain', camera: 'cockpit' } }, async (page) => {
    await drive(page);
    await autopilot(page, { limit: 80 });
    await until(page, () => window.nightfall().progress > 40);
    await until(page, () => window.nightfall().wiper > 0.2 && window.nightfall().wiper < 0.4);
    check('the wipers start by themselves in the rain', true);
    await shot(page, '20-cockpit-rain-wipers');
    await page.keyboard.press('KeyV');
    await until(page, () => window.nightfall().wiper === 0);
    await page.waitForTimeout(1500);
    check('the wipers park when switched off', (await snap(page)).wiper === 0);
    await shot(page, '21-cockpit-rain-parked');
    await page.keyboard.press('KeyV');
    await until(page, () => window.nightfall().wiper > 0);
    check('the wipers run when switched on', true);
  });

  await scene('akina', { settings: { mode: 'chase', rival: 'takumi' } }, async (page) => {
    await page.getByRole('button', { name: 'Mt. Akina', exact: true }).click();
    check('the snowy pass opens in snowfall', (await page.getByRole('button', { name: 'Snow', exact: true }).getAttribute('aria-pressed')) === 'true');
    await drive(page);
    await autopilot(page, { limit: 85 });
    await until(page, () => window.nightfall().progress > 60);
    check('snow falls', (await snap(page)).snowing);
    check('Akina is drawn', (await colours(page)) > 120);
    await shot(page, '22-akina-rival');
    const lap = async () => {
      await page.keyboard.press('KeyC');
      await until(page, () => window.nightfall().progress > 276);
      await shot(page, '23-akina-ice-ahead');
      await until(page, () => window.nightfall().grip < 0.9);
      check('ice takes grip away', true, `grip ${(await snap(page)).grip.toFixed(2)}`);
      await until(page, () => window.nightfall().progress > 380);
      await shot(page, '24-akina-hairpin');
      await page.keyboard.press('KeyC');
      await page.waitForTimeout(1500);
      await shot(page, '25-akina-cockpit-snow');
      await page.keyboard.press('KeyC');
      if (!software) await until(page, () => window.nightfall().view === 'result', null, 400_000);
    };
    const { median, lowest } = await frameRate(page, lap);
    if (software) {
      await stopPilot(page);
      await page.keyboard.press('Escape');
    } else {
      check('holds 60 fps over a lap of Akina', median > 57, `median ${median.toFixed(1)}, lowest second ${lowest.toFixed(1)}`);
      check('the rival finishes Akina', (await snap(page)).rivalProgress > 3000);
      await shot(page, '26-akina-result');
    }
    const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /Export lap telemetry/ }).click()]);
    await file.saveAs(join(shots, 'akina-telemetry.csv'));
    const lines = readFileSync(join(shots, 'akina-telemetry.csv'), 'utf8').trimEnd().split('\n');
    const rows = lines.slice(1).map((l) => l.split(',').map(Number));
    check('telemetry names its channels', lines[0] === 'distance,time,speed,throttle,brake,steer,gear,rpm,x,y');
    check('telemetry rows are complete', rows.length > 100 && rows.every((r) => r.length === 10 && r.every(Number.isFinite)), `${rows.length} rows, ${rows.at(-1)[0]} m`);
  });

  await scene('phone', {
    viewport: { width: 844, height: 390 }, deviceScaleFactor: software ? 1 : 2, isMobile: true, hasTouch: true,
    settings: { quality: software ? 'low' : 'medium' },
  }, async (page) => {
    await page.waitForTimeout(600);
    await shot(page, '13-phone-showroom');
    await drive(page);
    // Real touch input through the browser: hold the gas, then steer with a second finger.
    const centre = async (name) => {
      const b = await page.locator(name).boundingBox();
      return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
    };
    const gas = { ...(await centre('.pedal.gas')), id: 1 };
    const pad = { ...(await centre('.pad')), id: 2 };
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [gas] });
    await until(page, () => window.nightfall().speed > 35);
    check('touch pedals drive the car', true);
    const heading = (await snap(page)).headingError;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [gas, pad] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [gas, { ...pad, x: pad.x - 30 }] });
    await until(page, (h) => window.nightfall().headingError > h + 0.04, heading);
    check('touch pad steers left', true);
    await shot(page, '14-phone-driving');
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  });

  await scene('phone upright', {
    viewport: { width: 390, height: 844 }, deviceScaleFactor: software ? 1 : 2, isMobile: true, hasTouch: true,
    settings: { quality: software ? 'low' : 'medium', mode: 'chase' },
  }, async (page) => {
    await page.waitForTimeout(600);
    const fits = await page.evaluate(() => {
      const r = document.querySelector('.drive').getBoundingClientRect();
      return r.top >= 0 && r.bottom <= innerHeight && document.documentElement.scrollWidth <= innerWidth;
    });
    check('the upright menu fits the screen', fits);
    await shot(page, '16-upright-showroom');
    await drive(page);
    await shot(page, '17-upright-driving');
  });

  if (!software) {
    await scene('full lap', { settings: { atmosphere: 'night', car: 'rs86' } }, async (page) => {
      await drive(page);
      await autopilot(page, { slide: true, limit: 130 });
      const { median, lowest } = await frameRate(page, () => until(page, () => window.nightfall().lap > 1, null, 400_000));
      check('holds 60 fps over a lap', median > 57, `median ${median.toFixed(1)}, lowest second ${lowest.toFixed(1)}`);
      check('the lap left a ghost', (await page.evaluate(() => localStorage.getItem('nightfall.ghost.hakone'))) !== null);
      await until(page, () => window.nightfall().ghostVisible);
      check('the ghost drives the next lap', true);
      await stopPilot(page);
      await page.keyboard.press('Escape');
      const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save ghost to a file' }).click()]);
      const path = await file.path();
      check('ghost file holds frames', JSON.parse(readFileSync(path, 'utf8')).frames.length > 400);
      await page.evaluate(() => localStorage.removeItem('nightfall.ghost.hakone'));
      await page.locator('input[type=file]').setInputFiles({ name: 'ghost.json', mimeType: 'application/json', buffer: readFileSync(path) });
      await until(page, () => window.nightfall().view === 'driving' && window.nightfall().phase === 'running' && window.nightfall().ghostVisible);
      // The run restarts, so the recorded car pulls away in front of a waiting player.
      await page.keyboard.press('KeyC');
      await page.waitForTimeout(1600);
      await shot(page, '15-ghost');
      check('an imported ghost drives', true);
    });
  }
} finally {
  await game.close();
}
console.log(failures ? `\n${failures} checks failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);

// Exercise the production entry point. Instrument the rendered state for
// assertions only; all moves use real browser controls and pointer input.
import { chromium, webkit } from 'playwright';
import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { createService } from '../server/index.js';
import { LEGACY_KEY, PROFILE_KEY, modeProgress, RUN } from '../public/solo.js';
const results = { tests: [], started: new Date(), actions: 0, moves: 0 };
const sizes = [
  [320, 568],
  [360, 740],
  [375, 667],
  [390, 844],
  [414, 896],
  [430, 932],
  [768, 1024],
  [1280, 800],
  [568, 320],
  [844, 390],
];
// The remote variant visits only the dedicated trial origin. It never
// joins its match queue. Profiles and downloads live in disposable contexts.
const origin = process.env.PREVIEW_ORIGIN?.replace(/\/$/, '');
if (origin && !/^https:\/\/block-evolution-v40[a-z0-9-]*\.onrender\.com$/.test(origin))
  throw Error('Expected V40 trial origin');
const server = origin ? null : await createService({ ARENA_DB: ':memory:' });
if (server) await new Promise((resolve) => server.server.listen(0, '127.0.0.1', resolve));
const url = origin || 'http://127.0.0.1:' + server.server.address().port;
results.origin = origin || 'loopback';
const browserConfig = origin && process.env.HTTPS_PROXY ? { proxy: { server: process.env.HTTPS_PROXY } } : {};
const errors = [];
await mkdir('test-results', { recursive: true });
const legacy = {
  modeRules: 26,
  xpRules: 29,
  levels: { light: 4, shift: 2 },
  equipped: ['light', 'shift', 'spin'],
  best: 84500,
  bossWins: 2,
  bossStageBest: 34,
  bossChapter: 4,
  games: 41,
  evoXP: 2507,
  puzzleUnlocked: 132,
  puzzleCleared: { 1: true, 15: true },
  campaignBest: { 1: 400, 15: 660 },
  ach: { first: true },
  records: {
    boss: [{ day: '2026-05-21', score: 5120 }],
    classic: [{ score: 15300, lines: 45, day: '2026-12-03' }],
  },
};
async function test(engine) {
  const name = engine.name();
  const browser = await engine.launch(browserConfig);
  let p;
  try {
    results[name] = browser.version();
    function log(label) {
      console.log(name, label);
      results.tests.push(name + ' ' + label);
    }
    async function fresh(w, h, old = false) {
      await p?.context().close();
      p = await browser.newPage({
        viewport: { width: w, height: h },
        isMobile: w <= 768,
        hasTouch: true,
        acceptDownloads: true,
        deviceScaleFactor: 1,
      });
      p.setDefaultTimeout(12000);
      p.setDefaultNavigationTimeout(origin ? 105000 : 17000);
      p.on('pageerror', (e) => {
        errors.push(e.stack);
        console.error(e);
      });
      if (old)
        await p.addInitScript(
          ([k, raw]) => {
            if (!localStorage.getItem(k)) localStorage.setItem(k, raw);
          },
          [LEGACY_KEY, JSON.stringify(legacy)],
        );
      await p.goto(url);
      await visible('.hub');
      await observe();
    }
    async function observe() {
      await p.evaluate(async () => {
        const { Board, dropPoint } = await import('./board.js');
        const { fits, campaignHint, full } = await import('./solo.js');
        const original = Board.prototype.update;
        Board.prototype.update = function (g, fx) {
          window.__g = g;
          return original.call(this, g, fx);
        };
        window.__point = (pick) => {
          const g = window.__g;
          if (pick === 'solution') pick = campaignHint(g);
          if (!pick) {
            let highest = -1;
            g.parts.forEach((part, i) => {
              if (!part) return;
              for (let r = g.b.length - 1; r >= 0; r--)
                for (let c = 0; c < 8; c++)
                  if (fits(part, r, c, g.b)) {
                    const b = g.b.map((row) => row.slice());
                    for (const [dy, dx] of part.s) b[r + dy][c + dx] = '#fff';
                    const points = full(b).n * 200 + r * 3 + part.s.length;
                    if (points > highest) {
                      pick = [i, r, c];
                      highest = points;
                    }
                  }
            });
          }
          if (!pick) return null;
          const [i, r, c] = pick,
            part = g.parts[i];
          return {
            i,
            r,
            c,
            ...dropPoint(document.querySelector('.be-grid'), part, r, c, false),
            move: g.moves,
          };
        };
      });
    }
    async function shot(k) {
      if (!process.env.SHOTS) return;
      await p.waitForTimeout(450);
      await p.screenshot({ path: 'test-results/' + name + '-' + k + '.png' });
    }
    const visible = (sel) => p.locator(sel).first().waitFor({ state: 'visible' });
    const action = (k) => '[data-action="' + k + '"]';
    const mode = (k) => '[data-mode="' + k + '"]';
    async function tap(sel) {
      results.actions++;
      await p.locator(sel).first().tap();
    }
    const click = (k) => tap(action(k));
    async function fitsScreen(sel) {
      await visible(sel);
      const boxes = await p.locator(sel).evaluateAll((nodes) =>
        nodes.map((n) => {
          const { x, y, width: w, height: h } = n.getBoundingClientRect();
          return [x, y, w, h, innerWidth, innerHeight];
        }),
      );
      for (const [x, y, w, h, W, H] of boxes)
        assert.ok(
          w > 0 && h > 0 && x >= -1 && x + w <= W + 1 && y >= -1 && y + h <= H + 1,
          sel + ' offscreen ' + [x, y, w, h, W, H],
        );
    }
    async function leave() {
      await click('pause');
      await tap('#end');
      await visible('.result');
      await tap('#quit');
    }
    async function put(pick) {
      const q = await p.evaluate((pick) => window.__point(pick), pick);
      assert.ok(q, 'legal placement required');
      await tap('[data-slot="' + q.i + '"]');
      await p.touchscreen.tap(q.x, q.y);
      await p.waitForFunction((n) => window.__g.moves === n + 1, q.move);
      assert.equal(
        await p.evaluate(() => window.__g.settled && window.__g.reason === null),
        false,
        'release should not trigger a newly opened button',
      );
      results.moves++;
    }
    await fresh(414, 896, true);
    await shot('home');
    assert.equal(await p.locator('.mode').count(), 5);
    assert.match(
      await p.locator('.player').innerText(),
      new RegExp('Lv. ' + modeProgress(legacy.evoXP).level),
    );
    await click('settings');
    const prefs = await p.evaluate(async () => ({ ...(await import('./sound.js')).sound.prefs }));
    await tap('#haptic');
    await tap('#reduced');
    await p.locator('#sfx').fill('30');
    await p.locator('#music').fill('0');
    const changed = await p.evaluate(async () => ({ ...(await import('./sound.js')).sound.prefs }));
    assert.deepEqual(changed, { music: 0, sfx: 0.3, haptic: !prefs.haptic });
    await tap('#backup');
    const downloading = p.waitForEvent('download');
    await tap('#export');
    const downloaded = await downloading;
    const saved = JSON.parse(await readFile(await downloaded.path(), 'utf8'));
    assert.equal(saved.levels.light, 4);
    assert.equal(saved.bossStageBest, 34);
    assert.equal(saved.evoXP, legacy.evoXP);
    assert.equal(saved.best, legacy.best);
    assert.equal(saved.records.classic[0].score, 15300);
    assert.ok(!JSON.stringify(saved).includes('token'));
    async function load(file) {
      const chooser = p.waitForEvent('filechooser');
      await tap('#import');
      await (
        await chooser
      ).setFiles({ name: 'save.json', mimeType: 'application/json', buffer: Buffer.from(file) });
    }
    await load('not a profile');
    await p.waitForFunction(() => document.querySelector('#toast').textContent.includes('有效'));
    await load(JSON.stringify({ ...legacy, best: 0, puzzleUnlocked: 234, levels: { light: 1, spin: 5 } }));
    await p.waitForFunction(() => document.querySelector('#toast').textContent.includes('合併'));
    await click('close');
    await click('close');
    await p.reload();
    await visible('.hub');
    await observe();
    const check = await p.evaluate(
      ([l, k]) => [
        JSON.parse(localStorage.getItem(l)),
        JSON.parse(localStorage.getItem(k)),
        document.body.hasAttribute('data-reduced'),
      ],
      [LEGACY_KEY, PROFILE_KEY],
    );
    assert.deepEqual(check[0], legacy);
    assert.equal(check[1].levels.light, 4);
    assert.equal(check[1].levels.spin, 5);
    assert.equal(check[1].puzzleUnlocked, 234);
    assert.equal(check[1].best, 84500);
    assert.equal(check[2], true);
    log('V30 import, settings, export, invalid JSON, monotonic merge, V40 reload');
    await click('guide');
    await visible('.lesson');
    await click('close');
    await click('skills');
    await visible('.tree');
    await shot('skills');
    for (const def of RUN) {
      await tap('[data-skill="' + def.id + '"]');
      assert.equal(await p.locator('.sheet h2').innerText(), def.name);
      assert.equal(await p.locator('.skill-list>div').count(), 5);
      await click('close');
    }
    await tap(mode('evolution'));
    await tap('#stopChoice');
    await click('records');
    for (const k of ['classic', 'evolution', 'campaign', 'speed', 'boss']) {
      await tap('[data-record=' + k + ']');
      await visible('.scores');
      await click('close');
    }
    await click('home');
    log('instructions, all 17 skill cards, five record types and archive');
    await tap(mode('campaign'));
    await click('prev');
    await click('next');
    await visible('[data-stage="234"]');
    await tap('[data-stage="234"]');
    for (let i = 0; i < 3; i++) {
      await click('hint');
      await put('solution');
      if (await p.evaluate(() => window.__g.ended)) break;
    }
    await visible('.result');
    assert.ok(await p.evaluate(() => window.__g.reason === 'win'));
    await tap('#again');
    assert.equal(await p.evaluate(() => window.__g.puzzleLevel), 235);
    await leave();
    await click('home');
    log('campaign selection, hint placement, win, next, map');
    await fresh(414, 896);
    await tap(mode('evolution'));
    await shot('cards');
    await tap('[data-pick=light]');
    for (let i = 0; i < 24; i++) {
      if (await p.evaluate(() => window.__g.runPending)) await tap('[data-pick]');
      await put();
      if (await p.evaluate(() => window.__g.runLevel > 1 && window.__g.used > 0)) break;
    }
    assert.ok(await p.evaluate(() => window.__g.used > 0));
    if (await p.evaluate(() => window.__g.runPending)) await tap('[data-pick]');
    await shot('evolution');
    await tap('#runInfo');
    await click('close');
    await click('pause');
    await tap('#skillsNow');
    await click('close');
    await tap('#prefs');
    await click('close');
    await tap('#resume');
    const xp = await p.evaluate(() => Math.floor(window.__g.score / 200));
    await click('pause');
    await tap('#end');
    await visible('.result');
    await shot('settled');
    assert.equal(await p.evaluate((k) => JSON.parse(localStorage.getItem(k)).evoXP, PROFILE_KEY), xp);
    await tap('#again');
    await tap('#stopChoice');
    log('evolution upgrade, auto skill, pause, preferences, voluntary XP and replay');
    await tap(mode('classic'));
    for (let i = 0; i < 19; i++) await put(await p.evaluate(() => window.__g.dealPlan[window.__g.moves % 3]));
    assert.equal(await p.evaluate(() => window.__g.riseCount), 0);
    assert.equal(await p.locator('#status,#runInfo,#countdown').count(), 0);
    await shot('classic');
    await p.keyboard.press('Escape');
    await visible('#resume');
    await p.keyboard.press('Escape');
    await p.locator('#overlay').waitFor({ state: 'hidden' });
    await leave();
    log('classic 19 moves without a rise or challenges, keyboard pause');
    await tap(mode('speed'));
    assert.equal(await p.locator('.next-hand canvas').count(), 3);
    await put();
    await click('options');
    const t = await p.locator('#countdown').innerText();
    await p.waitForTimeout(550);
    assert.equal(await p.locator('#countdown').innerText(), t);
    await click('close');
    await p.waitForFunction((time) => document.querySelector('#countdown').textContent !== time, t);
    await p.evaluate(() => {
      Object.defineProperty(document, 'hidden', { value: true, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
      delete document.hidden;
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await visible('#resume');
    await tap('#resume');
    await leave();
    log('speed countdown, preferences and synthetic visibility pause');
    for (const [w, h] of sizes) {
      await p.setViewportSize({ width: w, height: h });
      await fitsScreen('.hub .mode');
      await fitsScreen('nav button');
      for (const m of ['classic', 'speed', 'evolution', 'campaign']) {
        await tap(mode(m));
        if (m === 'campaign') await tap('[data-stage="1"]');
        if (m === 'evolution') await tap('[data-pick]');
        await fitsScreen('.be-grid');
        await fitsScreen('.be-tray button');
        if (m === 'speed') await fitsScreen('.next-hand canvas');
        if (m === 'campaign') {
          await put('solution');
          if (!(await p.evaluate(() => window.__g.ended))) await leave();
          else await tap('#quit');
          await click('home');
        } else {
          await put();
          await leave();
        }
      }
      log(w + 'x' + h + ' four modes interact');
    }
    await fresh(375, 667);
    await p.goto(url + '/?offline');
    await visible('.hub');
    const ready = await p.evaluate(
      async () =>
        !!(await Promise.race([
          navigator.serviceWorker.ready,
          new Promise((r) => setTimeout(() => r(false), 12000)),
        ])),
    );
    assert.ok(ready, 'precache required');
    await p.waitForFunction(() => navigator.serviceWorker.controller != null);
    await p.context().setOffline(true);
    await p.reload();
    await visible('.hub');
    await observe();
    for (const m of ['evolution', 'classic', 'speed', 'campaign']) {
      await tap(mode(m));
      if (m === 'evolution') await tap('[data-pick]');
      if (m === 'campaign') await tap('[data-stage="1"]');
      await put(m === 'campaign' ? 'solution' : undefined);
      if (!(await p.evaluate(() => window.__g.ended))) await leave();
      else await tap('#quit');
      if (m === 'campaign') await click('home');
    }
    log('offline reload + four modes after service worker cache');
  } catch (e) {
    console.error(
      'Failure on',
      name,
      await p
        ?.locator('body')
        .innerText({ timeout: 1500 })
        .catch(() => ''),
    );
    await p?.screenshot({ path: 'test-results/fail-' + name + '.png' }).catch(() => {});
    throw e;
  } finally {
    await browser.close();
  }
}
try {
  for (const engine of [webkit, chromium]) await test(engine);
  assert.deepEqual(errors, []);
  results.finished = new Date();
  if (process.argv.includes('--record'))
    await writeFile(
      origin ? 'docs/ui-deployed.json' : 'docs/ui-result.json',
      JSON.stringify(results, null, 2) + '\n',
    );
  console.log('PASS', results.actions, results.moves);
} finally {
  await server?.stop();
}

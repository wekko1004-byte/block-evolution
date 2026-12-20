// Deterministic UI boundaries. Only the saved progress and clock are fixtures.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium, webkit } from 'playwright';
import { createService } from '../server/index.js';
import {
  campaignPuzzle,
  campaignHint,
  createGame,
  fits,
  place,
  fresh,
  PROFILE_KEY,
  SPEED_ROWS,
  modeXPCap,
} from '../public/solo.js';
const service = await createService({ ARENA_DB: ':memory:' });
await new Promise((resolve) => service.server.listen(0, '127.0.0.1', resolve));
const url = 'http://127.0.0.1:' + service.server.address().port;
const log = { started: new Date(), scenarios: [] };
const errors = [];
await mkdir('test-results', { recursive: true });
function impossible() {
  const g = createGame('campaign', fresh(), 300);
  for (let i = 0; i < 3; i++)
    for (let r = 0; r < 8; r++)
      for (let c = 0; c < 8; c++) {
        if (!fits(g.parts[i], r, c, g.b)) continue;
        const next = structuredClone(g);
        place(next, i, r, c);
        if (!next.ended && !campaignHint(next)) return [i, r, c];
      }
  throw Error('no dead end');
}
async function run(engine) {
  const b = await engine.launch();
  const note = (msg) => {
    console.log(engine.name(), msg);
    log.scenarios.push({ engine: engine.name(), version: b.version(), msg });
  };
  const p = await b.newPage({ isMobile: true, hasTouch: true, viewport: { width: 375, height: 667 } });
  p.on('pageerror', (e) => errors.push(String(e)));
  p.setDefaultTimeout(9000);
  const tap = (s) => p.locator(s).first().tap();
  const see = (s) => p.locator(s).first().waitFor({ state: 'visible' });
  try {
    await p.addInitScript(
      ([key, profile]) => {
        if (!localStorage.getItem(key)) {
          localStorage.setItem(key, JSON.stringify(profile));
          localStorage.setItem(
            'block-evolution-feedback-v40',
            JSON.stringify({ music: 0, sfx: 0, haptic: false }),
          );
        }
      },
      [PROFILE_KEY, { ...fresh(), puzzleUnlocked: 300, evoXP: modeXPCap }],
    );
    await p.goto(url);
    await see('.hub');
    await tap('.player');
    assert.equal(await p.locator('.locked').count(), 0);
    await tap('[data-skill=gravity]');
    assert.equal(await p.locator('.sheet h2').textContent(), '終極進化');
    await tap('[data-action=close]');
    await tap('[data-action=home]');
    await tap('[data-mode=campaign]');
    assert.equal(await p.locator('[data-action=next]').isDisabled(), true);
    await tap('[data-stage="300"]');
    async function move(q) {
      const [i, r, c] = q;
      const coords = await p.evaluate(async ([i, r, c]) => {
        const { dropPoint } = await import('./board.js');
        const { campaignPuzzle } = await import('./solo.js');
        return dropPoint(document.querySelector('.be-grid'), campaignPuzzle(300).parts[i], r, c);
      }, q);
      await tap('[data-slot="' + i + '"]');
      await p.touchscreen.tap(coords.x, coords.y);
    }
    await move(impossible());
    await tap('[data-action=hint]');
    await tap('#stay');
    await tap('[data-action=hint]');
    await tap('#retry');
    for (const step of campaignPuzzle(300).answer) {
      await move(step);
      if (
        await p
          .locator('#status')
          .textContent()
          .then((s) => s.includes('目標達成'))
      )
        break;
    }
    await see('#again');
    assert.equal(await p.locator('.result h2').innerText(), '挑戰成功');
    assert.equal(await p.locator('#again').innerText(), '重試本關');
    await tap('#again');
    await see('[data-action=pause]');
    assert.equal(
      await p.evaluate((key) => JSON.parse(localStorage.getItem(key)).puzzleUnlocked, PROFILE_KEY),
      300,
    );
    note('Lv.100, level 300 dead-end hint, return, retry, valid solution, final level cap');
    await p.clock.install();
    await p.goto(url);
    await tap('[data-mode=speed]');
    await see('#countdown');
    await tap('[data-action=pause]');
    const frozen = await p.locator('#countdown').innerText();
    await p.clock.fastForward(45000);
    assert.equal(await p.locator('#countdown').innerText(), frozen);
    await tap('#resume');
    for (let i = 0; i < SPEED_ROWS; i++) {
      await p.clock.fastForward(12100);
      if (await p.locator('#again').isVisible()) break;
    }
    await p.clock.fastForward(1200);
    await see('.result');
    assert.match(await p.locator('.total').innerText(), /頂端/);
    assert.doesNotMatch(await p.locator('.result').innerText(), /連擊/);
    await tap('#again');
    await see('#countdown');
    await tap('[data-action=pause]');
    await tap('#end');
    await tap('#quit');
    note('speed clock frozen for 45 s, top loss after rises and restart (virtual clock)');
    const q = await b.newPage({
      viewport: { width: 320, height: 568 },
      isMobile: true,
      hasTouch: true,
      reducedMotion: 'reduce',
    });
    q.setDefaultTimeout(9000);
    q.on('pageerror', (e) => errors.push(String(e)));
    await q.addInitScript(() => {
      Object.defineProperty(window, 'localStorage', {
        configurable: true,
        get() {
          throw new DOMException('not allowed', 'SecurityError');
        },
      });
    });
    await q.goto(url);
    await q.locator('[data-action=settings]').tap();
    assert.equal(await q.locator('#reduced').getAttribute('aria-checked'), 'true');
    await q.locator('[data-action=close]').tap();
    await q.locator('[data-mode=classic]').tap();
    await q.locator('[data-action=pause]').tap();
    await q.locator('#end').tap();
    await q.locator('#toast').filter({ hasText: '無法儲存' }).waitFor();
    await q.locator('#quit').tap();
    await q.locator('.hub').waitFor();
    note('denied browser storage, system reduced motion, save warning and home');
    await q.close();
  } catch (e) {
    await p.screenshot({ path: 'test-results/edges-' + engine.name() + '.png' }).catch(() => {});
    throw e;
  } finally {
    await b.close();
  }
}
try {
  for (const e of [chromium, webkit]) await run(e);
  assert.deepEqual(errors, []);
  log.finished = new Date();
  if (process.argv.includes('--record'))
    await writeFile('docs/ui-boundaries.json', JSON.stringify(log, null, 2) + '\n');
} finally {
  await service.stop();
}

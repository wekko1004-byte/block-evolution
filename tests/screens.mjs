// Recreate reference captures for the visual review without touching either deployment.
import { execFileSync } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';
import { createService } from '../server/index.js';

const old = execFileSync('git', ['show', '8bf3a4f:index.html']);
const host = await createService({ ARENA_DB: ':memory:' });
await new Promise((r) => host.server.listen(0, '127.0.0.1', r));
const base = 'http://127.0.0.1:' + host.server.address().port;
const browser = await chromium.launch();
const folder = 'test-results/review';
await mkdir(folder, { recursive: true });
try {
  const page = await browser.newPage({
    viewport: { width: 414, height: 896 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 1.6,
  });
  page.setDefaultTimeout(7500);
  await page.route('**/version30', (route) =>
    route.fulfill({ body: old, contentType: 'text/html;charset=utf-8' }),
  );
  const capture = async (tag, ms = 650) => {
    await page.waitForTimeout(ms);
    await page.screenshot({ path: folder + '/' + tag + '.jpg', type: 'jpeg', quality: 90 });
  };
  const go = (sel) => page.locator(sel).first().tap();
  await page.goto(base + '/version30');
  await capture('old');
  await page.goto(base);
  await capture('home');
  await go('nav [data-action=skills]');
  await capture('tree');
  await go('[data-skill=bonus]');
  await capture('card');
  for (let mode of ['evolution', 'classic', 'speed', 'campaign', 'arena']) {
    await page.goto(base);
    await page.evaluate(async () => {
      const { Board, dropPoint } = await import('./board.js');
      const { fits, campaignHint, full } = await import('./solo.js');
      const update = Board.prototype.update;
      Board.prototype.update = function (state, ...rest) {
        window.state = state;
        return update.call(this, state, ...rest);
      };
      window.choose = () => {
        const g = window.state;
        let best = -1,
          target;
        if (g.mode === 'campaign') target = campaignHint(g);
        else
          g.parts.forEach((p, i) => {
            if (!p) return;
            for (let r = g.b.length - 1; r >= 0; r--)
              for (let c = 0; c < 8; c++)
                if (fits(p, r, c, g.b)) {
                  const b = g.b.map((row) => row.slice());
                  for (const [y, x] of p.s) b[r + y][c + x] = p.c;
                  const score = full(b).n * 300 + r * 10 + Math.abs(c - 3);
                  if (score > best) {
                    best = score;
                    target = [i, r, c];
                  }
                }
          });
        if (!target) return;
        const [i, r, c] = target;
        return { i, ...dropPoint(document.querySelector('.be-grid'), g.parts[i], r, c, false) };
      };
    });
    await go('[data-mode=' + mode + ']');
    if (mode === 'arena') {
      await page.waitForSelector('[data-duel=queue]:enabled');
      await capture('lobby');
      continue;
    }
    if (mode === 'evolution') await capture('choice');
    if (mode === 'campaign') {
      await capture('map');
      await go('[data-stage="1"]');
      await go('[data-action=hint]');
      await capture('campaign');
    }
    for (let i = 0; i < (mode === 'campaign' ? 3 : 12); i++) {
      if (await page.evaluate(() => state.ended)) break;
      if (await page.evaluate(() => state.runPending)) await go('[data-pick]');
      const q = await page.evaluate(() => choose());
      if (!q) break;
      await go('[data-slot="' + q.i + '"]');
      await page.touchscreen.tap(q.x, q.y);
    }
    if (await page.evaluate(() => state.runPending)) await go('[data-pick]');
    if (mode !== 'campaign') await capture(mode, 1450);
    else await capture('win', 980);
    if (mode === 'evolution') {
      await go('[data-action=pause]');
      await go('#end');
      await capture('result');
    }
  }
} finally {
  await browser.close();
  await host.stop();
}

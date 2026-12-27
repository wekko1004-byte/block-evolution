// Reproduce an existing trial tab while the two-mode update is deployed.
// Keep the current match intact, then reload offline via the new cache.
import { chromium, webkit } from 'playwright';
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { extname } from 'node:path';
import assert from 'node:assert/strict';
import { PROFILE_KEY, SPEED_ROWS } from '../public/solo.js';

const old = process.env.FROM_BALANCE_VERSION
  ? '0758da8'
  : process.env.FROM_SPEED_VERSION
    ? '16f97e7'
    : 'd0f48d0';
const mime = {
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.html': 'text/html',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json',
};
const files = execFileSync('git', ['ls-tree', '-r', '--name-only', old, 'public'], { encoding: 'utf8' })
  .trim()
  .split('\n');
const before = new Map(files.map((k) => [k.slice(6), execFileSync('git', ['show', old + ':' + k])]));
const after = new Map([...files, 'public/lines.js'].map((k) => [k.slice(6), readFileSync(k)]));
async function run(engine) {
  let current = before;
  const server = createServer((req, res) => {
    const path = new URL(req.url, 'http://127.0.0.1').pathname;
    const file = path === '/' ? '/index.html' : path;
    const data = current.get(file);
    res.writeHead(data ? 200 : 404, {
      'Content-Type': mime[extname(file)] || 'text/plain',
      'Cache-Control': 'no-store',
    });
    res.end(data);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const browser = await engine.launch();
  try {
    const page = await browser.newPage({
      isMobile: true,
      hasTouch: true,
      viewport: { width: 375, height: 667 },
    });
    const errs = [];
    page.on('pageerror', (e) => errs.push(e.message));
    page.setDefaultTimeout(15000);
    const origin = 'http://127.0.0.1:' + server.address().port;
    const tap = (sel) => page.locator(sel).first().tap();
    await page.goto(origin + '/?offline');
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
    assert.match(
      await page.locator('[data-mode=classic]').innerText(),
      old === 'd0f48d0' ? /步步上升/ : /自在消線/,
    );
    await tap('[data-mode=classic]');
    await page.locator(old === 'd0f48d0' ? '#countdown' : '.be-grid').waitFor();
    await tap('[data-slot="0"]');
    await page.locator('.be-stage').tap();
    await page.waitForFunction(() => Number(document.querySelector('#score').textContent) > 0);
    const score = await page.locator('#score').innerText();
    current = after;
    await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.ready;
      const controller = navigator.serviceWorker.controller;
      window.newWorker = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        window.newWorker = navigator.serviceWorker.controller !== controller;
      });
      await registration.update();
    });
    await page.waitForFunction(() => window.newWorker);
    assert.equal(await page.locator('#score').innerText(), score);
    await tap('[data-action=pause]');
    await tap('#end');
    await page.locator('#quit').waitFor();
    const save = await page.evaluate((k) => localStorage.getItem(k), PROFILE_KEY);
    assert.ok(save);
    await page.context().setOffline(true);
    await page.reload();
    await page.locator('.hub').waitFor();
    assert.match(await page.locator('[data-mode=classic]').innerText(), /自在消線/);
    assert.match(await page.locator('[data-mode=arena]').innerText(), /即時 1 對 1/);
    assert.equal(await page.evaluate((k) => localStorage.getItem(k), PROFILE_KEY), save);
    await tap('[data-mode=classic]');
    assert.equal(await page.locator('#countdown,#status').count(), 0);
    assert.equal(await page.locator('#high').innerText(), score);
    await page.reload();
    await tap('[data-mode=speed]');
    assert.equal(await page.locator('.next-hand canvas').count(), 3);
    assert.equal(await page.locator('#combo').count(), 0);
    const grid = await page.locator('.be-stage').boundingBox();
    assert.equal(Math.round((grid.height * 8) / grid.width), SPEED_ROWS);
    assert.deepEqual(errs, []);
    console.log(
      engine.name(),
      'PASS old tab intact, offline refresh, saved best, classic without rise, speed preview',
    );
  } finally {
    await browser.close();
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
}
for (const engine of [chromium, webkit]) await run(engine);

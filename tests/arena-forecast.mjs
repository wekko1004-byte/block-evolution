// Local unmodified server and real browser gestures. Delay one outbound frame
// until after a rise to test the race without manipulating the game state.
import { chromium, webkit } from 'playwright';
import { createService } from '../server/index.js';
import { planAttack } from '../public/lines.js';
import { mkdir, writeFile } from 'node:fs/promises';
import { setTimeout as pause } from 'node:timers/promises';
import { once } from 'node:events';
import assert from 'node:assert/strict';

for (const [lines, streak, incoming, attack, cancelled] of [
  [0, 0, 2, 0, 0],
  [1, 7, 0, 0, 0],
  [1, 1, 2, 0, 1],
  [2, 1, 0, 1, 0],
  [2, 1, 1, 0, 1],
  [3, 5, 1, 2, 1],
  [4, 2, 4, 0, 3],
  [6, 3, 2, 2, 2],
])
  assert.deepEqual(planAttack(lines, streak, incoming), { attack, cancelled });

const out = 'test-results/ai/forecast';
await mkdir(out, { recursive: true });
const service = await createService({ ARENA_DB: ':memory:' });
service.server.listen(0, '127.0.0.1');
await once(service.server, 'listening');
const url = 'http://127.0.0.1:' + service.server.address().port;
const clients = [];
const results = {
  kind: 'Loopback, Chromium + WebKit. Player requests used as sent, one intentionally delayed.',
  checks: [],
  errors: [],
};
async function until(predicate, label, ms = 12000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (results.errors.length) throw Error(results.errors.join(' '));
    if (await predicate()) return;
    await pause(20);
  }
  throw Error('No ' + label);
}
async function open(engine, width, height) {
  const browser = await engine.launch();
  const p = { browser, engine: engine.name(), held: [], rejected: 0 };
  clients.push(p);
  const page = (p.page = await browser.newPage({
    viewport: { width, height },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 1,
    locale: 'zh-TW',
  }));
  page.setDefaultTimeout(15000);
  page.on('pageerror', (e) => results.errors.push(e.message));
  await page.routeWebSocket(/\/arena$/, (ws) => {
    const upstream = ws.connectToServer();
    ws.onMessage((raw) => {
      const message = JSON.parse(raw);
      if (p.hold && message.type === 'move') {
        p.held.push(() => upstream.send(raw));
      } else upstream.send(raw);
    });
    upstream.onMessage((raw) => {
      const m = JSON.parse(raw);
      if (m.type === 'state' || m.type === 'result') p.state = m;
      if (m.type === 'error') {
        if (m.code === 'board_changed' && p.hold) p.rejected++;
        else results.errors.push(p.engine + ' ' + m.code);
      }
      ws.send(raw);
    });
  });
  p.tap = (k) => page.locator('[data-duel="' + k + '"]').tap();
  p.notice = () => page.locator('#duel-notice').innerText();
  await page.goto(url);
  await page.locator('[data-mode=arena]').tap();
  await page.locator('[data-duel=queue]:enabled').waitFor();
  return p;
}
async function start(a, b, command) {
  const old = a.state?.id;
  await Promise.all([a.tap(command), b.tap(command)]);
  await until(() => [a, b].every((x) => x.state?.type === 'state' && x.state.id !== old), 'match');
  assert.equal(a.state.id, b.state.id);
  assert.equal(a.state.kind, 'ranked');
  await Promise.all(
    [a, b].map((p) => p.page.locator('#duel-countdown[hidden]').waitFor({ state: 'attached' })),
  );
}
async function dragSquare(p, r = 6, c = p.state.me.b[7].indexOf(null)) {
  const i = p.state.me.parts.findIndex((z) => String(z?.s) === '0,0,0,1,1,0,1,1');
  assert.ok(i >= 0);
  const box = await p.page.locator('[data-slot="' + i + '"]').boundingBox();
  const g = await p.page.locator('.be-stage').boundingBox();
  const mouse = p.page.mouse;
  await mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await mouse.down();
  await mouse.move(g.x + ((c + 1) * g.width) / 8, g.y + ((r + 1) * g.width) / 8, { steps: 2 });
}
async function expectForecast(p, regex, label) {
  await p.page.locator('#duel-warning.preview #duel-notice').filter({ hasText: regex }).waitFor();
  const msg = await p.notice();
  const visible = await p.page.locator('#duel-notice').evaluate((n) => n.clientWidth >= n.scrollWidth - 1);
  assert.ok(visible);
  assert.equal(p.state.me.moves, 0);
  assert.equal(p.state.me.score, 0);
  results.checks.push({ engine: p.engine, label, msg });
  await p.page.screenshot({ path: out + '/' + p.engine + '-' + label + '.png' });
}
async function quit(a, b) {
  await a.tap('quit');
  await a.tap('leave');
  await Promise.all([a, b].map((p) => p.page.locator('.duel[data-screen=result]').waitFor()));
}
try {
  const [a, b] = await Promise.all([open(chromium, 414, 896), open(webkit, 320, 568)]);
  await start(a, b, 'queue');
  await dragSquare(a);
  await expectForecast(a, /2 線 · 可送 1 列/, 'attack');
  await a.page.mouse.up();
  await until(() => b.state.me.pending.length === 1, 'warning');
  await dragSquare(b);
  await expectForecast(b, /可擋 1\/1 列/, 'defence');
  assert.ok(await b.page.locator('#duel-arrival').isVisible());
  await b.page.mouse.up();
  await until(() => b.state.me.cancelled === 1 && a.state.op.cancelled === 1, 'defence receipt');
  assert.equal(a.state.me.attack, 1);
  assert.equal(b.state.me.pending.length, 0);
  await quit(a, b);
  await start(a, b, 'rematch');
  await dragSquare(b);
  await expectForecast(b, /可送 1 列/, 'attack');
  await b.page.mouse.up();
  await until(() => a.state.me.pending.length === 1, 'second warning');
  await dragSquare(a);
  await expectForecast(a, /可擋 1\/1 列/, 'defence');
  a.hold = true;
  await a.page.mouse.up();
  await until(() => a.held.length === 1, 'delayed move');
  await until(() => a.state.me.rises === 1, 'rise');
  const projected = a.state.me;
  a.held.shift()();
  await until(() => a.rejected === 1, 'stale board response');
  await a.page.locator('#duel-notice').filter({ hasText: '請重新放置' }).waitFor();
  a.hold = false;
  assert.deepEqual(projected, a.state.me);
  assert.equal(a.state.me.moves, 0);
  assert.equal(a.state.me.score, 0);
  await a.page.screenshot({ path: out + '/retry.png' });
  await dragSquare(a, 2, 2);
  await a.page.mouse.up();
  await until(() => b.state.op.moves === 1, 'retry');
  assert.equal(a.state.me.score, 40);
  assert.deepEqual(a.state.me.b, b.state.op.b);
  results.stale = { rejected: a.rejected, retryScore: a.state.me.score, consistent: true };
  await quit(a, b);
  assert.deepEqual(results.errors, []);
  console.log('PASS', results);
} catch (e) {
  results.errors.push(e.message);
  await Promise.allSettled(
    clients.map((p) => p.page.screenshot({ path: out + '/' + p.engine + '-failed.png' })),
  );
  throw e;
} finally {
  await writeFile(out + '/evidence.json', JSON.stringify(results, null, 2) + '\n');
  await Promise.allSettled(clients.map((p) => p.browser.close()));
  await service.stop();
}

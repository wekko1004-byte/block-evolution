// Additional diagnostic only. Keep the 36 direct WebSocket games in
// multi-browser.js independent from this explicitly delayed transport.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, webkit } from 'playwright';
import { createService } from '../server/index.js';

const port = Number(process.env.MULTI_PORT || 3201);
const lag = 1800;
const { server, stop } = await createService({ ARENA_DB: ':memory:', NODE_ENV: 'production' });
const browsers = [];
const errors = [];
const report = { date: new Date().toISOString(), delayedInboundMs: lag, players: [] };

async function open(engine) {
  const browser = await engine.launch();
  browsers.push(browser);
  const page = await browser.newPage({
    isMobile: true,
    hasTouch: true,
    viewport: { width: 390, height: 844 },
  });
  page.setDefaultTimeout(12000);
  page.on('pageerror', (error) => errors.push(error.message));
  const p = { page, engine: engine.name(), version: browser.version(), sent: [] };
  await page.routeWebSocket(/\/arena$/, (client) => {
    // Relay frames unmodified to the real server. Only delay server replies
    // during the two input gestures, keeping per-connection ordering intact.
    const upstream = client.connectToServer();
    client.onMessage((raw) => {
      const m = JSON.parse(String(raw));
      if (m.type === 'move') p.sent.push({ seq: m.seq, at: performance.now() });
      upstream.send(raw);
    });
    upstream.onMessage(async (raw) => {
      if (p.hold) await delay(lag);
      const m = JSON.parse(String(raw));
      if (m.type === 'error') errors.push(p.engine + ' ' + m.code);
      if (m.type === 'state') {
        p.first ??= m;
        if (m.me.moves === 1) p.firstAck ??= performance.now();
        p.state = m;
      }
      if (m.type === 'result') p.result = m;
      client.send(raw);
    });
  });
  await page.goto('http://127.0.0.1:' + port);
  await page.locator('[data-mode=arena]').first().tap();
  await page.locator('[data-duel=queue]').tap();
  await page.locator('#duel-countdown[hidden]').waitFor({ state: 'attached' });
  return p;
}
async function place(p, i, r, c) {
  const shape = p.first.me.parts[i].s;
  const h = 1 + Math.max(...shape.map(([y]) => y)),
    w = 1 + Math.max(...shape.map(([, x]) => x));
  await p.page.locator('.be-tray button[data-slot="' + i + '"]').tap();
  const board = p.page.locator('.be-stage');
  const step = (await board.boundingBox()).width / 8;
  await board.tap({ position: { x: (c + w / 2) * step, y: (r + h / 2) * step } });
}
async function exercise(p) {
  const { b, parts } = p.first.me;
  const i = parts.findIndex((z) => z.s.length === 4 && z.s.every(([y, x]) => y < 2 && x < 2));
  assert.ok(i >= 0);
  const j = (i + 1) % 3;
  const gap = b[7].findIndex((x) => !x);
  p.hold = true;
  await place(p, i, 6, gap);
  await delay(155);
  // This slot overlaps the original board. It only fits if the first clear
  // has already been projected locally before an authoritative update.
  const last = Math.max(...parts[j].s.map(([y]) => y));
  const bottom = parts[j].s.filter(([y]) => y === last).map(([, x]) => x);
  const width = 1 + Math.max(...parts[j].s.map(([, x]) => x));
  const c = Array.from({ length: 9 - width }, (_, n) => n).find((n) => bottom.some((x) => b[7][x + n]));
  assert.ok(c !== undefined);
  await place(p, j, 7 - last, c);
  assert.equal((await p.page.locator('#duel-score').innerText()).trim(), '0');
  const score = 240 + 10 * parts[j].s.length;
  await p.page
    .locator('#duel-score')
    .filter({ hasText: String(score) })
    .waitFor();
  await p.page
    .locator('#duel-op-score')
    .filter({ hasText: String(score) })
    .waitFor();
  assert.deepEqual(
    p.sent.map((s) => s.seq),
    [1, 2],
  );
  assert.ok(p.sent[1].at < p.firstAck);
  assert.equal(p.state.me.moves, 2);
  assert.equal(p.state.me.score, score);
  assert.equal(p.state.me.b.flat().filter(Boolean).length, parts[j].s.length);
  report.players.push({
    engine: p.engine,
    version: p.version,
    score,
    inputGapMs: Math.round(p.sent[1].at - p.sent[0].at),
    secondMoveBeforeFirstReplyMs: Math.round(p.firstAck - p.sent[1].at),
  });
}

try {
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  const players = await Promise.all([open(chromium), open(webkit)]);
  const [a, b] = players;
  assert.equal(a.first.id, b.first.id);
  await Promise.all(players.map(exercise));
  assert.deepEqual(a.state.me.b, b.state.op.b);
  assert.deepEqual(b.state.me.b, a.state.op.b);
  // Flush any remaining delayed authoritative frames before ending the test.
  await delay(lag + 100);
  players.forEach((p) => (p.hold = false));
  await a.page.locator('[data-duel=quit]').tap();
  await a.page.locator('[data-duel=leave]').tap();
  await Promise.all(players.map((p) => p.page.locator('.duel[data-screen=result]').waitFor()));
  assert.equal(a.result.result, 'loss');
  assert.equal(b.result.result, 'win');
  assert.deepEqual(errors, []);
  if (process.argv.includes('--record'))
    await writeFile('docs/multi-delay.json', JSON.stringify(report, null, 2) + '\n');
  console.log('Delayed authoritative updates PASS', report);
} finally {
  await Promise.all(browsers.map((b) => b.close()));
  await stop();
}

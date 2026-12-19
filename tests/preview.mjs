// Mobile deployment smoke test. Only opt into remote matching on an unopened
// test deployment. Both players are labelled as test clients. Do not log
// player credentials, cookies, or raw frames.
import { chromium, webkit } from 'playwright';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { createService } from '../server/index.js';

const url = process.env.UNSHARED_PREVIEW;
if (url && !/^https:\/\/block-evolution-v40[a-z0-9-]*\.onrender\.com\/?$/.test(url))
  throw Error('Use a dedicated V40 test service');
const local = url ? null : await createService({ ARENA_DB: ':memory:' });
if (local) await new Promise((resolve) => local.server.listen(0, '127.0.0.1', resolve));
const host = url || 'http://127.0.0.1:' + local.server.address().port;
const opts = url && process.env.HTTPS_PROXY ? { proxy: { server: process.env.HTTPS_PROXY } } : {};
const info = { started: new Date(), server: url || 'loopback', clients: [], steps: [] };
const errors = [],
  clients = [];
const check = (label) => {
  console.log(label);
  info.steps.push(label);
};
const both = (fn) => Promise.all(clients.map(fn));
const until = async (fn, label, limit = 12000) => {
  const end = Date.now() + limit;
  while (Date.now() < end) {
    if (errors.length) throw Error(errors.join(', '));
    if (fn()) return;
    await delay(30);
  }
  throw Error('Timeout waiting for ' + label);
};
async function session(engine, name, width, height) {
  const b = await engine.launch(opts);
  const c = { b, name, hello: 0, portrait: { width, height } };
  clients.push(c);
  const p = (c.p = await b.newPage({
    viewport: c.portrait,
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 2,
    locale: 'zh-TW',
  }));
  p.setDefaultTimeout(15000);
  p.on('pageerror', (e) => errors.push(e.message));
  p.on('requestfailed', (r) =>
    console.warn('Request failed', new URL(r.url()).pathname, r.failure()?.errorText),
  );
  p.on('websocket', (ws) => {
    if (!ws.url().endsWith('/arena')) return;
    c.ws = new URL(ws.url()).protocol;
    ws.on('socketerror', (err) => console.warn('Socket:', String(err).slice(0, 150)));
    ws.on('framereceived', ({ payload }) => {
      const a = JSON.parse(String(payload));
      if (a.type === 'hello') c.hello++;
      if (a.profile) c.profile = a.profile;
      if (a.type === 'state' || a.type === 'result') c.state = a;
      if (a.type === 'error') errors.push('arena ' + a.code);
    });
  });
  c.tap = (action) =>
    p
      .locator('[data-duel="' + action + '"]:visible')
      .first()
      .tap();
  await p.goto(host, { timeout: 100000 });
  await p.locator('.hub').waitFor();
  assert.match(await p.title(), /V40/);
  assert.equal(await p.locator('.mode').count(), 5);
  const status = await p.evaluate(async () => await (await fetch('/healthz')).json());
  assert.equal(status.version, 40);
  assert.ok(status.arena);
  await p.locator('[data-mode=arena]').tap();
  await until(() => c.hello, name + ' WebSocket', 20000);
  assert.equal(c.ws, url ? 'wss:' : 'ws:');
  await c.tap('rename');
  await p.locator('#duel-name').fill(name);
  await c.tap('saveName');
  await until(() => c.profile.name === name, 'rename');
  info.clients.push({ engine: engine.name(), version: b.version(), width, height, protocol: c.ws });
}
async function screen(c, w, h) {
  const p = c.p;
  await p.setViewportSize({ width: w, height: h });
  await p.evaluate(async () => {
    for (let i = 0; i < 5; i++) await new Promise(requestAnimationFrame);
  });
  const rects = await p.evaluate(() => {
    const boxes = {};
    for (const selector of [
      '.be-grid',
      '.be-tray',
      '#duel-mini',
      '#duel-warning',
      '#duel-clock',
      '[data-duel=quit]',
      '[data-duel=settings]',
    ]) {
      const { left, top, right, bottom } = document.querySelector(selector).getBoundingClientRect();
      boxes[selector] = [left, top, right, bottom];
    }
    return boxes;
  });
  if (process.env.SHOTS)
    await p.screenshot({ path: 'test-results/duel-' + c.name + '-' + w + 'x' + h + '.png' });
  for (const [k, [x, y, r, b]] of Object.entries(rects)) {
    assert.ok(
      x >= -1 && y >= -1 && r <= w + 1 && b <= h + 1 && r > x + 2 && b > y + 2,
      k + ' clipped ' + w + 'x' + h + ' ' + [x, y, r, b],
    );
  }
  const [x, y] = rects['.be-grid'];
  const [, , right, bottom] = rects['#duel-mini'];
  assert.ok(x >= right || y >= bottom, 'mini and board overlap');
}
function best(me, first) {
  let value = -1e9,
    target;
  me.parts.forEach((part, i) => {
    if (!part) return;
    const w = Math.max(...part.s.map((v) => v[1])) + 1,
      h = Math.max(...part.s.map((v) => v[0])) + 1;
    for (let y = 0; y <= 8 - h; y++)
      for (let x = 0; x <= 8 - w; x++) {
        if (part.s.some(([r, c]) => me.b[r + y][c + x])) continue;
        const grid = me.b.map((row) => row.slice());
        for (const [dy, dx] of part.s) grid[y + dy][x + dx] = 1;
        const lines =
          grid.filter((row) => row.every(Boolean)).length +
          grid[0].filter((_, i) => grid.every((row) => row[i])).length;
        const n = first ? lines * 100 : part.s.length - lines * 50 - 2 * Math.abs(x - 3) - Math.abs(y - 3);
        if (n > value) {
          value = n;
          target = { i, x, y, w, h };
        }
      }
  });
  return target;
}
async function move(c) {
  if (c.state.type === 'result') return;
  const { me } = c.state;
  const m = best(me, !me.moves);
  assert.ok(m);
  const grid = c.p.locator('.be-stage');
  const slot = c.p.locator('[data-slot="' + m.i + '"]');
  await slot.tap();
  const { width } = await grid.boundingBox();
  await grid.tap({ position: { x: (width * (m.x + m.w / 2)) / 8, y: (width * (m.y + m.h / 2)) / 8 } });
  await until(() => c.state.type === 'result' || c.state.me.moves === me.moves + 1, 'move confirmed');
}
await mkdir('test-results', { recursive: true });
try {
  await session(chromium, 'V40測試甲', 414, 896);
  await session(webkit, 'V40測試乙', 375, 667);
  check('Two fresh browser profiles, server health and rename');
  const [a, b] = clients;
  await both((c) => c.tap('queue'));
  await until(() => clients.every((c) => c.state?.type === 'state'), 'pair');
  if (a.state.id !== b.state.id || a.state.op.name !== b.name || b.state.op.name !== a.name)
    throw Error('Test clients were not matched to each other');
  assert.deepEqual(a.state.me.b, b.state.me.b);
  assert.deepEqual(a.state.me.parts, b.state.me.parts);
  const start = a.state.start;
  await both((c) => c.p.locator('#duel-countdown[hidden]').waitFor({ state: 'attached' }));
  check('Random queue matched both test clients with identical boards and opening hands');
  await both(move);
  await until(() => clients.every((c) => c.state.op.moves === 1), 'two-way sync');
  assert.equal(a.state.me.attack + b.state.me.attack, 1);
  assert.equal(a.state.me.cancelled + b.state.me.cancelled, 1);
  check('Two opening double clears, one attack and one counter');
  await both(async (c) => {
    for (const [w, h] of [
      [568, 320],
      [844, 390],
      [896, 414],
      [320, 568],
      [c.portrait.width, c.portrait.height],
    ])
      await screen(c, w, h);
  });
  check('Match UI remained visible through rotations and viewport changes');
  const id = a.state.id;
  await a.p.reload();
  await a.p.locator('.duel[data-screen=match]').waitFor();
  await until(() => a.hello === 2 && a.state.me.connected && b.state.op.connected, 'reconnect');
  assert.equal(a.state.id, id);
  assert.equal(a.state.me.moves, 1);
  assert.equal(a.state.start, start);
  check('Reload restored the same match, move count and server clock');
  for (let i = 0; i < 50 && a.state.type !== 'result'; i++) {
    await move(a);
    if (a.state.type === 'result') break;
    await until(
      () => b.state.me.moves + 1 === b.state.op.moves || b.state.type === 'result',
      'opponent view',
    );
    await move(b);
    await until(() => a.state.me.moves === a.state.op.moves || a.state.type === 'result', 'score sync');
  }
  await both((c) => c.p.locator('.duel-end').waitFor());
  assert.equal(a.state.reason, b.state.reason);
  assert.equal(a.state.id, b.state.id);
  assert.ok(['overflow', 'blocked'].includes(a.state.reason));
  assert.equal(a.state.me.score, b.state.op.score);
  assert.equal(b.state.me.score, a.state.op.score);
  assert.equal(a.state.delta + b.state.delta, 0);
  assert.deepEqual([a.state.result, b.state.result].sort(), ['loss', 'win']);
  info.match = {
    reason: a.state.reason,
    seconds: (a.state.now - start) / 1000,
    players: clients.map(({ state: s }) => ({
      moves: s.me.moves,
      score: s.me.score,
      result: s.result,
      delta: s.delta,
    })),
  };
  await both((c) => c.tap('lobby'));
  await both((c) => c.p.locator('.duel[data-screen=lobby]').waitFor());
  for (const c of clients) assert.equal(c.profile.history.length, 1);
  check('Natural end, consistent winner and Elo, one history row per client');
  assert.deepEqual(errors, []);
  info.finished = new Date();
  const report = JSON.stringify(info, null, 2) + '\n';
  await writeFile('test-results/' + (url ? 'deployed' : 'local') + '-preview.json', report);
  console.log(report);
} finally {
  await both((c) => c.b.close());
  await local?.stop();
}

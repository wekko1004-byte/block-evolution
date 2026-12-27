// Fresh mobile browser contexts, actual screen taps and the public protocol.
// With PREVIEW_ORIGIN only explicitly private rooms and practice are used.
// The fallback queue is tested exclusively on our isolated loopback service.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { randomBytes } from 'node:crypto';
import { chromium, webkit } from 'playwright';
import { createService } from '../server/index.js';
import { choose, policies, rng } from './arena-model.mjs';

const online = !!process.env.PREVIEW_ORIGIN;
const out = 'test-results/ai/' + (online ? 'live' : 'local');
await mkdir(out, { recursive: true });
let base = process.env.PREVIEW_ORIGIN;
let server;
if (online) {
  assert.equal(base, 'https://block-evolution-v40.onrender.com');
} else {
  server = await createService({ ARENA_DB: ':memory:', ARENA_SIGNING_KEY: randomBytes(32).toString('hex') });
  server.server.listen(0, '127.0.0.1');
  await once(server.server, 'listening');
  base = 'http://127.0.0.1:' + server.server.address().port;
}
const report = {
  kind: online
    ? 'Trial, private rooms and explicit computer practice. No public queue.'
    : 'Isolated loopback service with standard clocks',
  started: new Date().toISOString(),
  engines: {},
  actions: [],
  practice: [],
  friends: [],
  errors: [],
};
const group = [];
const sizes = [
  [320, 568],
  [375, 667],
  [390, 844],
  [414, 896],
  [430, 932],
  [768, 1024],
  [568, 320],
  [844, 390],
];
const both = (fn) => Promise.all(group.map(fn));
const wait = async (cond, name, ms = 12500) => {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (report.errors.length) throw Error(report.errors.join(' '));
    if (await cond()) return;
    await delay(30);
  }
  throw Error('timeout ' + name);
};
class Client {
  constructor(engine) {
    this.label = engine.name();
    this.engine = engine;
    this.sent = [];
    this.actions = [];
    this.received = 0;
    this.hello = 0;
    this.random = rng(this.label === 'webkit' ? 11 : 29);
  }
  async start() {
    this.browser = await this.engine.launch(
      online && process.env.HTTPS_PROXY ? { proxy: { server: process.env.HTTPS_PROXY } } : {},
    );
    this.context = await this.browser.newContext({
      viewport: { width: 414, height: 896 },
      deviceScaleFactor: 1,
      isMobile: true,
      hasTouch: true,
      locale: 'zh-TW',
      reducedMotion: this.label === 'webkit' ? 'reduce' : 'no-preference',
    });
    report.engines[this.label] = { version: this.browser.version(), layouts: [] };
    if (this.label === 'chromium')
      await this.context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base });
    this.p = await this.context.newPage();
    this.p.setDefaultTimeout(15000);
    this.p.on('pageerror', (e) => report.errors.push(this.label + ' ' + e.message));
    this.p.on('websocket', (ws) => {
      ws.on('framesent', ({ payload }) => {
        const q = JSON.parse(payload);
        if (q.type === 'move') this.sent.push(q);
        if (q.type === 'queue' && online) report.errors.push('public queue must remain unused');
        if (q.type === 'queue') this.queue = q;
      });
      ws.on('framereceived', ({ payload }) => {
        const m = JSON.parse(payload);
        if (m.type === 'hello') this.hello++;
        if (m.type === 'queued') this.queued = m;
        if (m.profile) this.profile = m.profile;
        if (m.type === 'state' || m.type === 'result') {
          this.state = m;
          this.received++;
        }
        if (m.type === 'error' && m.code !== 'invalid_room')
          report.errors.push(this.label + ' server ' + m.code);
      });
    });
    await this.p.goto(base, { timeout: 120000 });
    await this.lobby();
  }
  async lobby() {
    await this.p.locator('[data-mode=arena]').first().tap();
    await this.screen('lobby');
    await this.p.locator('[data-duel=train]:enabled').waitFor();
  }
  async tap(action) {
    if (online && ['queue', 'requeue'].includes(action)) throw Error('public queue not permitted');
    this.actions.push(action);
    await this.p
      .locator('[data-duel="' + action + '"]:visible')
      .first()
      .tap();
  }
  async screen(screen, timeout = 15000) {
    await this.p.locator('.duel[data-screen="' + screen + '"]').waitFor({ timeout });
  }
  get(s) {
    return this.p.locator(s);
  }
  async shot(label) {
    await this.p.screenshot({ path: out + '/' + this.label + '-' + label + '.png', animations: 'disabled' });
  }
  async size(w, h) {
    await this.p.setViewportSize({ width: w, height: h });
    await this.p.waitForFunction(([x, y]) => innerWidth === x && innerHeight === y, [w, h]);
    await this.p.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
  }
  async layout(screen) {
    const nodes =
      screen === 'match'
        ? ['.be-grid', '.be-tray', '#duel-mini', '#duel-op .duel-label', '#duel-warning', '[data-duel=quit]']
        : [
            '.duel-profile',
            '[data-duel=queue]',
            '[data-duel=humanOnly]',
            '[data-duel=train]',
            '[data-duel=invite]',
            '.duel-history-tabs',
          ];
    const d = await this.p.evaluate(
      (nodes) => ({
        width: innerWidth,
        height: innerHeight,
        scrolled: document.documentElement.scrollWidth,
        items: nodes.map((sel) => {
          const n = document.querySelector(sel);
          const { x, y, width, height } = n.getBoundingClientRect();
          return { sel, x, y, width, height, overflow: n.scrollWidth - n.clientWidth };
        }),
      }),
      nodes,
    );
    assert.ok(d.scrolled <= d.width + 1);
    for (const item of d.items) {
      const { x, y, width, height, overflow, sel } = item;
      assert.ok(
        x >= -1 && x + width <= d.width + 1 && width > 0 && height > 0 && overflow <= 1,
        JSON.stringify([this.label, d.width, d.height, item]),
      );
      if (!sel.includes('history'))
        assert.ok(
          y >= -1 && y + height <= d.height + 2,
          JSON.stringify([this.label, d.width, d.height, item]),
        );
    }
    report.engines[this.label].layouts.push({
      screen,
      width: d.width,
      height: d.height,
      cell: screen === 'match' ? Math.round((d.items[0].width / 8) * 10) / 10 : undefined,
    });
  }
  async layouts(screen) {
    for (const [w, h] of sizes) {
      await this.size(w, h);
      await this.layout(screen);
      if ([320, 414, 568].includes(w)) await this.shot(screen + '-' + w);
    }
    await this.size(414, 896);
  }
  async first() {
    await this.get('#duel-countdown[hidden]').waitFor({ state: 'attached' });
    const { me } = this.state;
    const i = me.parts.findIndex((p) => String(p.s) === '0,0,0,1,1,0,1,1');
    await this.place({ i, r: 6, c: me.b[7].indexOf(null) });
  }
  async place({ i, r, c }) {
    const { me } = this.state;
    const part = me.parts[i];
    const w = Math.max(...part.s.map((x) => x[1])) + 1;
    const h = Math.max(...part.s.map((x) => x[0])) + 1;
    await this.get('.be-tray [data-slot="' + i + '"]').tap();
    const grid = this.get('.be-stage');
    const rect = await grid.boundingBox();
    await grid.tap({ position: { x: ((c + w / 2) * rect.width) / 8, y: ((r + h / 2) * rect.height) / 8 } });
    await wait(() => this.state.me.moves > me.moves || this.state.type === 'result', 'move ' + this.label);
  }
  async resign() {
    await this.tap('quit');
    await this.tap('leave');
    await this.screen('result');
  }
  async reloadMatch() {
    const { id, me, end } = this.state;
    const initial = this.hello;
    await this.p.reload();
    await this.screen('match');
    await wait(() => this.hello > initial && this.state.me.connected, 'resume');
    assert.equal(this.state.id, id);
    assert.equal(this.state.end, end);
    assert.equal(this.state.me.moves, me.moves);
  }
  async checkResult(kind) {
    await this.screen('result');
    assert.equal(this.state.kind, kind);
    assert.equal(this.state.delta, 0);
    assert.equal(this.profile.history.length, 0);
    assert.equal(this.profile.rating, 1000);
    assert.equal(this.profile[kind].history.filter((h) => h.id === this.state.id).length, 1);
    assert.match(await this.get('.duel-casual').innerText(), /不計段位/);
  }
}
async function preference(p) {
  await p.layouts('lobby');
  await p.tap('rules');
  await p.get('.duel-rules').waitFor();
  await p.tap('close');
  await p.tap('humanOnly');
  await p.p.reload();
  await p.lobby();
  assert.equal(await p.get('[data-duel=humanOnly]').getAttribute('aria-checked'), 'true');
  if (!online && p.label === 'webkit') {
    await p.tap('queue');
    await p.screen('queue');
    await wait(() => p.queued, 'queue receipt');
    assert.equal(p.queue.allowAI, false);
    assert.equal(p.queued.aiAt, null);
    await delay(8500);
    await p.screen('queue');
    await p.tap('cancel');
    await p.screen('lobby');
  }
  await p.tap('humanOnly');
}
// Scatter legal pieces while avoiding clears so that the user-visible
// board reaches its own no-move result without using a test-only API.
async function fill(p) {
  for (let round = 0; round < 40 && p.state.type === 'state'; round++) {
    const { b, parts, pending } = p.state.me;
    if (pending.length && pending[0].at - Date.now() < 1300) {
      await wait(
        () => p.state.type === 'result' || p.state.me.pending[0]?.at !== pending[0].at,
        'incoming row',
      );
      continue;
    }
    const moves = [];
    for (const [i, part] of parts.entries()) {
      if (!part) continue;
      for (let r = 0; r < 8; r++)
        for (let c = 0; c < 8; c++) {
          if (part.s.some(([y, x]) => b[y + r]?.[x + c] !== null)) continue;
          const cells = b.map((row) => row.slice());
          let touch = 0;
          for (const [y, x] of part.s) {
            cells[y + r][x + c] = 1;
            for (const [dy, dx] of [
              [1, 0],
              [0, 1],
              [-1, 0],
              [0, -1],
            ])
              if (b[y + r + dy]?.[x + c + dx] !== null) touch++;
          }
          const clear =
            cells.some((row) => row.every(Boolean)) || cells[0].some((_, x) => cells.every((row) => row[x]));
          moves.push({ i, r, c, cost: Number(clear) * 1000 + touch - part.s.length * 0.45 + r * 0.1 });
        }
    }
    if (!moves.length) break;
    await p.place(moves.sort((a, b) => a.cost - b.cost)[0]);
    await delay(175);
  }
  await p.screen('result');
  assert.ok(['blocked', 'overflow'].includes(p.state.reason));
}

async function practice(p, queue = false) {
  const prev = p.received;
  await p.tap(queue ? 'queue' : 'train');
  if (queue) {
    await p.screen('queue');
    await p.get('#duel-search-info').filter({ hasText: '電腦補位' }).waitFor();
    await p.shot('search');
  }
  await p.screen('match', 18000);
  await wait(() => p.received > prev, 'practice');
  const { id, op, me } = p.state;
  assert.equal(p.state.kind, 'practice');
  assert.ok(op.ai);
  assert.equal(op.name, '電腦');
  assert.equal(op.rank, '初階');
  assert.deepEqual(op.parts, []);
  assert.deepEqual(op.b, me.b);
  if (queue) {
    assert.equal(p.queued.aiAt - p.queued.since, 8000);
    assert.ok(p.state.now >= p.queued.aiAt && p.state.now - p.queued.aiAt < 900);
  }
  const interval = queue ? p.state.now - p.queued.since : 0;
  assert.match(await p.get('#duel-op').innerText(), /電腦/);
  await p.first();
  assert.equal(p.state.me.score, 240);
  await p.layouts('match');
  await wait(() => p.state.op.moves > 0, 'AI response');
  assert.ok(p.state.op.score > 0);
  await p.reloadMatch();
  await fill(p);
  await p.checkResult('practice');
  assert.ok(['blocked', 'overflow'].includes(p.state.reason));
  assert.equal(p.profile.practice.calibrated, 1);
  assert.equal(p.state.op.rating, 1000);
  const level = p.profile.practice.rating;
  assert.equal(Math.sign(level - 1000), p.state.result === 'loss' ? -1 : 1);
  report.practice.push({
    engine: p.label,
    queuedMs: interval,
    reason: p.state.reason,
    moves: p.state.me.moves,
    opMoves: p.state.op.moves,
    score: p.state.me.score,
    aiScore: p.state.op.score,
    nextRating: level,
  });
  await p.shot('result');
  await p.tap('rematch');
  await p.screen('match');
  assert.notEqual(id, p.state.id);
  assert.equal(p.state.op.rating, level);
  await p.resign();
  await p.checkResult('practice');
  assert.equal(p.profile.practice.rating, level);
  await p.tap('lobby');
  assert.equal(await p.get('#duel-history').getAttribute('data-tab'), 'practice');
  assert.equal(await p.get('#duel-history li').count(), 2);
  await p.tap('ranked');
  assert.equal(await p.get('#duel-history li').count(), 0);
  await p.tap('practice');
  await p.shot('practice');
}
async function friends(a, b) {
  await a.tap('invite');
  await a.tap('host');
  await a.screen('room');
  const code = await a.get('#duel-code').textContent();
  assert.match(code, /^[1-9]\d{5}$/);
  await a.tap('copy');
  const link = await a.p.evaluate(() => navigator.clipboard.readText());
  assert.equal(link, base + '/#room=' + code);
  await a.shot('invite');
  await a.p.reload();
  await a.screen('room');
  assert.equal(await a.get('#duel-code').innerText(), code);
  await b.tap('home');
  if (online) await b.p.goto('about:blank');
  await b.p.goto(link);
  await b.get('#duel-join-code').waitFor();
  assert.equal(b.p.url(), base + '/');
  assert.equal(await b.get('#duel-join-code').inputValue(), code);
  await b.shot('join');
  await b.tap('join');
  await both((p) => p.screen('match'));
  assert.equal(a.state.kind, 'friend');
  assert.equal(a.state.id, b.state.id);
  assert.deepEqual(a.state.me.parts, b.state.me.parts);
  assert.ok(!a.state.op.ai && !b.state.op.ai);
  await both((p) => p.first());
  await wait(() => group.every((p) => p.state.op.moves === 1), 'friend double');
  assert.equal(a.state.me.cancelled + b.state.me.cancelled, 1);
  await b.reloadMatch();
  await a.shot('friend');
  for (let i = 0; i < 2; i++) {
    await delay(160);
    await both((p) => p.place(choose(p.state.me, policies.regular, p.random)));
  }
  await delay(180);
  await fill(a);
  await both((p) => p.checkResult('friend'));
  assert.equal(b.state.result, 'win');
  assert.equal(a.state.result, 'loss');
  report.friends.push({
    method: 'invite link',
    scores: [a.state.me.score, b.state.me.score],
    moves: [a.state.me.moves, b.state.me.moves],
    reason: a.state.reason,
  });
  await both((p) => p.tap('rematch'));
  await both((p) => p.screen('match'));
  assert.equal(a.state.kind, 'friend');
  assert.equal(a.state.id, b.state.id);
  await b.resign();
  await both((p) => p.checkResult('friend'));
  report.friends.push({ method: 'rematch', reason: a.state.reason });
  await both((p) => p.tap('lobby'));
  await both(async (p) => {
    await p.screen('lobby');
    assert.equal(await p.get('#duel-history li').count(), 2);
    await p.tap('practice');
    assert.equal(await p.get('#duel-history li').count(), 2);
    await p.tap('ranked');
    assert.equal(await p.get('#duel-history li').count(), 0);
    await p.tap('friend');
    await p.shot('friends');
  });
  await b.tap('invite');
  await b.tap('host');
  await b.screen('room');
  const next = await b.get('#duel-code').innerText();
  await a.tap('invite');
  await a.get('#duel-join-code').fill('123');
  await a.tap('join');
  await a.get('#duel-join-hint').filter({ hasText: '6 位數字' }).waitFor();
  await a.get('#duel-join-code').fill(next);
  await a.tap('join');
  await both((p) => p.screen('match'));
  assert.equal(a.state.id, b.state.id);
  await a.resign();
  await both((p) => p.checkResult('friend'));
  report.friends.push({ method: 'typed code', reason: b.state.reason });
  await both((p) => p.tap('lobby'));
  await b.tap('invite');
  await b.tap('host');
  await b.screen('room');
  await b.tap('cancel');
  await b.screen('lobby');
  if (!online) {
    await a.p.goto(base + '/#room=' + next);
    await a.get('#duel-join-code').waitFor();
    assert.equal(await a.get('#duel-join-code').inputValue(), next);
    await delay(1000);
    await a.tap('join');
    await a.get('#duel-join-hint').filter({ hasText: '找不到房間' }).waitFor();
    await a.tap('close');
  }
}
try {
  group.push(new Client(chromium), new Client(webkit));
  await both((p) => p.start());
  await both(preference);
  console.log('lobby & queue preference OK');
  // Never put two clients in the same random pool here, even locally.
  await both((p, i) => practice(p, !online && i === 0));
  console.log('practice OK', report.practice);
  await friends(...group);
  report.actions = [...new Set(group.flatMap((p) => p.actions))];
  report.finished = new Date().toISOString();
  assert.deepEqual(report.errors, []);
  console.log('PASS', report.friends);
} catch (e) {
  report.errors.push(e.message);
  await Promise.allSettled(group.map((p) => p.shot('failed')));
  throw e;
} finally {
  await writeFile(out + '/results.json', JSON.stringify(report, null, 2) + '\n');
  await Promise.allSettled(group.map((p) => p.browser?.close()));
  await server?.stop();
}

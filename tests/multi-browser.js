// Run from the repository root with node tests/multi-browser.js [--quick | --touch] [--record].
// Retry one or more sections with --only=0,3,special,regulation,overtime,draw.
// Two independent browser processes. Read the same public snapshots as the players.
// Every action, including every move, is a real browser input on the visible UI.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, webkit } from 'playwright';

const quick = process.argv.includes('--quick');
const touchOnly = process.argv.includes('--touch');
const record = !quick && process.argv.includes('--record');
const clockCases = ['regulation', 'overtime', 'draw'];
const only = process.argv
  .find((s) => s.startsWith('--only='))
  ?.slice(7)
  .split(',');
const enabled = (section) => !only || only.includes(String(section));
const port = Number(process.env.MULTI_PORT || 3201);
const host = 'http://127.0.0.1:' + port;
const signingKey = randomBytes(32).toString('hex');
const sizes = [
  [414, 896],
  [375, 667],
  [390, 844],
  [320, 568],
  [360, 740],
  [428, 926],
];
const evidence = {
  started: new Date().toISOString(),
  node: process.version,
  inputs: touchOnly
    ? ['Chromium tap + fast drag', 'WebKit tap']
    : ['Chromium touch drag', 'WebKit mouse drag'],
  clients: {},
  cases: [],
  matches: [],
  counters: { touchMoves: 0, mouseMoves: 0, checkedHands: 0, simultaneous: 0 },
};
const seen = new Set();
const errors = [];
const checkpoint = resolve('test-results', 'multi-' + evidence.started.replace(/[:.]/g, '-') + '.json');
let server, db, browsers;

async function until(fn, what, timeout = 5000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (errors.length) throw new Error(errors.join('\n'));
    if (await fn()) return;
    await delay(20);
  }
  throw new Error('Timed out waiting for ' + what);
}

async function startServer() {
  // Use real production timing, fresh local storage, no external service.
  let listening = false;
  server = spawn(process.execPath, ['server/index.js'], {
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PORT: String(port),
      ARENA_SIGNING_KEY: signingKey,
      ARENA_DB: resolve(db, 'arena.sqlite'),
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  server.stdout.on('data', (chunk) => {
    process.stdout.write(chunk);
    if (String(chunk).includes('listening on port ' + port)) listening = true;
  });
  await until(async () => {
    if (server.exitCode !== null) throw new Error('Test server failed to start');
    if (!listening) return false;
    return fetch(host + '/healthz')
      .then((r) => r.json())
      .then((r) => r.version === 40 && r.arena)
      .catch(() => false);
  }, 'dedicated arena server');
}
async function stopServer() {
  if (server?.exitCode === null && server.signalCode === null) {
    const exit = once(server, 'exit');
    server.kill('SIGTERM');
    await exit;
  }
}

// Enumerate exact fits independently. The "scatter" strategy deliberately creates
// isolated holes to reach a natural blocked-board end, without using surrender.
function choices({ b, parts }) {
  const moves = [];
  parts.forEach((piece, i) => {
    if (!piece) return;
    const h = 1 + Math.max(...piece.s.map(([y]) => y));
    const w = 1 + Math.max(...piece.s.map(([, x]) => x));
    for (let r = 0; r <= 8 - h; r++)
      for (let c = 0; c <= 8 - w; c++) {
        if (piece.s.some(([y, x]) => b[r + y][c + x])) continue;
        const next = b.map((row) => row.slice());
        let neighbours = 0;
        for (const [y, x] of piece.s) {
          next[r + y][c + x] = piece.c;
          for (const [dy, dx] of [
            [-1, 0],
            [0, 1],
            [1, 0],
            [0, -1],
          ])
            neighbours += Number(b[r + y + dy]?.[c + x + dx] !== null);
        }
        const n =
          next.filter((row) => row.every(Boolean)).length +
          next[0].filter((_, x) => next.every((row) => row[x])).length;
        moves.push({ i, r, c, w, h, n, quality: n * 100 + neighbours - piece.s.length + r * 0.1 });
      }
  });
  return moves.sort((x, y) => y.quality - x.quality);
}

class Client {
  constructor(browser, touch, [width, height]) {
    this.browser = browser;
    this.touch = touch;
    this.viewport = { width, height };
    this.tag = (touch ? 'Chromium' : 'WebKit') + ' ' + width + '×' + height;
    this.sent = [];
    this.acked = [];
    this.hellos = 0;
    this.lastMove = 0;
  }
  async open(quiet) {
    this.ctx = await this.browser.newContext({
      viewport: this.viewport,
      isMobile: true,
      hasTouch: true,
      deviceScaleFactor: 2,
      locale: 'zh-TW',
      reducedMotion: quiet ? 'reduce' : 'no-preference',
    });
    await this.enter();
  }
  watch(ws) {
    if (!ws.url().endsWith('/arena')) return;
    ws.on('framesent', ({ payload }) => {
      const m = JSON.parse(String(payload));
      if (m.type === 'move') this.sent.push(m);
      if (m.type === 'ack') this.acked.push(m.id);
    });
    ws.on('framereceived', ({ payload }) => {
      const m = JSON.parse(String(payload));
      if (m.type === 'error') errors.push(this.tag + ': server ' + m.code);
      if (m.type === 'hello') this.hellos++;
      if (m.profile) this.profile = m.profile;
      if (m.type === 'state' || m.type === 'result') this.snapshot = m;
      if (m.type === 'state' && m.event?.who === 'me' && m.event.type === 'move') this.confirmed = m;
      if (m.type === 'rematch') this.rematch = m;
      if (m.type === 'cancelled') this.cancelled = true;
    });
  }
  async enter() {
    this.page = await this.ctx.newPage();
    this.page.setDefaultTimeout(9000);
    this.page.on('pageerror', (e) => errors.push(this.tag + ': ' + e.message));
    this.page.on('websocket', (ws) => this.watch(ws));
    if (this.touch) this.cdp = await this.ctx.newCDPSession(this.page);
    const initial = this.hellos;
    await this.page.goto(host);
    await this.page.locator('[data-mode=arena]').first().tap();
    await until(() => this.hellos > initial, this.tag + ' login');
  }
  tap(action) {
    return this.page
      .locator('[data-duel="' + action + '"]:visible')
      .first()
      .tap();
  }
  screen(name, timeout = 6000) {
    return this.page.locator('.duel[data-screen="' + name + '"]').waitFor({ state: 'visible', timeout });
  }
  async rename(name) {
    await this.screen('lobby');
    await this.tap('rename');
    await this.page.locator('#duel-name').fill(name);
    await this.tap('saveName');
    await until(() => this.profile.name === name, this.tag + ' nickname');
  }
  async begin(action) {
    const prev = this.snapshot?.id;
    this.initial = this.profile;
    if (action !== 'queue') await delay(250);
    await this.tap(action);
    await this.screen('match', 15000);
    await until(() => this.snapshot?.type === 'state' && this.snapshot.id !== prev, this.tag + ' new game');
    this.first = this.snapshot;
    await this.page.locator('#duel-countdown[hidden]').waitFor({ state: 'attached' });
    await this.layout();
  }
  async layout() {
    const layout = await this.page.evaluate(() => {
      const boxes = ['canvas.be-grid', '#duel-mini', '.be-tray', '[data-duel=quit]'].map((css) => {
        const { x, y, width, height } = document.querySelector(css).getBoundingClientRect();
        return { css, x, y, width, height };
      });
      return { boxes, w: innerWidth, h: innerHeight, scroll: document.documentElement.scrollWidth };
    });
    const { boxes, w, h, scroll } = layout;
    assert.ok(scroll <= w + 1, this.tag + ' page scroll width ' + scroll);
    for (const item of boxes) {
      const { x, y, width, height } = item;
      assert.ok(
        width > 0 && height > 0 && x >= -1 && y >= -1 && x + width <= w + 1 && y + height <= h + 1,
        this.tag + ' out of bounds ' + JSON.stringify(item),
      );
    }
  }
  async drag(move, hold = 125) {
    assert.ok(move, this.tag + ' has a legal choice');
    const { i, r, c, w, h } = move,
      { id, me } = this.snapshot;
    const [start, target] = await this.page.evaluate(
      ({ i, r, c, w, h, touch }) => {
        const slot = document
          .querySelector('.be-tray > button[data-slot="' + i + '"]')
          .getBoundingClientRect();
        // The inner canvas moves briefly during an attack. Input uses the anchored stage.
        const grid = document.querySelector('.be-stage').getBoundingClientRect();
        const step = grid.width / 8;
        const y = touch
          ? grid.top + (r + h) * step + Math.min(44, Math.max(28, step * 0.92))
          : grid.top + (r + h / 2) * step;
        return [
          { x: slot.left + slot.width / 2, y: slot.top + slot.height / 2 },
          { x: grid.left + (c + w / 2) * step, y },
        ];
      },
      { i, r, c, w, h, touch: this.touch },
    );
    if (Date.now() - this.lastMove < 155) await delay(155 - (Date.now() - this.lastMove));
    const prev = this.sent.length;
    if (this.touch) {
      const send = (type, p) =>
        this.cdp.send('Input.dispatchTouchEvent', { type, touchPoints: p ? [{ ...p, id: 1 }] : [] });
      await send('touchStart', start);
      await send('touchMove', { x: start.x, y: start.y - 35 });
      await send('touchMove', target);
      // Timed human-like drop. The touch-only test also exercises a zero-hold fling.
      if (hold) await delay(hold);
      await send('touchEnd');
      evidence.counters.touchMoves++;
    } else {
      const mouse = this.page.mouse;
      await mouse.move(start.x, start.y);
      await mouse.down();
      await mouse.move(target.x, target.y, { steps: 3 });
      await mouse.up();
      evidence.counters.mouseMoves++;
    }
    await until(
      () => this.sent.length > prev,
      this.tag + ' drag ' + JSON.stringify({ i, r, c, start, target }),
    );
    assert.deepEqual(this.sent.at(-1), { type: 'move', id, seq: me.moves + 1, i, r, c, rises: me.rises });
    await until(() => this.snapshot.me.moves === me.moves + 1, this.tag + ' server accepts move');
    this.lastMove = Date.now();
  }
  async verifyPeer(other) {
    await until(() => this.snapshot.op.moves === other.snapshot.me.moves, this.tag + ' peer moves');
    const { op } = this.snapshot;
    assert.deepEqual(op.b, other.snapshot.me.b);
    assert.equal(op.score, other.snapshot.me.score);
    await this.page.waitForFunction(
      ({ mine, theirs }) => {
        const value = (id) => Number(document.querySelector(id).textContent.replace(/\D/g, ''));
        return value('#duel-score') === mine && value('#duel-op-score') === theirs;
      },
      { mine: this.snapshot.me.score, theirs: op.score },
    );
  }
  async finish(timeout) {
    await this.screen('result', timeout);
    await until(
      () => this.snapshot.type === 'result' && this.acked.includes(this.snapshot.id),
      this.tag + ' result ack',
    );
    const { id, result, profile, delta } = this.snapshot;
    assert.equal(await this.page.locator('.duel').getAttribute('data-result'), result);
    assert.equal(profile.rating, this.initial.rating + delta);
    const count = (p) => p.wins + p.losses + p.draws;
    assert.equal(count(profile), count(this.initial) + 1);
    assert.equal(profile.history[0].id, id);
    assert.equal(profile.history[0].result, result);
    assert.equal(profile.history.filter((h) => h.id === id).length, 1);
    assert.equal(this.acked.filter((i) => i === id).length, 1);
    const totals = await this.page.locator('.duel-summary strong').allTextContents();
    assert.deepEqual(
      totals.map((n) => Number(n.replace(/,/g, ''))),
      ['score', 'attack', 'cancelled', 'maxCombo'].flatMap((key) => [
        this.snapshot.me[key],
        this.snapshot.op[key],
      ]),
    );
    return this.snapshot;
  }
}

const both = (pair, fn) => Promise.all(pair.map(fn));
const completed = (pair) => pair.some((x) => x.snapshot.type === 'result');
const compareHands = ([a, b]) => {
  assert.deepEqual(a.snapshot.me.parts, b.snapshot.me.parts);
  evidence.counters.checkedHands++;
};
async function begin(pair, action = 'queue') {
  await both(pair, (p) => p.begin(action));
  const [a, b] = pair.map((p) => p.first);
  assert.equal(a.id, b.id);
  assert.ok(!seen.has(a.id));
  seen.add(a.id);
  assert.equal(a.end - a.start, 180000);
  assert.equal(a.start, b.start);
  assert.equal(a.me.name, b.op.name);
  assert.equal(a.op.name, b.me.name);
  assert.deepEqual(a.me.b, b.me.b);
  assert.deepEqual(a.op.parts, []);
  assert.deepEqual(b.op.parts, []);
  compareHands(pair);
}

async function recordResult(pair, scenario, timeout = 7000) {
  const [a, b] = await both(pair, (p) => p.finish(timeout));
  assert.equal(a.id, b.id);
  assert.equal(a.reason, b.reason);
  assert.equal(a.result, { win: 'loss', loss: 'win', draw: 'draw' }[b.result]);
  assert.equal(a.delta + b.delta, 0);
  assert.equal(a.me.score, b.op.score);
  assert.equal(a.op.score, b.me.score);
  assert.deepEqual(a.me.b, b.op.b);
  assert.deepEqual(a.op.b, b.me.b);
  const stats = ({ me, result, delta }) => {
    const { score, moves, lines, attack, cancelled, maxCombo } = me;
    return { result, score, moves, lines, attack, cancelled, maxCombo, delta };
  };
  const no = evidence.matches.length + 1;
  const row = {
    no,
    scenario,
    seconds: (a.now - pair[0].first.start) / 1000,
    reason: a.reason,
    sizes: pair.map(({ viewport: v }) => v.width + '×' + v.height),
    chromium: stats(a),
    webkit: stats(b),
  };
  evidence.matches.push(row);
  await writeFile(checkpoint, JSON.stringify(evidence, null, 2) + '\n');
  console.log(no, scenario, row.reason, row.seconds + 's', a.me.score + ':' + b.me.score, a.result);
  return row;
}

const double = (p) => choices(p.snapshot.me).find((z) => z.n === 2);
async function clash(pair) {
  const [a, b] = pair;
  const before = await a.page.locator('#duel-mini').evaluate((el) => el.toDataURL());
  await both(pair, (p) => p.drag(double(p)));
  await both(pair, (p, i) => p.verifyPeer(pair[1 - i]));
  assert.equal(a.snapshot.me.attack + b.snapshot.me.attack, 1);
  assert.equal(a.snapshot.me.cancelled + b.snapshot.me.cancelled, 1);
  assert.equal(a.snapshot.me.pending.length + b.snapshot.me.pending.length, 0);
  assert.equal(a.snapshot.me.lines, 2);
  assert.equal(b.snapshot.me.lines, 2);
  await a.page.waitForFunction((old) => document.querySelector('#duel-mini').toDataURL() !== old, before);
  const separation = Math.abs(a.confirmed.now - b.confirmed.now);
  evidence.counters.maxClashMs = Math.max(evidence.counters.maxClashMs || 0, separation);
  evidence.counters.simultaneous++;
}
async function singleDefence([a, b]) {
  await a.drag(double(a));
  await b.page.locator('#duel-warning.alert').waitFor();
  await b.drag(choices(b.snapshot.me).find((z) => z.n === 1));
  await a.verifyPeer(b);
  assert.equal(a.snapshot.me.attack, 1);
  assert.equal(b.snapshot.me.attack, 0);
  assert.equal(b.snapshot.me.cancelled, 1);
  assert.equal(b.snapshot.me.pending.length, 0);
  await b.page.locator('#duel-warning.alert').waitFor({ state: 'hidden' });
  evidence.counters.singleDefences = (evidence.counters.singleDefences || 0) + 1;
}
async function playUntilBlocked(pair, scatter, mirror = 0) {
  for (let i = 0; i < 45 && !completed(pair); i++) {
    for (const side of [scatter, 1 - scatter]) {
      const player = pair[side];
      for (const p of pair) {
        const next = p.snapshot.me.pending[0]?.at;
        if (next && next - Date.now() < 900) {
          await until(() => completed(pair) || p.snapshot.me.pending[0]?.at !== next, 'incoming row');
        }
        if (completed(pair)) break;
      }
      if (completed(pair)) break;
      const all = choices(player.snapshot.me);
      await player.drag(side === scatter && i >= mirror ? all.at(-1) : all[0]);
      if (!completed(pair) && !choices(player.snapshot.me).length)
        await until(() => completed(pair), 'blocked result');
      if (completed(pair)) break;
    }
    const [a, b] = pair.map((p) => p.snapshot.me);
    if (record && evidence.matches.length === 0 && i === 6 && !completed(pair)) {
      await pair[0].page.screenshot({ path: 'test-results/multi-match.png' });
    }
    if (!completed(pair) && a.moves === b.moves && a.moves % 3 === 0) compareHands(pair);
  }
  assert.ok(completed(pair), 'natural finish expected');
}

async function withClients(size, fn, quiet = false) {
  const pair = browsers.map((b, i) => new Client(b, i === 0, sizes[(size + i) % sizes.length]));
  try {
    await both(pair, (p) => p.open(quiet));
    await both(pair, (p, i) => p.rename(i ? '小鯨魚' + size : '星海' + size));
    await fn(pair);
    assert.deepEqual(errors, []);
  } catch (err) {
    for (const p of pair) {
      if (!p.page || p.page.isClosed()) continue;
      console.error(p.tag, (await p.page.locator('body').innerText()).slice(0, 380));
      await p.page
        .screenshot({ path: resolve(db, size + (p.touch ? '-chromium.png' : '-webkit.png')) })
        .catch(() => {});
    }
    console.error('Diagnostics:', db);
    throw err;
  } finally {
    await both(pair, (p) => p.ctx?.close());
  }
}

async function controls([a, b]) {
  await a.tap('rules');
  await a.page.locator('.duel-rules').waitFor();
  await a.tap('close');
  await a.tap('humanOnly');
  assert.equal(await a.page.locator('[data-duel=humanOnly]').getAttribute('aria-checked'), 'true');
  await a.tap('queue');
  await a.screen('queue');
  if (quick)
    await a.page.waitForFunction(() => document.querySelector('#duel-elapsed')?.textContent !== '00:00');
  else await a.page.locator('#duel-search-info').filter({ hasText: /擴大/ }).waitFor({ timeout: 14000 });
  await a.tap('cancel');
  await a.screen('lobby');
  await until(() => a.cancelled, 'cancellation ack');
  await a.tap('humanOnly');
  assert.equal(await a.page.locator('[data-duel=humanOnly]').getAttribute('aria-checked'), 'false');
  assert.equal(a.profile.history.length, 0);
  const nickname = b.profile.name;
  await b.page.close();
  await b.enter();
  assert.equal(b.profile.name, nickname);
  if (record) await a.page.screenshot({ path: 'test-results/multi-lobby.png' });
  evidence.cases.push('rules, queue alone, cancel, nickname persistence');
}

async function reconnect([a, b]) {
  const { me, id } = a.snapshot;
  await a.page.close();
  await b.page.locator('#duel-op[data-connected="false"]').waitFor();
  await a.enter();
  await a.screen('match');
  await b.page.locator('#duel-op[data-connected="true"]').waitFor();
  assert.equal(a.snapshot.id, id);
  assert.equal(a.snapshot.me.score, me.score);
  assert.deepEqual(a.snapshot.me.b, me.b);
  assert.deepEqual(a.snapshot.me.parts, me.parts);
  evidence.cases.push('tab close, peer offline, same-profile resume and unchanged board');
}

async function restart(pair) {
  const profiles = pair.map((p) => p.profile);
  await both(pair, (p) => p.page.close());
  await stopServer();
  await startServer();
  await both(pair, (p) => p.enter());
  await both(pair, (p) => p.screen('lobby'));
  assert.deepEqual(
    pair.map((p) => p.profile),
    profiles,
  );
  evidence.cases.push('SQLite history and Elo survive server restart, acknowledged results not replayed');
}

async function inGameControls([a, b]) {
  await a.tap('quit');
  await a.tap('continue');
  await b.tap('settings');
  await b.page.locator('#reduced').tap();
  await b.page.locator('#overlay [data-action=close]').tap();
  await b.page.locator('.duel[data-reduced="true"]').waitFor();
  assert.equal(a.snapshot.id, b.snapshot.id);
  assert.equal(a.snapshot.type, 'state');
  evidence.cases.push('cancel resignation and switch to reduced effects during a live game');
}
async function resumeServer(pair) {
  const current = pair.map((p) => p.snapshot);
  const prior = pair.map((p) => p.hellos);
  await stopServer();
  await both(pair, (p) => p.page.locator('.duel[data-online="false"]').waitFor());
  await startServer();
  await both(pair, (p, i) =>
    until(
      () =>
        p.hellos > prior[i] &&
        p.snapshot.event?.type === 'resume' &&
        p.snapshot.op.connected &&
        p.snapshot.me.connected,
      p.tag + ' automatic reconnect',
      10000,
    ),
  );
  pair.forEach((p, i) => {
    assert.equal(p.snapshot.id, current[i].id);
    assert.deepEqual(p.snapshot.me.b, current[i].me.b);
    assert.equal(p.snapshot.me.score, current[i].me.score);
    assert.equal(p.snapshot.end, current[i].end);
  });
  evidence.cases.push('active server restart and automatic reconnect, original clock and scores');
}

async function naturalSeries(pair, size) {
  if (size === 0) await controls(pair);
  for (let n = 0; n < (quick ? 2 : 5); n++) {
    const action = n === 0 ? 'queue' : n === 2 ? 'requeue' : 'rematch';
    await begin(pair, action);
    if (size === 0 && n === 1) await inGameControls(pair);
    if (n === 1) await singleDefence(pair);
    else if (n === 2) {
      await both(pair, (p) => p.drag(choices(p.snapshot.me).find((z) => z.n === 1)));
      assert.ok(pair.every((p) => p.snapshot.me.attack === 0 && p.snapshot.me.lines === 1));
    } else await clash(pair);
    if (size === 0 && n === 0) await reconnect(pair);
    if (size === 1 && n === 0) await resumeServer(pair);
    await playUntilBlocked(pair, (size + n) % 2, n === 3 ? 8 : n === 4 ? 15 : 0);
    const row = await recordResult(pair, action);
    assert.ok(['blocked', 'overflow'].includes(row.reason));
    if (record && size === 0 && n === 0)
      await pair[1].page.screenshot({ path: 'test-results/multi-result.png' });
  }
  await both(pair, (p) => p.tap('lobby'));
  await both(pair, (p) => p.screen('lobby'));
  if (size === 0) await restart(pair);
}

async function special(pair) {
  const [a, b] = pair;
  await begin(pair);
  await b.drag(choices(b.snapshot.me).find((z) => z.r === 0 && z.n === 0));
  await a.drag(double(a));
  await b.page.locator('#duel-gaps:visible').waitFor();
  assert.equal(b.snapshot.me.pending[0].rows, 1);
  assert.equal(b.snapshot.me.pending[0].at - a.confirmed.now, 4000);
  if (record) await b.page.screenshot({ path: 'test-results/multi-warning.png' });
  let row = await recordResult(pair, 'top');
  assert.equal(row.reason, 'overflow');
  assert.equal(row.webkit.result, 'loss');
  await begin(pair, 'rematch');
  await a.drag(double(a));
  await b.page.locator('#duel-gaps:visible').waitFor();
  const { gap } = b.snapshot.me.pending[0];
  await until(() => !b.snapshot.me.pending.length, 'garbage rises', 7000);
  assert.deepEqual(
    b.snapshot.me.b.at(-1),
    Array.from({ length: 8 }, (_, i) => (i >= gap && i < gap + 3 ? null : '#8796b2')),
  );
  await b.drag(choices(b.snapshot.me)[0]);
  await b.tap('quit');
  await b.tap('leave');
  row = await recordResult(pair, 'leave');
  assert.equal(row.reason, 'forfeit');
  assert.equal(row.webkit.result, 'loss');
  assert.equal(row.chromium.delta, 0);
  evidence.cases.push('4 s warning, top-out, incoming row with three-cell gap, forfeit');
  if (quick) return;
  await begin(pair, 'rematch');
  await clash(pair);
  await b.page.close();
  await a.page.locator('#duel-op[data-connected="false"]').waitFor();
  const deadline = a.snapshot.op.reconnectUntil;
  await a.screen('result', 32000);
  assert.ok(a.snapshot.now >= deadline);
  await b.enter();
  row = await recordResult(pair, 'expired');
  assert.equal(row.reason, 'disconnect');
  assert.equal(row.webkit.result, 'loss');
  evidence.cases.push('25 s disconnect expiry, offline player receives final result once');
}

async function timed(pair, scenario) {
  const [a] = pair;
  const overtime = scenario !== 'regulation';
  if (overtime) {
    await both(pair, (p) =>
      p.page.waitForFunction(() => document.querySelector('#duel-clock')?.textContent !== '03:00'),
    );
    await both(pair, (p) => until(() => p.snapshot.overtime, p.tag + ' overtime', 190000));
    assert.equal(a.snapshot.end - a.first.end, 30000);
    await both(pair, (p) => p.page.locator('#duel-clock').filter({ hasText: /延長/ }).waitFor());
    if (record && scenario === 'overtime')
      await a.page.screenshot({ path: 'test-results/multi-overtime.png' });
  }
  if (scenario !== 'draw') await a.drag(choices(a.snapshot.me)[0]);
  const row = await recordResult(pair, scenario, overtime ? 38000 : 190000);
  assert.equal(row.reason, overtime ? scenario : 'time');
  assert.equal(row.chromium.result, scenario === 'draw' ? 'draw' : 'win');
  assert.ok(row.seconds >= (overtime ? 210 : 180));
  if (scenario === 'draw') assert.equal(row.chromium.delta, 0);
  evidence.cases.push(scenario + ' ' + (overtime ? '210' : '180') + ' s');
}

// Start the next pair after the previous two are matched. This also checks
// isolation across simultaneous live games without changing any server clocks.
async function clockGroup([scenario, ...rest]) {
  if (!scenario) return;
  await withClients(
    2 + clockCases.indexOf(scenario),
    async (pair) => {
      await begin(pair);
      await clash(pair);
      const tests = await Promise.allSettled([timed(pair, scenario), clockGroup(rest)]);
      for (const test of tests) if (test.status === 'rejected') throw test.reason;
    },
    true,
  );
}

// Both engines support genuine emulated taps. No synthetic DOM dispatch or
// internal game methods are used, even for a deliberately invalid location.
async function tapCell(player, move, valid = true) {
  const { i, r, c, w, h } = move;
  const { id, me } = player.snapshot;
  const slot = player.page.locator('.be-tray > button[data-slot="' + i + '"]');
  const grid = player.page.locator('.be-stage');
  await slot.tap();
  assert.equal(await slot.getAttribute('aria-pressed'), 'true');
  const { width } = await grid.boundingBox();
  await grid.tap({ position: { x: ((c + w / 2) * width) / 8, y: ((r + h / 2) * width) / 8 } });
  assert.equal(await slot.getAttribute('aria-pressed'), 'false');
  if (!valid) {
    assert.equal(player.sent.length, 0);
    assert.equal(player.snapshot.me.moves, 0);
    return;
  }
  await until(() => player.snapshot.me.moves === me.moves + 1, player.tag + ' tap move');
  assert.deepEqual(player.sent.at(-1), { type: 'move', id, seq: me.moves + 1, i, r, c, rises: me.rises });
  player.lastMove = Date.now();
  evidence.counters.touchMoves++;
}

async function touchSeries(pair) {
  const [a, b] = pair;
  await a.tap('rename');
  await a.page.locator('#duel-name').fill('<>');
  await a.tap('saveName');
  await a.page
    .locator('#duel-name-hint')
    .filter({ hasText: /請輸入/ })
    .waitFor();
  await a.tap('close');
  await a.ctx.setOffline(true);
  await a.tap('retry');
  await a.ctx.setOffline(false);
  await a.page.locator('.duel[data-online="true"]').waitFor();
  await begin(pair);
  for (const p of pair) {
    const height = p.viewport.height - 86;
    await p.page.setViewportSize({ width: p.viewport.width, height });
    await p.page.waitForFunction((h) => innerHeight === h, height);
    // ResizeObserver commits the new board geometry on the next painted frame.
    await p.page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    );
    await p.layout();
    await tapCell(p, { ...double(p), r: 6, c: 0 }, false);
  }
  await both(pair, (p) => tapCell(p, double(p)));
  await both(pair, (p, i) => p.verifyPeer(pair[1 - i]));
  const previous = b.snapshot;
  await b.page.reload();
  await b.screen('match');
  assert.equal(b.snapshot.id, previous.id);
  assert.equal(b.snapshot.end, previous.end);
  assert.deepEqual(b.snapshot.me.b, previous.me.b);
  await until(() => a.snapshot.op.connected && b.snapshot.me.connected, 'resumed after refresh');
  for (let turn = 0; turn < 2; turn++) {
    await both(pair, (p) => tapCell(p, choices(p.snapshot.me)[0]));
    await both(pair, (p, i) => p.verifyPeer(pair[1 - i]));
  }
  await a.drag(choices(a.snapshot.me)[0], 0);
  await a.tap('quit');
  await a.tap('leave');
  const row = await recordResult(pair, 'touch');
  assert.equal(row.reason, 'forfeit');
  assert.equal(row.webkit.delta, 16);
  await b.tap('lobby');
  await b.tap('home');
  await b.page.locator('[data-mode=arena]').first().waitFor();
  evidence.cases.push(
    'nickname validation, network retry, viewport change, two-tap placement, invalid overlap, WebKit reload, tap after fast drag, home',
  );
}

async function main() {
  await mkdir('test-results', { recursive: true });
  if (only) {
    assert.ok(!quick && !touchOnly);
    assert.ok(only.every((s) => [...clockCases, 'special', ...sizes.map((_, i) => String(i))].includes(s)));
  }
  db = await mkdtemp(resolve('test-results', 'multi-data-'));
  let passed = false;
  try {
    await startServer();
    browsers = [];
    for (const engine of [chromium, webkit]) {
      const browser = await engine.launch();
      browsers.push(browser);
      evidence.clients[engine.name()] = browser.version();
    }
    let expected = 0;
    if (touchOnly) {
      await withClients(0, touchSeries);
      expected++;
    } else {
      for (let size = 0; size < (quick ? 1 : sizes.length); size++) {
        if (!enabled(size)) continue;
        await withClients(size, (pair) => naturalSeries(pair, size));
        expected += quick ? 2 : 5;
      }
      if (enabled('special')) {
        await withClients(1, special);
        expected += quick ? 2 : 3;
      }
      if (!quick) {
        const clocks = clockCases.filter(enabled);
        await clockGroup(clocks);
        expected += clocks.length;
      }
    }
    assert.deepEqual(errors, []);
    assert.equal(seen.size, expected);
    assert.equal(evidence.matches.length, seen.size);
    evidence.finished = new Date().toISOString();
    const output = touchOnly ? 'docs/multi-touch.json' : 'docs/multi-results.json';
    await writeFile(checkpoint, JSON.stringify(evidence, null, 2) + '\n');
    if (record && !only) await writeFile(output, JSON.stringify(evidence, null, 2) + '\n');
    console.log('PASS', seen.size, evidence.counters, evidence.cases);
    passed = true;
  } finally {
    await Promise.all((browsers || []).map((browser) => browser.close()));
    await stopServer();
    if (passed) await rm(db, { recursive: true, force: true });
  }
}
// The paced suite shares the UI driver and its checks, not the short-game strategy.
export { Client, begin, both, choices, until, errors };
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();

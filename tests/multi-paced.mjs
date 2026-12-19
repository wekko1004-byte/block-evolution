// Long-running, local-only gameplay QA. Real clocks, independent browser inputs,
// no forced end, no server state injection and no link to a public queue.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { chromium, webkit } from 'playwright';
import { createService } from '../server/index.js';
import { Client, begin, both, choices, until, errors } from './multi-browser.js';

const arg = (key, fallback) =>
  Number(process.argv.find((s) => s.startsWith('--' + key + '='))?.split('=')[1] ?? fallback);
const groups = arg('groups', 3),
  rounds = arg('rounds', 10);
assert.ok(Number.isSafeInteger(groups) && groups > 0 && groups <= 3);
assert.ok(Number.isSafeInteger(rounds) && rounds > 0 && rounds <= 30);
const record = process.argv.includes('--record');
const port = Number(process.env.MULTI_PORT || 3201);
const start = Date.now();
const data = {
  started: new Date(start).toISOString(),
  groups,
  rounds,
  clients: {},
  node: process.version,
  profile: 'Production authority, actual browser inputs, no shortened clocks. Reduced motion enabled.',
  matches: [],
};
mkdirSync('test-results', { recursive: true });
const base = mkdtempSync(resolve('test-results', 'multi-paced-'));
const checkpoint = base + '.json';
const sizes = [
  [414, 896],
  [375, 667],
  [390, 844],
];
const browsers = [];
const intervals = [];
const done = (pair) => pair.some((p) => p.snapshot.type === 'result');
const debt = (me) => me.pending.reduce((n, x) => n + x.rows, 0);
function random(seed) {
  return () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
}

// Evaluate only currently visible choices. Value a clear above positional
// improvements, leave room for the rest of the tray and protect the top edge.
// The two seats differ in their row/column preference and break ties independently.
function choose(me, preferRows, rng) {
  const options = choices(me);
  assert.ok(options.length > 0);
  let best,
    bestValue = -Infinity;
  const opportunity = [0, 0.15, 0.45, 0.8, 1.45, 2.2, 3.5, 5.4, 0];
  for (const move of options) {
    const { i, r, c, n } = move;
    const piece = me.parts[i];
    const b = me.b.map((row) => row.map(Boolean));
    for (const [dy, dx] of piece.s) b[r + dy][c + dx] = true;
    if (n) {
      const columns = b[0].map((_, x) => b.every((row) => row[x]));
      for (const row of b) {
        if (row.every(Boolean)) row.fill(false);
        else for (let x = 0; x < 8; x++) if (columns[x]) row[x] = false;
      }
    }
    let value = n * 85 + Math.max(0, n - 1) * 16 + piece.s.length * 0.8 + rng() * 3.7;
    const cols = Array(8).fill(0);
    for (const [y, row] of b.entries()) {
      let used = 0;
      for (let x = 0; x < 8; x++) {
        if (!row[x]) continue;
        used++;
        cols[x]++;
        if (row[x + 1]) value += 0.7;
        if (b[y + 1]?.[x]) value += 0.7;
      }
      value += opportunity[used] * (preferRows ? 1.35 : 0.75);
      if (used) value -= [13, 7, 4, 2, 1, 0.5, 0.1, 0][y] * (debt(me) ? 1.7 : 0.65);
    }
    for (const count of cols) value += opportunity[count] * (preferRows ? 0.75 : 1.35);
    const rest = me.parts.filter((p, k) => p && k !== i);
    if (rest.length && !rest.some((part) => canFit(part, b))) value -= 2000;
    if (value > bestValue) {
      best = move;
      bestValue = value;
    }
  }
  return best;
}
function canFit(part, b) {
  for (let r = 0; r < 8; r++)
    for (let c = 0; c < 8; c++) {
      if (part.s.every(([dy, dx]) => b[r + dy]?.[c + dx] === false)) return true;
    }
  return false;
}

class Player extends Client {
  watch(ws) {
    super.watch(ws);
    ws.on('framereceived', ({ payload }) => {
      const m = JSON.parse(String(payload));
      if (m.type !== 'state' || !m.event || m.event.who !== 'me') return;
      if (m.event.type === 'rise') this.received += m.event.risen;
      if (m.event.type === 'move' && m.me.moves % 3 === 0) this.deals.push(m.me.parts);
    });
  }
  prepare(seed, preferRows) {
    this.received = 0;
    this.deals = [this.first.me.parts];
    this.steps = [];
    this.reached = {};
    this.previous = this.first.start;
    this.preferRows = preferRows;
    this.rng = random(seed);
    this.schedule();
  }
  schedule() {
    // Allow for the actual drag and browser dispatch overhead.
    this.at = this.previous + (this.touch ? 1540 : 1630) + Math.round(this.rng() * 875);
  }
  async play(other) {
    const me = this.snapshot.me;
    const move = choose(me, this.preferRows, this.rng);
    await this.drag(move);
    const ack = this.confirmed;
    assert.equal(ack.id, this.first.id);
    assert.equal(ack.me.moves, me.moves + 1);
    assert.equal(ack.event.n, move.n);
    const combo = move.n ? me.combo + 1 : 0;
    const gain = 10 * me.parts[move.i].s.length + move.n * (100 + Math.min(6, Math.max(0, combo - 1)) * 14);
    const power = move.n >= 2 ? Math.min(3, move.n - 1) + Number(combo >= 3) : 0;
    const cancelled = Math.min(debt(me), move.n === 1 ? 1 : power);
    assert.equal(ack.me.score, me.score + gain);
    for (const target of [10000, 30000, 50000, 100000]) {
      if (ack.me.score >= target) this.reached[target] ??= (ack.now - this.first.start) / 1000;
    }
    assert.equal(ack.me.combo, combo);
    assert.equal(ack.event.cancelled, cancelled);
    assert.equal(ack.event.attack, Math.max(0, power - cancelled));
    assert.equal(ack.me.attack, me.attack + ack.event.attack);
    assert.equal(ack.me.cancelled, me.cancelled + ack.event.cancelled);
    await until(() => other.snapshot.op.moves === ack.me.moves, other.tag + ' received peer move');
    assert.equal(other.snapshot.op.score, ack.me.score);
    assert.equal(other.snapshot.op.attack, ack.me.attack);
    if (ack.event.attack || ack.event.cancelled) {
      await this.page.waitForFunction(
        ({ sent, blocked }) => {
          if (document.querySelector('.duel[data-screen=result]')) return true;
          return (
            Number(document.querySelector('#duel-attack').textContent) === sent &&
            Number(document.querySelector('#duel-blocked').textContent) === blocked
          );
        },
        { sent: ack.me.attack, blocked: ack.me.cancelled },
      );
    }
    const dt = ack.now - this.previous;
    this.steps.push(dt);
    this.previous = ack.now;
    this.schedule();
  }
}

function summarize(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const percentile = (q) => sorted[Math.max(0, Math.ceil(sorted.length * q) - 1)];
  const mean = sorted.reduce((a, b) => a + b, 0) / sorted.length;
  return {
    count: sorted.length,
    meanMs: Math.round(mean),
    minMs: sorted[0],
    p10Ms: percentile(0.1),
    p50Ms: percentile(0.5),
    p90Ms: percentile(0.9),
    p95Ms: percentile(0.95),
    maxMs: sorted.at(-1),
    withinTarget: sorted.filter((v) => v >= 1500 && v <= 3000).length,
  };
}

async function playRound(pair, group, round) {
  const [a, b] = pair;
  pair.forEach((p, i) => p.prepare(7901 * group + 19937 * round + 71 * i, Boolean((group + round + i) % 2)));
  let overtime = false;
  while (!done(pair)) {
    assert.ok(Date.now() - a.first.start < 219000, 'real match deadline missed');
    const i = Number(b.at < a.at);
    const player = pair[i];
    await wait(Math.max(0, player.at - Date.now()));
    if (done(pair)) break;
    const next = Math.min(
      ...pair.map((p) => Math.min(p.snapshot.end, p.snapshot.me.pending[0]?.at ?? Infinity)),
    );
    if (next - Date.now() < 600) {
      // Choose against fresh geometry if an obstacle is about to arrive.
      await until(() => done(pair) || pair.every((p) => p.snapshot.now >= next), 'scheduled event');
      continue;
    }
    overtime ||= player.snapshot.overtime;
    await player.play(pair[1 - i]);
  }
  const [left, right] = await both(pair, (p) => p.finish(7000));
  assert.equal(left.id, right.id);
  assert.equal(left.reason, right.reason);
  assert.ok(['time', 'overtime', 'draw', 'blocked', 'overflow'].includes(left.reason));
  assert.equal(left.result, { win: 'loss', loss: 'win', draw: 'draw' }[right.result]);
  assert.equal(left.delta + right.delta, 0);
  const hands = Math.min(a.deals.length, b.deals.length);
  for (let j = 0; j < hands; j++) assert.deepEqual(a.deals[j], b.deals[j]);
  if (['time', 'overtime'].includes(left.reason) || (left.reason === 'draw' && overtime)) {
    const diff = left.me.score - right.me.score;
    assert.equal(left.result, diff === 0 ? 'draw' : diff > 0 ? 'win' : 'loss');
    assert.ok(left.now - a.first.start >= (overtime ? 210000 : 180000));
  }
  const loser = left.result === 'loss' ? left.me : right.me;
  if (left.reason === 'blocked') assert.equal(choices(loser).length, 0);
  if (left.reason === 'overflow') assert.ok(loser.b[0].some(Boolean) && debt(loser) > 0);
  if (left.reason === 'draw') assert.equal(left.result, 'draw');
  const stats = (p, other) => {
    const { me, result, delta } = p.snapshot;
    assert.equal(p.steps.length, me.moves);
    assert.deepEqual(me.b, other.snapshot.op.b);
    assert.equal(me.score, other.snapshot.op.score);
    assert.equal(other.snapshot.me.attack, me.cancelled + p.received + debt(me));
    intervals.push(...p.steps);
    return {
      result,
      score: me.score,
      lines: me.lines,
      moves: me.moves,
      attack: me.attack,
      cancelled: me.cancelled,
      risen: p.received,
      pending: debt(me),
      maxCombo: me.maxCombo,
      delta,
      reached: p.reached,
      pace: summarize(p.steps),
    };
  };
  const row = {
    group,
    round,
    startedAt: new Date(a.first.start).toISOString(),
    settledAt: new Date(left.now).toISOString(),
    seconds: (left.now - a.first.start) / 1000,
    reason: left.reason,
    overtime,
    handsChecked: hands,
    chromium: stats(a, b),
    webkit: stats(b, a),
  };
  data.matches.push(row);
  data.pace = summarize(intervals);
  data.wallSeconds = (Date.now() - start) / 1000;
  writeFileSync(checkpoint, JSON.stringify(data, null, 2) + '\n');
  console.log(
    data.matches.length,
    group + '/' + round,
    row.reason,
    row.seconds + 's',
    left.me.score + ':' + right.me.score,
    'sent',
    left.me.attack + right.me.attack,
    'cancelled',
    left.me.cancelled + right.me.cancelled,
  );
}

async function run() {
  const { server, stop } = await createService({
    NODE_ENV: 'production',
    ARENA_DB: resolve(base, 'qa.sqlite'),
    ARENA_SIGNING_KEY: randomBytes(32).toString('hex'),
  });
  const pairs = [];
  let success = false;
  try {
    server.listen(port, '127.0.0.1');
    await once(server, 'listening');
    for (const engine of [chromium, webkit]) {
      const browser = await engine.launch();
      browsers.push(browser);
      data.clients[engine.name()] = browser.version();
    }
    // Serialize initial queue entry only, so each intended pair meets. Once
    // paired, the groups play and consent to rematches at their own pace.
    let gate = Promise.resolve();
    const tasks = [];
    for (let n = 0; n < groups; n++) {
      const pair = browsers.map((b, i) => new Player(b, i === 0, sizes[(n + i) % sizes.length]));
      pairs.push(pair);
      const ready = gate.then(async () => {
        await both(pair, (p) => p.open(true));
        await both(pair, (p, i) => p.rename('測試' + (i ? '橙' : '藍') + (n + 1)));
        await begin(pair);
        console.log('Pair', n + 1, 'started', new Date().toISOString(), checkpoint);
      });
      gate = ready;
      tasks.push(
        ready
          .then(async () => {
            for (let round = 1; round <= rounds; round++) {
              if (round > 1) await begin(pair, 'rematch');
              await playRound(pair, n + 1, round);
            }
          })
          .catch((error) => {
            console.error('Pair', n + 1, 'stopped:', error.message);
            throw error;
          }),
      );
    }
    const results = await Promise.allSettled(tasks);
    for (const result of results) if (result.status === 'rejected') throw result.reason;
    assert.deepEqual(errors, []);
    assert.equal(data.matches.length, groups * rounds);
    data.finished = new Date().toISOString();
    data.wallSeconds = (Date.now() - start) / 1000;
    writeFileSync(checkpoint, JSON.stringify(data, null, 2) + '\n');
    if (record && groups * rounds >= 30)
      writeFileSync('docs/multi-paced.json', JSON.stringify(data, null, 2) + '\n');
    console.log('Paced validation PASS', data.matches.length, data.wallSeconds, data.pace);
    success = true;
  } finally {
    await Promise.all(pairs.flatMap((pair) => pair.map((p) => p.ctx?.close())));
    await Promise.all(browsers.map((b) => b.close()));
    await stop();
    if (success) rmSync(base, { recursive: true, force: true });
  }
}
await run();

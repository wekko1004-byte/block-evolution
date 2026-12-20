// Offline, seeded rule experiments only. This file is never served, loaded
// by production code or connected to the online matchmaking pool.
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dealAudit } from './deal-audit.mjs';
import { RULES, createGame, move, nextTime, advance } from '../server/rules.js';

const args = Object.fromEntries(process.argv.slice(2).map((pair) => pair.split('=')));
const gamesPerPair = Number(args.n || 100);
const seedOffset = Number(args.offset || 0);
assert.ok(Number.isSafeInteger(gamesPerPair) && gamesPerPair > 0);
assert.ok(Number.isSafeInteger(seedOffset) && seedOffset >= 0);
const rules = {
  ...RULES,
  warning: Number(args.warning || RULES.warning),
  spacing: Number(args.spacing || RULES.spacing),
};
const policies = {
  novice: { ms: 3500, noise: 11, risk: 0.45, look: false, miss: 0.27 },
  regular: { ms: 2500, noise: 5, risk: 0.9, look: false, miss: 0.15 },
  careful: { ms: 1800, noise: 1.5, risk: 1.4, look: true, miss: 0.04 },
  fast: { ms: 950, noise: 4, risk: 1, look: true, miss: 0.08 },
};
const scenarios = [
  ['novice', 'novice'],
  ['regular', 'regular'],
  ['careful', 'careful'],
  ['fast', 'fast'],
  ['regular', 'careful'],
];
const thresholds = [10000, 30000, 50000, 100000];
const counts = Array.from({ length: 256 }, (_, i) => i.toString(2).replaceAll('0', '').length);
const potential = [0, 0.1, 0.35, 0.9, 1.8, 3.3, 5, 8, 0];
const risks = [22, 12, 7, 4, 2, 1, 0.5, 0];
function rng(seed) {
  let s = seed;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
}

const catalog = new Map();
function options(piece) {
  const key = String(piece.s);
  if (!catalog.has(key)) {
    const list = [];
    for (let r = 0; r < 8; r++)
      for (let c = 0; c < 8; c++) {
        const rows = Array(8).fill(0);
        if (piece.s.some(([y, x]) => r + y > 7 || c + x > 7)) continue;
        for (const [y, x] of piece.s) rows[r + y] |= 1 << (c + x);
        list.push({ r, c, rows });
      }
    catalog.set(key, list);
  }
  return catalog.get(key);
}
function fits(board, z) {
  for (let i = 0; i < 8; i++) if (board[i] & z.rows[i]) return false;
  return true;
}

function choose(p, policy, random) {
  const mask = p.b.map((row) => row.reduce((acc, v, i) => (v ? acc | (1 << i) : acc), 0));
  const pressure = policy.risk * (p.pending.length ? 2.2 : 0.45);
  const all = [];
  for (const [i, part] of p.parts.entries()) {
    if (!part) continue;
    const others = p.parts.filter((obj, j) => j !== i && obj).map(options);
    for (const z of options(part)) {
      if (!fits(mask, z)) continue;
      const board = mask.slice();
      let clearedRows = 0,
        columns = 255;
      for (let y = 0; y < 8; y++) {
        board[y] |= z.rows[y];
        columns &= board[y];
        if (board[y] === 255) clearedRows++;
      }
      const n = clearedRows + counts[columns];
      const vertical = [0, 0, 0, 0, 0, 0, 0, 0];
      let value = n * 37 + Math.max(0, n - 1) * 15 + part.s.length * 1.2 + random() * policy.noise;
      for (let y = 0; y < 8; y++) {
        board[y] = board[y] === 255 ? 0 : board[y] & ~columns;
        const row = board[y];
        if (!row) continue;
        for (let x = 0; x < 8; x++) vertical[x] += (row >> x) & 1;
        const contacts = counts[row & (row >> 1)] + (y === 0 ? 0 : counts[row & board[y - 1]]);
        value += potential[counts[row]] + 0.75 * contacts - pressure * risks[y];
      }
      for (let x = 0; x < 8; x++) value += potential[vertical[x]];
      if (policy.look && others.length && !others.some((list) => list.some((a) => fits(board, a))))
        value -= 500;
      all.push({ i, r: z.r, c: z.c, value });
    }
  }
  all.sort((a, b) => b.value - a.value);
  assert.ok(all.length);
  const i = random() < policy.miss ? Math.floor(random() * Math.min(5, all.length)) : 0;
  const { i: slot, r, c } = all[i];
  return { i: slot, r, c };
}

const audits = args.audit ? [dealAudit(), dealAudit()] : [];
function run(seed, pair) {
  const game = createGame('model', [{}, {}], seed, 0, rules);
  audits.forEach((a, i) => a.add(game.players[i], true));
  const stats = [0, 1].map(() => ({ at: {}, attacksAfterOpening: 0, countersAfterOpening: 0, risen: 0 }));
  const rand = [rng(seed ^ 0xa70de1), rng(seed ^ 0x56a93f)];
  const clock = [rng(seed ^ 0xa5150c), rng(seed ^ 0xb00b1e)];
  const duration = (i) => Math.round(policies[pair[i]].ms * (0.7 + 0.6 * clock[i]()));
  const turns = [game.start + duration(0), game.start + duration(1)];
  let finish, now;
  while (!finish) {
    const trigger = nextTime(game);
    now = Math.min(...turns, trigger);
    if (now === trigger) {
      const result = advance(game, now, rules);
      for (const event of result.events ?? []) if (event.type === 'rise') stats[event.who].risen++;
      finish = result.finish;
      continue;
    }
    const i = turns[0] === now ? 0 : 1;
    const p = game.players[i];
    const command = { id: game.id, seq: p.moves + 1, ...choose(p, policies[pair[i]], rand[i]) };
    const result = move(game, i, command, now, rules);
    assert.ok(!result.error);
    if (p.moves % 3 === 0) audits[i]?.add(p, false);
    if (p.moves > 1) {
      stats[i].attacksAfterOpening += result.event.attack;
      stats[i].countersAfterOpening += result.event.cancelled;
    }
    for (const threshold of thresholds) {
      if (p.score >= threshold) stats[i].at[threshold] ??= (now - game.start) / 1000;
    }
    finish = result.finish;
    turns[i] += duration(i);
  }
  const players = game.players.map(({ moves, score, lines, maxCombo, attack, cancelled }, i) => ({
    moves,
    score,
    lines,
    maxCombo,
    attack,
    cancelled,
    ...stats[i],
  }));
  return { ...finish, seconds: (now - game.start) / 1000, players };
}

const round = (n) => Math.round(n * 100) / 100;
const avg = (xs) => (xs.length ? round(xs.reduce((a, b) => a + b, 0) / xs.length) : null);
const ratio = (part, total) => (total ? round((100 * part) / total) : null);
function dist(values) {
  const sorted = values.slice().sort((a, b) => a - b);
  const q = (f) => sorted[Math.floor((values.length - 1) * f)];
  return {
    mean: avg(values),
    min: q(0),
    p10: q(0.1),
    p25: q(0.25),
    p50: q(0.5),
    p75: q(0.75),
    p90: q(0.9),
    max: q(1),
  };
}

function summarize(games) {
  const people = games.flatMap((g) => g.players);
  const total = (field) => people.reduce((n, p) => n + p[field], 0);
  const reasons = {};
  for (const g of games) reasons[g.reason] = (reasons[g.reason] || 0) + 1;
  const fields = [
    'moves',
    'lines',
    'maxCombo',
    'attack',
    'cancelled',
    'risen',
    'attacksAfterOpening',
    'countersAfterOpening',
  ];
  return {
    games: games.length,
    seats: people.length,
    seconds: dist(games.map((g) => g.seconds)),
    reasons,
    winsBySeat: [0, 1].map((i) => games.filter((g) => g.winner === i).length),
    score: dist(people.map((p) => p.score)),
    meanPerSeat: Object.fromEntries(fields.map((k) => [k, avg(people.map((p) => p[k]))])),
    gamesWithAttackAfterOpeningPct: ratio(
      games.filter((g) => g.players.some((p) => p.attacksAfterOpening > 0)).length,
      games.length,
    ),
    gamesWithRisesPct: ratio(games.filter((g) => g.players.some((p) => p.risen > 0)).length, games.length),
    counterPct: ratio(total('cancelled'), total('attack')),
    thresholds: thresholds.map((score) => {
      const times = people.map((p) => p.at[score]).filter(Number.isFinite);
      return {
        score,
        count: times.length,
        pct: ratio(times.length, people.length),
        meanSuccessfulSeconds: avg(times),
      };
    }),
  };
}

const all = [];
const cases = {};
for (const pair of scenarios) {
  const runs = Array.from({ length: gamesPerPair }, (_, j) =>
    run((0xc41b025e ^ Math.imul(j + 1 + seedOffset, 0x9e3779b1)) >>> 0, pair),
  );
  const name = pair.join('/');
  cases[name] = summarize(runs);
  all.push(...runs);
  const { seconds, reasons, meanPerSeat, gamesWithRisesPct, counterPct, score, winsBySeat } = cases[name];
  console.log(
    name,
    seconds.mean,
    reasons,
    'score',
    score.mean,
    score.max,
    'attack',
    meanPerSeat.attack,
    'rise %',
    gamesWithRisesPct,
    'counter %',
    counterPct,
    'wins',
    winsBySeat,
  );
}
const report = {
  kind: 'Offline seeded game-rule simulation. Neither browser nor real-player sessions.',
  rulesSHA256: createHash('sha256')
    .update(readFileSync(new URL('../server/rules.js', import.meta.url)))
    .digest('hex'),
  gamesPerPair,
  seedOffset,
  rules,
  policies,
  cases,
  overall: summarize(all),
};
if (args.audit) report.deals = audits.map((a) => a.data);
console.log(JSON.stringify(report.overall));
if (args.out) writeFileSync(args.out, JSON.stringify(report, null, 2) + '\n');

// Seeded virtual-clock comparison. Neither this model nor its test profiles
// are loaded by the server. Only the AI seat calls the actual practice policy.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { RULES, createGame, move, nextTime, advance } from '../server/rules.js';
import { adaptRating, computerDelay, chooseComputer } from '../server/computer.js';
import { choose, policies, rng } from './arena-model.mjs';

const args = Object.fromEntries(process.argv.slice(2).map((s) => s.split('=')));
const samples = Number(args.n || 24),
  offset = Number(args.offset || 0);
const rounds = Number(args.rounds || 20),
  warmup = Number(args.warmup || 8);
assert.ok(
  [samples, rounds, warmup, offset].every(Number.isSafeInteger) &&
    samples > 0 &&
    rounds > warmup &&
    warmup > 0 &&
    offset >= 0,
);
const strategies = {
  relaxed: { ms: 5000, noise: 18, risk: 0.3, look: false, miss: 0.4 },
  ...policies,
};
// Model the 100ms scheduling tick. Player commands may themselves trigger a
// due computer move before the next tick, but cannot displace an expired timer.
function play(seed, policy, rating, calibrated = 0) {
  const rand = rng(seed ^ 0xddc517),
    timing = rng(seed ^ 0x7b77c1),
    bot = rng(seed ^ 0xa13215),
    pace = rng(seed ^ 0x1c170c);
  const g = createGame('trial', [{}, {}], seed, 0);
  const delay = () => Math.round(policy.ms * (0.7 + 0.6 * timing()));
  let humanAt = g.start + delay(),
    aiAt = g.start + computerDelay(rating, pace),
    finish,
    time;
  while (!finish) {
    const due = nextTime(g);
    time = Math.min(due, humanAt, Math.ceil(aiAt / 100) * 100);
    if (time === due) {
      finish = advance(g, time).finish;
      continue;
    }
    const who = aiAt <= time ? 1 : 0;
    const p = g.players[who];
    const choice = who
      ? chooseComputer({ b: p.b, parts: p.parts, pending: p.pending }, rating, bot)
      : choose(p, policy, rand);
    assert.ok(choice);
    const outcome = move(g, who, { ...choice, id: g.id, seq: p.moves + 1 }, time);
    assert.equal(outcome.error, undefined);
    finish = outcome.finish;
    if (who) aiAt = time + computerDelay(rating, pace);
    else humanAt = time + delay();
  }
  const [p, op] = g.players;
  const result = finish.winner === null ? 'draw' : finish.winner === 0 ? 'win' : 'loss';
  const stats = {
    result,
    moves: p.moves,
    lines: p.lines,
    score: p.score,
    duration: time - g.start,
    opScore: op.score,
    opMoves: op.moves,
    reason: finish.reason,
  };
  return { ...stats, rating, next: adaptRating(rating, stats, calibrated) };
}
const round = (n) => Number(n.toFixed(2));
function summary(games) {
  const mean = (k) => round(games.reduce((s, g) => s + g[k], 0) / games.length);
  const wins = games.filter((g) => g.result === 'win').length;
  const draws = games.filter((g) => g.result === 'draw').length;
  return {
    games: games.length,
    wins,
    draws,
    winPct: round((100 * wins) / games.length),
    rating: mean('rating'),
    playerMoves: mean('moves'),
    aiMoves: mean('opMoves'),
    playerScore: mean('score'),
    aiScore: mean('opScore'),
    seconds: round(mean('duration') / 1000),
    reasons: Object.fromEntries(
      [...new Set(games.map((g) => g.reason))].map((k) => [k, games.filter((g) => g.reason === k).length]),
    ),
  };
}
const report = {
  kind: 'Deterministic simulation with test policies. No human, browser or live matchmaking traffic.',
  rules: RULES,
  samples,
  offset,
  rounds,
  warmup,
  results: {},
};
for (const [name, policy] of Object.entries(strategies)) {
  let initial = [],
    early = [],
    late = [],
    fixed = [];
  for (let user = 0; user < samples; user++) {
    let rating = 1000,
      calibrated = 0;
    for (let i = 0; i < rounds; i++) {
      const seed =
        (0xb663ece1 ^ Math.imul(offset + user + 1, 0x9e3779b1) ^ Math.imul(i + 1, 0x7ee91523)) >>> 0;
      const game = play(seed, policy, rating, calibrated);
      if (!i) initial.push(game);
      if (i < warmup) early.push(game);
      else {
        late.push(game);
        fixed.push(play(seed, policy, 1000));
      }
      if (game.moves >= 3 && game.result !== 'draw') calibrated++;
      rating = game.next;
    }
  }
  const data = (report.results[name] = {
    policy,
    first: summary(initial),
    learning: summary(early),
    adaptive: summary(late),
    fixed: summary(fixed),
  });
  console.log(
    name,
    'fixed',
    data.fixed.winPct,
    'learning',
    data.learning.winPct,
    'adaptive',
    data.adaptive.winPct,
    'rating',
    data.adaptive.rating,
    'scores',
    data.adaptive.playerScore,
    data.adaptive.aiScore,
  );
}
if (args.out) writeFileSync(args.out, JSON.stringify(report, null, 2) + '\n');

// Deterministic acceptance model. This chooses among legal board placements
// only. It does not read dealPlan or campaign proofs to make normal decisions.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import * as modern from '../public/solo.js';
import { playHeight } from '../public/lines.js';
import { dealAudit } from './deal-audit.mjs';
import { loadV30 } from './solo-v30.mjs';

const thresholds = [10000, 30000, 50000, 100000];
const args = Object.fromEntries(process.argv.slice(2).map((k) => k.split('=')));
const reference = args.test === 'v30' ? await loadV30() : null;
const {
  RUN,
  campaignPuzzle,
  createGame,
  fresh,
  modeXPCap,
  modeProgress,
  pickRun,
  place,
  risePush,
  settle,
  hasMove,
} = reference || modern;
const n = Math.max(1, Number(args.n || 120));
const start = performance.now();
const audits = {};
const round = (n) => Math.round(n * 100) / 100;
const mean = (values) => (values.length ? round(values.reduce((a, b) => a + b, 0) / values.length) : null);
const rate = (part, total) => round((100 * part) / total);
const countBy = (values) =>
  values.reduce((out, key) => {
    out[key] = (out[key] || 0) + 1;
    return out;
  }, {});
function dist(values) {
  const a = values.slice().sort((x, y) => x - y);
  const quantile = (q) => (a.length ? round(a[Math.floor(q * (a.length - 1))]) : null);
  return {
    mean: mean(a),
    min: quantile(0),
    p10: quantile(0.1),
    p25: quantile(0.25),
    p50: quantile(0.5),
    p75: quantile(0.75),
    p90: quantile(0.9),
    p95: quantile(0.95),
    max: quantile(1),
  };
}
function random(seed) {
  let s = seed >>> 0;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
}
function seedFor(index) {
  return (0x4012fa58 ^ Math.imul(0x9e3779b1, index + 1)) >>> 0;
}

const pop = Array.from({ length: 1 << 12 }, (_, n) => n.toString(2).split('1').length - 1);
const weights = [0, 0.05, 0.3, 0.9, 1.8, 3, 5, 7, 0];
const cache = new Map();
function placements(p, height) {
  const id = height + '/' + (p.id ?? p.s.map(([r, c]) => r * 8 + c).join(','));
  if (cache.has(id)) return cache.get(id);
  const all = [];
  for (let r = 0; r < height; r++)
    for (let c = 0; c < 8; c++) {
      const rows = Array(height).fill(0);
      if (p.s.some(([y, x]) => r + y >= height || c + x > 7)) continue;
      for (const [y, x] of p.s) rows[r + y] |= 1 << (c + x);
      all.push({ r, c, rows });
    }
  cache.set(id, all);
  return all;
}
function legal(board, z) {
  for (let y = 0; y < board.length; y++) if (board[y] & z.rows[y]) return false;
  return true;
}
const policies = {
  novice: { noise: 11, miss: 0.27, rank: 6, think: 3.5, look: false },
  steady: { noise: 5, miss: 0.15, rank: 4, think: 2.5, look: false },
  careful: { noise: 1.5, miss: 0.04, rank: 2, think: 2.0, look: true },
  fast: { noise: 4, miss: 0.08, rank: 3, think: 1.35, look: true },
  forecast: { noise: 4, miss: 0.08, rank: 3, think: 1.35, look: true, forecast: true },
  planner: { noise: 0, miss: 0, rank: 1, think: 2.0, beam: 8 },
};
// Score only cells in the visible playing field. Packed 255 support rows
// still prohibit placement, but give no reward on their own.
function project(B, z, height) {
  const T = B.slice();
  let cols = 255,
    rows = 0;
  for (let y = 0; y < height; y++) {
    T[y] |= z.rows[y];
    cols &= T[y];
    if (T[y] === 255) rows |= 1 << y;
  }
  for (let y = 0; y < height; y++) T[y] = T[y] === 255 ? 0 : T[y] & ~cols;
  const lines = pop[cols] + pop[rows];
  const retreat = Math.min(B.length - height, lines);
  for (let step = 0; step < retreat; step++) {
    T.pop();
    T.unshift(0);
  }
  return { T, cols, rows, lines, nextHeight: height + retreat };
}
// Separate perfect-information stress reference using visible pieces only.
// A bounded beam keeps eight successors, selecting one drop, then replanning
// after every real server-independent move or timed rise.
function plan(g, B, width) {
  const active = g.parts.reduce((a, p, i) => (p ? a | (1 << i) : a), 0);
  const pressure = g.mode === 'speed' || g.riseIn <= 3 ? 2 : g.mode === 'classic' ? 0 : 1;
  let beam = [{ B, active, reward: 0, height: playHeight(g.b) }];
  for (let depth = 0; depth < pop[active]; depth++) {
    const next = [];
    for (const state of beam)
      for (let i = 0; i < 3; i++)
        if (state.active & (1 << i)) {
          for (const z of placements(g.parts[i], B.length)) {
            if (!legal(state.B, z)) continue;
            const { T, lines, nextHeight } = project(state.B, z, state.height);
            const reward = state.reward + lines * 26 + (lines ? 4 : 0);
            let value = reward;
            for (let r = 0; r < nextHeight; r++) {
              const m = T[r];
              if (m) {
                value -= pressure * [34, 14, 6, 3, 2, 1, 0.4, 0][Math.min(r, 7)] * (1 + (8 - pop[m]) / 10);
                value += weights[pop[m]] + pop[m & (m >> 1)];
                if (r) value += pop[m & T[r - 1]];
              }
            }
            const action = state.action || { i, r: z.r, c: z.c };
            next.push({ action, B: T, height: nextHeight, active: state.active ^ (1 << i), reward, value });
          }
        }
    if (!next.length) break;
    next.sort((a, b) => b.value - a.value);
    beam = next.slice(0, width);
  }
  return beam[0].action;
}
function choose(g, policy, rand) {
  const height = playHeight(g.b);
  const B = g.b.map((row) => row.reduce((m, tile, i) => (tile ? m | (1 << i) : m), 0));
  if (policy.beam) return plan(g, B, policy.beam);
  const pressure =
    g.mode === 'classic' && g.riseIn !== undefined
      ? g.riseIn <= 4
        ? 3.5
        : 1.2
      : g.mode === 'speed'
        ? 2.2
        : 0;
  const all = [];
  for (const [i, p] of g.parts.entries()) {
    if (!p) continue;
    for (const z of placements(p, B.length)) {
      if (!legal(B, z)) continue;
      const { T, cols, rows, lines, nextHeight } = project(B, z, height);
      const col = [0, 0, 0, 0, 0, 0, 0, 0];
      let value = 38 * lines + p.s.length * 1.25 + rand() * policy.noise;
      for (let y = 0; y < nextHeight; y++) {
        const m = T[y];
        if (!m) continue;
        for (let x = 0; x < 8; x++) col[x] += (m >> x) & 1;
        value += weights[pop[m]] + pop[m & (m >> 1)] * 0.75;
        value -= pressure * [26, 12, 6, 3, 2, 1, 0.5, 0][Math.min(y, 7)];
      }
      for (let x = 0; x < 8; x++) value += weights[Math.floor((8 * col[x]) / Math.max(8, nextHeight))];
      for (let y = 1; y < nextHeight; y++) value += pop[T[y - 1] & T[y]] * 0.75;
      if (
        policy.look &&
        g.parts.some((v, j) => v && j !== i) &&
        !g.parts.some((v, j) => v && j !== i && placements(v, B.length).some((a) => legal(T, a)))
      )
        value -= 500;
      if (policy.forecast && g.parts.filter(Boolean).length === 1) {
        // On the final drop of a hand, preserve multiple landing options
        // for the two larger pieces that are already visible in the HUD.
        for (const future of g.nextParts) {
          if (future.s.length === 1) continue;
          let room = 0;
          for (const z of placements(future, B.length)) {
            if (legal(T, z) && ++room === 3) break;
          }
          value += room ? room : -12;
        }
      }
      if (g.mode === 'campaign') {
        for (const k of g.targets) if (rows & (1 << (k >> 3)) || cols & (1 << (k % 8))) value += 70;
        if (g.kind === 'cross' && cols && rows) value += 80;
        if (g.kind === 'burst' && lines >= 2) value += 80;
      }
      all.push({ i, r: z.r, c: z.c, value });
    }
  }
  all.sort((a, b) => b.value - a.value);
  assert.ok(all.length > 0, 'stalled live state');
  return rand() < policy.miss ? all[Math.floor(rand() * Math.min(policy.rank, all.length))] : all[0];
}

function simulate(
  mode,
  index,
  { tier = 'steady', level = 1, skills, proof = false, limit = 900, evo = 1, profile = null } = {},
) {
  const seed = seedFor(index);
  const policy = policies[tier];
  const rand = random(seed ^ 0x9aa55c83),
    timing = random(seed ^ 0x2954de1a);
  const p = profile || fresh();
  for (let l = 1; l < evo; l++) p.evoXP += modeProgress(p.evoXP).need;
  const g = createGame(mode, p, level, seed);
  if (!reference && mode === 'speed' && args.rows) {
    // Change only the empty space above the initial floor for a matched-seed
    // height comparison. Policies never consult the opening solution.
    const rows = Number(args.rows);
    assert.ok([8, 10, 11, 12].includes(rows));
    g.b.splice(0, g.b.length - 1, ...Array.from({ length: rows - 1 }, () => Array(8).fill(null)));
  }
  const audit = args.audit && !reference && !proof && !skills ? (audits[mode] ??= dealAudit()) : null;
  audit?.add(g, true);
  let elapsed = mode === 'campaign' ? 3 + timing() * 4 : 0;
  let next = g.riseMs / 1000;
  const milestones = {};
  if (skills) {
    // Isolate a fixed level-3 build under the same engine rules. No draft
    // or other upgrades may confound these matched-seed sandbox runs.
    g.runSkills = Object.fromEntries(skills.map((id) => [id, { level: 3, charge: 0 }]));
  }
  const answer = proof ? campaignPuzzle(level).answer : null;
  function record() {
    for (const target of thresholds)
      if (g.score >= target && !milestones[target]) milestones[target] = round(elapsed);
  }
  while (!g.ended && g.moves < limit) {
    if (g.runPending) {
      if (skills) {
        g.runPending = false;
        g.runOffers = [];
      } else {
        const options = g.runOffers.filter((id) => RUN.some((x) => x.id === id));
        const id = options.length ? options[Math.floor(rand() * options.length)] : g.runOffers[0];
        assert.ok(pickRun(g, id));
        elapsed += 1.8 + timing() * 1.6;
        record();
        if (g.ended) break;
      }
    }
    const wait =
      policy.think * (0.54 + timing() * 0.92) * (mode === 'campaign' ? 1.8 : mode === 'speed' ? 0.8 : 1);
    const due = elapsed + wait;
    if (mode === 'speed')
      while (next <= due && !g.ended) {
        elapsed = next;
        risePush(g);
        record();
        next = elapsed + g.riseMs / 1000;
      }
    if (g.ended) break;
    elapsed = due;
    const { i, r, c } = answer
      ? { i: answer[g.moves][0], r: answer[g.moves][1], c: answer[g.moves][2] }
      : choose(g, policy, rand);
    const roundBefore = g.round;
    const result = place(g, i, r, c);
    if (g.round !== roundBefore) audit?.add(g, false);
    assert.ok(result, 'legal move rejected');
    assert.ok(!g.ended || g.reason !== 'stuck' || !hasMove(g), 'incorrect failure');
    record();
  }
  if (answer) assert.equal(g.reason, 'win', 'proof ' + level + ' failed');
  const reason = g.reason || 'cap';
  const xp = settle(p, g);
  return {
    seed,
    tier,
    level,
    reason,
    moves: g.moves,
    score: g.score,
    lines: g.lines,
    seconds: round(elapsed),
    xp: xp.earned,
    combo: g.maxCombo,
    challenges: g.challengeCount ?? 0,
    rises: g.riseCount,
    uses: g.uses,
    milestones,
    ...(mode === 'campaign' ? { kind: g.kind } : {}),
  };
}

function summarize(runs) {
  const survival = Object.fromEntries(
    [60, 120, 180, 300, 600].map((sec) => [
      sec,
      rate(runs.filter((x) => x.seconds >= sec).length, runs.length),
    ]),
  );
  return {
    runs: runs.length,
    reasons: countBy(runs.map((x) => x.reason)),
    survival,
    seconds: dist(runs.map((x) => x.seconds)),
    score: dist(runs.map((x) => x.score)),
    moves: mean(runs.map((x) => x.moves)),
    lines: mean(runs.map((x) => x.lines)),
    challenges: mean(runs.map((x) => x.challenges)),
    rises: mean(runs.map((x) => x.rises)),
    maxCombo: mean(runs.map((x) => x.combo)),
    xp: mean(runs.map((x) => x.xp)),
    casts: mean(runs.map((x) => Object.values(x.uses).reduce((a, b) => a + b, 0))),
    perSkill: Object.fromEntries(
      RUN.map((x) => [x.id, mean(runs.map((r) => r.uses[x.id] || 0))]).filter(([, n]) => n > 0),
    ),
    scorePerMinute: round(
      (60 * runs.reduce((a, x) => a + x.score, 0)) / runs.reduce((a, x) => a + x.seconds, 0),
    ),
    thresholds: Object.fromEntries(
      thresholds.map((t) => {
        const reached = runs.flatMap((x) => (x.milestones[t] ? [x.milestones[t]] : []));
        return [
          t,
          { count: reached.length, percent: rate(reached.length, runs.length), seconds: mean(reached) },
        ];
      }),
    ),
  };
}

const report = {
  engine:
    reference?.hash ||
    createHash('sha256')
      .update(readFileSync(new URL('../public/solo.js', import.meta.url)))
      .update(readFileSync(new URL('../public/lines.js', import.meta.url)))
      .digest('hex'),
  offset: Number(args.offset || 0),
  speedRows: reference ? 8 : Number(args.rows || modern.SPEED_ROWS),
  seed: '0x4012fa58',
  n,
  modes: {},
  skills: {},
  builds: {},
  xpCap: modeXPCap,
};
const repeat = (fn, count = n) => Array.from({ length: count }, (_, i) => fn(i));
function log(name, summary) {
  const { runs, reasons, seconds, score, survival, casts, challenges, thresholds } = summary;
  console.log(
    name,
    runs,
    reasons,
    'sec',
    seconds.mean,
    'score',
    score.mean,
    'p50',
    score.p50,
    'p90',
    score.p90,
    '180s',
    survival[180],
    'casts',
    casts,
    'challenges',
    challenges,
    'reach%',
    Object.values(thresholds).map((a) => a.percent),
  );
}
const test = args.test || 'all';
if (['all', 'modes', 'v30', 'pair'].includes(test)) {
  for (const mode of ['classic', 'speed', 'evolution']) {
    if (test === 'pair' && mode === 'evolution') continue;
    if (args.only && args.only !== mode) continue;
    const all = [];
    report.modes[mode] = { tiers: {} };
    for (const [j, tier] of ['novice', 'steady', 'careful'].entries()) {
      const trials = repeat((i) => simulate(mode, i + j * 10000 + Number(args.offset || 0), { tier }));
      all.push(...trials);
      const summary = summarize(trials);
      report.modes[mode].tiers[tier] = summary;
      log(mode + ':' + tier, summary);
    }
    const total = summarize(all);
    Object.assign(report.modes[mode], total);
    log(mode, total);
  }
}
if (['all', 'campaign', 'v30'].includes(test) && (!args.only || args.only === 'campaign')) {
  const blind = repeat((i) => simulate('campaign', i, { level: i + 1, tier: 'careful' }), 300);
  const proven = repeat((i) => simulate('campaign', i, { level: i + 1, proof: true }), 300);
  const cumulative = {};
  let score = 0,
    seconds = 0;
  for (const stage of proven) {
    score += stage.score;
    seconds += stage.seconds;
    for (const t of thresholds)
      if (score >= t && !cumulative[t]) cumulative[t] = { level: stage.level, seconds: round(seconds) };
  }
  report.modes.campaign = {
    ...summarize(blind),
    proof: summarize(proven),
    cumulative,
    cumulativeScore: score,
    kinds: countBy(proven.map((x) => x.kind)),
    chapterWins: repeat((n) => blind.slice(n * 30, n * 30 + 30).filter((x) => x.reason === 'win').length, 10),
  };
  log('campaign blind', report.modes.campaign);
  log('campaign proof', report.modes.campaign.proof);
  console.log(report.modes.campaign.kinds, report.modes.campaign.chapterWins);
}
if (['all', 'builds', 'skills'].includes(test)) {
  const groups = {
    control: [],
    precision: ['light', 'trim', 'spin'],
    score: ['bonus', 'heavy', 'dual'],
    chain: ['guard', 'bonus', 'resonance'],
    rescue: ['undo', 'edge', 'gap'],
    reshape: ['mirror', 'forge', 'reroll'],
    movement: ['shift', 'slide', 'gravity'],
    resonancePair: ['heavy', 'light'],
  };
  const runSet = (label, ids) => {
    const runs = repeat((i) => simulate('evolution', i, { skills: ids, evo: 100, limit: 360 }));
    const summary = summarize(runs);
    log(label, summary);
    return summary;
  };
  if (test !== 'skills') {
    for (const [name, ids] of Object.entries(groups)) report.builds[name] = { ids, ...runSet(name, ids) };
    for (const evo of [10, 35, 60, 100]) {
      const summary = summarize(repeat((i) => simulate('evolution', i + 10000, { evo })));
      log('evo' + evo, summary);
      report.builds['level' + evo] = summary;
    }
  }
  if (test !== 'builds') {
    for (const x of RUN) {
      const ids = x.id === 'resonance' ? ['resonance', 'heavy', 'light'] : [x.id];
      report.skills[x.id] = { ids, ...runSet(x.id, ids) };
    }
  }
}
if (test === 'forecast') {
  for (const tier of ['fast', 'forecast']) {
    const summary = summarize(repeat((i) => simulate('speed', i + 40000, { tier, limit: 1500 })));
    report.modes[tier] = summary;
    log('speed:' + tier, summary);
  }
}
if (test === 'planner') {
  for (const mode of ['classic', 'speed']) {
    const summary = summarize(repeat((i) => simulate(mode, i + 30000, { tier: 'planner', limit: 1500 })));
    report.modes[mode] = summary;
    log(mode + ':planner', summary);
  }
}
if (test === 'career') {
  const levels = [2, 5, 10, 20, 35, 60, 78, 100];
  const cohorts = repeat((j) => {
    const p = fresh(),
      reached = {};
    let seconds = 0,
      games = 0;
    while (games < 320 && p.evoXP < modeXPCap) {
      const result = simulate('evolution', 50000 + 500 * j + games, { profile: p });
      games++;
      seconds += result.seconds;
      for (const l of levels)
        if (!reached[l] && modeProgress(p.evoXP).level >= l) reached[l] = { games, hours: seconds / 3600 };
    }
    return { games, reached, levels: p.levels };
  });
  report.career = Object.fromEntries(
    levels.map((l) => {
      const values = cohorts.map((x) => x.reached[l]).filter(Boolean);
      return [
        l,
        {
          count: values.length,
          games: dist(values.map((x) => x.games)),
          hours: dist(values.map((x) => x.hours)),
        },
      ];
    }),
  );
  report.totalGames = cohorts.reduce((a, x) => a + x.games, 0);
  console.log('career', report.career, 'games', report.totalGames);
}
if (args.audit) report.deals = Object.fromEntries(Object.entries(audits).map(([mode, a]) => [mode, a.data]));
console.log('simulation wall time s', round((performance.now() - start) / 1000));
if (args.out) writeFileSync(args.out, JSON.stringify(report, null, 2) + '\n');

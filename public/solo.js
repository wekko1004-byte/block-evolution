// Shared deterministic single-player rules. No DOM, clocks, or network access
// during moves. The caller owns the speed clock, pause and visual effects.
import { full, playHeight, WALL } from './lines.js';
export { full };
export const COLORS = ['#169bf4', '#ab43ee', '#ffc53a', '#f24767', '#42cb62', '#ff9728'];
Object.freeze(COLORS);
const MODES = ['classic', 'evolution', 'speed', 'campaign'];
const BASE = [
  ['1'],
  ['11'],
  ['111'],
  ['11', '11'],
  ['10', '11'],
  ['1111'],
  ['111', '010'],
  ['110', '011'],
  ['011', '110'],
  ['111', '111'],
  ['11111'],
  ['100', '100', '111'],
  ['111', '111', '111'],
];
export const SPEED_ROWS = 12;
const blank = (height = 8) => Array.from({ length: height }, () => Array(8).fill(null));
const clone = (B) => B.map((row) => row.slice());
const rand = (g) => (g.seed = (Math.imul(g.seed, 1664525) + 1013904223) >>> 0) / 4294967296;
const pick = (g, a) => a[Math.floor(rand(g) * a.length)];
function shuffle(g, a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand(g) * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function norm(s) {
  const y = Math.min(...s.map((v) => v[0])),
    x = Math.min(...s.map((v) => v[1]));
  return s.map(([r, c]) => [r - y, c - x]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
}
const rotate = (s) => norm(s.map(([r, c]) => [c, -r]));
const key = (s) => s.map(([r, c]) => r * 8 + c).join(',');
const shapes = [],
  byKey = new Map(),
  spots = [];
// Preserve V30 shape indices. Store all placement masks outside the game
// state so serialization stays small and checking legal moves allocates little.
for (const [type, pattern] of BASE.entries()) {
  let s = pattern.flatMap((row, r) => [...row].flatMap((v, c) => (v === '1' ? [[r, c]] : [])));
  for (let n = 0; n < 4; n++, s = rotate(s)) {
    if (byKey.has(key(s))) continue;
    const id = shapes.length;
    byKey.set(key(s), id);
    for (const cell of s) Object.freeze(cell);
    shapes.push({ id, s: Object.freeze(s), type });
    const poses = [],
      h = Math.max(...s.map((a) => a[0])) + 1,
      w = Math.max(...s.map((a) => a[1])) + 1;
    for (let r = 0; r <= 8 - h; r++)
      for (let c = 0; c <= 8 - w; c++) {
        const mask = Array(h).fill(0);
        for (const [y, x] of s) mask[y] |= 1 << (c + x);
        poses.push({ r, c, mask });
      }
    spots.push(poses);
  }
}
function piece(g, id, color = pick(g, COLORS)) {
  return { id, s: shapes[id].s, c: color, color };
}

export function fits(p, r, c, B) {
  return (
    !!p &&
    Number.isInteger(r) &&
    Number.isInteger(c) &&
    r >= 0 &&
    c >= 0 &&
    p.s.every(([y, x]) => r + y < B.length && c + x < 8 && !B[r + y][c + x])
  );
}

function clear(B, f) {
  const erased = [];
  for (const r of f.rows)
    for (let c = 0; c < 8; c++) {
      B[r][c] = null;
      erased.push(8 * r + c);
    }
  const height = playHeight(B);
  for (const c of f.cols)
    for (let r = 0; r < height; r++)
      if (B[r][c]) {
        B[r][c] = null;
        erased.push(8 * r + c);
      }
  return erased;
}

const pop = Array.from({ length: 256 }, (_, n) => {
  let count = 0;
  for (; n; n &= n - 1) count++;
  return count;
});
const rowMask = (row) => row.reduce((m, tile, x) => m | (tile ? 1 << x : 0), 0);
const masks = (B) => B.map(rowMask);
const count = (M) => M.reduce((a, m) => a + pop[m], 0);
function legal(M, pose) {
  for (let y = 0; y < pose.mask.length; y++) if (M[pose.r + y] & pose.mask[y]) return false;
  return true;
}

export function hasMove(g) {
  // Speed is taller than the 8×8 solver. Check the entire playable field,
  // including low pockets that would be outside the standard pose catalogue.
  if (g.mode === 'speed') {
    const height = playHeight(g.b);
    for (const part of g.parts) {
      if (!part) continue;
      for (let r = 0; r < height; r++) for (let c = 0; c < 8; c++) if (fits(part, r, c, g.b)) return true;
    }
    return false;
  }
  const M = masks(g.b);
  return g.parts.some((p) => p && spots[p.id ?? byKey.get(key(p.s))]?.some((z) => legal(M, z)));
}

// Reuse scratch storage during the thousands of placements examined for a
// hand. The packed result is a row mask followed by a column mask.
function project(M, z, out) {
  let cols = 255,
    rows = 0;
  for (let y = 0; y < 8; y++) out[y] = M[y];
  for (let y = 0; y < z.mask.length; y++) out[z.r + y] |= z.mask[y];
  for (let y = 0; y < 8; y++) {
    cols &= out[y];
    if (out[y] === 255) rows |= 1 << y;
  }
  if (rows || cols) for (let y = 0; y < 8; y++) out[y] = out[y] === 255 ? 0 : out[y] & ~cols;
  return (rows << 8) | cols;
}

function moveMasks(M, z) {
  const out = Array(8);
  const mask = project(M, z, out),
    rows = mask >> 8,
    cols = mask & 255;
  return { out, n: pop[rows] + pop[cols], rows, cols };
}

// Lower occupancy and contiguous holes give future pieces somewhere to go.
function quality(M) {
  let score = 0;
  for (let r = 0; r < 8; r++) {
    const m = M[r];
    if (!m) continue;
    const empty = 255 ^ m;
    const adj = (empty << 1) | (empty >> 1) | (r ? 255 ^ M[r - 1] : 0) | (r < 7 ? 255 ^ M[r + 1] : 0);
    score -= pop[m] + pop[empty & ~adj] * 4;
    score += Math.max(0, pop[m] - 4) * 1.5;
  }
  return score;
}

function strongest(M, id) {
  let best = null,
    value = -Infinity,
    options = 0;
  const out = Array(8);
  for (const z of spots[id]) {
    if (!legal(M, z)) continue;
    options++;
    const mask = project(M, z, out);
    const candidate = 28 * (pop[mask >> 8] + pop[mask & 255]) + quality(out);
    if (candidate > value) {
      best = z;
      value = candidate;
    }
  }
  return best && { ...moveMasks(M, best), ...best, id, value, options };
}

// Follow the suggested ordering on a scratch board, including all line clears.
function verifyPlan(M, parts, plan) {
  let n = 0;
  for (const [i, r, c] of plan) {
    const z = spots[parts[i].id].find((a) => a.r === r && a.c === c);
    if (!z || !legal(M, z)) return null;
    const v = moveMasks(M, z);
    M = v.out;
    n += v.n;
  }
  return n;
}

// Every trio spans a full bottom row and contains a horizontal option
// so an idle speed game only ends when the floor reaches the ceiling.
function opening(g) {
  const ids = pick(g, [
    [5, 3, 24],
    [1, 5, 10],
    [6, 3, 24],
    [10, 5, 6],
    [14, 3, 1],
    [27, 3, 9],
    [6, 10, 9],
    [22, 2, 6],
    [4, 14, 10],
    [10, 3, 2],
    [27, 1, 14],
    [22, 5, 2],
  ]);
  const order = shuffle(g, [0, 1, 2]);
  const palette = shuffle(g, COLORS.slice());
  g.parts = order.map((i) => piece(g, ids[i], palette[i]));
  let offset = 0;
  g.dealPlan = ids.map((id, index) => {
    const s = shapes[id].s;
    const corner = [order.indexOf(index), 7 - Math.max(...s.map((a) => a[0])), offset];
    offset += 1 + Math.max(...s.map((a) => a[1]));
    return corner;
  });
  // The opening is solved on the standard board, then aligned above the first locked layer.
  g.dealClears = verifyPlan(g.mode === 'speed' ? Array(8).fill(0) : masks(g.b), g.parts, g.dealPlan);
}

// One small piece gives every new speed hand a legal starting point. Commit
// the whole next hand before showing it. Playing or moving the floor never
// changes the order, colours or orientation of the announced pieces.
const speedShapes = shapes.filter(({ s }) => s.length >= 3 && s.length <= 6);
const dominoes = shapes.filter(({ type }) => type === 1);
const speedBasics = shapes.filter(({ type }) => [1, 2, 3, 5, 10].includes(type));
function speedHand(g) {
  // Decide pressure at forecast time, never after a player starts planning.
  // Keep a safety single. Vary both other pieces even across adjacent hands.
  const free = playHeight(g.b);
  const tight = free <= 6 || g.b[1].some(Boolean);
  const freshShape = (shape) => !g.parts.some((p) => p.id === shape.id);
  const small = dominoes.filter(freshShape);
  const basics = speedBasics.filter((shape) => freshShape(shape) && (!tight || shape.s.length <= 3));
  const a = pick(g, small.length && rand(g) < (tight ? 0.75 : 0.32) ? small : basics);
  const choices = speedShapes.filter(
    (shape) => shape.type !== a.type && freshShape(shape) && shape.s.length + a.s.length <= 10,
  );
  const easy = choices.filter((shape) => shape.s.length <= 4 && shape.s.every(([y]) => y < 2));
  const b = pick(g, tight && easy.length ? easy : choices);
  const colors = shuffle(g, COLORS.slice());
  return shuffle(g, [piece(g, 0, colors[0]), piece(g, a.id, colors[1]), piece(g, b.id, colors[2])]);
}

function deal(g) {
  g.round++;
  if (g.mode === 'speed') {
    if (g.round === 1) {
      opening(g);
      for (const step of g.dealPlan) step[1] += playHeight(g.b) - 8;
    } else {
      g.parts = g.nextParts;
      g.dealPlan = [];
    }
    g.nextParts = speedHand(g);
    return;
  }
  if (g.round === 1) {
    opening(g);
    g.previousShapes = g.parts.map((p) => p.id);
    return;
  }
  const M0 = masks(g.b);
  const difficulty = Math.min(1, Math.max(0, (g.round - 3) / 35));
  let M = M0;
  const plan = [],
    parts = [];
  for (let step = 0; step < 3; step++) {
    const opts = [];
    const usedLarge = parts.some((p) => p.s.length >= 6);
    const overlaps = parts.some((p) => g.previousShapes.includes(p.id));
    // Avoid a run of bulky hands during the opening and when space is tight.
    const needSmall =
      step === 2 &&
      !parts.some((p) => p.s.length <= 3) &&
      (g.round <= 6 ||
        count(M0) >= 34 ||
        (g.mode === 'classic' && !g.previousShapes.some((id) => shapes[id].s.length <= 3)));
    for (const shape of shapes) {
      const size = shape.s.length;
      if (
        (size === 9 && (g.round <= 4 || g.previousShapes.includes(shape.id))) ||
        (size >= 6 && usedLarge) ||
        (needSmall && size > 3)
      )
        continue;
      const v = strongest(M, shape.id);
      if (!v) continue;
      let score = v.value + Math.min(5, size) * 2;
      if (overlaps && g.previousShapes.includes(shape.id)) score -= 15;
      if (size === 1 && count(M) < 35) score -= 22;
      score += Math.log2(v.options + 1) * (2.2 - 3.5 * difficulty);
      if (size >= 6) score += -5 + 13 * difficulty;
      v.score = score;
      opts.push(v);
    }
    opts.sort((a, b) => b.score - a.score);
    const breadth = count(M) > 40 ? 4 : Math.floor(6 + 8 * difficulty);
    // On a nearly full field, a repeated shape can be the only legal choice.
    const distinct = opts.filter((v) => !parts.some((p) => p.id === v.id));
    const v = pick(g, (distinct.length ? distinct : opts).slice(0, breadth));
    parts.push(piece(g, v.id));
    plan.push([step, v.r, v.c]);
    M = v.out;
  }
  const order = shuffle(g, [0, 1, 2]);
  g.parts = order.map((i) => parts[i]);
  g.previousShapes = g.parts.map((p) => p.id);
  g.dealPlan = plan.map(([i, r, c]) => [order.indexOf(i), r, c]);
  g.dealClears = verifyPlan(M0, g.parts, g.dealPlan);
}

function pace(g) {
  // Even in a long, high-scoring game each new timer gives at least five seconds.
  g.riseMs = Math.max(5000, 12000 - 310 * g.riseCount - Math.floor(g.score / 5000) * 250);
}

function finish(g, reason) {
  g.ended = true;
  g.reason = reason;
  g.runPending = false;
}

function checkMove(g) {
  if (g.ended || hasMove(g)) return;
  if (g.mode === 'speed' && playHeight(g.b)) {
    // A relief tile occupies an already spent slot. Never substitute a piece
    // in either hand. All new hands carry a single, so a slot must be free.
    const i = g.parts.findIndex((p) => !p);
    if (i >= 0) {
      g.parts[i] = piece(g, 0, COLORS[2]);
      g.helpUsed = g.moves;
      return;
    }
  }
  if (g.mode === 'evolution' && g.round <= 4 && !g.helpUsed) {
    const i = g.parts.findIndex(Boolean);
    if (i >= 0 && count(masks(g.b)) < 64) {
      g.parts[i] = piece(g, 0, g.parts[i].color);
      g.helpUsed = g.moves;
      return;
    }
  }
  finish(g, 'stuck');
}

// Only the timer can raise the floor. No line search, scoring, combo change
// or redraw of a queued hand on this path, even at the ceiling.
export function risePush(g) {
  if (g.mode !== 'speed' || g.ended) return { lost: g.reason === 'top', raised: false };
  if (g.b[0].some(Boolean)) {
    finish(g, 'top');
    return { lost: true, raised: false };
  }
  g.b.shift();
  g.b.push(Array(8).fill(WALL));
  g.riseCount++;
  pace(g);
  if (g.b[0].some(Boolean)) finish(g, 'top');
  else checkMove(g);
  return { lost: g.reason === 'top', raised: true };
}

// Lower the entire surviving field without applying gravity to individual
// gems. Excess clears score normally but cannot prepay the next rise.
function lowerFloor(g, lines) {
  const retreat = Math.min(lines, g.b.length - playHeight(g.b));
  for (let i = 0; i < retreat; i++) {
    g.b.pop();
    g.b.unshift(Array(8).fill(null));
  }
  return retreat;
}

// Evolution. Base unlock levels match V30. Delayed abilities hold their
// energy when no useful target exists. Automatic clears never charge skills.
export const RUN = [
  ['light', '雷擊', 1, 14, (l) => '移除 ' + (1 + Math.floor(l / 2)) + ' 格，優先打開空間'],
  ['bonus', '黃金時刻', 1, 15, (l) => '下次消除得分 +' + (30 + 15 * l) + '%'],
  ['guard', '連擊守護', 1, 17, (l) => '連擊額外保留 ' + (l >= 4 ? 2 : 1) + ' 手'],
  ['reroll', '命運重構', 2, 23, (l) => '重抽 ' + (l >= 4 ? 2 : 1) + ' 塊，優先能消除的形狀'],
  ['heavy', '巨塊契約', 3, 12, (l) => '下個 4 格以上方塊 +' + (50 + 15 * l) + ' 分'],
  ['spin', '空間旋轉', 5, 13, (l) => '旋轉 ' + (l >= 4 ? 2 : 1) + ' 塊，增加落點'],
  ['trim', '方塊修整', 7, 16, (l) => '為 ' + (l >= 4 ? 2 : 1) + ' 塊各削去一格，每塊 +25 分'],
  ['gap', '缺口補全', 10, 22, (l) => '補滿缺 ' + (l >= 4 ? 2 : 1) + ' 格的線，每線 +60 分'],
  ['resonance', '能量共鳴', 12, 22, (l) => '其他技能充能 +' + (l >= 4 ? 3 : 2)],
  ['dual', '多線契約', 14, 15, (l) => '多消每線 +' + (55 + 12 * l) + ' 分，3 次單消補分'],
  ['mirror', '鏡像反轉', 19, 12, (l) => '翻轉 ' + (l >= 4 ? 2 : 1) + ' 塊，每塊 +25 分'],
  ['edge', '邊界剝離', 26, 18, (l) => '移除四邊 ' + (2 + Math.floor(l / 2)) + ' 格，每格 +20 分'],
  ['forge', '形狀鍛造', 35, 17, (l) => '同格數重塑 ' + (l >= 4 ? 2 : 1) + ' 塊'],
  ['shift', '空間位移', 46, 19, (l) => '搬移' + (l >= 3 ? '含斜角' : '相鄰') + '一格，每線 +75 分'],
  ['slide', '行列平移', 60, 16, (l) => '平移行列 +45 分，每線 +' + (55 + 5 * l) + ' 分'],
  ['undo', '時間庇護', 78, 48, (l) => '卡住時換成單格 +' + 20 * l + ' 分，後續充能成本遞增'],
  ['gravity', '終極進化', 100, 48, (l) => '重力下落，每線 +' + (60 + 15 * l) + ' 分'],
].map(([id, name, unlock, cost, desc]) => ({
  id,
  name,
  unlock,
  cost,
  desc,
  rarity: unlock === 100 ? 4 : unlock >= 60 ? 3 : unlock >= 19 ? 2 : unlock >= 5 ? 1 : 0,
}));
const cards = [
  ...RUN,
  { id: 'score', name: '星光獎勵', desc: () => '立即獲得 180 分', cost: 0, rarity: 0 },
  { id: 'charge', name: '能量脈衝', desc: () => '所有技能充能 +4', cost: 0, rarity: 0 },
  { id: 'relief', name: '掃除障礙', desc: () => '立刻清理 2 格', cost: 0, rarity: 0 },
];
export const runDef = (id) => cards.find((x) => x.id === id);
export const runSlots = (level) => Math.min(8, 3 + Math.floor((level - 1) / 4));
export const xpNeed = (level) => Math.min(45, 12 + Math.floor((level - 1) * 2.5));
export const chargeNeed = (g, id, level = g.runSkills[id]?.level || 1) =>
  Math.max(8, runDef(id).cost - (level - 1)) + (id === 'undo' ? 75 * (g.uses.undo || 0) : 0);
export const masteryThresholds = [0, 20, 60, 140, 300];

function offer(g) {
  const owned = Object.keys(g.runSkills),
    draft = g.draft;
  const choices = RUN.filter(
    (x) =>
      x.unlock <= g.modeLevel &&
      (owned.length || x.id !== 'resonance') &&
      (g.runSkills[x.id] ? g.runSkills[x.id].level < 5 : owned.length < runSlots(g.runLevel)),
  );
  const upgrades = choices.filter((x) => g.runSkills[x.id]);
  const unlocks = choices.filter((x) => !g.runSkills[x.id]);
  const ids = [];
  // Give a new run a choice between space management and extra points.
  // Resonance needs a partner and enters the pool on subsequent drafts.
  if (!owned.length && choices.length > 3) {
    const scoring = ['bonus', 'guard', 'dual', 'heavy'];
    ids.push(
      pick(
        draft,
        choices.filter((x) => scoring.includes(x.id)),
      ).id,
      pick(
        draft,
        choices.filter((x) => !scoring.includes(x.id)),
      ).id,
    );
  }
  if (upgrades.length && unlocks.length) ids.push(pick(draft, upgrades).id, pick(draft, unlocks).id);
  for (const item of shuffle(draft, choices)) {
    if (ids.length >= 3) break;
    if (!ids.includes(item.id)) ids.push(item.id);
  }
  for (const id of ['score', 'charge', 'relief']) if (ids.length < 3) ids.push(id);
  g.runOffers = shuffle(draft, ids);
  g.runPending = true;
}

export function pickRun(g, id) {
  if (g.ended || !g.runPending || !g.runOffers.includes(id)) return false;
  if (id === 'score') g.score += 180;
  else if (id === 'charge') {
    for (const [k, v] of Object.entries(g.runSkills)) {
      v.charge = Math.min(chargeNeed(g, k), v.charge + 4);
    }
  } else if (id === 'relief') removeCells(g, 2, false);
  else if (g.runSkills[id]) {
    const v = g.runSkills[id];
    v.level++;
    v.charge = Math.min(v.charge, chargeNeed(g, id));
  } else {
    g.runSkills[id] = { level: 1, charge: Math.max(0, (g.levels[id] || 1) - 1) };
  }
  g.runPicks++;
  g.runPending = false;
  g.runOffers = [];
  return true;
}

function removeCells(g, n, edge) {
  const erased = [],
    M = masks(g.b);
  for (let k = 0; k < n; k++) {
    const rescue = !hasMove(g);
    let best = null;
    for (let r = 0; r < 8; r++)
      for (let c = 0; c < 8; c++) {
        if (!g.b[r][c] || (edge && r !== 0 && r !== 7 && c !== 0 && c !== 7)) continue;
        M[r] ^= 1 << c;
        let value = quality(M);
        if (rescue && g.parts.some((p) => p && spots[p.id].some((z) => legal(M, z)))) value += 60;
        M[r] ^= 1 << c;
        if (!best || value > best.value) best = { r, c, value };
      }
    if (!best) break;
    g.b[best.r][best.c] = null;
    M[best.r] ^= 1 << best.c;
    erased.push(8 * best.r + best.c);
  }
  return erased;
}

// Precompute real shape alternatives. The same tile may not change twice
// in a single activation, including a level 4+ two-piece transformation.
const variations = shapes.map(({ id, s }) => {
  const lookup = (a) =>
    [...new Set(a.map((t) => byKey.get(key(t))))].filter((i) => i !== id && i !== undefined);
  const one = rotate(s),
    two = rotate(one);
  return {
    spin: lookup([one, two, rotate(two)]),
    trim: s.length < 3 ? [] : lookup(s.map((_, i) => norm(s.filter((_, j) => j !== i)))),
    mirror: lookup([norm(s.map(([y, x]) => [y, -x])), norm(s.map(([y, x]) => [-y, x]))]),
    forge: shapes.filter((z) => z.s.length === s.length && z.id !== id).map((z) => z.id),
    reroll: shapes.filter((z) => z.s.length >= 2 && z.s.length <= 4 && z.id !== id).map((z) => z.id),
  };
});

function transform(g, id, level) {
  const M = masks(g.b),
    cache = new Map(),
    candidates = [];
  const value = (shapeId) => {
    if (!cache.has(shapeId)) {
      const v = strongest(M, shapeId);
      cache.set(shapeId, v ? v.value + Math.log2(v.options + 1) * 3 : -1000);
    }
    return cache.get(shapeId);
  };
  for (const [i, p] of g.parts.entries())
    if (p) {
      const base = value(p.id);
      let best = null;
      for (const next of variations[p.id][id]) {
        const gain = value(next) - base;
        if (gain > 1 && (!best || gain > best.gain)) best = { i, next, gain };
      }
      if (best) candidates.push(best);
    }
  candidates.sort((a, b) => b.gain - a.gain);
  const changed = candidates.slice(0, level >= 4 ? 2 : 1);
  for (const { i, next } of changed) g.parts[i] = piece(g, next, g.parts[i].color);
  if (id === 'mirror' || id === 'trim') g.score += changed.length * 25;
  return changed.length > 0;
}

function rearrange(g, id, level) {
  const B = g.b,
    base = quality(masks(B));
  const sliding = id === 'slide';
  function room(M) {
    let usable = 0,
      options = 0;
    for (const p of g.parts)
      if (p) {
        const start = options;
        for (const z of spots[p.id]) if (legal(M, z)) options++;
        if (start !== options) usable++;
      }
    return { usable, options };
  }
  const old = sliding && room(masks(B));
  let best = null;
  function consider(T) {
    const f = full(T);
    if (!sliding && !f.n) return;
    const erased = clear(T, f);
    const M = masks(T);
    let score = quality(M) + 30 * f.n;
    if (sliding) {
      const next = room(M);
      if (next.usable < old.usable) return;
      if (!f.n && next.usable === old.usable && (old.options > 7 || next.options < old.options + 4)) return;
      score += 16 * (next.usable - old.usable) + Math.min(8, next.options - old.options);
    }
    if (score > base + 2 && (!best || score > best.score)) best = { T, f, erased, score };
  }
  if (sliding) {
    for (let i = 0; i < 8; i++)
      for (const horizontal of [true, false])
        for (const delta of [-1, 1]) {
          const cells = horizontal ? B[i] : B.map((row) => row[i]);
          if (!cells.some(Boolean) || cells[delta > 0 ? 7 : 0]) continue;
          const T = clone(B);
          for (let j = 0; j < 8; j++) {
            const tile = cells[j - delta] || null;
            if (horizontal) T[i][j] = tile;
            else T[j][i] = tile;
          }
          consider(T);
        }
  } else {
    for (let r = 0; r < 8; r++)
      for (let c = 0; c < 8; c++)
        if (B[r][c]) {
          for (let y = Math.max(0, r - 1); y <= Math.min(7, r + 1); y++) {
            for (let x = Math.max(0, c - 1); x <= Math.min(7, c + 1); x++) {
              if (B[y][x] || (level < 3 && x !== c && y !== r)) continue;
              const T = clone(B);
              T[y][x] = T[r][c];
              T[r][c] = null;
              consider(T);
            }
          }
        }
  }
  if (!best) return null;
  g.b = best.T;
  g.lines += best.f.n;
  g.score += best.f.n * (sliding ? 55 + 5 * level : 75) + (sliding ? 45 : 0);
  return best.erased;
}

function fillGap(g, level) {
  let best = null;
  for (let i = 0; i < 8; i++)
    for (let axis = 0; axis < 2; axis++) {
      const holes = [];
      for (let j = 0; j < 8; j++) {
        const r = axis ? j : i,
          c = axis ? i : j;
        if (!g.b[r][c]) holes.push([r, c]);
      }
      if (holes.length && holes.length <= (level >= 4 ? 2 : 1) && (!best || holes.length < best.length))
        best = holes;
    }
  if (!best) return null;
  for (const [r, c] of best) g.b[r][c] = COLORS[2];
  const f = full(g.b);
  g.score += f.n * 60;
  g.lines += f.n;
  return clear(g.b, f);
}

function gravity(g, level) {
  const B = clone(g.b);
  for (let c = 0; c < 8; c++) {
    let to = 7;
    for (let r = 7; r >= 0; r--) if (B[r][c]) B[to--][c] = B[r][c];
    while (to >= 0) B[to--][c] = null;
  }
  const f = full(B);
  if (!f.n) return null;
  g.b = B;
  g.lines += f.n;
  g.score += f.n * (60 + 15 * level);
  return clear(B, f);
}

function fire(g, id, level) {
  switch (id) {
    case 'light':
    case 'edge': {
      const edge = id === 'edge';
      if (count(masks(g.b)) < (edge ? 22 : 18) && hasMove(g)) return null;
      const erased = removeCells(g, (edge ? 2 : 1) + Math.floor(level / 2), edge);
      if (edge) g.score += erased.length * 20;
      return erased.length ? erased : null;
    }
    case 'bonus':
      if (g.bonus) return null;
      g.bonus = 30 + 15 * level;
      break;
    case 'guard':
      if (g.guard) return null;
      g.guard = level >= 4 ? 2 : 1;
      break;
    case 'heavy':
      if (g.heavy) return null;
      g.heavy = 50 + 15 * level;
      break;
    case 'dual':
      if (g.dual) return null;
      g.dual = 55 + 12 * level;
      g.dualWait = 0;
      break;
    case 'gap':
      return fillGap(g, level);
    case 'shift':
    case 'slide':
      return rearrange(g, id, level);
    case 'gravity':
      return gravity(g, level);
    case 'resonance': {
      let charged = false;
      for (const [k, v] of Object.entries(g.runSkills)) {
        if (k === id || v.charge >= chargeNeed(g, k)) continue;
        v.charge = Math.min(chargeNeed(g, k), v.charge + (level >= 4 ? 3 : 2));
        charged = true;
      }
      if (!charged) return null;
      break;
    }
    case 'undo': {
      if (hasMove(g)) return null;
      const i = g.parts.findIndex(Boolean);
      if (i < 0) return null;
      g.parts[i] = piece(g, 0, g.parts[i].color);
      g.score += 20 * level;
      break;
    }
    default:
      if (!transform(g, id, level)) return null;
  }
  return [];
}

// A skill may move gems or change a shape just as three new pieces arrive.
// Keep the old route if possible, otherwise try all three-piece orders. This
// search is only needed if a skill invalidates the deal, never during a drag.
function refreshPlan(g) {
  const M = masks(g.b);
  const clears = verifyPlan(M, g.parts, g.dealPlan);
  if (clears !== null) {
    g.dealClears = clears;
    return true;
  }
  const plan = [];
  const slots = [0, 1, 2].sort((a, b) => g.parts[b].s.length - g.parts[a].s.length);
  function find(board, remaining, lines) {
    for (const i of slots) {
      if (!(remaining & (1 << i))) continue;
      const rest = remaining ^ (1 << i);
      for (const z of spots[g.parts[i].id]) {
        if (!legal(board, z)) continue;
        const move = moveMasks(board, z);
        plan.push([i, z.r, z.c]);
        if (!rest) {
          g.dealPlan = plan;
          g.dealClears = lines + move.n;
          return true;
        }
        if (find(move.out, rest, lines + move.n)) return true;
        plan.pop();
      }
    }
    return false;
  }
  return find(M, 7, 0);
}

const changesField = new Set([
  'light',
  'edge',
  'gap',
  'shift',
  'slide',
  'gravity',
  'spin',
  'trim',
  'forge',
  'reroll',
  'mirror',
]);
function useSkill(g, id, level) {
  if (!changesField.has(id) || !g.parts.every(Boolean)) return fire(g, id, level);
  const candidate = { ...g, b: clone(g.b), parts: g.parts.slice() };
  const erased = fire(candidate, id, level);
  // Postpone the activation and keep its full charge if it would strand the player.
  if (erased === null || !refreshPlan(candidate)) return null;
  Object.assign(g, candidate);
  return erased;
}

function advance(g, n) {
  const earned = 1 + 2 * n,
    effects = [];
  const ids = Object.keys(g.runSkills);
  for (const id of ids) {
    const v = g.runSkills[id];
    v.charge = Math.min(chargeNeed(g, id), v.charge + earned);
  }
  // Shared charge goes first, rescue last, irrespective of selection order.
  for (const id of ['resonance', ...ids.filter((k) => k !== 'resonance' && k !== 'undo'), 'undo']) {
    const v = g.runSkills[id];
    if (!v || v.charge < chargeNeed(g, id)) continue;
    const erased = useSkill(g, id, v.level);
    if (erased === null) continue;
    v.charge = 0;
    g.used++;
    g.uses[id] = (g.uses[id] || 0) + 1;
    effects.push({ id, erased });
  }
  g.xp += earned;
  if (g.xp >= xpNeed(g.runLevel)) {
    g.xp -= xpNeed(g.runLevel);
    g.runLevel++;
    offer(g);
  }
  return effects;
}

// Puzzle book. Board masks, three shapes and a replayable proof are embedded
// at build time. See tests/solo-campaign.mjs for generation and verification.
export function campaignPuzzle(level = 1) {
  level = Math.max(1, Math.min(300, Math.floor(level) || 1));
  const [M, ids, proof, goal, kind = 'lines', markers = []] = BOOK[level - 1];
  const q = { seed: Math.imul(level, 0x9e3779b1) >>> 0 };
  const board = M.map((m) => Array.from({ length: 8 }, (_, c) => (m & (1 << c) ? pick(q, COLORS) : null)));
  const parts = ids.map((id) => piece(q, id));
  const order = shuffle(q, [0, 1, 2]);
  const puzzle = {
    board,
    parts: order.map((i) => parts[i]),
    goal,
    limit: 3,
    kind,
    targets: markers.slice(),
    answer: proof.map(([i, r, c]) => [order.indexOf(i), r, c]),
  };
  puzzle.objective = objective({ stageGoal: goal, stageLines: 0, kind, targets: puzzle.targets });
  return puzzle;
}

function objective(g) {
  const remaining = Math.max(0, g.stageGoal - g.stageLines);
  if (g.kind === 'empty') return '清空棋盤';
  if (g.kind === 'targets') return g.targets.length ? '清除 ' + g.targets.length + ' 個標記' : '標記全清';
  const extra = { cross: '含十字', burst: '含多消', chain: '含連消' };
  const suffix = !g.condition && extra[g.kind];
  if (!remaining) return suffix ? suffix.slice(1) + '一次' : '目標達成';
  return '消除 ' + remaining + ' 線' + (suffix ? '・' + suffix : '');
}

function condition(kind, n, crossed, lastN) {
  return (
    kind === 'lines' ||
    (kind === 'cross' && crossed) ||
    (kind === 'burst' && n >= 2) ||
    (kind === 'chain' && n > 0 && lastN > 0)
  );
}

function puzzleWin(kind, goal, lines, met, targets, empty) {
  if (kind === 'empty') return empty;
  if (kind === 'targets') return targets.length === 0;
  return lines >= goal && met;
}

function puzzleStep(g, f, erased) {
  g.stageLines += f.n;
  g.stageMoves++;
  g.targets = g.targets.filter((i) => !erased.includes(i));
  g.condition ||= condition(g.kind, f.n, !!(f.rows.length && f.cols.length), g.lastN);
  g.lastN = f.n;
  g.objective = objective(g);
  if (
    puzzleWin(
      g.kind,
      g.stageGoal,
      g.stageLines,
      g.condition,
      g.targets,
      !g.b.some((row) => row.some(Boolean)),
    )
  ) {
    finish(g, 'win');
  } else if (g.stageMoves >= g.stageLimit) finish(g, 'limit');
}

// Opening hints come from the checked proof. From the second turn onward,
// search the player's actual state, never present a stale scripted move.
export function campaignHint(g) {
  if (g.mode !== 'campaign' || g.ended) return null;
  if (g.stageMoves === 0) return campaignPuzzle(g.puzzleLevel).answer[0];
  function search(M, used, lines, met, lastN, targets) {
    for (const [i, p] of g.parts.entries())
      if (p && !(used & (1 << i))) {
        for (const z of spots[p.id]) {
          if (!legal(M, z)) continue;
          const v = moveMasks(M, z);
          const ok = met || condition(g.kind, v.n, !!(v.rows && v.cols), lastN);
          const left = targets.filter((n) => !(v.rows & (1 << (n >> 3)) || v.cols & (1 << (n % 8))));
          if (
            puzzleWin(g.kind, g.stageGoal, lines + v.n, ok, left, !v.out.some(Boolean)) ||
            search(v.out, used | (1 << i), lines + v.n, ok, v.n, left)
          )
            return [i, z.r, z.c];
        }
      }
    return null;
  }
  return search(masks(g.b), 0, g.stageLines, g.condition, g.lastN, g.targets);
}

export function createGame(
  mode,
  profile = fresh(),
  level = 1,
  seed = Date.now() ^ Math.floor(Math.random() * 4294967296),
) {
  if (!MODES.includes(mode)) throw new TypeError('Unknown solo mode');
  const g = {
    mode,
    seed: seed >>> 0,
    draft: { seed: (seed ^ 0x2ef0a7fc) >>> 0 },
    b: blank(mode === 'speed' ? SPEED_ROWS : 8),
    parts: [],
    round: 0,
    moves: 0,
    score: 0,
    lines: 0,
    combo: 0,
    maxCombo: 0,
    comboGrace: 0,
    ended: false,
    reason: null,
    settled: false,
    used: 0,
    uses: {},
    levels: { ...profile.levels },
    modeLevel: mode === 'evolution' ? modeProgress(profile.evoXP).level : 1,
    runSkills: {},
    runLevel: 1,
    xp: 0,
    runPending: false,
    runOffers: [],
    runPicks: 0,
    bonus: 0,
    guard: 0,
    heavy: 0,
    dual: 0,
    dualWait: 0,
    riseCount: 0,
    riseMs: 0,
    targets: [],
  };
  if (mode === 'campaign') {
    const puzzleLevel = Math.max(1, Math.min(300, Math.floor(level) || 1));
    const p = campaignPuzzle(puzzleLevel);
    Object.assign(g, {
      puzzleLevel,
      b: p.board,
      parts: p.parts,
      round: puzzleLevel,
      kind: p.kind,
      stageGoal: p.goal,
      stageLimit: p.limit,
      stageMoves: 0,
      stageLines: 0,
      lastN: 0,
      condition: false,
      objective: p.objective,
      targets: p.targets,
    });
  } else {
    if (mode === 'speed') {
      g.b[g.b.length - 1].fill(WALL);
      pace(g);
    }
    deal(g);
    if (mode === 'evolution') offer(g);
  }
  return g;
}

export function place(g, i, r, c) {
  if (g.ended || g.runPending || !Number.isInteger(i) || !fits(g.parts[i], r, c, g.b)) return null;
  const initial = g.score,
    p = g.parts[i];
  g.moves++;
  g.parts[i] = null;
  for (const [y, x] of p.s) g.b[r + y][c + x] = p.color || p.c;
  const f = full(g.b),
    erased = clear(g.b, f);
  g.score += 10 * p.s.length;
  if (g.heavy && p.s.length >= 4) {
    g.score += g.heavy;
    g.heavy = 0;
  }
  if (f.n) {
    g.combo++;
    g.maxCombo = Math.max(g.combo, g.maxCombo);
    g.comboGrace = g.mode === 'campaign' ? 0 : g.mode === 'evolution' ? 1 : 2;
    g.lines += f.n;
    const multiplier = 1 + Math.min(g.combo - 1, 18) * 0.14;
    if (g.mode === 'speed') g.score += 50 * f.n;
    if (g.mode !== 'campaign' && !g.b.some((row) => row[0] !== WALL && row.some(Boolean))) g.score += 240;
    g.score += Math.round((100 * f.n + 30 * (f.n - 1) ** 2) * multiplier * (1 + g.bonus / 100));
    g.bonus = 0;
    if (g.dual && (f.n >= 2 || ++g.dualWait >= 3)) {
      g.score += f.n * g.dual;
      g.dual = g.dualWait = 0;
    }
  } else if (g.comboGrace > 0) g.comboGrace--;
  else if (g.guard && g.combo) g.guard--;
  else g.combo = 0;
  const retreat = g.mode === 'speed' && f.n ? lowerFloor(g, f.n) : 0;
  let auto = [];
  if (g.mode === 'campaign') puzzleStep(g, f, erased);
  else {
    if (!g.ended && !g.parts.some(Boolean)) deal(g);
    if (g.mode === 'evolution') auto = advance(g, f.n);
  }
  checkMove(g);
  for (const x of auto) for (const index of x.erased) if (!erased.includes(index)) erased.push(index);
  return {
    gain: g.score - initial,
    erased,
    n: f.n,
    rows: f.rows,
    cols: f.cols,
    retreat,
    auto,
  };
}

// V30 profile compatibility. V40 keeps its own storage slot and never writes
// to the old key. Archives (including retired boss data) survive round trips.
export const PROFILE_KEY = 'block-evolution-v40-profile';
export const LEGACY_KEY = 'block-evolution-v6-profile';
const uint = (n) => (Number.isSafeInteger(n) && n >= 0 ? n : 0);
const clamp = (n, min, max) => Math.max(min, Math.min(max, uint(n)));
const dict = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
export const modeXPNeed = (l) =>
  l >= 100 ? 0 : 75 + Math.floor(1.2 * (l - 1)) + Math.floor(0.009 * (l - 1) ** 2);
export const modeXPCap = Array.from({ length: 99 }, (_, i) => modeXPNeed(i + 1)).reduce((a, b) => a + b, 0);
export function modeProgress(total) {
  let xp = uint(total),
    level = 1;
  while (level < 100 && xp >= modeXPNeed(level)) xp -= modeXPNeed(level++);
  return { level, xp: level === 100 ? 0 : xp, need: modeXPNeed(level) };
}
export const earnedModeXP = (g) => (g.mode === 'evolution' ? Math.floor(uint(g.score) / 200) : 0);

function migrateXP(total, version) {
  if (version >= 29) return Math.min(modeXPCap, total);
  let value = 0;
  for (let l = 1; l < 100; l++) {
    const n = l - 1;
    const need =
      version === 28 ? 75 + 8 * n + Math.floor(0.1 * n ** 2) : 40 + 5 * n + Math.floor(0.08 * n ** 2);
    if (total < need) return value + Math.floor((total / need) * modeXPNeed(l));
    value += modeXPNeed(l);
    total -= need;
  }
  return modeXPCap;
}

export function fresh() {
  return {
    modeRules: 40,
    xpRules: 29,
    points: 0,
    best: 0,
    games: 0,
    evoXP: 0,
    levels: Object.fromEntries(RUN.map((x) => [x.id, 1])),
    skillUses: Object.fromEntries(RUN.map((x) => [x.id, 0])),
    equipped: ['light', 'spin', 'reroll'],
    records: Object.fromEntries([...MODES, 'boss'].map((m) => [m, []])),
    ach: {},
    skin: 'aurora',
    puzzleUnlocked: 1,
    puzzleCleared: {},
    campaignBest: {},
    bossWins: 0,
    bossChapter: 1,
    bossStageBest: 0,
    bossComplete: false,
    daily: {},
    legacyRecords: {},
    legacyDaily: {},
    archive16: {},
    archive17: {},
    archive19: {},
    archive20: {},
    archive21: {},
    archive25: {},
  };
}

const dated = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
const byScore = (a, b) => b.score - a.score;
const levelIndex = (k) => String(Number(k)) === k && Number.isInteger(+k) && +k >= 1 && +k <= 300;
export function migrateProfile(raw) {
  raw = dict(raw);
  const p = fresh();
  for (const k of ['points', 'best', 'games', 'bossWins']) p[k] = uint(raw[k]);
  for (const k of [
    'legacyRecords',
    'legacyDaily',
    'archive16',
    'archive17',
    'archive19',
    'archive20',
    'archive21',
    'archive25',
  ]) {
    p[k] = { ...dict(raw[k]) };
  }
  p.evoXP = migrateXP(uint(raw.evoXP), uint(raw.xpRules));
  p.bossChapter = clamp(raw.bossChapter, 1, 10);
  p.bossStageBest = clamp(raw.bossStageBest, 0, 100);
  p.bossComplete = raw.bossComplete === true;
  p.puzzleUnlocked = clamp(raw.puzzleUnlocked, 1, 300);
  for (const [k, v] of Object.entries(dict(raw.puzzleCleared)))
    if (levelIndex(k) && v === true) {
      p.puzzleCleared[k] = true;
      p.puzzleUnlocked = Math.max(p.puzzleUnlocked, Math.min(300, +k + 1));
    }
  for (const [k, v] of Object.entries(dict(raw.campaignBest)))
    if (levelIndex(k) && uint(v) === v) p.campaignBest[k] = v;
  for (const { id } of RUN) {
    p.levels[id] = clamp(raw.levels?.[id], 1, 5);
    p.skillUses[id] = uint(raw.skillUses?.[id]);
  }
  if (Array.isArray(raw.equipped))
    p.equipped = [...new Set(raw.equipped.filter((id) => RUN.some((x) => x.id === id)))].slice(0, 3);
  if (['aurora', 'midnight', 'royal'].includes(raw.skin)) p.skin = raw.skin;
  p.ach = Object.fromEntries(
    Object.entries(dict(raw.ach)).filter(([k, v]) => /^[a-z]\w{0,32}$/i.test(k) && v === true),
  );
  p.daily = Object.fromEntries(
    Object.entries(dict(raw.daily)).filter(([k, v]) => dated(k) && v && v.score === uint(v.score)),
  );
  for (const m of Object.keys(p.records)) {
    const items = raw.records?.[m];
    if (!Array.isArray(items)) continue;
    p.records[m] = items
      .filter((x) => x && x.score === uint(x.score))
      .map((x) => ({
        score: x.score,
        lines: uint(x.lines),
        day: dated(x.day) ? x.day : '',
        ...(x.stage !== undefined ? { stage: uint(x.stage) } : {}),
        ...(x.maxCombo !== undefined ? { maxCombo: uint(x.maxCombo) } : {}),
      }))
      .sort(byScore)
      .slice(0, 10);
  }
  if (Array.isArray(raw.records?.daily)) p.archive21.daily = raw.records.daily;
  p.best = Math.max(p.best, p.records.evolution[0]?.score || 0);
  return p;
}

export function mergeProfiles(current, incoming) {
  const a = migrateProfile(current),
    b = migrateProfile(incoming);
  if (b.games > a.games || (!a.games && !a.evoXP)) {
    a.equipped = b.equipped.slice();
    a.skin = b.skin;
  }
  for (const k of [
    'points',
    'best',
    'games',
    'evoXP',
    'bossWins',
    'bossChapter',
    'bossStageBest',
    'puzzleUnlocked',
  ]) {
    a[k] = Math.max(a[k], b[k]);
  }
  a.bossComplete ||= b.bossComplete;
  for (const k of ['levels', 'skillUses', 'campaignBest']) {
    for (const [id, n] of Object.entries(b[k])) a[k][id] = Math.max(a[k][id] || 0, n);
  }
  for (const k of [
    'puzzleCleared',
    'ach',
    'legacyRecords',
    'legacyDaily',
    'archive16',
    'archive17',
    'archive19',
    'archive20',
    'archive21',
    'archive25',
  ]) {
    a[k] = { ...b[k], ...a[k] };
  }
  for (const [day, entry] of Object.entries(b.daily)) {
    const old = a.daily[day];
    if (!old) a.daily[day] = entry;
    else
      a.daily[day] = {
        ...(entry.score > old.score ? entry : old),
        completed: old.completed === true || entry.completed === true,
      };
  }
  for (const m of Object.keys(a.records)) {
    const seen = new Set(a.records[m].map((x) => JSON.stringify(x)));
    a.records[m] = a.records[m]
      .concat(b.records[m].filter((x) => !seen.has(JSON.stringify(x))))
      .sort(byScore)
      .slice(0, 10);
  }
  return a;
}

export function loadProfile() {
  let profile;
  for (const key of [PROFILE_KEY, LEGACY_KEY]) {
    try {
      const saved = JSON.parse(localStorage.getItem(key) || 'null');
      if (
        saved &&
        saved === dict(saved) &&
        ['best', 'levels', 'games', 'records', 'evoXP', 'puzzleUnlocked'].some((k) => k in saved)
      ) {
        profile = profile ? mergeProfiles(profile, saved) : migrateProfile(saved);
      }
    } catch {
      /* iOS private storage denial or malformed V40 data: try V30. */
    }
  }
  return profile || fresh();
}

export function saveProfile(profile) {
  try {
    localStorage.setItem(PROFILE_KEY, JSON.stringify(profile));
    return true;
  } catch {
    return false;
  }
}

export function best(profile, mode) {
  const historical =
    mode === 'evolution'
      ? profile.best
      : mode === 'campaign'
        ? Math.max(0, ...Object.values(profile.campaignBest))
        : 0;
  return Math.max(historical, ...(profile.records[mode] || []).map((x) => x.score));
}
function localDay() {
  const d = new Date();
  return [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, '0'),
    String(d.getDate()).padStart(2, '0'),
  ].join('-');
}

export function settle(p, g) {
  const before = modeProgress(p.evoXP);
  const earned = g.settled ? 0 : Math.min(earnedModeXP(g), modeXPCap - p.evoXP);
  const after = modeProgress(p.evoXP + earned);
  const report = {
    earned,
    before,
    after,
    unlocked: RUN.filter((x) => x.unlock > before.level && x.unlock <= after.level).map((x) => x.name),
    mastery: [],
  };
  if (g.settled) return report;
  g.settled = true;
  g.ended = true;
  g.runPending = false;
  p.games = Math.min(Number.MAX_SAFE_INTEGER, p.games + 1);
  p.evoXP += earned;
  if (g.mode === 'evolution') {
    p.best = Math.max(p.best, g.score);
    for (const [id, n] of Object.entries(g.uses)) {
      p.skillUses[id] = Math.min(Number.MAX_SAFE_INTEGER, p.skillUses[id] + n);
      const level = masteryThresholds.filter((x) => p.skillUses[id] >= x).length;
      if (level > p.levels[id]) {
        p.levels[id] = level;
        report.mastery.push({ id, level });
      }
    }
    if (Object.values(g.runSkills).some((x) => x.level === 5)) p.ach.master = true;
  }
  if (g.mode === 'campaign' && g.reason === 'win') {
    const level = g.puzzleLevel;
    p.puzzleCleared[level] = true;
    p.campaignBest[level] = Math.max(p.campaignBest[level] || 0, g.score);
    p.puzzleUnlocked = Math.max(p.puzzleUnlocked, Math.min(300, level + 1));
    const n = Object.keys(p.puzzleCleared).length;
    if (n >= 30) p.ach.puzzle30 = true;
    if (n >= 300) p.ach.puzzle300 = true;
  }
  p.ach.first = true;
  if (g.score >= 5000) p.ach.score5k = true;
  if (g.lines >= 20) p.ach.lines20 = true;
  if (g.mode === 'speed' && g.score >= 1000) p.ach.speed1k = true;
  p.records[g.mode].push({
    score: g.score,
    lines: g.lines,
    day: localDay(),
    maxCombo: g.maxCombo,
    ...(g.puzzleLevel ? { stage: g.puzzleLevel } : {}),
  });
  p.records[g.mode] = p.records[g.mode].sort(byScore).slice(0, 10);
  return report;
}

// prettier-ignore
const BOOK = [
  [[0,0,0,0,0,249,0,4],[1,10,11],[[0,5,1],[1,3,0],[2,4,5]],1,"lines"],
  [[252,0,0,0,32,0,0,0],[1,10,11],[[0,0,0],[1,6,1],[2,1,0]],1,"lines"],
  [[64,64,64,0,0,31,64,72],[4,3,2],[[0,3,6],[1,5,5],[2,4,4]],2,"lines"],
  [[8,0,247,0,195,0,0,0],[3,10,4],[[0,5,5],[1,4,2],[2,2,3]],2,"lines"],
  [[0,128,0,223,231,0,0,0],[1,11,2],[[0,4,3],[1,2,5],[2,0,1]],2,"lines"],
  [[0,0,0,4,0,191,0,207],[4,1,2],[[0,3,6],[1,7,4],[2,2,0]],2,"targets",[45,57]],
  [[4,4,243,4,4,4,6,4],[3,2,1],[[0,3,3],[1,6,5],[2,2,2]],2,"burst"],
  [[16,16,16,16,17,129,17,17],[2,11,3],[[0,2,3],[1,0,0],[2,5,4]],2,"chain"],
  [[16,0,231,16,16,16,80,16],[1,11,5],[[0,7,2],[1,3,5],[2,1,3]],2,"cross"],
  [[193,0,0,248,0,0,0,240],[22,3,10],[[0,0,1],[1,3,0],[2,7,0]],3,"empty"],
  [[128,194,128,111,207,132,128,128],[1,19,2],[[0,5,3],[1,3,4],[2,3,7]],3,"cross"],
  [[9,8,13,153,65,11,9,9],[12,1,5],[[0,4,3],[1,1,0],[2,6,5]],2,"lines"],
  [[39,34,161,0,88,9,0,33],[2,23,11],[[0,0,7],[1,3,7],[2,3,5]],2,"lines"],
  [[200,144,128,208,0,63,128,128],[13,8,18],[[0,0,0],[1,4,6],[2,5,5]],2,"chain"],
  [[1,65,117,193,201,1,212,193],[9,26,25],[[0,5,0],[1,0,5],[2,5,5]],3,"burst"],
  [[3,3,1,3,11,35,0,65],[12,13,2],[[0,6,0],[1,1,1],[2,1,7]],2,"lines"],
  [[249,251,0,10,137,8,8,8],[4,15,25],[[0,5,5],[1,1,2],[2,0,1]],3,"cross"],
  [[0,0,0,225,199,0,0,131],[3,22,10],[[0,4,3],[1,7,2],[2,3,1]],3,"empty"],
  [[0,207,239,0,0,32,48,0],[19,5,3],[[0,2,4],[1,0,4],[2,2,1]],2,"targets",[17,10]],
  [[0,64,5,0,201,251,128,64],[12,7,8],[[2,4,1],[1,4,4]],2,"chain"],
  [[2,247,179,0,32,0,32,247],[23,14,17],[[0,3,3],[1,2,5],[2,1,2]],3,"burst"],
  [[26,57,24,24,18,0,144,8],[15,3,8],[[0,4,3],[1,7,3],[2,5,5]],2,"lines"],
  [[208,201,12,0,1,5,2,134],[15,4,23],[[0,0,1],[1,3,1],[2,2,7]],2,"lines"],
  [[6,6,6,6,66,164,70,38],[7,22,13],[[0,5,0],[1,4,0],[2,1,1]],2,"lines"],
  [[34,2,6,38,38,34,32,48],[8,2,4],[[0,6,0],[1,1,5],[2,0,3]],2,"targets",[9,37]],
  [[32,0,159,1,12,2,2,10],[25,16,23],[[0,4,4],[1,1,4],[2,0,1]],2,"chain"],
  [[212,84,68,216,89,24,24,8],[24,7,27],[[0,0,3],[1,3,2],[2,5,4]],3,"burst"],
  [[252,16,0,80,249,0,1,0],[5,1,2],[[0,0,0],[1,4,1],[2,0,3]],2,"lines"],
  [[32,6,4,5,5,197,5,241],[17,25,10],[[0,4,4],[1,0,0],[2,7,0]],3,"cross"],
  [[0,0,0,227,227,0,0,8],[3,10,20],[[0,7,0],[1,7,4],[2,3,2]],3,"empty"],
  [[0,32,32,0,2,207,128,249],[25,18,16],[[0,0,4],[1,6,1],[2,4,3]],2,"chain"],
  [[254,252,16,24,247,1,0,33],[16,6,13],[[0,2,0],[1,0,0],[2,4,2]],3,"burst"],
  [[16,4,56,7,64,2,135,19],[1,3,10],[[0,3,3],[1,3,5],[2,6,3]],2,"lines"],
  [[247,88,0,207,16,144,144,24],[7,5,8],[[0,1,1],[1,2,4],[2,0,3]],3,"cross"],
  [[72,0,64,80,0,199,0,247],[24,3,2],[[0,3,3],[1,2,0],[2,6,3]],2,"lines"],
  [[50,50,32,48,8,2,34,98],[27,17,8],[[0,0,1],[1,4,4],[2,3,0]],2,"targets",[13,57]],
  [[0,241,8,0,16,243,128,133],[22,5,25],[[0,0,2],[1,5,2],[2,1,1]],2,"chain"],
  [[3,1,9,193,5,188,191,5],[4,25,5],[[0,4,6],[1,1,4],[2,5,0]],3,"burst"],
  [[1,8,16,191,88,175,0,0],[13,2,9],[[0,1,5],[1,5,4],[2,5,5]],2,"lines"],
  [[144,48,249,207,16,16,16,154],[18,14,5],[[0,1,1],[1,1,0],[2,2,4]],3,"cross"],
  [[24,8,8,8,1,1,25,25],[2,23,11],[[0,4,3],[1,1,4],[2,0,0]],3,"empty"],
  [[74,10,18,0,128,2,14,10],[11,4,16],[[0,2,3],[1,2,6],[2,3,0]],2,"targets",[11,49]],
  [[8,2,0,131,88,200,0,207],[6,3,1],[[0,2,2],[1,3,4],[2,7,4]],2,"lines"],
  [[186,160,176,164,164,164,164,5],[23,13,14],[[0,3,3],[1,0,1],[2,6,5]],3,"burst"],
  [[223,3,0,143,1,1,0,4],[17,4,9],[[0,2,4],[1,3,6],[2,0,4]],2,"lines"],
  [[2,130,253,24,16,146,147,18],[3,6,4],[[0,4,1],[1,2,1],[2,0,4]],3,"cross"],
  [[145,2,2,3,3,3,11,139],[12,24,7],[[0,0,1],[1,3,1],[2,1,0]],2,"lines"],
  [[70,0,119,8,0,231,0,16],[8,25,6],[[0,1,6],[1,0,3],[2,4,3]],2,"targets",[20,40]],
  [[0,4,0,128,215,1,55,128],[15,23,9],[[0,2,5],[1,3,3],[2,5,6]],2,"chain"],
  [[18,34,67,2,239,220,18,2],[15,24,9],[[0,2,4],[1,4,5],[2,4,0]],3,"burst"],
  [[72,65,72,76,72,96,2,72],[25,22,14],[[0,1,1],[1,6,3],[2,4,1]],2,"lines"],
  [[68,69,69,197,68,20,159,0],[11,13,9],[[0,0,4],[1,5,5],[2,6,1]],3,"cross"],
  [[208,8,8,9,193,32,128,248],[14,1,3],[[0,3,1],[1,4,4],[2,7,0]],2,"lines"],
  [[0,0,77,0,64,243,2,15],[26,10,2],[[0,3,0],[1,7,4],[2,5,3]],2,"targets",[58,46]],
  [[0,11,2,10,2,10,26,142],[22,12,24],[[0,4,2],[1,0,1],[2,0,1]],2,"chain"],
  [[0,52,32,40,195,8,253,32],[1,17,26],[[0,0,5],[1,4,1],[2,4,3]],3,"burst"],
  [[168,0,32,34,36,32,160,168],[23,11,8],[[0,1,7],[1,2,0],[2,1,5]],2,"lines"],
  [[36,241,253,4,4,6,192,36],[23,24,5],[[0,0,1],[1,4,0],[2,1,2]],3,"cross"],
  [[138,0,16,167,0,199,65,0],[16,27,26],[[0,2,2],[1,2,4],[2,5,3]],2,"lines"],
  [[32,41,48,229,32,32,44,0],[27,13,12],[[0,5,4],[1,1,0],[2,3,3]],2,"targets",[29,31]],
  [[247,32,239,0,64,206,128,5],[6,1,19],[[0,5,0],[1,5,4],[2,0,3]],3,"burst"],
  [[112,62,50,176,48,231,16,49],[8,17,24],[[0,6,5],[1,1,6],[2,3,3]],3,"lines"],
  [[24,65,65,129,128,1,63,24],[8,10,1],[[0,3,1],[1,3,3],[2,6,6]],2,"lines"],
  [[128,128,144,144,152,24,24,24],[4,2,11],[[0,5,7],[1,0,4],[2,0,3]],3,"empty"],
  [[13,12,142,198,6,7,46,10],[24,22,19],[[0,3,3],[1,7,2],[2,0,1]],3,"targets",[3,2,57]],
  [[57,184,121,32,10,24,92,56],[15,25,18],[[0,4,5],[1,3,2],[2,3,4]],3,"chain"],
  [[46,172,32,44,44,13,12,29],[13,16,1],[[0,5,4],[1,4,4],[2,2,2]],3,"burst"],
  [[96,64,80,0,5,73,64,80],[6,19,10],[[0,3,6],[1,4,1],[2,4,3]],2,"lines"],
  [[24,72,132,2,247,241,8,0],[13,24,9],[[0,2,2],[1,5,1],[2,4,2]],3,"cross"],
  [[226,40,32,104,98,110,10,66],[7,4,16],[[0,6,5],[1,1,1],[2,1,5]],3,"lines"],
  [[0,32,130,247,253,2,130,18],[17,6,2],[[0,1,3],[1,0,1],[2,3,1]],3,"targets",[30,49,37]],
  [[8,8,4,64,0,0,227,252],[13,24,6],[[0,3,0],[1,4,2],[2,6,0]],2,"chain"],
  [[44,8,0,0,68,132,6,79],[11,2,4],[[0,0,1],[1,4,1],[2,1,2]],2,"lines"],
  [[14,14,79,8,110,28,68,14],[19,3,22],[[0,4,0],[1,6,3],[2,3,0]],3,"lines"],
  [[0,2,48,20,247,207,144,146],[6,23,5],[[0,0,4],[1,0,3],[2,4,4]],3,"cross"],
  [[131,195,0,0,0,0,0,252],[1,10,22],[[0,7,0],[1,1,2],[2,0,2]],3,"empty"],
  [[6,102,14,78,12,9,12,14],[2,26,15],[[0,0,3],[1,2,5],[2,4,1]],3,"targets",[51,9,18]],
  [[100,118,46,100,102,96,68,100],[1,15,26],[[0,5,2],[1,5,4],[2,2,5]],3,"chain"],
  [[64,64,80,251,143,72,72,96],[15,11,5],[[0,1,2],[1,3,4],[2,3,5]],3,"burst"],
  [[130,0,17,0,159,0,36,8],[14,12,5],[[0,1,5],[1,2,1],[2,4,5]],2,"lines"],
  [[80,26,16,155,48,207,10,18],[9,5,25],[[0,3,1],[1,5,4],[2,3,4]],3,"cross"],
  [[49,112,49,51,1,53,57,115],[7,9,1],[[0,2,6],[1,0,0],[2,4,4]],3,"lines"],
  [[12,8,225,0,96,7,6,36],[8,1,22],[[0,2,1],[1,2,3],[2,5,3]],2,"lines"],
  [[17,16,24,12,9,0,28,88],[18,8,26],[[0,4,3],[1,0,2],[2,3,4]],2,"chain"],
  [[200,64,8,202,203,205,140,200],[12,3,9],[[0,1,1],[1,6,4],[2,1,6]],3,"burst"],
  [[12,128,231,1,251,65,32,199],[6,3,17],[[0,2,4],[1,7,3],[2,2,2]],3,"lines"],
  [[148,247,32,64,68,68,20,20],[8,17,23],[[0,2,0],[1,1,2],[2,1,4]],3,"cross"],
  [[0,0,0,193,135,0,143,0],[22,10,3],[[0,3,1],[1,4,3],[2,6,4]],3,"empty"],
  [[35,35,130,32,160,35,99,51],[19,15,10],[[0,3,1],[1,2,0],[2,2,2]],3,"targets",[17,40,5]],
  [[141,5,21,14,76,44,44,0],[22,8,23],[[0,7,2],[1,1,2],[2,3,0]],3,"chain"],
  [[0,2,191,2,252,126,0,7],[7,4,27],[[0,4,0],[1,3,7],[2,1,4]],3,"lines"],
  [[50,52,20,112,50,223,32,49],[10,12,15],[[0,6,1],[1,2,3],[2,4,4]],3,"cross"],
  [[104,72,218,16,0,32,1,40],[6,2,23],[[0,3,3],[1,5,3],[2,3,6]],2,"lines"],
  [[4,196,4,0,219,31,100,12],[26,11,27],[[0,5,5],[1,2,5],[2,3,0]],3,"targets",[40,35,58]],
  [[112,80,223,208,64,210,24,83],[7,1,12],[[0,6,5],[1,4,3],[2,2,4]],3,"chain"],
  [[25,158,24,72,136,9,24,177],[7,15,10],[[0,6,6],[1,3,4],[2,7,1]],3,"burst"],
  [[13,141,44,40,174,38,38,44],[19,2,16],[[0,0,5],[1,5,3],[2,3,2]],3,"lines"],
  [[7,96,72,192,79,194,64,64],[27,22,24],[[0,3,2],[1,0,3],[2,2,5]],3,"cross"],
  [[6,6,2,0,0,34,38,38],[2,11,23],[[0,3,1],[1,2,2],[2,0,5]],3,"empty"],
  [[40,32,66,66,215,32,128,32],[25,18,8],[[0,2,3],[1,6,3],[2,3,4]],2,"targets",[33,61]],
  [[236,212,196,78,84,192,132,132],[9,19,7],[[0,6,5],[1,2,6],[2,5,1]],3,"chain"],
  [[16,17,249,0,8,143,144,58],[15,18,11],[[0,4,5],[1,1,1],[2,2,4]],3,"burst"],
  [[114,54,160,168,5,0,18,159],[11,24,26],[[0,2,1],[1,2,4],[2,5,3]],3,"lines"],
  [[10,44,40,40,171,41,179,44],[26,5,6],[[0,0,4],[1,5,5],[2,5,2]],3,"cross"],
  [[231,8,0,193,33,4,63,3],[8,15,22],[[0,0,3],[1,5,6],[2,3,1]],3,"lines"],
  [[127,4,0,0,231,9,22,191],[6,9,2],[[0,3,3],[1,0,6],[2,6,6]],3,"targets",[33,4,60]],
  [[72,4,66,223,0,239,1,199],[4,23,3],[[0,4,4],[1,2,5],[2,7,3]],3,"chain"],
  [[9,60,32,8,0,8,207,223],[15,16,13],[[0,0,6],[1,1,0],[2,5,4]],3,"burst"],
  [[81,100,66,19,224,66,68,64],[22,5,12],[[0,4,0],[1,3,2],[2,3,5]],3,"lines"],
  [[32,52,168,206,62,32,32,232],[7,2,8],[[0,4,6],[1,3,0],[2,3,4]],3,"cross"],
  [[8,8,8,56,56,48,32,40],[2,2,21],[[0,5,3],[1,6,4],[2,0,4]],3,"empty"],
  [[8,5,38,206,0,0,31,1],[12,23,1],[[0,6,5],[1,2,0],[2,3,4]],2,"targets",[50,31]],
  [[154,18,32,64,116,120,172,154],[23,11,23],[[0,2,1],[1,1,3],[2,1,7]],3,"lines"],
  [[119,16,2,239,207,56,2,16],[4,17,6],[[0,0,3],[1,0,6],[2,3,4]],3,"burst"],
  [[70,3,6,2,207,157,2,19],[19,23,7],[[0,3,4],[1,2,6],[2,4,1]],3,"lines"],
  [[98,64,65,66,97,96,188,228],[26,5,18],[[0,1,3],[1,6,0],[2,6,4]],3,"cross"],
  [[133,61,5,132,133,151,129,199],[17,16,8],[[0,1,6],[1,6,2],[2,3,0]],3,"lines"],
  [[1,191,34,0,16,191,243,168],[15,17,18],[[0,1,6],[1,3,6],[2,5,2]],3,"targets",[11,44,54]],
  [[222,64,96,72,90,154,10,74],[19,4,12],[[0,4,5],[1,1,1],[2,1,2]],3,"chain"],
  [[62,26,90,24,2,42,26,11],[10,12,22],[[0,7,4],[1,4,3],[2,3,0]],3,"burst"],
  [[4,12,0,108,238,12,231,14],[3,10,27],[[0,0,3],[1,2,1],[2,4,2]],3,"cross"],
  [[19,17,1,1,3,0,16,16],[11,4,21],[[0,2,4],[1,1,1],[2,5,0]],3,"empty"],
  [[67,0,68,195,41,224,245,195],[5,13,22],[[0,1,0],[1,4,0],[2,5,0]],3,"lines"],
  [[80,208,252,1,0,60,16,0],[22,8,25],[[0,7,3],[1,2,0],[2,2,4]],2,"chain"],
  [[194,146,136,128,6,6,27,131],[26,25,24],[[0,4,5],[1,3,0],[2,0,0]],3,"burst"],
  [[84,208,149,148,28,84,70,84],[13,4,18],[[0,0,2],[1,2,6],[2,5,4]],3,"lines"],
  [[2,130,253,192,137,68,16,2],[14,23,17],[[0,3,4],[1,2,1],[2,3,1]],3,"cross"],
  [[32,175,51,32,128,162,40,32],[9,1,7],[[0,3,5],[1,1,4],[2,0,6]],2,"lines"],
  [[28,4,23,86,148,20,24,28],[15,23,7],[[0,5,1],[1,1,3],[2,1,3]],3,"targets",[18,59,20]],
  [[127,247,128,2,2,243,100,80],[13,4,9],[[0,4,2],[1,1,3],[2,0,6]],3,"chain"],
  [[40,32,254,238,32,34,4,130],[7,9,11],[[0,6,5],[1,2,4],[2,2,0]],3,"burst"],
  [[239,64,0,129,32,194,0,222],[11,7,9],[[0,4,0],[1,6,5],[2,0,3]],2,"lines"],
  [[227,240,33,148,72,17,193,145],[3,10,22],[[0,0,2],[1,1,0],[2,6,1]],3,"lines"],
  [[15,0,0,0,0,193,0,31],[3,10,22],[[0,7,5],[1,0,4],[2,5,1]],3,"empty"],
  [[181,16,178,246,50,42,34,50],[9,17,10],[[0,5,3],[1,0,0],[2,1,3]],3,"targets",[60,25,37]],
  [[32,97,161,32,34,144,80,8],[17,3,23],[[0,4,5],[1,7,4],[2,0,4]],2,"chain"],
  [[36,159,168,164,36,165,32,44],[27,9,2],[[0,4,2],[1,0,5],[2,1,2]],3,"burst"],
  [[35,35,99,33,177,35,70,2],[2,14,5],[[0,6,0],[1,6,4],[2,3,0]],3,"lines"],
  [[169,33,51,113,1,4,30,0],[27,4,11],[[0,4,5],[1,5,0],[2,4,5]],3,"cross"],
  [[89,9,1,199,128,5,1,3],[13,17,7],[[0,3,2],[1,2,4],[2,3,0]],2,"lines"],
  [[248,223,5,28,4,1,32,12],[24,3,9],[[0,1,5],[1,0,0],[2,2,0]],3,"targets",[14,3,28]],
  [[34,251,16,16,64,1,239,31],[13,14,24],[[0,4,3],[1,1,1],[2,5,5]],3,"chain"],
  [[71,66,242,120,192,1,135,37],[11,23,4],[[0,1,0],[1,1,2],[2,5,6]],3,"lines"],
  [[68,87,80,112,208,0,0,90],[2,12,3],[[0,5,6],[1,5,3],[2,0,4]],2,"lines"],
  [[97,64,15,127,0,21,16,64],[23,19,26],[[0,1,7],[1,4,5],[2,2,4]],3,"cross"],
  [[97,97,96,32,32,0,1,1],[21,11,2],[[0,5,5],[1,2,0],[2,3,6]],3,"empty"],
  [[31,143,64,2,144,5,252,0],[13,1,14],[[0,5,0],[1,0,6],[2,0,4]],3,"targets",[51,3,9]],
  [[0,18,128,64,215,195,160,0],[11,13,26],[[0,2,5],[1,4,2],[2,3,2]],2,"chain"],
  [[7,34,8,231,20,20,20,85],[9,12,27],[[0,1,1],[1,0,2],[2,1,2]],3,"burst"],
  [[1,9,24,0,254,230,12,190],[11,8,2],[[0,4,0],[1,5,3],[2,6,6]],3,"lines"],
  [[0,193,0,227,198,143,135,227],[22,20,14],[[0,1,1],[1,5,4],[2,6,2]],4,"lines"],
  [[0,28,112,1,31,0,252,0],[5,10,20],[[0,5,0],[1,3,1],[2,3,5]],3,"targets",[51,35,24]],
  [[243,21,164,24,24,85,31,240],[1,3,10],[[0,0,2],[1,6,5],[2,7,0]],3,"lines"],
  [[128,253,65,219,223,97,0,243],[4,19,1],[[0,2,5],[1,1,1],[2,7,2]],4,"burst"],
  [[73,207,216,9,8,152,231,65],[7,26,10],[[0,6,3],[1,1,3],[2,2,0]],4,"lines"],
  [[146,239,224,150,2,2,130,6],[9,23,5],[[0,1,3],[1,0,0],[2,1,1]],3,"cross"],
  [[64,64,64,71,79,64,31,64],[3,10,22],[[0,6,5],[1,4,4],[2,3,3]],4,"empty"],
  [[61,57,56,8,254,48,58,121],[11,20,18],[[0,3,0],[1,3,4],[2,4,2]],4,"targets",[34,53,12,27]],
  [[21,61,93,48,16,254,7,23],[4,9,28],[[0,3,0],[1,5,3],[2,3,0]],4,"chain"],
  [[146,242,224,64,64,4,144,16],[21,6,23],[[0,1,2],[1,1,0],[2,1,4]],3,"burst"],
  [[172,251,8,172,100,36,112,108],[27,7,19],[[0,4,1],[1,1,2],[2,0,4]],4,"lines"],
  [[129,81,254,31,69,5,5,39],[25,2,11],[[0,3,5],[1,2,0],[2,0,2]],4,"cross"],
  [[62,42,178,166,64,9,9,229],[23,11,4],[[0,0,0],[1,4,1],[2,4,5]],3,"lines"],
  [[8,2,82,8,143,223,221,6],[24,3,15],[[0,5,5],[1,4,4],[2,4,1]],3,"targets",[43,39,48]],
  [[153,63,190,254,4,63,0,136],[9,11,7],[[0,4,6],[1,2,0],[2,1,6]],4,"chain"],
  [[31,194,142,12,29,28,158,19],[26,4,10],[[0,1,2],[1,3,1],[2,7,2]],4,"burst"],
  [[52,52,62,0,187,120,43,62],[22,2,24],[[0,3,2],[1,0,3],[2,4,2]],4,"lines"],
  [[134,134,130,150,62,34,4,132],[8,1,21],[[0,6,0],[1,4,0],[2,4,6]],3,"cross"],
  [[134,134,134,130,2,2,251,132],[11,4,2],[[0,3,2],[1,4,7],[2,6,1]],4,"empty"],
  [[8,198,191,185,135,1,247,4],[11,25,15],[[0,2,6],[1,4,3],[2,2,1]],4,"targets",[23,48,33,31]],
  [[241,240,242,140,66,224,249,240],[12,24,14],[[0,3,4],[1,2,5],[2,4,3]],4,"chain"],
  [[195,194,194,2,64,3,215,198],[8,9,24],[[0,3,6],[1,3,1],[2,3,5]],3,"burst"],
  [[10,42,162,34,50,200,73,249],[27,4,23],[[1,2,3],[2,0,3],[0,5,1]],3,"lines"],
  [[14,9,40,1,227,2,199,207],[27,5,23],[[0,2,2],[1,6,4],[2,3,3]],4,"cross"],
  [[160,32,0,245,129,253,247,100],[15,23,24],[[0,3,1],[1,2,3],[2,2,4]],4,"lines"],
  [[49,192,24,211,49,25,25,153],[6,18,20],[[0,0,3],[1,3,2],[2,1,0]],3,"targets",[52,19,0]],
  [[114,70,68,65,25,114,250,114],[27,4,28],[[0,2,5],[1,2,1],[2,1,3]],4,"chain"],
  [[221,156,191,134,72,1,64,243],[19,18,17],[[0,0,5],[1,6,2],[2,0,0]],4,"burst"],
  [[122,223,16,207,22,146,82,26],[9,18,15],[[0,2,4],[1,1,3],[2,1,1]],4,"lines"],
  [[33,54,175,167,32,0,137,0],[13,28,26],[[0,5,1],[1,5,4],[2,2,4]],3,"cross"],
  [[11,75,10,168,239,0,3,91],[17,21,11],[[0,4,3],[1,3,1],[2,2,0]],4,"targets",[11,35,1,48]],
  [[204,12,238,228,204,204,218,204],[10,13,1],[[0,1,4],[1,2,3],[2,6,2]],4,"chain"],
  [[251,26,168,66,48,88,93,25],[23,6,2],[[0,1,0],[1,2,4],[2,3,3]],3,"lines"],
  [[239,32,207,72,32,34,36,32],[9,13,1],[[0,2,4],[1,1,4],[2,0,4]],3,"lines"],
  [[120,112,114,191,32,148,16,112],[6,1,26],[[0,5,5],[1,4,4],[2,3,4]],4,"cross"],
  [[1,159,192,0,48,231,231,199],[15,8,24],[[0,0,5],[1,5,3],[2,5,3]],4,"lines"],
  [[52,64,132,207,0,223,127,127],[7,11,17],[[0,4,5],[1,4,7],[2,2,4]],4,"targets",[44,58,48,25]],
  [[100,36,34,32,96,84,204,101],[28,15,6],[[0,2,2],[1,1,6],[2,5,5]],3,"chain"],
  [[23,250,243,64,2,6,102,22],[21,17,12],[[0,2,2],[1,1,1],[2,1,0]],4,"burst"],
  [[100,1,1,191,251,243,251,0],[26,13,17],[[0,1,4],[1,2,1],[2,4,2]],4,"lines"],
  [[209,144,208,208,210,197,127,210],[6,7,5],[[0,0,5],[1,6,6],[2,5,3]],4,"cross"],
  [[0,193,0,0,143,135,0,0],[3,22,10],[[0,4,4],[1,1,1],[2,5,3]],3,"empty"],
  [[182,138,9,0,129,129,141,183],[17,22,23],[[1,4,1],[0,2,6],[2,1,2]],3,"lines"],
  [[249,25,241,231,2,132,12,0],[21,6,25],[[0,0,1],[1,2,3],[2,1,5]],4,"chain"],
  [[48,217,24,158,76,12,189,28],[6,25,22],[[0,4,4],[1,0,2],[2,1,1]],4,"burst"],
  [[160,33,2,253,36,32,231,96],[17,12,24],[[0,3,0],[1,2,4],[2,4,3]],3,"lines"],
  [[92,29,28,29,12,228,26,25],[2,22,17],[[0,6,2],[1,5,0],[2,3,4]],4,"cross"],
  [[4,56,63,8,127,59,241,72],[14,6,13],[[0,5,1],[1,1,6],[2,4,6]],4,"lines"],
  [[199,0,143,248,251,66,64,216],[20,26,27],[[0,0,3],[1,3,0],[2,0,4]],4,"targets",[7,30,36,23]],
  [[135,132,132,142,150,7,130,130],[20,22,18],[[0,6,2],[1,5,3],[2,1,0]],3,"chain"],
  [[247,239,254,0,232,7,196,0],[24,23,6],[[0,2,0],[1,1,4],[2,0,3]],4,"burst"],
  [[127,49,9,253,254,20,128,8],[25,13,7],[[0,1,1],[1,0,6],[2,3,0]],4,"lines"],
  [[221,61,141,205,216,0,6,142],[11,9,2],[[0,4,0],[1,4,1],[2,5,3]],3,"lines"],
  [[0,193,0,128,252,0,0,0],[22,5,22],[[0,1,1],[1,3,0],[2,3,2]],3,"empty"],
  [[237,236,200,200,248,138,32,225],[16,7,6],[[0,5,5],[1,6,3],[2,2,5]],4,"targets",[47,30,35,53]],
  [[249,233,186,32,225,224,10,232],[3,28,14],[[0,6,5],[1,3,2],[2,2,5]],4,"chain"],
  [[32,0,194,16,220,192,207,207],[11,26,5],[[0,4,5],[1,5,2],[2,4,0]],4,"burst"],
  [[20,16,16,48,24,207,129,240],[16,8,22],[[0,5,4],[1,5,3],[2,7,0]],3,"lines"],
  [[227,130,18,154,10,204,207,2],[21,8,10],[[0,4,4],[1,5,0],[2,0,1]],4,"cross"],
  [[110,110,34,122,64,67,66,107],[28,22,12],[[0,4,3],[1,2,3],[2,4,1]],4,"lines"],
  [[0,199,15,199,248,33,0,9],[3,10,28],[[0,4,0],[1,2,4],[2,1,3]],4,"chain"],
  [[140,28,200,88,97,76,76,68],[2,22,24],[[0,0,6],[1,7,3],[2,2,2]],3,"burst"],
  [[94,30,197,0,98,43,138,30],[2,4,23],[[0,2,1],[1,2,3],[2,2,4]],3,"lines"],
  [[1,65,135,254,5,0,7,103],[20,14,26],[[0,0,1],[1,4,0],[2,3,0]],4,"cross"],
  [[193,0,0,0,207,207,225,0],[22,5,10],[[0,0,1],[1,4,4],[2,6,1]],4,"empty"],
  [[3,3,9,224,34,38,35,39],[5,25,15],[[0,2,1],[1,0,5],[2,3,0]],3,"targets",[57,37,56]],
  [[207,136,1,253,0,227,253,160],[14,1,23],[[0,4,2],[1,0,4],[2,2,1]],4,"chain"],
  [[120,208,18,120,124,64,122,124],[10,14,16],[[0,5,2],[1,1,2],[2,1,4]],4,"burst"],
  [[4,73,191,211,243,223,1,128],[5,23,14],[[0,3,2],[1,3,5],[2,2,5]],4,"lines"],
  [[11,10,138,26,34,205,72,42],[5,2,19],[[0,5,4],[1,5,1],[2,3,2]],3,"cross"],
  [[58,58,120,57,34,34,138,59],[7,16,10],[[0,2,1],[1,5,3],[2,4,2]],4,"lines"],
  [[239,5,31,187,241,32,0,128],[9,12,14],[[0,0,3],[1,2,5],[2,3,1]],4,"targets",[5,16,32,28]],
  [[122,36,176,128,159,146,31,7],[1,3,22],[[0,4,5],[1,6,5],[2,7,3]],3,"lines"],
  [[57,8,58,48,56,40,56,125],[6,15,1],[[0,2,2],[1,4,3],[2,1,4]],3,"burst"],
  [[43,127,58,30,26,0,58,58],[4,26,22],[[0,3,5],[1,5,5],[2,5,0]],4,"lines"],
  [[130,134,128,128,8,126,254,194],[11,26,23],[[0,3,0],[1,4,5],[2,2,1]],4,"cross"],
  [[143,8,199,235,8,8,8,8],[1,10,12],[[2,2,3],[0,3,2],[1,0,3]],4,"empty"],
  [[112,48,16,4,0,183,49,52],[17,18,13],[[0,2,4],[1,4,3],[2,4,5]],3,"targets",[20,53,40]],
  [[4,8,144,227,32,225,209,223],[28,24,4],[[0,3,2],[1,4,1],[2,5,5]],4,"chain"],
  [[8,227,251,31,18,159,32,32],[18,3,25],[[0,4,5],[1,3,5],[2,1,2]],4,"burst"],
  [[244,241,132,130,56,240,244,240],[8,6,12],[[0,2,3],[1,3,6],[2,2,4]],4,"lines"],
  [[65,127,200,0,192,65,68,64],[22,26,17],[[0,3,3],[1,5,5],[2,0,6]],3,"cross"],
  [[131,252,132,1,227,140,240,160],[22,1,10],[[0,0,2],[1,1,0],[2,6,0]],3,"lines"],
  [[137,139,137,152,152,191,0,137],[9,11,6],[[0,5,5],[1,3,0],[2,5,3]],4,"targets",[45,47,0,59]],
  [[193,128,128,160,99,247,96,195],[12,10,11],[[0,4,2],[1,7,2],[2,4,7]],4,"chain"],
  [[4,2,96,4,231,47,63,2],[19,11,27],[[0,3,3],[1,3,7],[2,5,4]],3,"burst"],
  [[6,253,12,4,223,249,64,4],[21,13,17],[[1,2,4],[0,4,1],[2,0,1]],4,"lines"],
  [[6,253,39,102,3,46,38,38],[22,1,16],[[0,4,2],[1,1,1],[2,0,4]],4,"cross"],
  [[16,16,223,16,227,16,31,16],[3,1,10],[[0,4,2],[1,2,4],[2,6,4]],4,"empty"],
  [[4,132,14,37,33,97,33,37],[28,4,27],[[0,0,4],[1,0,0],[2,4,0]],3,"targets",[37,56,2]],
  [[24,56,104,104,120,233,65,122],[14,8,5],[[0,5,3],[1,0,5],[2,2,3]],4,"burst"],
  [[239,64,207,204,223,40,16,0],[13,16,15],[[0,2,4],[1,3,0],[2,0,4]],4,"lines"],
  [[114,37,62,44,72,76,94,72],[2,11,4],[[0,0,3],[1,4,5],[2,1,6]],3,"lines"],
  [[247,4,6,247,4,4,0,28],[10,19,7],[[0,6,0],[1,2,2],[2,0,2]],3,"lines"],
  [[142,15,14,30,206,254,6,0],[3,26,25],[[0,7,0],[1,5,0],[2,5,3]],4,"targets",[18,1,43,27]],
  [[241,33,32,96,3,235,225,225],[27,12,17],[[0,2,5],[1,1,5],[2,1,0]],4,"chain"],
  [[0,8,247,131,231,227,8,0],[13,27,1],[[0,2,2],[1,3,2],[2,3,5]],4,"burst"],
  [[128,0,244,225,128,0,251,8],[15,27,16],[[0,2,3],[1,5,0],[2,2,0]],3,"lines"],
  [[143,4,196,193,224,226,224,224],[11,20,8],[[0,0,5],[1,0,4],[2,0,6]],4,"cross"],
  [[243,143,16,16,211,16,16,16],[3,3,10],[[0,1,4],[1,0,2],[2,4,2]],4,"empty"],
  [[231,8,8,8,251,202,207,8],[16,3,21],[[0,0,3],[1,6,3],[2,2,2]],4,"targets",[51,2,50,37]],
  [[98,34,34,106,231,32,34,10],[1,25,17],[[0,7,4],[1,4,3],[2,4,0]],3,"chain"],
  [[150,183,167,142,248,88,71,95],[5,4,11],[[0,4,1],[1,5,7],[2,0,6]],4,"lines"],
  [[79,207,127,0,65,9,239,0],[5,7,4],[[0,0,4],[1,5,4],[2,0,7]],4,"lines"],
  [[70,34,130,10,252,191,2,66],[14,19,23],[[0,5,5],[1,3,0],[2,1,6]],4,"cross"],
  [[74,26,10,136,0,138,10,201],[12,6,22],[[0,4,1],[1,2,0],[2,7,1]],3,"lines"],
  [[97,97,225,112,0,159,0,99],[25,5,11],[[0,4,5],[1,5,5],[2,3,0]],4,"targets",[5,42,6,16]],
  [[113,64,159,24,48,112,248,112],[13,6,17],[[0,2,5],[1,1,5],[2,0,4]],4,"chain"],
  [[104,72,241,191,223,72,64,65],[14,2,7],[[0,1,1],[1,2,6],[2,4,5]],4,"burst"],
  [[66,10,2,146,191,0,2,70],[13,14,11],[[0,4,5],[1,4,0],[2,1,6]],3,"lines"],
  [[9,13,245,241,202,8,8,9],[24,17,22],[[0,1,1],[1,2,2],[2,1,3]],4,"cross"],
  [[38,34,253,0,0,6,6,38],[4,23,11],[[0,2,1],[1,2,5],[2,1,2]],4,"empty"],
  [[184,160,47,75,67,151,183,219],[5,4,11],[[0,0,0],[1,2,7],[2,1,4]],4,"lines"],
  [[68,12,12,78,14,15,8,4],[7,25,10],[[0,6,1],[1,0,1],[2,7,0]],3,"chain"],
  [[225,241,225,240,224,96,232,1],[11,3,18],[[0,3,0],[1,7,5],[2,5,5]],4,"burst"],
  [[16,145,0,223,223,195,219,0],[11,6,20],[[0,3,5],[1,6,2],[2,4,2]],4,"lines"],
  [[22,253,4,6,6,16,24,176],[28,7,11],[[0,5,0],[1,1,1],[2,1,4]],4,"cross"],
  [[52,52,52,52,16,172,52,180],[7,27,1],[[0,4,1],[1,2,5],[2,5,4]],3,"lines"],
  [[74,72,72,251,129,200,204,232],[14,18,26],[[0,3,1],[1,3,5],[2,0,5]],4,"targets",[27,28,62,39]],
  [[242,80,223,16,64,17,112,113],[8,16,19],[[1,4,4],[0,2,4],[2,1,5]],4,"chain"],
  [[31,30,62,26,211,156,30,0],[22,10,17],[[0,7,1],[1,4,2],[2,3,1]],5,"lines"],
  [[68,68,64,65,70,12,135,231],[19,20,13],[[0,1,1],[1,6,2],[2,5,5]],4,"cross"],
  [[159,159,0,219,214,199,227,29],[5,27,3],[[0,0,5],[1,3,3],[2,6,2]],4,"lines"],
  [[127,127,111,111,0,64,130,243],[9,11,4],[[0,6,2],[1,0,7],[2,1,4]],5,"targets",[62,5,12,29,17]],
  [[63,5,20,29,29,25,19,29],[6,26,7],[[0,5,2],[1,2,0],[2,1,3]],4,"chain"],
  [[240,48,56,144,240,240,128,248],[3,27,20],[[0,6,4],[1,1,4],[2,1,5]],4,"burst"],
  [[251,254,236,225,251,0,42,0],[19,27,23],[[0,1,0],[1,1,2],[2,0,2]],5,"lines"],
  [[192,192,183,247,81,192,192,208],[27,2,28],[[0,2,1],[1,2,6],[2,2,5]],5,"cross"],
  [[152,216,154,56,168,224,248,248],[15,25,18],[[0,2,6],[1,0,5],[2,4,3]],5,"lines"],
  [[14,14,14,15,3,3,12,73],[16,5,28],[[0,6,0],[1,4,2],[2,0,0]],4,"targets",[1,2,11,56]],
  [[72,108,120,168,120,96,120,120],[10,7,12],[[0,5,1],[1,0,4],[2,3,4]],4,"chain"],
  [[243,244,253,251,227,0,0,112],[13,8,24],[[1,0,2],[0,0,0],[2,2,2]],5,"burst"],
  [[240,195,109,238,204,126,156,158],[5,2,11],[[0,0,2],[1,6,6],[2,1,4]],4,"lines"],
  [[36,4,4,251,32,241,243,20],[12,19,13],[[0,5,1],[2,3,1],[1,5,2]],4,"cross"],
  [[0,143,143,0,0,252,252,207],[1,20,5],[[0,7,4],[1,1,4],[2,5,0]],5,"empty"],
  [[14,10,74,104,248,254,243,10],[16,5,28],[[0,3,0],[1,4,0],[2,4,1]],5,"targets",[9,36,44,55,27]],
  [[32,0,231,0,0,231,243,239],[9,11,16],[[0,5,2],[1,4,4],[2,1,2]],4,"chain"],
  [[44,44,12,12,8,231,172,44],[28,14,2],[[0,2,5],[1,4,3],[2,4,2]],4,"burst"],
  [[63,31,7,223,223,0,64,16],[21,27,25],[[0,0,6],[1,0,3],[2,2,5]],5,"lines"],
  [[223,223,20,16,237,248,16,20],[14,2,5],[[0,4,0],[1,4,4],[2,0,4]],5,"cross"],
  [[248,88,248,224,248,201,152,248],[16,12,3],[[0,5,4],[1,1,5],[2,3,2]],5,"lines"],
  [[88,88,34,104,8,121,121,120],[24,8,10],[[0,2,4],[1,0,4],[2,2,3]],4,"targets",[52,53,11,54]],
  [[183,183,14,206,94,72,121,79],[5,2,11],[[0,5,1],[1,0,3],[2,2,0]],4,"lines"],
  [[159,31,31,28,55,7,3,131],[20,14,27],[[0,6,2],[1,4,2],[2,1,0]],5,"burst"],
  [[35,139,186,56,59,59,63,59],[25,6,26],[[0,0,2],[1,2,0],[2,1,4]],5,"lines"],
  [[201,200,232,201,136,200,192,95],[16,24,5],[[0,3,4],[1,5,5],[2,6,2]],4,"cross"],
  [[240,240,192,0,56,56,248,248],[11,21,5],[[0,0,3],[1,3,6],[2,2,4]],5,"empty"],
  [[59,59,58,0,56,83,59,63],[24,22,14],[[0,2,0],[1,3,1],[2,4,3]],5,"targets",[8,36,1,61,59]],
  [[112,112,112,113,245,161,1,33],[16,21,25],[[0,6,5],[1,0,0],[2,5,4]],4,"chain"],
  [[34,48,2,38,102,38,229,38],[13,16,22],[[0,0,1],[1,2,5],[2,6,1]],4,"burst"],
];

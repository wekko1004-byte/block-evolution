// An explicitly labelled computer opponent. These four functions have no
// access to either deck, the other player's state, hidden gaps or the clock.
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const bounded = (rating) => clamp(Number.isFinite(rating) ? Math.round(rating) : 1000, 500, 1800);

export function computerLevel(rating) {
  const r = bounded(rating);
  return r < 850 ? '入門' : r < 1150 ? '初階' : r < 1450 ? '進階' : '菁英';
}

const timing = [
  [500, 5400],
  [850, 3850],
  [1000, 3200],
  [1150, 2650],
  [1450, 1750],
  [1650, 1230],
  [1800, 930],
];
function interpolate(value, axis) {
  for (let i = 1; i < timing.length; i++) {
    const a = timing[i - 1],
      b = timing[i];
    if ((axis === 0 && value <= b[0]) || (axis === 1 && value >= b[1])) {
      const fraction = clamp((value - a[axis]) / (b[axis] - a[axis]), 0, 1);
      return a[1 - axis] + fraction * (b[1 - axis] - a[1 - axis]);
    }
  }
  return timing.at(-1)[1 - axis];
}

export function computerDelay(rating, random = Math.random) {
  // Two independent samples favour a familiar tempo with occasional pauses.
  const ms = interpolate(bounded(rating), 0);
  return Math.round(ms * (0.68 + 0.32 * (random() + random())));
}

export function adaptRating(rating, { result, moves, score, lines, duration }, calibrated = 0) {
  const r = bounded(rating);
  if (
    ![moves, score, lines, duration].every(Number.isFinite) ||
    moves < 3 ||
    duration <= 0 ||
    (result !== 'win' && result !== 'loss')
  )
    return r;
  const pace = interpolate(duration / (moves + 0.5), 1);
  const efficiency = clamp(850 * (lines / moves - 0.33) + 2 * (score / moves - 60), -220, 120);
  // A short game provides less information about speed or clearing ability.
  const weight = Math.min(1, moves / 24, duration / 35000);
  const expectation = bounded(pace + efficiency);
  const sign = result === 'win' ? 1 : -1;
  // Learn a playing tempo quickly, then let the actual outcomes dominate:
  // a fast player may still get stuck more often than a methodical one.
  const initial = calibrated < 5;
  const step = clamp(
    (initial ? 80 : 48) + sign * (expectation - r) * (initial ? 0.26 : 0.045) * weight,
    16,
    initial ? 180 : 85,
  );
  return bounded(r + sign * step);
}

const count = Array.from({ length: 256 }, (_, n) => n.toString(2).replaceAll('0', '').length);
const potential = [0, 0.1, 0.3, 0.7, 1.4, 2.8, 5, 8, 0];
const height = [22, 12, 7, 4, 2, 1, 0.5, 0];
// Only geometry is cached. All matches use the same finite shape catalogue.
const catalog = new Map();
function placements(piece) {
  if (!piece) return [];
  const signature = String(piece.s);
  if (catalog.has(signature)) return catalog.get(signature);
  const options = [];
  const h = 1 + Math.max(...piece.s.map(([y]) => y)),
    w = 1 + Math.max(...piece.s.map(([, x]) => x));
  for (let r = 0; r <= 8 - h; r++)
    for (let c = 0; c <= 8 - w; c++) {
      const rows = Array(8).fill(0);
      for (const [y, x] of piece.s) rows[r + y] |= 1 << (c + x);
      options.push({ r, c, rows });
    }
  catalog.set(signature, options);
  return options;
}

function legal(board, placement) {
  for (let i = 0; i < 8; i++) if (board[i] & placement.rows[i]) return false;
  return true;
}

// Inspect one other visible piece. Only the strongest levels search beyond
// the immediate board, and never more than the highest-ranked six candidates.
function followup(board, hand, used) {
  let remaining = 0,
    useful = 0,
    mobility = 0,
    best = 0;
  for (let i = 0; i < hand.length; i++) {
    if (i === used || !hand[i].length) continue;
    remaining++;
    let legalMoves = 0;
    for (const placement of hand[i]) {
      if (!legal(board, placement)) continue;
      legalMoves++;
      let cols = 255,
        rows = 0;
      for (let y = 0; y < 8; y++) {
        const line = board[y] | placement.rows[y];
        cols &= line;
        if (line === 255) rows++;
      }
      best = Math.max(best, rows + count[cols]);
    }
    if (legalMoves) useful++;
    mobility += Math.min(12, legalMoves);
  }
  if (!remaining) return 0;
  if (!useful) return -500;
  return best * 12 + Math.max(0, best - 1) * 10 + mobility * 0.17 - (remaining - useful) * 5;
}

export function chooseComputer({ b, parts, pending }, rating, random = Math.random) {
  const r = bounded(rating);
  const skill = (r - 500) / 1300;
  const pressure = (pending?.length ? 2 : 0.45) * (0.24 + skill * 1.3);
  const noise = 1 + 21 * (1 - skill) ** 1.45;
  const mask = b.map((row) => row.reduce((v, cell, c) => (cell ? v | (1 << c) : v), 0));
  const hand = parts.map(placements);
  const options = [];
  const vertical = Array(8);
  for (const [i, list] of hand.entries()) {
    for (const p of list) {
      if (!legal(mask, p)) continue;
      const board = mask.slice();
      let cols = 255,
        rows = 0;
      for (let y = 0; y < 8; y++) {
        board[y] |= p.rows[y];
        cols &= board[y];
        if (board[y] === 255) rows++;
      }
      const n = rows + count[cols];
      let value = n * 37 + Math.max(0, n - 1) * 15 + parts[i].s.length * 1.2 + noise * random();
      vertical.fill(0);
      for (let y = 0; y < 8; y++) {
        const line = (board[y] = board[y] === 255 ? 0 : board[y] & ~cols);
        if (!line) continue;
        const contacts = count[line & (line >> 1)] + (y === 0 ? 0 : count[line & board[y - 1]]);
        value += potential[count[line]] + 0.8 * contacts - pressure * height[y];
        for (let x = 0; x < 8; x++) vertical[x] += (line >> x) & 1;
      }
      for (let x = 0; x < 8; x++) value += potential[vertical[x]];
      options.push({ i, r: p.r, c: p.c, value, board });
    }
  }
  if (!options.length) return null;
  options.sort((a, b) => b.value - a.value);
  if (r > 1150) {
    const cutoff = Math.min(options.length, 2 + Math.floor((r - 1150) / 160));
    for (let j = 0; j < cutoff; j++) {
      const z = options[j];
      z.value += followup(z.board, hand, z.i) * ((r - 1150) / 650);
    }
    options.sort((a, b) => b.value - a.value);
  }
  const width = Math.min(options.length, 2 + Math.round(9 * (1 - skill)));
  const selected =
    random() < 0.5 * (1 - skill) ** 1.65 ? Math.min(width - 1, Math.floor(random() * width)) : 0;
  const { i, r: row, c } = options[selected];
  return { i, r: row, c };
}

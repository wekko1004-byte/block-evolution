// Only the authority deals pieces, applies hits and computes the clock or result.
// Each player's independent deck advances on refill, never on an attack.
import { planAttack } from '../public/lines.js';
export { power } from '../public/lines.js';

export const RULES = Object.freeze({
  countdown: 3000,
  duration: 180000,
  overtime: 30000,
  grace: 25000,
  warning: 4000,
  spacing: 1200,
  minMove: 100,
  rematch: 45000,
});

const COLORS = ['#169bf4', '#ab43ee', '#ffc53a', '#f24767', '#42cb62', '#ff9728'];
const GARBAGE = '#8796b2';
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
const TIERS = [[], [], [], []];
for (const [i, shape] of BASE.entries()) {
  let cells = shape.flatMap((row, y) => [...row].flatMap((v, x) => (v === '1' ? [[y, x]] : [])));
  const seen = new Set();
  for (let turn = 0; turn < 4; turn++) {
    cells.sort(([r, c], [y, x]) => r - y || c - x);
    const signature = String(cells);
    if (seen.has(signature)) break;
    seen.add(signature);
    TIERS[i < 5 ? 0 : i < 9 ? 1 : i < 12 ? 2 : 3].push(cells);
    const bottom = Math.max(...cells.map(([r]) => r));
    cells = cells.map(([r, c]) => [c, bottom - r]);
  }
}

const SHORT = TIERS[0].filter((s) => s.length === 3);
const COMPACT = TIERS[0].filter((s) => s.length <= 2);
const RECTANGLES = TIERS.flat().filter((s) => {
  const h = 1 + Math.max(...s.map(([r]) => r));
  const w = 1 + Math.max(...s.map(([, c]) => c));
  return h * w === s.length && (s.length === 4 || s.length === 6);
});

function random(p, stream, max) {
  // Mulberry32. The server generates an independent, private seed per match.
  p[stream] = (p[stream] + 0x6d2b79f5) >>> 0;
  let t = p[stream];
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * max);
}

function deal(p) {
  const pick = (items) => items[random(p, 'deck', items.length)];
  const piece = (s) => {
    const color = pick(COLORS);
    return { s, c: color, color };
  };
  // A different opening gap and tray slot each game, identical for both players.
  const opening = p.moves === 0;
  const gap = opening ? 1 + random(p, 'deck', 5) : -1;
  const slot = opening ? random(p, 'deck', 3) : -1;
  if (opening) {
    for (let r = 6; r < 8; r++) {
      for (let c = 0; c < 8; c++) {
        if (c !== gap && c !== gap + 1) p.b[r][c] = pick(COLORS);
      }
    }
  }
  const weights = p.moves < 24 ? [72, 99, 100] : p.moves < 60 ? [62, 95, 100] : [52, 90, 99];
  // Reserve one small piece before rolling the other slots. The same three
  // hands always cover a short bar or corner, a compact, and a compact with
  // a rectangle. Selection must never depend on either side's board or tempo.
  const selected = Array(3).fill(null);
  const small = random(p, 'deck', opening ? 2 : 3);
  if (opening) {
    selected[slot] = RECTANGLES.find((s) => s.length === 4);
    selected[(slot + 1 + small) % 3] = pick(COMPACT);
  } else {
    selected[small] = pick(p.moves % 9 === 0 ? SHORT : COMPACT);
    if (p.moves % 9 === 6) selected[(small + 1) % 3] = pick(RECTANGLES);
  }
  for (let i = 0; i < selected.length; i++) {
    if (selected[i]) continue;
    const v = random(p, 'deck', 100);
    const tier = v < weights[0] ? 0 : v < weights[1] ? 1 : v < weights[2] ? 2 : 3;
    const large = selected.some((s) => s && s.length >= 6);
    const available = TIERS[tier].filter((s) => !selected.includes(s) && (!large || s.length < 6));
    selected[i] = pick(available.length ? available : TIERS[0].filter((s) => !selected.includes(s)));
  }
  p.parts = selected.map(piece);
}

export function createGame(id, users, seed, now, rules = RULES) {
  const start = now + rules.countdown;
  const players = users.map(({ key, name, rating }) => {
    const p = {
      key,
      name,
      rating,
      connected: true,
      reconnectUntil: null,
      b: Array.from({ length: 8 }, () => Array(8).fill(null)),
      moves: 0,
      rises: 0,
      score: 0,
      lines: 0,
      combo: 0,
      maxCombo: 0,
      attack: 0,
      cancelled: 0,
      pending: [],
      deck: seed,
      garbage: seed ^ 0xa5a5a5a5,
      lastMove: null,
    };
    deal(p);
    return p;
  });
  return { id, start, end: start + rules.duration, overtime: false, players };
}

export function fits(b, part, r, c) {
  if (!part || !Number.isInteger(r) || !Number.isInteger(c) || r < 0 || c < 0) return false;
  for (const [y, x] of part.s) {
    if (r + y >= 8 || c + x >= 8 || b[r + y][c + x] !== null) return false;
  }
  return true;
}

export function canPlay(p) {
  for (const piece of p.parts) {
    if (!piece) continue;
    for (let r = 0; r < 8; r++) {
      for (let c = 0; c < 8; c++) if (fits(p.b, piece, r, c)) return true;
    }
  }
  return false;
}

function clear(b) {
  let n = 0;
  const ids = new Set();
  for (let i = 0; i < 8; i++) {
    if (b[i].every(Boolean)) {
      n++;
      for (let j = 0; j < 8; j++) ids.add(i * 8 + j);
    }
    if (b.every((row) => row[i])) {
      n++;
      for (let j = 0; j < 8; j++) ids.add(j * 8 + i);
    }
  }
  for (const id of ids) b[id >> 3][id & 7] = null;
  return { n, erased: [...ids] };
}

function consume(p, rules) {
  const hit = p.pending[0];
  if (--hit.rows === 0) p.pending.shift();
  else hit.at += rules.spacing;
}

function exchange(p, op, n, now, rules) {
  const incoming = p.pending.reduce((total, hit) => total + hit.rows, 0);
  const { attack, cancelled } = planAttack(n, p.combo, incoming);
  for (let i = 0; i < cancelled; i++) consume(p, rules);
  p.attack += attack;
  p.cancelled += cancelled;
  if (attack > 0) {
    const tail = op.pending.at(-1);
    const next = tail ? tail.at + tail.rows * rules.spacing : 0;
    const at = Math.max(now + rules.warning, next);
    op.pending.push({ at, rows: attack, gap: random(op, 'garbage', 6) });
  }
  return { attack, cancelled };
}

// The caller must advance all expired timers first. No mutation on invalid commands.
export function move(game, who, cmd, now, rules = RULES) {
  const p = game.players[who];
  const { id, seq, i, r, c } = cmd;
  if (id !== game.id) return { error: 'stale' };
  // A move may still fit after a row arrived in transit, yet describe a
  // different placement. Deployed V40 clients without the field remain valid.
  if (cmd.rises !== undefined && cmd.rises !== (p.rises ?? 0)) return { error: 'board_changed' };
  if (seq !== p.moves + 1) return { error: 'stale' };
  if (now < game.start) return { error: 'not_started' };
  if (now >= game.end || !p.connected) return { error: 'not_in_match' };
  if (p.lastMove !== null && now - p.lastMove < rules.minMove) return { error: 'rate' };
  if (!Number.isInteger(i) || i < 0 || i > 2 || !fits(p.b, p.parts[i], r, c)) return { error: 'illegal' };
  const part = p.parts[i];
  for (const [y, x] of part.s) p.b[r + y][c + x] = part.c;
  p.parts[i] = null;
  p.moves++;
  p.lastMove = now;
  const { n, erased } = clear(p.b);
  p.combo = n ? p.combo + 1 : 0;
  p.maxCombo = Math.max(p.maxCombo, p.combo);
  p.lines += n;
  const gain = part.s.length * 10 + n * (100 + Math.min(6, Math.max(0, p.combo - 1)) * 14);
  p.score += gain;
  if (p.parts.every((v) => v === null)) deal(p);
  const { attack, cancelled } = exchange(p, game.players[1 - who], n, now, rules);
  const event = { type: 'move', who, i, r, c, n, gain, erased, attack, cancelled };
  const finish = canPlay(p) ? null : { winner: 1 - who, reason: 'blocked' };
  return { event, finish };
}

function rise(p, who, rules) {
  if (p.b[0].some(Boolean)) return { loss: 'overflow' };
  p.rises = (p.rises ?? 0) + 1;
  const { gap } = p.pending[0];
  consume(p, rules);
  p.b.shift();
  p.b.push(Array.from({ length: 8 }, (_, c) => (c >= gap && c < gap + 3 ? null : GARBAGE)));
  // A completed column caused by garbage clears for free, without points or counterattack.
  const { erased } = clear(p.b);
  return { event: { type: 'rise', who, risen: 1, erased }, loss: canPlay(p) ? null : 'blocked' };
}

export function nextTime(game) {
  const [a, b] = game.players;
  return Math.min(
    game.end,
    a.reconnectUntil ?? Infinity,
    b.reconnectUntil ?? Infinity,
    a.pending[0]?.at ?? Infinity,
    b.pending[0]?.at ?? Infinity,
  );
}

// Advance exactly one timestamp, resolving simultaneous knockouts without seat bias.
// In particular a late timer or busy server cannot accept a move after the buzzer.
export function advance(game, at, rules = RULES) {
  const [a, b] = game.players;
  if (at >= game.end) {
    if (a.score === b.score && !game.overtime) {
      game.overtime = true;
      game.end += rules.overtime;
      return { events: [{ type: 'overtime' }] };
    }
    if (a.score === b.score) return { finish: { winner: null, reason: 'draw' } };
    return { finish: { winner: a.score > b.score ? 0 : 1, reason: game.overtime ? 'overtime' : 'time' } };
  }
  const events = [],
    losses = [];
  for (const [i, p] of game.players.entries()) {
    if (!p.connected && p.reconnectUntil <= at) {
      losses[i] = 'disconnect';
    } else if (p.pending[0]?.at <= at) {
      const { event, loss } = rise(p, i, rules);
      if (event) events.push(event);
      if (loss) losses[i] = loss;
    }
  }
  if (losses[0] && losses[1]) return { events, finish: { winner: null, reason: 'draw' } };
  if (losses.length) return { events, finish: { winner: losses[0] ? 1 : 0, reason: losses[0] || losses[1] } };
  return { events };
}

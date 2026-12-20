// Inspect newly issued hands independently of the policy that chooses moves.
// A route may use normal line clears and floor retreats. No skill, bonus tile,
// future incoming hit, timer tick or look at the next hand is assumed.
import { playHeight } from '../public/lines.js';
import assert from 'node:assert/strict';

const cache = new Map();
function footprint(part, rows) {
  const key = String(part.s);
  const id = rows + '/' + key;
  if (!cache.has(id)) {
    const options = [];
    const h = 1 + Math.max(...part.s.map(([y]) => y)),
      w = 1 + Math.max(...part.s.map(([, x]) => x));
    for (let y = 0; y <= rows - h; y++)
      for (let x = 0; x <= 8 - w; x++) {
        const m = Array(h).fill(0);
        for (const [r, c] of part.s) m[r] |= 1 << (c + x);
        options.push({ m, y });
      }
    cache.set(id, { key, options, n: part.s.length });
  }
  return cache.get(id);
}
function fits(b, { y, m }) {
  for (let k = 0; k < m.length; k++) if (m[k] & b[y + k]) return false;
  return true;
}
function sequence(b, h, parts, slots) {
  for (let i = 0; i < 3; i++)
    if (slots & (1 << i)) {
      const rest = slots ^ (1 << i);
      for (const z of parts[i].options) {
        if (!fits(b, z)) continue;
        if (!rest) return true;
        const board = b.slice();
        for (let k = 0; k < z.m.length; k++) board[z.y + k] |= z.m[k];
        let cols = 255,
          lines = 0;
        for (let r = 0; r < h; r++) {
          cols &= board[r];
          if (board[r] === 255) lines++;
        }
        if (cols || lines) {
          for (let r = 0; r < h; r++) board[r] = board[r] === 255 ? 0 : board[r] & ~cols;
          while (cols) {
            lines++;
            cols &= cols - 1;
          }
        }
        const retreat = Math.min(b.length - h, lines);
        for (let r = 0; r < retreat; r++) {
          board.pop();
          board.unshift(0);
        }
        if (sequence(board, h + retreat, parts, rest)) return true;
      }
    }
  return false;
}
export function dealAudit() {
  const data = {
    hands: 0,
    repeatedShape: 0,
    repeatedHand: 0,
    overlapPairs: 0,
    twoLarge: 0,
    compact: 0,
    noMove: 0,
    noRoute: 0,
    tiles: 0,
    sizes: {},
  };
  let last = [];
  function add(g, first) {
    assert.ok(g.parts.length === 3 && g.parts.every(Boolean));
    const parts = g.parts.map((p) => footprint(p, g.b.length)).sort((a, b) => b.n - a.n);
    const keys = parts.map((x) => x.key).sort();
    if (first) last = [];
    data.hands++;
    if (new Set(keys).size < 3) data.repeatedShape++;
    if (keys.join('|') === last.join('|')) data.repeatedHand++;
    if (keys.filter((k) => last.includes(k)).length >= 2) data.overlapPairs++;
    if (parts[1].n >= 6) data.twoLarge++;
    if (parts[2].n <= 2) data.compact++;
    for (const { n } of parts) {
      data.tiles += n;
      data.sizes[n] = (data.sizes[n] || 0) + 1;
    }
    const b = g.b.map((row) => row.reduce((m, v, c) => (v ? m | (1 << c) : m), 0));
    if (!parts.some((p) => p.options.some((z) => fits(b, z)))) data.noMove++;
    if (!sequence(b, playHeight(g.b), parts, 7)) data.noRoute++;
    last = keys;
  }
  return { add, data };
}

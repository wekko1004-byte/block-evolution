// Test-only strategies for offline comparisons. No connections to the matchmaker.
import assert from 'node:assert/strict';
export const policies = {
  novice: { ms: 3500, noise: 11, risk: 0.45, look: false, miss: 0.27 },
  regular: { ms: 2500, noise: 5, risk: 0.9, look: false, miss: 0.15 },
  careful: { ms: 1800, noise: 1.5, risk: 1.4, look: true, miss: 0.04 },
  fast: { ms: 950, noise: 4, risk: 1, look: true, miss: 0.08 },
};
const counts = Array.from({ length: 256 }, (_, i) => i.toString(2).replaceAll('0', '').length);
const potential = [0, 0.1, 0.35, 0.9, 1.8, 3.3, 5, 8, 0];
const risks = [22, 12, 7, 4, 2, 1, 0.5, 0];
export function rng(seed) {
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

export function choose(p, policy, random) {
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

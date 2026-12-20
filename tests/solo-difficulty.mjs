// Independent bounded solver. Scores the fraction of immediately appealing
// opening placements which can be completed with perfect subsequent moves.
const pop = Array.from({ length: 256 }, (_, i) => i.toString(2).split('1').length - 1);
const cache = new Map();
function choices(p) {
  if (cache.has(p.id)) return cache.get(p.id);
  const all = [];
  for (let r = 0; r < 8; r++)
    for (let c = 0; c < 8; c++) {
      const mask = Array(8).fill(0);
      if (p.s.some(([y, x]) => r + y > 7 || c + x > 7)) continue;
      for (const [y, x] of p.s) mask[r + y] |= 1 << (c + x);
      mask.r = r;
      mask.c = c;
      all.push(mask);
    }
  cache.set(p.id, all);
  return all;
}

export function difficulty(M, parts, goal, kind, targets = []) {
  const poses = parts.map(choices);
  const usable = [0, 0, 0, 0],
    count = [0, 0, 0, 0];
  let shortest = 4,
    solution;
  const path = [];
  function visit(B, remaining, missing, met, last, marks) {
    const depth = 4 - pop[remaining];
    let won = false;
    for (let i = 0; i < 3; i++)
      if (remaining & (1 << i)) {
        search: for (const z of poses[i]) {
          let rows = 0,
            cols = 255;
          for (let y = 0; y < 8; y++) {
            if (B[y] & z[y]) continue search;
            const row = B[y] | z[y];
            cols &= row;
            if (row === 255) rows |= 1 << y;
          }
          const hits = pop[rows] + pop[cols];
          const next = missing - hits;
          if (depth === 3 && (kind === 'targets' || kind === 'empty' ? !hits : next > 0)) continue;
          const T = B.slice();
          let empty = true;
          for (let y = 0; y < 8; y++) {
            T[y] = rows & (1 << y) ? 0 : (B[y] | z[y]) & ~cols;
            if (T[y]) empty = false;
          }
          const ok =
            met ||
            kind === 'lines' ||
            (kind === 'cross' && cols && rows) ||
            (kind === 'burst' && hits >= 2) ||
            (kind === 'chain' && last && hits);
          const left = kind === 'targets' ? marks.filter((i) => T[i >> 3] & (1 << (i % 8))) : [];
          const done = kind === 'empty' ? empty : kind === 'targets' ? left.length === 0 : next <= 0 && ok;
          if (depth < shortest) {
            path[depth - 1] = [i, z.r, z.c];
            if (done) {
              shortest = depth;
              solution = path.slice(0, depth);
            }
          }
          const good = done || (depth < 3 && visit(T, remaining ^ (1 << i), next, ok, hits, left));
          if (depth === 1) {
            const rank = kind === 'targets' ? Math.min(3, marks.length - left.length) : Math.min(hits, 3);
            count[rank]++;
            if (good) usable[rank]++;
          }
          if (good) {
            won = true;
            if (depth === 3) return true;
          }
        }
      }
    return won;
  }
  visit(M, 7, goal, false, 0, targets);
  const total = count.reduce((a, b) => a + b);
  const wins = usable.reduce((a, b) => a + b);
  const best = count.findLastIndex((n) => n > 0);
  const direct = usable[best] / count[best];
  const fraction = wins / total;
  return { shortest, total, wins, direct, fraction, solution };
}

if (process.argv[1]?.endsWith('solo-difficulty.mjs')) {
  const { campaignPuzzle } = await import('../public/solo.js');
  const results = [];
  for (let level = 1; level <= 300; level++) {
    const { board, parts, goal, kind, targets } = campaignPuzzle(level);
    const M = board.map((row) => row.reduce((m, tile, i) => (tile ? m | (1 << i) : m), 0));
    const result = difficulty(M, parts, goal, kind, targets);
    const n = Math.floor((level - 1) / 30);
    const t = (results[n] ||= {
      one: 0,
      two: 0,
      three: 0,
      fraction: 0,
      direct: 0,
      winning: 0,
      unique: 0,
      traps: 0,
    });
    if (result.shortest === 1) t.one++;
    if (result.shortest === 2) t.two++;
    if (result.shortest === 3) t.three++;
    t.fraction += (result.fraction * 100) / 30;
    t.direct += (result.direct * 100) / 30;
    t.winning += result.wins / 30;
    if (result.wins === 1) t.unique++;
    if (result.direct === 0) t.traps++;
  }
  console.table(results);
}

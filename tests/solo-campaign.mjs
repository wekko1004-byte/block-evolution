// Build V40's book from the V30 puzzle corpus plus constructed clear waves.
// Verification needs only the committed files. To regenerate:
// git show 8bf3a4f95ab8b519f69df580fccf49c28f6d658b:index.html | node tests/solo-campaign.mjs --build
import assert from 'node:assert/strict';
import { difficulty } from './solo-difficulty.mjs';
import { readFileSync, writeFileSync } from 'node:fs';

const source = new URL('../public/solo.js', import.meta.url);
const table = () =>
  JSON.parse(
    '[' +
      readFileSync(source, 'utf8').split('const BOOK = [')[1].split('];')[0].trim().replace(/,$/, '') +
      ']',
  );
let seed = 0x4054feab;
const rnd = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
const pick = (a) => a[Math.floor(rnd() * a.length)];
const shuffle = (a) => {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};
const base = [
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
const shapes = [];
for (const pattern of base) {
  let s = pattern.flatMap((row, r) => [...row].flatMap((v, c) => (v === '1' ? [[r, c]] : [])));
  const seen = new Set();
  for (let n = 0; n < 4; n++) {
    s.sort(([y, x], [r, c]) => y - r || x - c);
    const key = s.map(([y, x]) => y * 8 + x).join(',');
    if (seen.has(key)) break;
    seen.add(key);
    shapes.push(s);
    const bottom = Math.max(...s.map((v) => v[0]));
    s = s.map(([r, c]) => [c, bottom - r]);
  }
}
const poses = shapes.map((s) => {
  const out = [];
  for (let r = 0; r < 8; r++)
    for (let c = 0; c < 8; c++) {
      if (s.some(([y, x]) => r + y >= 8 || c + x >= 8)) continue;
      const cells = s.map(([y, x]) => (r + y) * 8 + c + x);
      out.push({ r, c, cells });
    }
  return out;
});
const lines = Array.from({ length: 16 }, (_, n) =>
  Array.from({ length: 8 }, (_, x) => (n < 8 ? n * 8 + x : x * 8 + n - 8)),
);
const rowMasks = (B) =>
  Array.from({ length: 8 }, (_, r) => B.slice(8 * r, 8 * r + 8).reduce((m, v, i) => m | (v ? 1 << i : 0), 0));
const cells = (M) => M.flatMap((m) => Array.from({ length: 8 }, (_, i) => Number(!!(m & (1 << i)))));
const full = (B) => lines.filter((line) => line.every((i) => B[i]));

function play(B, pose) {
  const out = B.slice();
  for (const i of pose.cells) {
    if (out[i]) return null;
    out[i] = 1;
  }
  const complete = full(out);
  for (const line of complete) for (const i of line) out[i] = 0;
  return {
    out,
    n: complete.length,
    cross: complete.some((a) => a[1] === a[0] + 1) && complete.some((a) => a[1] === a[0] + 8),
  };
}

// Choose the intended number of row/column clears on each turn.
function waves(kind, goal, chapter) {
  if (goal === 1) return [1, 0, 0];
  if (kind === 'cross' || kind === 'burst') {
    if (goal === 2) return [0, 0, 2];
    if (goal === 3)
      return pick([
        [1, 0, 2],
        [0, 1, 2],
        [0, 2, 1],
      ]);
    if (goal === 4)
      return pick([
        [1, 1, 2],
        [1, 2, 1],
        [0, 2, 2],
      ]);
    return [1, 2, 2];
  }
  if (kind === 'chain') {
    if (goal === 2) return [0, 1, 1];
    if (goal === 3) return [1, 1, 1];
    return shuffle([1, 1, 2]);
  }
  if (goal === 2)
    return chapter === 0 && rnd() < 0.6
      ? [1, 1, 0]
      : pick([
          [0, 1, 1],
          [1, 0, 1],
          [0, 0, 2],
        ]);
  if (goal === 3)
    return pick([
      [1, 1, 1],
      [0, 1, 2],
      [1, 0, 2],
    ]);
  if (goal === 4) return shuffle([1, 1, 2]);
  return [1, 2, 2];
}

function construct(kind, goal, chapter, easy) {
  const spec = waves(kind, goal, chapter);
  const initial = Array(64).fill(0),
    state = initial.slice();
  const ids = [],
    proof = [],
    targets = [];
  let overlaps = 0;
  const horizontal = rnd() < 0.5;
  for (let turn = 0; turn < 3; turn++) {
    let candidates;
    if (kind === 'empty') candidates = horizontal ? [1, 3, 5, 10, 20, 22] : [2, 4, 5, 11, 21, 23];
    else if (easy) candidates = [1, 2, 3, 4, 5, 10, 11];
    else candidates = shapes.map((_, i) => i).filter((i) => i > 0 && (chapter > 4 || shapes[i].length <= 5));
    const id = pick(candidates),
      z = pick(poses[id]);
    if (z.cells.some((i) => state[i] > 0)) return;
    ids.push(id);
    proof.push([turn, z.r, z.c]);
    if (z.cells.some((i) => state[i] < 0)) overlaps++;
    for (const i of z.cells) state[i] = 1;
    const eligible = lines.filter(
      (line) => line.some((i) => z.cells.includes(i)) && !line.some((i) => state[i] < 0),
    );
    if (eligible.length < spec[turn]) return;
    shuffle(eligible);
    if (kind === 'empty')
      eligible.sort((a, b) => {
        const score = (line) =>
          (line[1] - line[0] === (horizontal ? 1 : 8) ? 16 : 0) + line.filter((i) => state[i] === 1).length;
        return score(b) - score(a);
      });
    const selected = eligible.slice(0, spec[turn]);
    for (const line of selected) {
      const fill = line.filter((i) => state[i] === 0);
      if (!fill.length) return;
      for (const i of fill) initial[i] = 1;
      if (kind === 'targets') {
        const choices = fill.filter((i) => !targets.includes(i));
        if (choices.length) targets.push(pick(choices));
      }
    }
    for (const line of selected) for (const i of line) state[i] = -1;
  }
  if (kind === 'empty' && state.some((i) => i > 0)) return;
  if (kind !== 'empty') {
    const extras = easy
      ? 1
      : Math.round(3 + Math.min(4, chapter) * 0.5 - Math.max(0, chapter - 5) + rnd() * 3);
    const candidates = shuffle(state.map((v, i) => (v === 0 ? i : -1)).filter((i) => i >= 0));
    for (const i of candidates.slice(0, extras)) initial[i] = 1;
  }
  if (full(initial).length || (kind === 'targets' && targets.length < 2)) return;
  let B = initial,
    cross = false;
  for (const [i, r, c] of proof) {
    const z = poses[ids[i]].find((a) => a.r === r && a.c === c);
    const result = play(B, z);
    if (!result || result.n !== spec[i]) return;
    if (result.cross) cross = true;
    B = result.out;
  }
  if (kind === 'cross' && !cross) return;
  if (kind === 'empty' && B.some(Boolean)) return;
  const row = [rowMasks(initial), ids, proof, goal, kind];
  if (kind === 'targets') row.push(targets);
  return { row, overlaps };
}

// Estimate difficulty from the minimum solution depth and the fraction of
// plausible first moves that can still lead to a win. Periodic lighter boards
// give late chapters breathing room, with harder finales every ten stages.
function scoreCandidate(data, level) {
  const {
    row: [M, ids, , goal, kind, targets],
    overlaps,
  } = data;
  const parts = ids.map((id) => ({ id, s: shapes[id] }));
  const { shortest, fraction, direct, wins } = difficulty(M, parts, goal, kind, targets);
  if (!wins) return -Infinity;
  const varied = new Set(ids).size;
  const final = level % 10 === 0;
  const hard = Math.min(1, (level - 1) / 300 + (final ? 0.17 : 0));
  const teach = level <= 2 || level === 7 || level === 9;
  const short = level <= 10 || (level < 45 && level % 3) || (level < 90 && level % 5 === 2);
  const depth = teach ? 1 : short ? 2 : 3;
  const openingRate = Math.max(0.055, 0.52 * (1 - hard) ** 3);
  const trap = (final && level > 90) || (level > 180 && level % 7 === 4);
  const directRate = trap ? 0.1 : Math.min(1, 1.15 - 0.86 * hard);
  return (
    1.5 * varied +
    hard * 4 * overlaps -
    36 * Math.abs(depth - shortest) -
    12 * Math.abs(openingRate - fraction) -
    22 * Math.abs(directRate - direct) -
    (level > 180 && wins > 3 ? 2 : 0)
  );
}

function target(level, chapter) {
  const kinds = [
    'lines',
    'targets',
    'chain',
    'burst',
    'lines',
    'cross',
    'empty',
    'targets',
    'chain',
    'burst',
    'lines',
    'cross',
  ];
  let kind = kinds[(level + chapter) % kinds.length];
  if (level <= 5) kind = 'lines';
  if (level === 6) kind = 'targets';
  if (level === 7) kind = 'burst';
  if (level === 8) kind = 'chain';
  if (level === 9) kind = 'cross';
  if (level === 10) kind = 'empty';
  let goal = level <= 2 ? 1 : chapter < 2 ? 2 : chapter < 5 ? 3 : chapter < 9 ? 4 : 5;
  if (chapter >= 2 && level % 4 === 0) goal--;
  if (level > 10 && goal === 2 && ['cross', 'burst'].includes(kind)) goal = 3;
  if (kind === 'chain') goal = Math.min(4, goal);
  if (kind === 'empty') goal = Math.max(3, goal);
  return { kind, goal };
}

function build() {
  const file = process.argv[3];
  const html = readFileSync(file || 0, 'utf8');
  const legacy = JSON.parse(html.split('const CAMPAIGN_LEVELS=')[1].split(';')[0]);
  const book = [],
    used = new Set();
  for (let level = 1; level <= 300; level++) {
    const chapter = Math.floor((level - 1) / 30);
    const { goal, kind } = target(level, chapter);
    if (level > 10 && level % 10 === 3) {
      const row = legacy[level - 1];
      book.push([...row, 'lines']);
      used.add(row[0].join(','));
      continue;
    }
    let best,
      high = -Infinity,
      found = 0;
    for (let attempt = 0; attempt < 20000 && found < (kind === 'empty' ? 8 : 16); attempt++) {
      const candidate = construct(kind, goal, chapter, level <= 10);
      if (!candidate || used.has(candidate.row[0].join(','))) continue;
      const score = scoreCandidate(candidate, level);
      if (score > high) {
        best = candidate.row;
        high = score;
      }
      found++;
    }
    assert.ok(best, 'failed construction at ' + level + ' ' + kind + ' ' + goal);
    used.add(best[0].join(','));
    book.push(best);
  }
  saveBook(retune(book));
}

// Keep the same level number, layout, targets and goal. Only substitute a
// repeated or second oversized piece when a different hand can be proved
// at the same minimum depth with comparable opening options.
function retune(book) {
  return book.map((row, index) => {
    const [M, ids, , goal, kind, targets] = row;
    const large = (id) => shapes[id].length >= 6;
    if (new Set(ids).size === 3 && ids.filter(large).length <= 1) return row;
    const solve = (hand) =>
      difficulty(
        M,
        hand.map((id) => ({ id, s: shapes[id] })),
        goal,
        kind,
        targets,
      );
    const ref = solve(ids);
    let best = row,
      cost = Infinity;
    for (const [slot, old] of ids.entries()) {
      if (ids.indexOf(old) === ids.lastIndexOf(old) && !large(old)) continue;
      const seen = new Set(ids);
      for (let id = 1; id < shapes.length; id++) {
        if (seen.has(id) || Math.abs(shapes[id].length - shapes[old].length) > 2) continue;
        const hand = ids.slice();
        hand[slot] = id;
        if (hand.filter(large).length > 1) continue;
        const next = solve(hand);
        if (!next.wins || next.shortest !== ref.shortest || (ref.direct > 0 && !next.direct)) continue;
        const delta =
          Math.abs(next.fraction - ref.fraction) * 18 +
          Math.abs(next.direct - ref.direct) * 2 +
          Math.abs(shapes[id].length - shapes[old].length) * 0.25;
        if (delta < cost && delta <= 2.5) {
          cost = delta;
          best = row.slice();
          best[1] = hand;
          best[2] = next.solution;
        }
      }
    }
    // A repeated shape can be essential to the original proof. Search
    // combinations of equal or similar total area if a single swap failed.
    if (best === row || new Set(best[1]).size < 3) {
      const area = (hand) => hand.reduce((n, id) => n + shapes[id].length, 0);
      const initial = area(ids);
      const tried = new Set();
      for (const keep of new Set(ids))
        for (let a = 1; a < shapes.length; a++)
          for (let b = a + 1; b < shapes.length; b++) {
            if (a === keep || b === keep) continue;
            const hand = [keep, a, b].sort((a, b) => a - b);
            const tiles = Math.abs(area(hand) - initial);
            const signature = hand.join(',');
            if (tiles > 2 || hand.filter(large).length > 1 || tried.has(signature)) continue;
            tried.add(signature);
            const next = solve(hand);
            if (!next.wins || next.shortest !== ref.shortest || (ref.direct > 0 && !next.direct)) continue;
            const delta =
              Math.abs(next.fraction - ref.fraction) * 10 +
              Math.abs(next.direct - ref.direct) * 2 +
              tiles * 0.2;
            if (delta < cost && delta <= 3) {
              cost = delta;
              best = row.slice();
              best[1] = hand;
              best[2] = next.solution;
            }
          }
    }
    if (best !== row) console.log('rebalanced', index + 1, ids, 'to', best[1]);
    return best;
  });
}
function saveBook(book) {
  const head = readFileSync(source, 'utf8').split('const BOOK = [')[0];
  const lines = book.map((row) => '  ' + JSON.stringify(row) + ',').join('\n');
  writeFileSync(source, head + 'const BOOK = [\n' + lines + '\n];\n');
}

if (process.argv[2] === '--build') build();
if (process.argv[2] === '--retune') saveBook(retune(table()));
const {
  createGame,
  place,
  campaignPuzzle,
  campaignHint,
  fresh,
  full: engineFull,
} = await import('../public/solo.js');
const seen = new Set(),
  totals = {},
  stats = [];
for (const [index, [M, ids, proof, goal, kind = 'lines', targets = []]] of table().entries()) {
  const level = index + 1;
  assert.ok(!seen.has(M.join(',')), 'duplicate board ' + level);
  seen.add(M.join(','));
  totals[kind] = (totals[kind] || 0) + 1;
  const chapter = Math.floor(index / 30);
  const row = (stats[chapter] ||= {
    chapter: chapter + 1,
    overlapping: 0,
    direct: 0,
    placements: 0,
    reachable: 0,
    moves: 0,
    goals: 0,
  });
  row.goals += goal;
  const p = campaignPuzzle(level);
  const g = createGame('campaign', fresh(), level);
  assert.equal(engineFull(g.b).n, 0);
  const analysis = difficulty(
    M,
    ids.map((id) => ({ id, s: shapes[id] })),
    goal,
    kind,
    targets,
  );
  assert.ok(analysis.wins && analysis.shortest <= 3, 'independent solver failed ' + level);
  assert.equal(g.parts.length, 3);
  assert.deepEqual(g.targets, targets);
  for (const i of targets) assert.ok(g.b[i >> 3][i % 8], 'bad target ' + level);
  const B = cells(M);
  // Every legal first drop is a distinct request for the in-game hint
  // solver. A returned hint must actually finish the level in time. Count
  // successful paths against the independent search, including lost starts.
  let reachable = 0;
  for (const [slot, part] of p.parts.entries())
    for (const z of poses[part.id]) {
      const v = play(B, z);
      if (!v) continue;
      row.placements++;
      if (v.n) row.direct++;
      const child = createGame('campaign', fresh(), level);
      assert.ok(place(child, slot, z.r, z.c));
      let steps = 0;
      while (!child.ended) {
        const next = campaignHint(child);
        if (!next) break;
        assert.ok(++steps <= 2 && place(child, ...next));
      }
      if (steps) assert.equal(child.reason, 'win', 'non-winning hint at level ' + level);
      if (child.reason === 'win') reachable++;
    }
  assert.equal(reachable, analysis.wins, 'incorrect count of solvable openings at level ' + level);
  row.reachable += reachable;
  let state = B,
    cleared = new Set(),
    overlap = false;
  for (const [i, r, c] of proof) {
    const z = poses[ids[i]].find((v) => v.r === r && v.c === c);
    const result = play(state, z);
    assert.ok(result, 'illegal generated drop ' + level);
    if (z.cells.some((k) => cleared.has(k))) overlap = true;
    result.out.forEach((v, k) => {
      if (!v && (state[k] || z.cells.includes(k))) cleared.add(k);
    });
    state = result.out;
  }
  if (overlap) row.overlapping++;
  for (const move of p.answer) {
    assert.ok(place(g, ...move), 'proof rejected ' + level);
    if (g.ended) break;
  }
  assert.equal(g.reason, 'win', 'unsolvable ' + level);
  row.moves += g.moves;
  const hintGame = createGame('campaign', fresh(), level);
  while (!hintGame.ended) {
    const hint = campaignHint(hintGame);
    assert.ok(hint && place(hintGame, ...hint), 'wrong hint ' + level);
  }
  assert.equal(hintGame.reason, 'win', 'hint did not lead to win ' + level);
}
assert.equal(seen.size, 300);
console.table(stats);
console.log(
  'legal starts',
  stats.reduce((a, x) => a + x.placements, 0),
  'with solution',
  stats.reduce((a, x) => a + x.reachable, 0),
);
console.log('verified unique boards, solutions and adaptive hints', totals);

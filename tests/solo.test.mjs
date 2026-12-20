import test from 'node:test';
import assert from 'node:assert/strict';
import { playHeight, WALL } from '../public/lines.js';
import {
  COLORS,
  LEGACY_KEY,
  PROFILE_KEY,
  RUN,
  SPEED_ROWS,
  best,
  campaignHint,
  campaignPuzzle,
  chargeNeed,
  createGame,
  earnedModeXP,
  fits,
  fresh,
  full,
  hasMove,
  loadProfile,
  masteryThresholds,
  mergeProfiles,
  migrateProfile,
  modeProgress,
  modeXPCap,
  modeXPNeed,
  pickRun,
  place,
  risePush,
  runDef,
  runSlots,
  saveProfile,
  settle,
} from '../public/solo.js';

const one = { id: 0, s: [[0, 0]], color: COLORS[0] };
const plain = (mode) => createGame(mode, fresh(), 1, 42);
function storageHarness(t, entries, fail = false) {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const values = new Map(Object.entries(entries));
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k) => values.get(k) ?? null,
      setItem: (k, v) => {
        if (fail) throw new Error('storage denied');
        values.set(k, v);
      },
    },
  });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else delete globalThis.localStorage;
  });
  return values;
}

test('identical seeds reproduce the opening and retirement of boss preserves its records', () => {
  for (const mode of ['classic', 'speed', 'evolution', 'campaign']) {
    const a = plain(mode),
      b = plain(mode);
    assert.deepEqual(a, b);
    assert.equal(a.parts.length, 3);
    assert.ok(hasMove(a));
    assert.equal(full(a.b).n, 0);
    assert.ok(a.parts.every((p) => p.c === p.color && COLORS.includes(p.color)));
  }
  assert.throws(() => plain('boss'), TypeError);
  assert.throws(() => plain('arena'), TypeError);
});

test('only evolution receives progression boosts or skill choices', () => {
  const profile = fresh();
  profile.evoXP = modeXPCap;
  profile.levels.light = 5;
  for (const mode of ['classic', 'campaign', 'speed']) {
    const g = createGame(mode, profile, 1, 42);
    assert.equal(g.modeLevel, 1);
    assert.equal(g.runPending, false);
    assert.equal(g.runOffers.length, 0);
    assert.equal(earnedModeXP({ ...g, score: 100000 }), 0);
    assert.deepEqual(g.parts, plain(mode).parts);
  }
  const advanced = createGame('evolution', profile, 1, 42);
  assert.equal(advanced.modeLevel, 100);
  assert.ok(advanced.runPending);
});

test('input rejection cannot consume moves, energy or random seed', () => {
  const g = plain('classic');
  g.parts = [one, one, one];
  g.b[5][5] = COLORS[1];
  const initial = structuredClone(g);
  for (const move of [
    [0, -1, 1],
    [0, 0, 8],
    [0, 1, NaN],
    [2, 5, 5],
    [3, 0, 0],
    ['1', 3, 3],
    [1, 2.5, 1],
  ]) {
    assert.equal(place(g, ...move), null);
    assert.deepEqual(g, initial);
  }
  assert.ok(place(g, 1, 0, 0));
  assert.equal(place(g, 1, 0, 1), null);
  assert.equal(g.moves, 1);
  settle(fresh(), g);
  assert.equal(place(g, 0, 1, 1), null);
});

test('crossing clear counts both axes, removes intersections once and supplies preview indices', () => {
  for (const size of [1, 2]) {
    const g = plain('classic');
    const p =
      size === 1
        ? one
        : {
            id: 5,
            s: [
              [0, 0],
              [0, 1],
              [1, 0],
              [1, 1],
            ],
            color: COLORS[0],
          };
    g.parts = [p, one, one];
    for (let r = 0; r < 8; r++)
      for (let c = 0; c < 8; c++) {
        if (r < size !== c < size) g.b[r][c] = COLORS[3];
      }
    const result = place(g, 0, 0, 0);
    assert.equal(result.n, 2 * size);
    assert.equal(result.erased.length, 16 * size - size ** 2);
    assert.equal(new Set(result.erased).size, result.erased.length);
    assert.deepEqual(result.rows, size === 1 ? [0] : [0, 1]);
    assert.deepEqual(result.cols, result.rows);
    assert.equal(g.lines, size * 2);
    assert.ok(result.gain > 100 * size * 2);
    assert.ok(!g.b.flat().some(Boolean));
  }
});

test('classic lets the player keep placing, without rises, skills, rescues or challenge bonuses', () => {
  const g = plain('classic');
  assert.equal(g.b.flat().filter(Boolean).length, 0);
  for (let hand = 0; hand < 50; hand++) {
    const before = structuredClone(g);
    assert.equal(risePush(g).raised, false);
    assert.deepEqual(g, before);
    for (const move of g.dealPlan) {
      const nCells = g.parts[move[0]].s.length;
      const fx = place(g, ...move);
      assert.ok(fx);
      const n = fx.n;
      const expected =
        nCells * 10 +
        (n
          ? Math.round((100 * n + 30 * (n - 1) ** 2) * (1 + 0.14 * Math.min(18, g.combo - 1))) +
            (g.b.flat().some(Boolean) ? 0 : 240)
          : 0);
      assert.equal(fx.gain, expected);
      assert.equal(fx.retreat, 0);
      assert.equal(g.ended, false);
      assert.equal(g.riseCount, 0);
      assert.equal(g.helpUsed, undefined);
      assert.equal(g.runPending, false);
    }
  }
  assert.equal(g.moves, 150);
});

test('skills that trigger on refill keep a playable route through the new hand', () => {
  const p = fresh();
  p.evoXP = modeXPCap;
  for (let seed = 1; seed <= 36; seed++) {
    const g = createGame('evolution', p, 1, Math.imul(seed, 0x9e3779b1));
    g.runPending = false;
    for (let hand = 0; hand < 10; hand++) {
      const route = structuredClone(g.dealPlan);
      assert.equal(route.length, 3);
      for (const [j, step] of route.entries()) {
        // Charge only at the refill boundary so the witnessed route can
        // be replayed without a later skill changing the remaining pieces.
        g.runPending = false;
        g.runSkills =
          j < 2
            ? {}
            : Object.fromEntries(
                ['light', 'slide', 'gap', 'spin', 'mirror', 'reroll', 'trim', 'forge'].map((id) => [
                  id,
                  { level: 4, charge: 100 },
                ]),
              );
        assert.ok(place(g, ...step));
        assert.ok(!g.ended);
      }
    }
  }
});

test('classic can occupy the top, but loses immediately on an unplayable remaining piece from round one', () => {
  const g = plain('classic');
  g.b = g.b.map((row, y) => row.map((_, x) => ((x + y) % 2 ? COLORS[1] : null)));
  const pair = {
    id: 1,
    s: [
      [0, 0],
      [0, 1],
    ],
    color: COLORS[1],
  };
  g.parts = [one, one, pair];
  assert.ok(place(g, 0, 0, 0));
  assert.equal(g.ended, false);
  assert.ok(place(g, 1, 7, 7));
  assert.equal(g.reason, 'stuck');
  assert.equal(hasMove(g), false);
  assert.deepEqual(g.parts, [null, null, pair]);
  assert.equal(g.riseCount, 0);
  assert.equal(g.helpUsed, undefined);
});

test('only speed gets twelve rows and all are usable after the floor retreats', () => {
  for (const mode of ['campaign', 'classic', 'evolution']) assert.equal(plain(mode).b.length, 8);
  const g = plain('speed');
  assert.equal(g.b.length, 12);
  assert.equal(playHeight(g.b), 11);
  g.b = Array.from({ length: SPEED_ROWS }, (_, r) =>
    Array.from({ length: 8 }, (_, c) => (r < SPEED_ROWS - 2 && (r + c) % 2 ? COLORS[0] : null)),
  );
  const square = {
    s: [
      [0, 0],
      [0, 1],
      [1, 0],
      [1, 1],
    ],
    color: COLORS[1],
  };
  g.parts = [square, null, null];
  assert.ok(hasMove(g));
  assert.equal(fits(square, SPEED_ROWS - 1, 6, g.b), false);
  assert.ok(place(g, 0, SPEED_ROWS - 2, 6));
  assert.equal(g.b[SPEED_ROWS - 1][7], square.color);
});

test('speed rewards successive clears after the visible combo counter is removed', () => {
  const g = plain('speed');
  g.parts = [one, one, one];
  for (const i of [0, 1, 2]) {
    g.b[playHeight(g.b) - 1].fill(COLORS[0], 1);
    const fx = place(g, i, playHeight(g.b) - 1, 0);
    assert.equal(g.combo, i + 1);
    assert.equal(fx.gain, 400 + 14 * i);
    assert.equal(fx.retreat, i === 0 ? 1 : 0);
  }
});

test('speed starts at 12 seconds and cannot go below five seconds even at high scores', () => {
  const g = plain('speed');
  assert.equal(g.riseMs, 12000);
  for (let step = 1; step <= 100; step++) {
    g.b = Array.from({ length: SPEED_ROWS }, () => Array(8).fill(null));
    g.score = step >= 60 ? 1000000 : 0;
    risePush(g);
    assert.equal(g.riseMs, Math.max(5000, 12000 - 310 * step));
    assert.equal(g.ended, false);
  }
  const high = plain('speed');
  high.score = 1000000;
  risePush(high);
  assert.equal(high.riseMs, 5000);
});

test('opening hands and speed forecasts vary without changing the announced pieces', () => {
  const opens = new Set();
  for (let seed = 0; seed < 240; seed++) {
    const g = createGame('speed', fresh(), 1, Math.imul(seed, 0x9e3779b1));
    const ids = g.parts.map((p) => p.id);
    opens.add(ids.sort((a, b) => a - b).join(','));
    assert.equal(g.dealClears, 1);
    assert.ok(g.parts.some((part) => part.s.every(([r]) => r === 0)));
    assert.equal(new Set(ids).size, 3);
    for (let turn = 0; turn < 10; turn++) {
      const next = structuredClone(g.nextParts);
      assert.equal(new Set(next.map((p) => p.id)).size, 3);
      assert.equal(next.filter((p) => p.s.length === 1).length, 1);
      assert.ok(next.every((q) => q.id === 0 || !g.parts.some((p) => p.id === q.id)));
      assert.ok(next.reduce((n, p) => n + p.s.length, 0) <= 11);
      // Refresh the empty field between hands to isolate the deck.
      for (let i = 0; i < 3; i++) {
        g.b = Array.from({ length: SPEED_ROWS }, () => Array(8).fill(null));
        assert.ok(place(g, i, 0, 0));
      }
      assert.deepEqual(g.parts, next);
    }
  }
  assert.equal(opens.size, 12);
});

test('the initial evolution draft has a scoring and a space option, never a solo resonance', () => {
  const p = fresh();
  p.evoXP = modeXPCap;
  const scoring = new Set(['bonus', 'guard', 'dual', 'heavy']);
  for (let seed = 0; seed < 256; seed++) {
    const g = createGame('evolution', p, 1, seed);
    assert.equal(new Set(g.runOffers).size, 3);
    assert.ok(!g.runOffers.includes('resonance'));
    assert.ok(g.runOffers.some((x) => scoring.has(x)));
    assert.ok(g.runOffers.some((x) => !scoring.has(x)));
  }
});

test('a rise into the ceiling never clears a column, awards points or discards a top cell', () => {
  for (const first of [0, 1]) {
    const g = plain('speed');
    g.b = Array.from({ length: SPEED_ROWS }, () => Array(8).fill(null));
    for (let r = first; r < SPEED_ROWS; r++) g.b[r][4] = COLORS[0];
    g.score = 1234;
    g.lines = 11;
    g.combo = 3;
    const old = structuredClone(g);
    assert.deepEqual(risePush(g), { lost: true, raised: first === 1 });
    assert.equal(g.reason, 'top');
    assert.equal(g.score, 1234);
    assert.equal(g.lines, 11);
    assert.equal(g.combo, 3);
    assert.deepEqual(g.nextParts, old.nextParts);
    assert.equal(g.b.flat().filter((x) => x === COLORS[0]).length, SPEED_ROWS - first);
    const end = structuredClone(g);
    assert.ok(risePush(g).lost);
    assert.deepEqual(g, end);
  }
});

test('solid speed floor rejects all placement, survives time, and never becomes a scoring line', () => {
  for (let i = 0; i < 32; i++) {
    const g = createGame('speed', fresh(), 1, Math.imul(i, 0x9e3779b1));
    const forecast = structuredClone(g.nextParts);
    for (let h = SPEED_ROWS - 1; h >= 0; h--) {
      assert.equal(playHeight(g.b), h);
      assert.equal(full(g.b).n, 0);
      assert.equal(g.score, 0);
      assert.equal(g.lines, 0);
      assert.deepEqual(g.nextParts, forecast);
      assert.equal(g.ended, h === 0);
      assert.ok(
        g.b
          .slice(h)
          .flat()
          .every((v) => v === WALL),
      );
      assert.equal(fits(one, h, 0, g.b), false);
      if (h === 0) break;
      const ms = g.riseMs;
      assert.equal(risePush(g).lost, h === 1);
      assert.ok(g.riseMs <= ms && g.riseMs >= 5000);
    }
    assert.equal(g.reason, 'top');
  }
});

test('one through four line clears lower exactly the available layers, preserving all other cells and timing', () => {
  for (const layers of [0, 1, 2, 3, 4])
    for (let n = 1; n <= 4; n++) {
      const g = plain('speed');
      const height = SPEED_ROWS - layers;
      g.b = Array.from({ length: SPEED_ROWS }, (_, i) => Array(8).fill(i < height ? null : WALL));
      for (let y = 0; y < n; y++) g.b[y].fill(COLORS[0], 1);
      // Avoid filling verticals when all playable rows would be filled.
      if (n === height) continue;
      const marker = height - 1;
      g.b[marker][1] = COLORS[4];
      g.parts = [{ s: Array.from({ length: n }, (_, y) => [y, 0]), color: COLORS[2] }, one, one];
      if (n + 1 === height) g.b[marker][1] = null;
      const ms = g.riseMs;
      const x = place(g, 0, 0, 0);
      const retreat = Math.min(layers, n);
      assert.equal(x.n, n);
      assert.equal(x.retreat, retreat);
      assert.equal(g.lines, n);
      assert.equal(g.riseMs, ms);
      assert.equal(x.erased.length, 8 * n);
      assert.equal(playHeight(g.b), height + retreat);
      if (n + 1 < height) assert.equal(g.b[marker + retreat][1], COLORS[4]);
      assert.ok(
        g.b
          .slice(height + retreat)
          .flat()
          .every((v) => v === WALL),
      );
      const score = g.score;
      assert.equal(risePush(g).lost, false);
      assert.equal(playHeight(g.b), height + retreat - 1);
      assert.equal(g.score, score);
    }
});

test('a manual cross above the floor clears only gems and retreats two layers', () => {
  const g = plain('speed');
  risePush(g);
  const height = SPEED_ROWS - 2;
  for (let y = 0; y < height; y++) if (y !== 3) g.b[y][2] = COLORS[2];
  g.b[3].fill(COLORS[1]);
  g.b[3][2] = null;
  g.parts = [one, one, one];
  assert.equal(full(g.b).n, 0);
  const fx = place(g, 0, 3, 2);
  assert.deepEqual(fx.rows, [3]);
  assert.deepEqual(fx.cols, [2]);
  assert.equal(fx.n, 2);
  assert.equal(fx.retreat, 2);
  assert.equal(fx.erased.length, height + 7);
  assert.ok(fx.erased.every((id) => id < height * 8));
  assert.ok(g.b.flat().every((v) => !v));
});

test('the preview survives invalid drops, rises and retreats, then becomes the exact next hand', () => {
  for (let i = 0; i < 96; i++) {
    const g = createGame('speed', fresh(), 1, Math.imul(i, 0x9e3779b1));
    const preview = structuredClone(g.nextParts);
    assert.equal(preview.length, 3);
    const before = structuredClone(g);
    assert.equal(place(g, 0, SPEED_ROWS - 1, 0), null);
    assert.deepEqual(g, before);
    const rise = i % 3;
    for (let j = 0; j < rise; j++) risePush(g);
    const clears = g.dealClears;
    for (const [slot, r, c] of g.dealPlan) {
      assert.deepEqual(g.nextParts, preview);
      assert.ok(place(g, slot, r - rise, c));
    }
    assert.ok(g.lines > 0);
    assert.equal(g.lines, clears);
    assert.equal(g.round, 2);
    assert.deepEqual(g.parts, preview);
    assert.notEqual(g.nextParts, g.parts);
    assert.equal(playHeight(g.b), SPEED_ROWS - rise);
  }
});

test('speed relief uses a spent slot without replacing a held or announced piece', () => {
  const g = plain('speed');
  g.b = g.b.map((row, r) =>
    r === SPEED_ROWS - 1 ? row : row.map((_, c) => (r > 1 && (r + c) % 2 ? COLORS[0] : null)),
  );
  const large = {
    id: 28,
    s: Array.from({ length: 9 }, (_, i) => [Math.floor(i / 3), i % 3]),
    color: COLORS[0],
  };
  g.parts = [one, large, null];
  const preview = structuredClone(g.nextParts);
  assert.ok(place(g, 0, 2, 0));
  assert.equal(g.ended, false);
  assert.ok(hasMove(g));
  assert.equal(g.parts[0].id, 0);
  assert.deepEqual(g.parts[1], large);
  assert.deepEqual(g.nextParts, preview);
});

test('level-gated draft, valid substitutions and mastery grants', () => {
  const p = fresh();
  p.levels.light = 4;
  const g = createGame('evolution', p, 1, 17);
  assert.equal(place(g, ...g.dealPlan[0]), null);
  assert.deepEqual(g.runOffers.slice().sort(), ['bonus', 'guard', 'light']);
  assert.equal(pickRun(g, 'gravity'), false);
  assert.ok(pickRun(g, 'light'));
  assert.equal(g.runSkills.light.charge, 3);
  assert.equal(pickRun(g, 'bonus'), false);
  assert.equal(runSlots(1), 3);
  assert.equal(runSlots(100), 8);
  assert.equal(new Set(RUN.map((x) => x.id)).size, 17);
  for (const ability of RUN) {
    for (let level = 1; level <= 5; level++) {
      assert.ok(runDef(ability.id).desc(level).length > 3);
      assert.ok(chargeNeed(g, ability.id, level) >= 8);
    }
  }
  for (const id of ['score', 'charge', 'relief']) assert.ok(runDef(id).desc(1));
});

test('an automatic rescue waits until needed and costs more on reuse', () => {
  const g = plain('evolution');
  pickRun(g, 'bonus');
  const initial = chargeNeed(g, 'undo', 1);
  g.runSkills = { undo: { level: 1, charge: initial } };
  g.parts = [
    one,
    one,
    {
      id: 5,
      s: [
        [0, 0],
        [0, 1],
        [1, 0],
        [1, 1],
      ],
      color: COLORS[0],
    },
  ];
  const ok = place(g, 0, 0, 0);
  assert.equal(ok.auto.length, 0);
  g.b = Array.from({ length: 8 }, (_, r) =>
    Array.from({ length: 8 }, (_, c) => ((r + c) % 2 ? COLORS[3] : null)),
  );
  const saved = place(g, 1, 0, 0);
  assert.equal(saved.auto[0].id, 'undo');
  assert.equal(g.uses.undo, 1);
  assert.ok(chargeNeed(g, 'undo') > initial);
  assert.ok(!g.ended && hasMove(g));
  assert.equal(g.runSkills.undo.charge, 0);
});

test('automatic line skills record points and cannot recursively recharge themselves', () => {
  const g = plain('evolution');
  pickRun(g, 'guard');
  g.runSkills = { gap: { level: 1, charge: chargeNeed(g, 'gap') } };
  g.parts = [one, one, one];
  g.b[4] = Array(8).fill(COLORS[2]);
  g.b[4][2] = null;
  const result = place(g, 0, 7, 0);
  assert.equal(result.auto[0].id, 'gap');
  assert.equal(result.n, 0);
  assert.equal(result.erased.length, 8);
  assert.equal(g.lines, 1);
  assert.equal(g.runSkills.gap.charge, 0);
  assert.equal(result.gain, 70);
});

test('interrupted runs grant permanent XP, unlocks and permanent mastery exactly once', () => {
  const p = fresh();
  const g = plain('evolution');
  g.score = 15199;
  g.uses.light = masteryThresholds[1];
  const outcome = settle(p, g);
  assert.equal(outcome.earned, 75);
  assert.equal(outcome.before.level, 1);
  assert.equal(outcome.after.level, 2);
  assert.deepEqual(outcome.unlocked, [runDef('reroll').name]);
  assert.deepEqual(outcome.mastery, [{ id: 'light', level: 2 }]);
  assert.equal(p.levels.light, 2);
  const captured = structuredClone(p);
  assert.equal(settle(p, g).earned, 0);
  assert.deepEqual(p, captured);
  p.evoXP = modeXPCap - 1;
  const maxGame = plain('evolution');
  maxGame.score = 5000;
  assert.equal(settle(p, maxGame).earned, 1);
  assert.deepEqual(modeProgress(p.evoXP), { level: 100, xp: 0, need: 0 });
});

test('campaign completion, replay, no-solution hint and latest level boundary', () => {
  const p = fresh();
  for (const level of [1, 1, 300]) {
    const g = createGame('campaign', p, level);
    while (!g.ended) {
      const move = campaignHint(g);
      assert.ok(move && place(g, ...move));
    }
    assert.equal(g.reason, 'win');
    settle(p, g);
    assert.equal(p.puzzleUnlocked, Math.min(level + 1, 300));
    assert.equal(p.campaignBest[level], g.score);
    assert.equal(campaignHint(g), null);
  }
  assert.equal(Object.keys(p.puzzleCleared).length, 2);
  const hopeless = createGame('campaign', p, 300);
  hopeless.stageMoves = 2;
  hopeless.parts = [one, null, null];
  hopeless.b.forEach((row) => row.fill(null));
  assert.equal(campaignHint(hopeless), null);
  assert.ok(place(hopeless, 0, 2, 2));
  assert.equal(hopeless.reason, 'limit');
  assert.equal(campaignPuzzle(0).goal, campaignPuzzle(1).goal);
});

test('V8 and V28 are migrated without erasing acquired levels or progress fractions', () => {
  const v8 = migrateProfile({
    best: 21942,
    levels: { trim: 4, light: 5 },
    points: 9,
    equipped: ['trim', 'light'],
  });
  assert.equal(v8.levels.light, 5);
  assert.equal(v8.best, 21942);
  assert.equal(v8.points, 9);
  assert.deepEqual(v8.equipped, ['trim', 'light']);
  for (const xpRules of [21, 28, 29]) {
    let xp = 0;
    for (let level = 1; level <= 100; level++) {
      const n = level - 1;
      const step =
        xpRules === 29
          ? modeXPNeed(level)
          : xpRules === 28
            ? 75 + 8 * n + Math.floor(0.1 * n ** 2)
            : 40 + 5 * n + Math.floor(0.08 * n ** 2);
      const v = migrateProfile({ xpRules, evoXP: xp + Math.floor(step / 2) });
      const result = modeProgress(v.evoXP);
      assert.equal(result.level, level);
      if (level < 100) assert.ok(Math.abs(result.xp / result.need - 0.5) < 0.025);
      xp += step;
    }
  }
});

test('V30 data, achievements, historical boss, legacy slots and existing save are preserved', (t) => {
  const legacy = {
    xpRules: 29,
    modeRules: 26,
    games: 42,
    points: 19,
    evoXP: 915,
    best: 74310,
    levels: { light: 5, forge: 4 },
    equipped: ['forge', 'spin', 'gap'],
    records: {
      classic: [{ score: 46980, lines: 410, day: '2026-01-17' }],
      evolution: [{ score: 73300, lines: 611, day: '2026-01-17' }],
      boss: [{ score: 48300, lines: 252, day: '2026-01-17', stage: 57 }],
    },
    bossWins: 6,
    bossChapter: 7,
    bossStageBest: 64,
    bossComplete: false,
    puzzleCleared: { 1: true, 38: true },
    campaignBest: { 1: 123, 38: 541 },
    puzzleUnlocked: 39,
    ach: { first: true, boss: true },
    archive25: { best: 39105 },
    legacyDaily: { '2025-01-31': { score: 1420 } },
    skin: 'midnight',
  };
  const original = JSON.stringify(legacy);
  const entries = storageHarness(t, { [LEGACY_KEY]: original });
  const p = loadProfile();
  for (const key of [
    'best',
    'points',
    'games',
    'evoXP',
    'equipped',
    'bossWins',
    'bossChapter',
    'bossStageBest',
    'bossComplete',
    'puzzleCleared',
    'puzzleUnlocked',
    'campaignBest',
    'ach',
    'skin',
    'archive25',
    'legacyDaily',
  ]) {
    assert.deepEqual(p[key], legacy[key], key);
  }
  assert.equal(p.levels.forge, 4);
  assert.equal(best(p, 'classic'), 46980);
  assert.equal(best(p, 'campaign'), 541);
  assert.equal(best(p, 'evolution'), 74310);
  assert.deepEqual(p.records.boss, legacy.records.boss);
  assert.ok(saveProfile(p));
  assert.equal(entries.get(LEGACY_KEY), original);
  assert.ok(entries.get(PROFILE_KEY));
  assert.deepEqual(loadProfile(), p);
  const newer = { ...legacy, evoXP: 1001 };
  entries.set(LEGACY_KEY, JSON.stringify(newer));
  assert.equal(loadProfile().evoXP, 1001);
});

test('merge is idempotent, keeps higher values and filters invalid imported records', () => {
  const a = fresh();
  a.games = 10;
  a.levels.forge = 5;
  a.daily['2026-01-01'] = { score: 1440, completed: true };
  const b = {
    xpRules: 29,
    evoXP: 1910,
    games: 18,
    levels: { forge: 2, light: 5 },
    puzzleUnlocked: 120,
    puzzleCleared: { 119: true, 301: true, '2e2': true, 0: true },
    skillUses: { light: 333 },
    equipped: ['light', 'light', 'bonus', 'bad'],
    daily: { '2026-01-01': { score: 1530, completed: false } },
    records: {
      classic: [
        { score: -1 },
        { score: 902, day: '<script>', stage: 'x' },
        ...Array.from({ length: 15 }, (_, i) => ({ score: i })),
      ],
    },
  };
  const merged = mergeProfiles(a, b);
  assert.equal(merged.levels.forge, 5);
  assert.equal(merged.levels.light, 5);
  assert.equal(merged.skillUses.light, 333);
  assert.equal(merged.evoXP, 1910);
  assert.deepEqual(merged.puzzleCleared, { 119: true });
  assert.equal(merged.puzzleUnlocked, 120);
  assert.equal(merged.records.classic.length, 10);
  assert.equal(merged.records.classic[0].day, '');
  assert.deepEqual(merged.equipped, ['light', 'bonus']);
  assert.deepEqual(merged.daily['2026-01-01'], { score: 1530, completed: true });
  assert.deepEqual(mergeProfiles(merged, b), merged);
  assert.deepEqual(mergeProfiles(merged, merged), merged);
});

test('bad V40 storage falls back to V30 and denied writes never alter the prior slot', (t) => {
  const raw = JSON.stringify({ best: 8123, xpRules: 29, evoXP: 215 });
  const entries = storageHarness(t, { [LEGACY_KEY]: raw, [PROFILE_KEY]: 'bad json' }, true);
  assert.equal(loadProfile().best, 8123);
  assert.equal(saveProfile(fresh()), false);
  assert.equal(entries.get(LEGACY_KEY), raw);
  assert.equal(entries.get(PROFILE_KEY), 'bad json');
  entries.set(PROFILE_KEY, '{}');
  assert.equal(loadProfile().evoXP, 215);
  entries.set(LEGACY_KEY, 'null');
  assert.deepEqual(loadProfile(), fresh());
});

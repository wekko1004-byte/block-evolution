import test from 'node:test';
import assert from 'node:assert/strict';
import {
  COLORS,
  LEGACY_KEY,
  PROFILE_KEY,
  RUN,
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

test('a classic rise happens after the last placement and its line clear', () => {
  const g = plain('classic');
  g.parts = [one, one, one];
  g.riseIn = 1;
  g.b[0] = Array(8).fill(COLORS[1]);
  g.b[0][7] = null;
  const row = g.riseNext.slice();
  const result = place(g, 0, 0, 7);
  assert.equal(g.ended, false);
  assert.equal(g.riseCount, 1);
  assert.equal(g.riseIn, g.riseEvery);
  assert.ok(result.rise);
  assert.deepEqual(g.b[7], row);
  assert.equal(result.n, 1);
  g.riseIn = 1;
  place(g, 1, 0, 0);
  assert.equal(g.reason, 'top');
});

test('speed loses on an occupied ceiling, never merely by a stalled hand', () => {
  const g = plain('speed');
  g.parts = [one, null, null];
  let pushes = 0;
  while (!g.ended && pushes++ < 100) {
    const old = g.riseMs;
    const result = risePush(g);
    assert.equal(result.lost, g.reason === 'top');
    assert.ok(g.riseMs <= old && g.riseMs >= 3600);
    assert.ok(g.riseNext.filter((v) => !v).length >= 2);
  }
  assert.equal(g.reason, 'top');
  const end = structuredClone(g);
  assert.ok(risePush(g).lost);
  assert.deepEqual(g, end);
  const blocked = plain('speed');
  blocked.b = Array.from({ length: 8 }, (_, r) =>
    Array.from({ length: 8 }, (_, c) => (r && (r + c) % 2 ? COLORS[0] : null)),
  );
  blocked.parts = [
    { id: 28, s: Array.from({ length: 9 }, (_, i) => [Math.floor(i / 3), i % 3]), color: COLORS[0] },
    null,
    null,
  ];
  assert.equal(risePush(blocked).lost, false);
  assert.ok(hasMove(blocked) && blocked.parts[0].id === 0);
});

test('classic challenges have a real three-drop solution without a rise mid-hand', () => {
  let checked = 0;
  for (let seed = 0; seed < 12; seed++) {
    const g = createGame('classic', fresh(), 1, seed);
    while (!g.ended && g.round <= 40) {
      const challenge = g.challengeRound === g.round;
      const start = g.lines;
      const indices = new Set();
      if (challenge) {
        checked++;
        assert.ok(g.riseIn > 3);
        assert.ok(g.parts.every((p) => p.s.length >= 3));
      }
      for (const [i, r, c] of g.dealPlan) {
        assert.ok(!indices.has(i) && fits(g.parts[i], r, c, g.b));
        indices.add(i);
        const result = place(g, i, r, c);
        assert.ok(result);
        if (challenge) assert.equal(result.rise, false);
      }
      assert.equal(indices.size, 3);
      if (challenge) assert.ok(g.lines > start);
    }
  }
  assert.ok(checked >= 36);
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

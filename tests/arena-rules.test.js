import assert from 'node:assert/strict';
import test from 'node:test';
import { randomBytes } from 'node:crypto';
import { RULES, advance, canPlay, createGame, fits, move, nextTime, power } from '../server/rules.js';
import { Ladder, rank, elo, validName, snapshot } from '../server/ladder.js';
import { Arena, matchRange } from '../server/hub.js';

const empty = () => Array.from({ length: 8 }, () => Array(8).fill(null));
const users = [
  { key: 'one', rating: 1000, name: '甲' },
  { key: 'two', rating: 1000, name: '乙' },
];
const gameFor = (seed) => createGame('sample', users, seed, 0);
const singleton = { s: [[0, 0]], c: '#169bf4' };
const square = {
  s: [
    [0, 0],
    [0, 1],
    [1, 0],
    [1, 1],
  ],
  c: '#ff9728',
};

function opener(game, i) {
  const p = game.players[i];
  return {
    type: 'move',
    id: game.id,
    seq: p.moves + 1,
    i: p.parts.findIndex((z) => String(z?.s) === String(square.s)),
    r: 6,
    c: p.b[7].indexOf(null),
  };
}

function solve(game, seat, slot, n, combo = 0) {
  const p = game.players[seat];
  p.b = empty();
  p.combo = combo;
  const s = [];
  for (let r = 0; r < n; r++) {
    p.b[r].fill('#fff', 1);
    s.push([r, 0]);
  }
  p.parts = [singleton, singleton, singleton];
  p.parts[slot] = { ...singleton, s: s.length ? s : [[0, 0]] };
  return { id: game.id, seq: p.moves + 1, i: slot, r: 0, c: 0 };
}

test('500 deterministic decks across 24 moves, unaffected by attacks, with an opening double clear', () => {
  for (let seed = 0; seed < 500; seed++) {
    const game = gameFor(seed);
    const [a, b] = game.players;
    assert.deepEqual(a.b, b.b);
    for (let step = 0; step < 24; step++) {
      assert.deepEqual(a.parts, b.parts);
      if (step % 3 === 0) {
        assert.equal(new Set(a.parts.map((part) => String(part.s))).size, 3);
        assert.ok(a.parts.some((part) => part.s.length <= 3));
        assert.ok(a.parts.filter((part) => part.s.length >= 6).length <= 1);
      }
      const now = game.start + step * 150;
      for (const [i, p] of game.players.entries()) {
        if (step !== 0) p.b = empty();
        const cmd =
          step === 0
            ? opener(game, i)
            : { id: game.id, seq: step + 1, i: p.parts.findIndex(Boolean), r: i, c: 1 };
        const result = move(game, i, cmd, now);
        assert.ok(!result.error && !result.finish);
        if (step === 0) {
          assert.equal(result.event.n, 2);
          assert.equal(p.score, 240);
          assert.equal(result.event.erased.length, 16);
          assert.equal(result.event.attack, i === 0 ? 1 : 0);
          assert.equal(result.event.cancelled, i === 0 ? 0 : 1);
        }
      }
    }
    assert.equal(a.pending.length, 0);
    assert.equal(b.pending.length, 0);
  }
});

test('single, double, triple, four+, combo break and bounded bonus', () => {
  for (let n = 1; n <= 5; n++) {
    for (let combo = 0; combo <= 3; combo++) {
      const game = gameFor(18);
      const out = move(game, 0, solve(game, 0, 1, n, combo), game.start);
      assert.equal(out.event.n, n);
      const attack = n === 1 ? 0 : Math.min(3, n - 1) + Number(combo >= 2);
      assert.equal(out.event.attack, attack);
      assert.equal(out.event.gain, n * (110 + combo * 14));
      assert.equal(game.players[0].maxCombo, combo + 1);
      assert.equal(game.players[1].pending[0]?.rows || 0, attack);
    }
  }
  const game = gameFor(17);
  move(game, 0, solve(game, 0, 0, 0, 10), game.start);
  assert.equal(game.players[0].combo, 0);
  assert.equal(power(6, 100), 4);
});

test('intersecting rows and columns are counted once per line and erased once per cell', () => {
  const game = gameFor(72),
    p = game.players[0];
  p.b = empty();
  for (let y = 0; y < 8; y++)
    for (let x = 0; x < 8; x++) {
      if (y < 2 !== x < 2) p.b[y][x] = '#fff';
    }
  p.parts = [square, singleton, null];
  const { event } = move(game, 0, { id: game.id, seq: 1, i: 0, r: 0, c: 0 }, game.start);
  assert.equal(event.n, 4);
  assert.equal(event.erased.length, 28);
  assert.deepEqual(p.b, empty());
});

test('front-loaded cancellation consumes only real rows, preserves warning and spacing, gives no free attack', () => {
  const game = gameFor(21),
    p = game.players[1];
  const when = game.start;
  move(game, 0, solve(game, 0, 0, 4), when);
  move(game, 0, solve(game, 0, 0, 2), when + 400);
  const first = when + RULES.warning;
  assert.equal(nextTime(game), first);
  assert.equal(p.pending[1].at, first + 3 * RULES.spacing);
  const defence = move(game, 1, solve(game, 1, 0, 1), when + 500);
  assert.equal(defence.event.cancelled, 1);
  assert.equal(defence.event.attack, 0);
  assert.equal(nextTime(game), first + RULES.spacing);
  p.b = empty();
  const { events } = advance(game, nextTime(game));
  assert.equal(events[0].risen, 1);
  const gap = p.pending[0].gap;
  assert.equal(p.b[7].filter(Boolean).length, 5);
  assert.deepEqual(p.b[7].slice(gap, gap + 3), [null, null, null]);
  assert.equal(p.score, 110);
  const counter = move(game, 1, solve(game, 1, 0, 4), first + RULES.spacing + 100);
  assert.equal(counter.event.cancelled, 2);
  assert.equal(counter.event.attack, 1);
  assert.equal(p.pending.length, 0);
  assert.equal(game.players[0].pending[0].rows, 1);
});

test('garbage respects overflow, unplayable hands and simultaneous knockouts', () => {
  const game = gameFor(0);
  for (const p of game.players) {
    p.b[0][0] = '#fff';
    p.pending = [{ at: 5000, gap: 4, rows: 1 }];
  }
  assert.equal(advance(game, 5000).finish.winner, null);
  game.players[1].b[0][0] = null;
  assert.deepEqual(advance(game, 5000).finish, { winner: 1, reason: 'overflow' });
  const p = game.players[0];
  p.b = empty().map((row, r) => row.map((_, c) => ((r + c) % 2 === 0 ? null : '#fff')));
  p.parts = [square, singleton, null];
  assert.equal(canPlay(p), true);
  const { finish } = move(game, 0, { id: game.id, seq: 1, i: 1, r: 0, c: 0 }, 5200);
  assert.deepEqual(finish, { winner: 1, reason: 'blocked' });
});

test('turn validation rejects early, replayed, overlapping, displaced, too-fast and invalid moves atomically', () => {
  const game = gameFor(444);
  const good = opener(game, 0);
  const before = structuredClone(game);
  for (const [patch, code] of [
    [{ id: 'x' }, 'stale'],
    [{ seq: 0 }, 'stale'],
    [{ seq: 2 }, 'stale'],
    [{ seq: '1' }, 'stale'],
    [{ r: -1 }, 'illegal'],
    [{ c: 8 }, 'illegal'],
    [{ r: 6, c: 0 }, 'illegal'],
    [{ i: null }, 'illegal'],
    [{ r: NaN }, 'illegal'],
    [{ c: 1.1 }, 'illegal'],
    [{ c: 2 ** 48 }, 'illegal'],
    [{ c: '1' }, 'illegal'],
  ]) {
    assert.equal(move(game, 0, { ...good, ...patch }, game.start).error, code);
    assert.deepEqual(game, before);
  }
  assert.equal(move(game, 0, good, game.start - 1).error, 'not_started');
  assert.equal(move(game, 0, good, game.end).error, 'not_in_match');
  assert.equal(fits(game.players[0].b, null, 0, 0), false);
  assert.equal(move(game, 0, good, game.start).event.n, 2);
  assert.equal(move(game, 0, good, game.start + 1).error, 'stale');
  assert.equal(move(game, 0, { ...good, seq: 2 }, game.start + 1).error, 'rate');
  assert.equal(move(game, 0, { ...good, seq: 2 }, game.start + 100).error, 'illegal');
  assert.equal(game.players[0].score, 240);
});

test('regulation, overtime, exact buzzer and tied overtime', () => {
  for (const winner of [0, 1, null]) {
    const game = gameFor(125);
    assert.equal(game.end - game.start, 180000);
    const end = game.end;
    assert.equal(advance(game, end).events[0].type, 'overtime');
    assert.equal(game.end, end + 30000);
    if (winner !== null) game.players[winner].score = 100;
    assert.deepEqual(advance(game, game.end).finish, {
      winner,
      reason: winner === null ? 'draw' : 'overtime',
    });
  }
  const game = gameFor(666);
  game.players[1].score = 1;
  assert.deepEqual(advance(game, game.end).finish, { winner: 1, reason: 'time' });
});

test('snapshots never expose credentials, unrevealed pieces or future deal state', () => {
  const game = gameFor(3);
  const state = snapshot(game, 1, game.start, { type: 'move', who: 0 });
  assert.equal(state.event.who, 'op');
  assert.equal(state.me.name, '乙');
  assert.equal(state.op.name, '甲');
  assert.deepEqual(state.op.parts, []);
  for (const visible of [state.me, state.op]) {
    for (const k of ['key', 'token', 'proof', 'deck', 'garbage', 'seed', 'lastMove']) {
      assert.ok(!(k in visible));
    }
  }
});

test('rank thresholds, Elo symmetry, skill windows and legal names', () => {
  assert.deepEqual([0, 999, 1000, 1199, 1200, 1400, 1600, 1800].map(rank), [
    '青銅',
    '青銅',
    '白銀',
    '白銀',
    '黃金',
    '白金',
    '鑽石',
    '大師',
  ]);
  assert.deepEqual(elo(1000, 1000, 0), [16, -16]);
  assert.deepEqual(elo(1000, 1000, 1), [-16, 16]);
  assert.ok(elo(850, 1200, 0)[0] > 16);
  assert.ok(elo(850, 1200, 1)[1] < 16);
  assert.deepEqual(elo(850, 1200, null), [0, 0]);
  assert.equal(matchRange(0), 100);
  assert.equal(matchRange(4999), 100);
  assert.equal(matchRange(5000), 160);
  assert.equal(matchRange(60000), Infinity);
  assert.equal(validName('  九  8 -_ '), '九 8 -_');
  for (const bad of ['<a>', 'A\u202eB', '---', '', '0123456789012', false, { a: 1 }]) {
    assert.equal(validName(bad), null);
  }
});

class Peer {
  messages = [];
  send(m) {
    this.messages.push(structuredClone(m));
  }
  close(code) {
    this.closed = code;
  }
  last(type) {
    return this.messages.findLast((m) => m.type === type);
  }
}
const key = () => randomBytes(32).toString('hex');
function fixture(t) {
  const db = new Ladder(':memory:', key());
  t.after(() => db.close());
  const hub = new Arena(db);
  function connect(name, token, now = 1000) {
    const peer = new Peer();
    hub.receive(peer, { type: 'hello', token, name }, now);
    return peer;
  }
  const a = connect('甲'),
    b = connect('乙');
  const queue = (peer, at = 1000) => hub.receive(peer, { type: 'queue' }, at);
  function start() {
    queue(a);
    queue(b);
    hub.tick(1250);
    return a.last('state');
  }
  return { hub, db, connect, a, b, queue, start };
}

test('queue cancellation, no ghost opponent, oldest-first closest rating, increasing wait', (t) => {
  const { hub, db, a, b, connect, queue } = fixture(t);
  queue(a);
  hub.receive(a, { type: 'cancel' }, 1010);
  queue(b);
  hub.tick(1500);
  assert.equal(a.last('cancelled').type, 'cancelled');
  assert.equal(hub.games.size, 0);
  hub.disconnect(b, 1510);
  assert.equal(hub.queue.size, 0);
  const c = connect('丙'),
    d = connect('丁'),
    e = connect('戊');
  for (const [peer, rating] of [
    [c, 1040],
    [d, 1010],
    [e, 1190],
  ]) {
    db.db.prepare('UPDATE players SET rating=? WHERE key=?').run(rating, peer.key);
  }
  for (const p of [a, c, d, e]) queue(p, 2000);
  hub.tick(2250);
  assert.equal(a.last('state').op.name, '丁');
  assert.equal(hub.queue.size, 2);
  hub.tick(6800);
  assert.equal(c.last('state'), undefined);
  hub.tick(7100);
  assert.equal(c.last('state').op.name, '戊');
});

test('forged results, scores, invalid packets, replay and duplicate devices are rejected', (t) => {
  const { hub, connect, a, b, start } = fixture(t);
  const state = start();
  for (const packet of [
    null,
    'move',
    {},
    [],
    { type: 'result', result: 'win' },
    { type: 'move', id: state.id, seq: 1, i: 0, r: 0, c: 0, score: 99999 },
    { type: 'queue', rating: 10000 },
    { type: 'rename', name: 'A', moves: [1] },
  ]) {
    hub.receive(a, packet, state.start);
    assert.equal(a.last('error').code, 'invalid');
  }
  hub.receive(a, { type: 'cancel' }, state.start);
  assert.equal(a.last('error').code, 'in_match');
  assert.equal(a.last('state').me.score, 0);
  const cmd = opener(hub.playing.get(a.key).game, 0);
  hub.receive(a, cmd, state.start);
  hub.receive(a, cmd, state.start + 300);
  assert.equal(a.last('error').code, 'stale');
  assert.equal(a.last('state').me.score, 240);
  const replacement = connect('改名', a.last('hello').token, state.start + 400);
  assert.equal(a.closed, 4001);
  hub.disconnect(a, state.start + 401);
  assert.equal(replacement.last('state').me.name, '甲');
  assert.equal(replacement.last('state').me.moves, 1);
  assert.ok(b.last('state').op.connected);
  hub.receive(a, { type: 'leave' }, state.start + 500);
  assert.equal(b.last('result'), undefined);
});

test('disconnect, resume, grace expiry, single settlement, replay got acknowledged', (t) => {
  const { db, hub, a, b, start, connect } = fixture(t);
  const state = start(),
    token = a.last('hello').token;
  const t0 = state.start + 250;
  hub.disconnect(a, t0);
  assert.equal(b.last('state').op.connected, false);
  const replacement = connect(null, token, t0 + 24999);
  assert.equal(replacement.last('state').id, state.id);
  assert.equal(b.last('state').op.connected, true);
  hub.disconnect(replacement, t0 + 26000);
  hub.tick(t0 + 51000);
  assert.equal(b.last('result').reason, 'disconnect');
  assert.equal(b.last('result').result, 'win');
  const replay = connect(null, token, t0 + 53000);
  assert.equal(replay.last('result').result, 'loss');
  hub.receive(replay, { type: 'ack', id: 'wrong' }, t0 + 53001);
  assert.ok(db.pending(replay.key));
  hub.receive(replay, { type: 'ack', id: state.id }, t0 + 53002);
  hub.receive(replay, { type: 'ack', id: state.id }, t0 + 53003);
  hub.receive(replay, { type: 'leave' }, t0 + 53004);
  assert.equal(db.pending(replay.key), null);
  assert.equal(db.profile(a.key).losses, 1);
  assert.equal(db.profile(b.key).wins, 1);
});

test('consensual rematch has a new id, no inherited advantage; alternative requeue drops the offer', (t) => {
  const { hub, a, b, start } = fixture(t);
  const state = start();
  hub.receive(a, { type: 'leave', id: state.id }, state.start);
  assert.equal(a.last('result').delta, 0);
  assert.equal(b.last('result').delta, 0);
  const agree = { type: 'rematch', id: state.id };
  hub.receive(a, agree, state.start + 1);
  assert.equal(a.last('rematch').me, true);
  assert.equal(b.last('rematch').op, true);
  hub.receive(b, agree, state.start + 2);
  const rematch = a.last('state');
  assert.notEqual(rematch.id, state.id);
  assert.deepEqual(rematch.me.b, rematch.op.b);
  hub.receive(a, { type: 'leave', id: state.id }, rematch.start);
  assert.equal(a.last('error').code, 'stale');
  assert.equal(a.last('result').id, state.id);
  hub.receive(a, { type: 'leave', id: rematch.id }, rematch.start);
  hub.receive(a, { type: 'rematch', id: rematch.id }, rematch.start + 1);
  hub.receive(b, { type: 'queue' }, rematch.start + 2);
  assert.equal(a.last('error').code, 'opponent_left');
  assert.equal(hub.queue.size, 1);
});

test('transaction rolls back both ladder updates on failure; repeated settlement does nothing', (t) => {
  const { hub, db, a, b, start } = fixture(t);
  start();
  const game = hub.playing.get(a.key).game;
  const outcome = { winner: 0, reason: 'forfeit' };
  db.db.exec(`CREATE TRIGGER fail_settle BEFORE UPDATE ON players
    WHEN NEW.name='乙' BEGIN SELECT RAISE(ABORT,'check rollback'); END`);
  assert.throws(() => db.settle(game, outcome, 6000), /check rollback/);
  assert.equal(db.profile(a.key).wins, 0);
  assert.equal(db.profile(b.key).history.length, 0);
  assert.equal([...db.recover()].length, 1);
  db.db.exec('DROP TRIGGER fail_settle');
  assert.equal(db.settle(game, outcome, 6100)[0].profile.wins, 1);
  assert.equal(db.settle(game, outcome, 6200), null);
  assert.equal(db.profile(b.key).losses, 1);
  assert.equal([...db.recover()].length, 0);
});

test('recover in-flight game after process restart; expired buzzer is processed before a new move', (t) => {
  const { hub, db, a, b, start } = fixture(t);
  const state = start();
  hub.receive(a, opener(hub.playing.get(a.key).game, 0), state.start);
  const restored = new Arena(db, RULES, state.start + 100);
  for (const old of [a, b]) {
    const fresh = new Peer();
    restored.receive(fresh, { type: 'hello', token: old.last('hello').token }, state.start + 200);
    assert.equal(fresh.last('state').id, state.id);
  }
  const fresh = restored.online.get(b.key);
  assert.equal(fresh.last('state').op.score, 240);
  restored.receive(fresh, { type: 'move', id: state.id, seq: 1, i: 0, r: 0, c: 0 }, state.end);
  assert.equal(fresh.last('result').reason, 'time');
  assert.equal(fresh.last('result').me.moves, 0);
  assert.equal(db.profile(b.key).losses, 1);
});

test('signed recovery requires both token and matching proof, never overwrites existing data, retains latest 30', (t) => {
  const secret = key();
  const original = new Ladder(':memory:', secret);
  const fresh = new Ladder(':memory:', secret);
  const unrelated = new Ladder(':memory:', key());
  t.after(() => {
    original.close();
    fresh.close();
    unrelated.close();
  });
  const a = original.identify(null, '甲'),
    b = original.identify(null, '乙');
  const oldProof = original.sign(a.key, a.profile);
  for (let i = 0; i < 42; i++) {
    const game = createGame(
      String(i),
      [a, b].map((p) => ({ key: p.key, ...original.user(p.key) })),
      i,
      i,
    );
    original.save(game);
    original.settle(game, { winner: i % 2, reason: 'time' }, 1000 + i);
  }
  const profile = original.profile(a.key);
  assert.equal(profile.wins, 21);
  assert.equal(profile.losses, 21);
  assert.equal(profile.history[0].id, '41');
  assert.equal(profile.history.at(-1).id, '12');
  assert.equal(original.db.prepare('SELECT COUNT(*) AS n FROM history').get().n, 60);
  const proof = original.sign(a.key, profile);
  assert.ok(proof.length < 30000);
  assert.equal(fresh.identify(b.token, null, proof).error, 'invalid_token');
  assert.equal(fresh.identify(a.token, null, proof + 'a').error, 'invalid_token');
  assert.equal(unrelated.identify(a.token, null, proof).error, 'invalid_token');
  assert.deepEqual(fresh.identify(a.token, null, proof).profile, profile);
  assert.deepEqual(fresh.identify(a.token, null, oldProof).profile, profile);
  assert.equal(fresh.restore(a.key, oldProof), null);
});

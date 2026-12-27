import assert from 'node:assert/strict';
import test from 'node:test';
import { randomBytes } from 'node:crypto';
import { Arena, COMPUTER_WAIT, ROOM_LIFETIME } from '../server/hub.js';
import { Ladder } from '../server/ladder.js';
import { createGame, fits, move, advance, nextTime, RULES } from '../server/rules.js';
import { chooseComputer, computerDelay, computerLevel, adaptRating } from '../server/computer.js';
import { rng } from './arena-model.mjs';

const start = 100000;
function fixture(t) {
  const secret = randomBytes(32).toString('hex');
  const db = new Ladder(':memory:', secret);
  t.after(() => db.close());
  const hub = new Arena(db, RULES, start);
  function connect({ token, name } = {}, at = start, service = hub) {
    const peer = {
      inbox: [],
      send(m) {
        this.inbox.push(structuredClone(m));
      },
      close(code) {
        this.closed = code;
      },
      last(type) {
        return this.inbox.findLast((m) => m.type === type);
      },
      receive(type, data = {}, now = at) {
        service.receive(this, { type, ...data }, now);
      },
    };
    peer.receive('hello', { token, name });
    peer.token = peer.last('hello').token;
    return peer;
  }
  return { db, hub, connect, secret };
}
const ranked = ({ rating, wins, losses, draws, history }) => ({ rating, wins, losses, draws, history });
const queue = (peer, now = start) => peer.receive('queue', { allowAI: true }, now);
const friend = (a, b, now = start) => {
  a.receive('host', {}, now);
  const { code } = a.last('room');
  b.receive('join', { code }, now + 50);
  return a.last('state');
};
test('old clients and human-only queues never get a computer; opting in is explicit and cancellable', (t) => {
  const { hub, connect } = fixture(t);
  const a = connect();
  for (const invalid of ['true', 1, null, {}, []]) {
    a.receive('queue', { allowAI: invalid });
    assert.equal(a.last('error').code, 'invalid');
    assert.equal(hub.queue.size, 0);
  }
  for (const args of [{}, { allowAI: false }]) {
    a.receive('queue', args);
    assert.equal(a.last('queued').aiAt, null);
    hub.tick(start + 90000);
    assert.equal(a.last('state'), undefined);
    a.receive('cancel');
  }
  queue(a, start + 91000);
  a.receive('cancel', {}, start + 91999);
  hub.tick(start + 100000);
  assert.equal(hub.games.size, 0);
  queue(a, start + 102000);
  hub.disconnect(a, start + 102100);
  hub.tick(start + 118000);
  assert.equal(hub.games.size, 0);
});

test('a real player arriving exactly at the 8s boundary wins over computer fallback', (t) => {
  const { hub, connect } = fixture(t);
  const a = connect(),
    b = connect();
  queue(a);
  const limit = start + COMPUTER_WAIT;
  assert.equal(a.last('queued').aiAt, start + 8000);
  queue(a, start + 4000);
  assert.equal(a.last('queued').aiAt, limit);
  queue(b, limit);
  hub.tick(limit);
  const game = a.last('state');
  assert.equal(game.id, b.last('state').id);
  assert.equal(game.kind, 'ranked');
  assert.equal(game.op.ai, false);
  assert.equal(hub.queue.size, 0);
  assert.equal(hub.playing.size, 2);
});

test('8s fallback, honest visible identity, same deck, no leaked information or timer catch-up burst', (t) => {
  const { hub, connect, db } = fixture(t);
  const a = connect();
  queue(a);
  hub.tick(start + 7700);
  assert.equal(a.last('state'), undefined);
  hub.tick(start + 8000);
  const s = a.last('state');
  const game = hub.playing.get(a.key).game;
  assert.equal(s.kind, 'practice');
  assert.equal(s.op.name, '電腦');
  assert.equal(s.op.ai, true);
  assert.equal(s.op.rank, '初階');
  assert.equal(s.me.ai, false);
  assert.deepEqual(s.op.parts, []);
  assert.equal(hub.playing.size, 1);
  assert.equal(db.db.prepare('SELECT COUNT(*) as n FROM players').get().n, 1);
  assert.deepEqual(s.me.parts, game.players[1].parts);
  assert.deepEqual(s.me.b, s.op.b);
  assert.equal(game.players[0].deck, game.players[1].deck);
  assert.ok(!('computerAt' in s));
  assert.ok(game.computerAt > game.start);
  hub.tick(game.computerAt - 1);
  assert.equal(game.players[1].moves, 0);
  hub.tick(game.computerAt + 13000);
  assert.equal(game.players[1].moves, 1);
  assert.equal(a.last('state').event.who, 'op');
  assert.ok(a.last('state').op.score > 0);
  const end = game.end;
  hub.tick(end);
  const final = a.last('result');
  assert.equal(final.reason, 'time');
  assert.equal(final.op.moves, 1);
  assert.equal(final.delta, 0);
  assert.equal(final.profile.practice.losses, 1);
  assert.deepEqual(ranked(final.profile), ranked(a.last('hello').profile));
});
test('no client chooses its AI level, next move, score, game kind or time', (t) => {
  const { connect, hub } = fixture(t);
  const a = connect();
  for (const field of [
    { rating: 500 },
    { kind: 'ranked' },
    { op: { ai: false } },
    { score: 5 },
    { computerAt: 9 },
  ]) {
    a.receive('practice', field);
    assert.equal(a.last('error').code, 'invalid');
    assert.equal(hub.games.size, 0);
  }
  a.receive('practice');
  const game = hub.playing.get(a.key).game;
  const before = structuredClone(game);
  a.receive('practice');
  assert.equal(a.last('error').code, 'in_match');
  a.receive('move', { who: 1, seq: 1, id: game.id, i: 0, r: 0, c: 0 }, game.start);
  assert.deepEqual(game, before);
  assert.equal(hub.games.size, 1);
});
test('computer match resumes once after disconnect and server recreation with isolated history and rematch', (t) => {
  const { hub, connect, db } = fixture(t);
  const a = connect();
  a.receive('practice');
  const g = hub.playing.get(a.key).game;
  hub.disconnect(a, g.start + 500);
  const next = new Arena(db, RULES, g.start + 800);
  const b = connect(a, g.start + 1000, next);
  const s = b.last('state');
  assert.equal(s.id, g.id);
  assert.equal(s.op.connected, true);
  assert.equal(s.op.ai, true);
  assert.equal(s.me.connected, true);
  next.tick(g.computerAt + 1);
  assert.equal(b.last('state').op.moves, 1);
  const time = g.start + 6000;
  b.receive('leave', { id: g.id }, time);
  const final = b.last('result');
  assert.equal(final.profile.practice.losses, 1);
  assert.equal(final.profile.practice.calibrated, 0);
  assert.equal(final.profile.practice.rating, 1000);
  assert.equal(db.settle(g, { winner: 1, reason: 'time' }, time), null);
  assert.equal(db.profile(a.key).practice.losses, 1);
  b.receive('ack', { id: g.id }, time + 1);
  b.receive('rematch', { id: g.id }, time + 2);
  const replay = b.last('state');
  assert.notEqual(replay.id, g.id);
  assert.ok(replay.op.ai);
  assert.equal(replay.op.score, 0);
  next.disconnect(b, time + 3);
  next.tick(time + 3 + RULES.grace);
  const c = connect(a, time + 4 + RULES.grace, next);
  assert.equal(c.last('result').reason, 'disconnect');
  assert.equal(c.last('result').profile.practice.losses, 2);
  assert.equal(c.last('result').profile.practice.calibrated, 0);
  assert.equal(c.last('result').profile.losses, 0);
});
test('AI settlement adjusts next game only, ignoring a forfeit, draw or short sample', (t) => {
  const { hub, connect } = fixture(t);
  const a = connect();
  let time = start,
    last = 1000,
    count = 0;
  for (const [reason, moves, winner, sign] of [
    ['forfeit', 6, 1, 0],
    ['time', 2, 0, 0],
    ['draw', 6, null, 0],
    ['blocked', 22, 0, 1],
    ['time', 45, 1, -1],
  ]) {
    a.receive('practice', {}, time);
    const game = hub.playing.get(a.key).game;
    assert.equal(game.players[1].rating, last);
    Object.assign(game.players[0], { score: 2000, lines: 9, moves });
    hub.finish(game, { reason, winner }, game.start + 65000);
    const final = a.last('result');
    assert.equal(final.op.rating, last);
    const { rating, calibrated } = final.profile.practice;
    assert.equal(Math.sign(rating - last), sign);
    if (sign) count++;
    assert.equal(calibrated, count);
    assert.equal(final.profile.rating, 1000);
    last = rating;
    time += 70000;
  }
});
test('rooms expire, refuse malformed and own codes, survive brief offline, are cancelled and never auto-fill', (t) => {
  const { connect, hub } = fixture(t);
  const a = connect(),
    b = connect();
  for (const code of [123456, '', '000000', '1234567', '12345', '012345']) {
    b.receive('join', { code });
    assert.equal(b.last('error').code, 'invalid');
  }
  a.receive('host');
  const { code, until } = a.last('room');
  assert.equal(until, start + ROOM_LIFETIME);
  assert.match(code, /^[1-9]\d{5}$/);
  a.receive('host');
  assert.equal(a.last('room').code, code);
  a.receive('join', { code });
  assert.equal(a.last('error').code, 'invalid_room');
  hub.tick(start + 9000);
  assert.equal(hub.games.size, 0);
  hub.disconnect(a, start + 11000);
  b.receive('join', { code }, start + 11200);
  assert.equal(b.last('error').code, 'host_offline');
  const resumed = connect(a, start + 11600);
  assert.equal(resumed.last('room').code, code);
  resumed.receive('cancel', {}, start + 12000);
  b.receive('join', { code }, start + 12500);
  assert.equal(b.last('error').code, 'invalid_room');
  resumed.receive('host', {}, start + 15000);
  const next = resumed.last('room');
  b.receive('join', { code: next.code }, next.until);
  assert.equal(b.last('error').code, 'invalid_room');
  hub.tick(next.until);
  assert.equal(resumed.last('error').code, 'room_expired');
  assert.equal(hub.rooms.size, 0);
  assert.equal(hub.hosts.size, 0);
});
test('friend lobby is isolated, invites are single-use and a rematch stays unranked after reconnect', (t) => {
  const { connect, hub, db } = fixture(t);
  const a = connect(),
    b = connect(),
    c = connect();
  queue(a);
  queue(c);
  const s = friend(a, b);
  c.receive('join', { code: a.last('room').code }, start + 100);
  assert.equal(c.last('error').code, 'invalid_room');
  assert.equal(hub.queue.size, 1);
  assert.equal(hub.rooms.size, 0);
  assert.equal(s.kind, 'friend');
  assert.equal(s.op.ai, false);
  assert.equal(s.id, b.last('state').id);
  assert.ok(!('code' in s));
  const g = hub.playing.get(a.key).game;
  hub.disconnect(a, g.start);
  const r = connect(a, g.start + 100);
  assert.equal(r.last('state').kind, 'friend');
  g.players[1].moves = 9;
  b.receive('leave', { id: g.id }, g.start + 500);
  for (const p of [r, b]) {
    const res = p.last('result');
    assert.equal(res.delta, 0);
    assert.equal(res.profile.history.length, 0);
    assert.equal(res.profile.practice.history.length, 0);
    assert.equal(res.profile.friend.history.length, 1);
    assert.equal(res.profile.rating, 1000);
    p.receive('ack', { id: g.id }, g.start + 600);
    p.receive('rematch', { id: g.id }, g.start + 700);
  }
  assert.equal(db.profile(a.key).friend.wins, 1);
  assert.equal(r.last('state').kind, 'friend');
  assert.notEqual(r.last('state').id, g.id);
  assert.equal(r.last('state').id, b.last('state').id);
  hub.tick(start + 8500);
  assert.equal(c.last('state').op.ai, true);
});
test('pre-upgrade ranked receipts and full three-way histories fit the reconnect frame and restore once', (t) => {
  const { db, connect, hub, secret } = fixture(t);
  const a = connect({ name: '甲'.repeat(12) }),
    b = connect({ name: '𠮷'.repeat(12) });
  const old = ranked(db.profile(a.key));
  old.name = '舊玩家';
  const fresh = new Ladder(':memory:', secret);
  t.after(() => fresh.close());
  const oldPlayer = fresh.identify(a.token, null, db.sign(a.key, old));
  assert.equal(oldPlayer.profile.name, '舊玩家');
  assert.equal(oldPlayer.profile.practice.rating, 1000);
  assert.equal(oldPlayer.profile.friend.wins, 0);
  for (let n = 0; n < 36; n++) {
    const at = start + 10000 * n;
    for (const kind of ['ranked', 'practice', 'friend']) {
      if (kind === 'practice') a.receive('practice', {}, at);
      if (kind === 'friend') friend(a, b, at);
      if (kind === 'ranked') {
        queue(a, at);
        queue(b, at);
        hub.tick(at);
      }
      const game = hub.playing.get(a.key).game;
      assert.equal(game.kind, kind);
      Object.assign(game.players[0], {
        score: 34567,
        lines: 120,
        attack: 54,
        maxCombo: 14,
        cancelled: 54,
        moves: 123,
      });
      hub.finish(game, { reason: 'time', winner: n % 2 }, at + 6500);
    }
  }
  const { profile, proof } = a.last('result');
  assert.equal(profile.history.length, 30);
  assert.equal(profile.practice.history.length, 10);
  assert.equal(profile.friend.history.length, 10);
  assert.ok(proof.length < 30000);
  assert.ok(Buffer.byteLength(JSON.stringify({ type: 'hello', token: a.token, proof })) < 32768);
  const restored = new Ladder(':memory:', secret);
  t.after(() => restored.close());
  assert.deepEqual(restored.identify(a.token, null, proof).profile, profile);
  assert.equal(fresh.identify(a.token, null, proof).profile.name, '舊玩家');
});
test('adaptive policy has bounded timing and stable levels, considers visible moves only', () => {
  const rand = rng(251);
  assert.deepEqual([500, 850, 1150, 1450].map(computerLevel), ['入門', '初階', '進階', '菁英']);
  const fast = { result: 'win', moves: 80, lines: 33, score: 8000, duration: 121000 };
  assert.equal(adaptRating(1800, fast), 1800);
  assert.equal(adaptRating(500, { ...fast, result: 'loss' }), 500);
  assert.equal(adaptRating(1000, { ...fast, moves: 2 }), 1000);
  for (let seed = 1; seed <= 100; seed++) {
    const game = createGame('bots', [{}, {}], seed, start);
    const level = 500 + seed * 13;
    const times = [game.start + 1000, game.start + 1200];
    for (let j = 0; j < 100; j++) {
      const time = Math.min(...times, nextTime(game));
      if (time === nextTime(game)) {
        if (advance(game, time).finish) break;
        continue;
      }
      const i = times[0] === time ? 0 : 1;
      const p = game.players[i];
      const view = { b: p.b, parts: p.parts, pending: p.pending.map((x) => ({ rows: x.rows, at: x.at })) };
      const before = JSON.stringify(view);
      const choice = chooseComputer(view, level, rand);
      assert.equal(JSON.stringify(view), before);
      assert.ok(fits(p.b, p.parts[choice.i], choice.r, choice.c));
      const out = move(game, i, { id: game.id, seq: p.moves + 1, ...choice }, time);
      assert.ok(!out.error);
      if (out.finish) break;
      const delay = computerDelay(level, rand);
      assert.ok(delay >= 630 && delay <= 7130);
      times[i] += delay;
    }
  }
});

// Real WebSocket connections on loopback. Isolated test timing, never deployed.
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { createService } from '../server/index.js';

const SECRET = randomBytes(32).toString('hex');
async function start(t, env = {}) {
  const service = await createService({
    NODE_ENV: 'test',
    ARENA_DB: ':memory:',
    ARENA_SIGNING_KEY: SECRET,
    ARENA_COUNTDOWN_MS: '0',
    ARENA_DURATION_MS: '8000',
    ARENA_GRACE_MS: '800',
    ...env,
  });
  t.after(() => service.stop());
  service.server.listen(0, '127.0.0.1');
  await once(service.server, 'listening');
  const addr = '127.0.0.1:' + service.server.address().port;
  return { ...service, http: 'http://' + addr, url: 'ws://' + addr + '/arena' };
}

class Client {
  inbox = [];
  waits = [];
  constructor(service, options = {}) {
    const socket = (this.socket = new WebSocket(service.url, { origin: service.http, ...options }));
    socket.on('message', (buffer) => {
      const packet = JSON.parse(String(buffer));
      const i = this.waits.findIndex((w) => w.matches(packet));
      if (i >= 0) {
        this.waits.splice(i, 1)[0].resolve(packet);
      } else {
        this.inbox.push(packet);
      }
    });
  }
  wait(type, filter = () => true) {
    const matches = (m) => m.type === type && filter(m);
    const i = this.inbox.findIndex(matches);
    if (i >= 0) return Promise.resolve(this.inbox.splice(i, 1)[0]);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for ' + type)), 4000);
      this.waits.push({
        matches,
        resolve: (m) => {
          clearTimeout(timer);
          resolve(m);
        },
      });
    });
  }
  send(type, payload = {}) {
    this.socket.send(JSON.stringify({ type, ...payload }));
  }
  async login(identity = {}) {
    await once(this.socket, 'open');
    this.send('hello', identity);
    const message = await this.wait('hello');
    this.token = message.token;
    this.proof = message.proof;
    this.profile = message.profile;
    return this;
  }
  async end() {
    const done = once(this.socket, 'close');
    this.socket.close();
    await done;
  }
}

function opening(s) {
  return {
    id: s.id,
    seq: 1,
    i: s.me.parts.findIndex((p) => String(p.s) === '0,0,0,1,1,0,1,1'),
    r: 6,
    c: s.me.b[7].indexOf(null),
  };
}

async function begin(service, names = ['玩家甲', '玩家乙']) {
  const [a, b] = await Promise.all(names.map((name) => new Client(service).login({ name })));
  assert.notEqual(a.token, b.token);
  a.send('queue');
  b.send('queue');
  const [state, other] = await Promise.all([a.wait('state'), b.wait('state')]);
  assert.equal(state.id, other.id);
  assert.deepEqual(state.me.parts, other.me.parts);
  assert.deepEqual(state.me.b, other.me.b);
  assert.deepEqual(state.op.parts, []);
  return { a, b, state };
}

test('version health, root index, static content and cache semantics, inaccessible database', async (t) => {
  const s = await start(t);
  const get = (path) => fetch(s.http + path);
  assert.deepEqual(await (await get('/healthz')).json(), { status: 'ok', version: 40, arena: true });
  const index = await get('/');
  assert.match(index.headers.get('content-type'), /^text\/html/);
  assert.match(await index.text(), /方塊進化/);
  const script = await get('/duel.js?version=40');
  assert.match(script.headers.get('content-type'), /^text\/javascript/);
  const etag = script.headers.get('etag');
  const bytes = await script.arrayBuffer();
  assert.equal(script.headers.get('content-encoding'), 'gzip');
  assert.ok(Number(script.headers.get('content-length')) < bytes.byteLength);
  const identity = await fetch(s.http + '/duel.js', { headers: { 'Accept-Encoding': 'gzip;q=0,identity' } });
  assert.equal(identity.headers.get('content-encoding'), null);
  assert.deepEqual(await identity.arrayBuffer(), bytes);
  const head = await fetch(s.http + '/duel.js', {
    method: 'HEAD',
    headers: { 'Accept-Encoding': 'identity' },
  });
  assert.equal(Number(head.headers.get('content-length')), bytes.byteLength);
  const cached = await fetch(s.http + '/duel.js', { headers: { 'If-None-Match': etag } });
  assert.equal(cached.status, 304);
  assert.equal((await get('/arena')).status, 426);
  for (const path of [
    '/server/index.js',
    '/%2e%2e%2fserver/index.js',
    '/.git/config',
    '/data/arena.sqlite',
    '/.env',
    '/package.json',
  ]) {
    assert.equal((await get(path)).status, 404, path);
  }
  assert.equal((await fetch(s.http + '/', { method: 'POST' })).status, 405);
});

test('only same-origin browsers, capacity cap, malformed messages, unauthenticated commands and oversize frames', async (t) => {
  const service = await start(t, { ARENA_MAX_CLIENTS: '2' });
  const wrong = new Client(service, { origin: 'https://example.invalid' });
  assert.match((await once(wrong.socket, 'error'))[0].message, /403/);
  const a = new Client(service);
  await once(a.socket, 'open');
  a.send('queue');
  assert.equal((await a.wait('error')).code, 'invalid');
  a.socket.send('{');
  assert.equal((await a.wait('error')).code, 'invalid');
  a.send('hello', { token: 'wrong' });
  assert.equal((await a.wait('error')).code, 'invalid_token');
  a.send('hello');
  await a.wait('hello');
  const b = await new Client(service).login();
  const excess = new Client(service);
  assert.match((await once(excess.socket, 'error'))[0].message, /503/);
  const closed = once(a.socket, 'close');
  a.socket.send(' '.repeat(2049));
  assert.equal((await closed)[0], 1009);
  b.send('ping');
  assert.ok((await b.wait('pong')).now > 0);
});

test('real sockets: cancellation, legal sequencing, simultaneous attacks, rematch, no score injection', async (t) => {
  const service = await start(t);
  const one = await new Client(service).login();
  one.send('rename', { name: '晚星' });
  assert.equal((await one.wait('profile')).profile.name, '晚星');
  one.send('queue');
  await one.wait('queued');
  one.send('cancel');
  await one.wait('cancelled');
  const { a, b, state } = await begin(service);
  const cmd = opening(state);
  a.send('move', { ...cmd, score: 100000 });
  assert.equal((await a.wait('error')).code, 'invalid');
  assert.equal((await a.wait('state')).me.score, 0);
  a.send('move', cmd);
  b.send('move', cmd);
  const settled = (s) => s.me.moves === 1 && s.op.moves === 1;
  const [aa, bb] = await Promise.all([a.wait('state', settled), b.wait('state', settled)]);
  assert.equal(aa.me.score, 240);
  assert.equal(bb.me.score, 240);
  assert.equal(aa.me.attack + bb.me.attack, 1);
  assert.equal(aa.me.cancelled + bb.me.cancelled, 1);
  assert.equal(aa.me.pending.length + bb.me.pending.length, 0);
  assert.deepEqual(aa.me.b, bb.op.b);
  b.send('move', cmd);
  assert.equal((await b.wait('error')).code, 'stale');
  b.send('leave', { id: state.id });
  const [result, other] = await Promise.all([a.wait('result'), b.wait('result')]);
  assert.equal(result.result, 'win');
  assert.equal(result.delta + other.delta, 0);
  assert.equal(result.profile.wins, 1);
  assert.ok(result.proof);
  for (const client of [a, b]) {
    client.send('ack', { id: result.id });
    client.send('rematch', { id: result.id });
  }
  const rematch = await a.wait('state', (s) => s.id !== result.id);
  assert.equal(rematch.me.score, 0);
  assert.equal(rematch.me.rating, result.profile.rating);
  assert.equal(rematch.op.rating, other.profile.rating);
  a.send('move', cmd);
  assert.equal((await a.wait('error')).code, 'stale');
});

test('network disconnect, resume at exact board, duplicate connection, expiry, missed result and acknowledgement', async (t) => {
  const service = await start(t);
  const { a, b, state } = await begin(service);
  a.send('move', opening(state));
  const moved = await a.wait('state', (s) => s.me.moves === 1);
  await a.end();
  await b.wait('state', (s) => !s.op.connected);
  const resumed = await new Client(service).login({ token: a.token, proof: a.proof });
  const resumedState = await resumed.wait('state');
  assert.deepEqual(resumedState.me.b, moved.me.b);
  assert.deepEqual(resumedState.me.parts, moved.me.parts);
  assert.equal(resumedState.me.score, moved.me.score);
  const replaced = once(resumed.socket, 'close');
  const active = await new Client(service).login({ token: a.token });
  assert.equal((await replaced)[0], 4001);
  await active.end();
  const result = await b.wait('result');
  assert.equal(result.reason, 'disconnect');
  assert.equal(result.result, 'win');
  const lost = await new Client(service).login({ token: a.token });
  const replay = await lost.wait('result');
  assert.equal(replay.id, state.id);
  assert.equal(replay.result, 'loss');
  lost.send('ack', { id: replay.id });
  lost.send('ping');
  await lost.wait('pong');
  await lost.end();
  const again = await new Client(service).login({ token: a.token });
  again.send('ping');
  await again.wait('pong');
  assert.equal(again.profile.losses, 1);
  assert.equal(again.inbox.filter((m) => m.type === 'result').length, 0);
});

test('wall-clock expiry enters overtime and produces an authoritative draw', async (t) => {
  const service = await start(t, { ARENA_DURATION_MS: '250', ARENA_OVERTIME_MS: '300' });
  const { a, b, state } = await begin(service);
  const extra = await a.wait('state', (s) => s.overtime);
  assert.equal(extra.end - state.end, 300);
  const result = await b.wait('result');
  assert.equal(result.reason, 'draw');
  assert.equal(result.delta, 0);
  assert.equal(result.profile.draws, 1);
});

test('process restart from a real SQLite file, signed recovery onto fresh storage, no stale overwrite', async (t) => {
  const path = await mkdtemp(join(process.cwd(), 'tests', 'arena-run-'));
  const env = { ARENA_DB: join(path, 'test.sqlite'), ARENA_GRACE_MS: '3000' };
  let service = await start(t, env);
  try {
    const { a, b, state } = await begin(service);
    a.send('move', opening(state));
    await a.wait('state', (s) => s.me.moves === 1);
    await service.stop();
    service = await start(t, env);
    const aa = await new Client(service).login({ token: a.token });
    const bb = await new Client(service).login({ token: b.token });
    const restored = await aa.wait('state');
    assert.equal(restored.id, state.id);
    assert.equal(restored.me.score, 240);
    bb.send('leave', { id: state.id });
    const final = await aa.wait('result');
    assert.equal(final.profile.wins, 1);
    await service.stop();
    service = await start(t);
    const revived = await new Client(service).login({ token: a.token, proof: final.proof });
    assert.deepEqual(revived.profile, final.profile);
    await revived.end();
    const stale = await new Client(service).login({ token: a.token, proof: a.proof });
    assert.deepEqual(stale.profile, final.profile);
  } finally {
    await service.stop();
    await rm(path, { recursive: true, force: true });
  }
});

test('when arena storage is unavailable, single-player resources remain available', async (t) => {
  const service = await start(t, { ARENA_DB: 'public/forbidden.sqlite' });
  const health = await fetch(service.http + '/healthz').then((r) => r.json());
  assert.equal(health.arena, false);
  assert.equal((await fetch(service.http + '/solo.js')).status, 200);
  assert.equal((await fetch(service.http + '/')).status, 200);
  const socket = new Client(service);
  assert.match((await once(socket.socket, 'error'))[0].message, /503/);
});

test('full 30-record profile survives wire transfer and fresh storage without instant-surrender Elo farming', async (t) => {
  const service = await start(t);
  const { a, b, state } = await begin(service, ['甲'.repeat(12), '乙'.repeat(12)]);
  let id = state.id,
    receipt;
  const ids = [];
  for (let match = 1; match <= 34; match++) {
    ids.unshift(id);
    a.send('leave', { id });
    const [own, peer] = await Promise.all([a.wait('result'), b.wait('result')]);
    receipt = peer;
    assert.equal(own.profile.losses, match);
    assert.equal(peer.profile.wins, match);
    assert.equal(peer.profile.rating, 1000);
    assert.deepEqual(
      peer.profile.history.map((h) => h.id),
      ids.slice(0, 30),
    );
    for (const socket of [a, b]) socket.send('ack', { id });
    if (match === 34) break;
    await delay(220);
    for (const socket of [a, b]) socket.send('rematch', { id });
    const [next, check] = await Promise.all([a.wait('state'), b.wait('state')]);
    assert.equal(next.id, check.id);
    assert.ok(!ids.includes(next.id));
    id = next.id;
  }
  const fresh = await start(t);
  const identity = { token: b.token, proof: receipt.proof };
  const bytes = Buffer.byteLength(JSON.stringify({ type: 'hello', ...identity }));
  assert.ok(bytes > 2048 && bytes < 32768);
  const resumed = await new Client(fresh, { perMessageDeflate: false }).login(identity);
  assert.deepEqual(resumed.profile, receipt.profile);
});

test('a delayed placement never lands on a different board after an incoming row, even if it fits', async (t) => {
  const service = await start(t, { ARENA_WARNING_MS: '250' });
  const { a, b, state } = await begin(service);
  const early = { ...opening(state), r: 1, rises: 0 };
  a.send('move', opening(state));
  const alert = await b.wait('state', (s) => s.me.pending.length > 0);
  assert.equal(alert.me.rises, 0);
  const updated = await b.wait('state', (s) => s.event?.type === 'rise');
  assert.equal(updated.me.rises, 1);
  // Even though this square still fits at row 1, it was aimed at the old board.
  b.send('move', early);
  assert.equal((await b.wait('error')).code, 'board_changed');
  const unchanged = await b.wait('state', (s) => !s.event);
  assert.deepEqual(unchanged.me, updated.me);
  assert.equal(unchanged.me.moves, 0);
  b.send('move', { ...early, rises: 1 });
  const confirmed = await b.wait('state', (s) => s.me.moves === 1);
  assert.equal(confirmed.me.score, 40);
  assert.equal(confirmed.me.parts[early.i], null);
  assert.equal(confirmed.me.rises, 1);
  const other = await a.wait('state', (s) => s.op.moves === 1);
  assert.deepEqual(other.op.b, confirmed.me.b);
  b.send('leave', { id: state.id });
  await Promise.all([a.wait('result'), b.wait('result')]);
});

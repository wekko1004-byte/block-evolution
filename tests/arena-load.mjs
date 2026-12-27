// Isolated loopback capacity test. This driver cannot contact a live arena.
// New SQLite file and separate server process for every cohort, no test clock.
import { fork } from 'node:child_process';
import { randomBytes, createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { DatabaseSync } from 'node:sqlite';
import { WebSocket } from 'ws';
import assert from 'node:assert/strict';
import { createService } from '../server/index.js';
import { fits } from '../server/rules.js';

const round = (value) => Math.round(value * 100) / 100;
const mb = (bytes) => round(bytes / 1048576);

async function child() {
  const processLag = monitorEventLoopDelay({ resolution: 10 });
  const service = await createService({
    NODE_ENV: 'production',
    ARENA_DB: process.argv[3],
    ARENA_SIGNING_KEY: randomBytes(32).toString('hex'),
  });
  service.server.listen(0, '127.0.0.1');
  await once(service.server, 'listening');
  let peak = 0,
    peakHeap = 0,
    peakCpu = 0,
    t0,
    cpu,
    last,
    tick;
  global.gc?.();
  const initial = process.memoryUsage();
  let trend;
  function start() {
    trend = [];
    t0 = last = performance.now();
    cpu = tick = process.cpuUsage();
    processLag.reset();
    processLag.enable();
    peak = peakHeap = peakCpu = 0;
  }
  function measure() {
    const usage = process.memoryUsage();
    peak = Math.max(peak, usage.rss);
    peakHeap = Math.max(peakHeap, usage.heapUsed);
    const seconds = (performance.now() - t0) / 1000;
    if (seconds >= 30 * (trend.length + 1)) {
      trend.push({ seconds: round(seconds), rssMB: mb(usage.rss), heapMB: mb(usage.heapUsed) });
    }
    const elapsed = performance.now() - last;
    if (elapsed >= 900) {
      const sub = process.cpuUsage(tick);
      peakCpu = Math.max(peakCpu, (sub.user + sub.system) / elapsed / 10);
      tick = process.cpuUsage();
      last = performance.now();
    }
  }
  function sample() {
    measure();
    const ms = performance.now() - t0;
    const elapsed = process.cpuUsage(cpu);
    return {
      seconds: round(ms / 1000),
      trend,
      cpuPctOneCore: round((elapsed.user + elapsed.system) / ms / 10),
      maxOneSecCpuPctOneCore: round(peakCpu),
      peakRssMB: mb(peak),
      peakHeapMB: mb(peakHeap),
      p99LoopIntervalMs: round(processLag.percentile(99) / 1e6),
      maxLoopIntervalMs: round(processLag.max / 1e6),
    };
  }
  start();
  const monitor = setInterval(measure, 250);
  process.on('message', async (command) => {
    if (command === 'measure') {
      process.send(sample());
      start();
    } else if (command === 'stop') {
      clearInterval(monitor);
      processLag.disable();
      global.gc?.();
      const final = process.memoryUsage();
      await service.stop();
      process.send({
        beforeHeapMB: mb(initial.heapUsed),
        afterHeapMB: mb(final.heapUsed),
        finalDbMB: mb((await stat(process.argv[3])).size),
      });
      process.disconnect();
    }
  });
  process.send(service.server.address().port);
}

function choose(me) {
  // First available placement per piece is sufficient for transport load.
  for (const [i, piece] of me.parts.entries()) {
    if (!piece) continue;
    for (let r = 7; r >= 0; r--) {
      for (let c = 0; c < 8; c++) if (fits(me.b, piece, r, c)) return { i, r, c };
    }
  }
}
function distribution(xs) {
  const sorted = xs.sort((a, b) => a - b);
  const q = (f) => round(sorted[Math.floor(f * (sorted.length - 1))]);
  return { n: xs.length, p50: q(0.5), p95: q(0.95), p99: q(0.99), max: q(1) };
}
async function cohort(players, seconds, ms, compress, practice) {
  const humansPerGame = practice ? 1 : 2;
  const path = await mkdtemp(join(process.cwd(), 'tests', 'arena-load-'));
  const server = fork(fileURLToPath(import.meta.url), ['--isolated', join(path, 'load.sqlite')], {
    execArgv: ['--expose-gc'],
  });
  const clients = [];
  const errors = [];
  let stopping = false;
  async function metrics(cmd) {
    const answer = once(server, 'message');
    server.send(cmd);
    return (await answer)[0];
  }
  async function until(predicate, timeout = 15000) {
    const deadline = performance.now() + timeout;
    while (!predicate()) {
      if (errors.length) throw new Error(errors.join('\n'));
      if (server.exitCode !== null || performance.now() > deadline) throw Error('Load deadline exceeded');
      await delay(15);
    }
  }
  try {
    const [port] = await once(server, 'message');
    assert.ok(Number.isInteger(port) && port > 0);
    const wsUrl = 'ws://127.0.0.1:' + port + '/arena';
    const http = 'http://127.0.0.1:' + port;
    const results = new Set();
    const latency = [],
      starts = new Set();
    let bytes = 0,
      hello = 0,
      commands = 0,
      confirmations = 0,
      live = false,
      drops = 0,
      changed = 0,
      aiMoves = 0;
    const admission = performance.now();
    for (let id = 0; id < players; id++) {
      const socket = new WebSocket(wsUrl, { origin: http, perMessageDeflate: compress });
      const peer = {
        socket,
        pending: null,
        next: Infinity,
        ping: Infinity,
        current: null,
        send(type, body) {
          socket.send(JSON.stringify({ type, ...body }));
        },
      };
      clients.push(peer);
      socket.on('upgrade', (response) => {
        const raw = response.socket;
        peer.wire = () => raw.bytesRead;
      });
      socket.on('open', () => peer.send('hello', { name: '測試' + id }));
      socket.on('error', (error) => errors.push(error.message));
      socket.on('close', (code) => {
        if (!stopping) errors.push('unexpected close ' + code);
      });
      socket.on('message', (data) => {
        const now = performance.now();
        bytes += data.length;
        const packet = JSON.parse(String(data));
        switch (packet.type) {
          case 'hello':
            hello++;
            break;
          case 'state':
            if (practice !== packet.op.ai) errors.push('wrong opponent type');
            if (practice && packet.event?.type === 'move' && packet.event.who === 'op') aiMoves++;
            if (!peer.current || peer.current.id !== packet.id) {
              starts.add(packet.id);
              peer.next = now + Math.max(0, packet.start - Date.now()) + (id / players) * ms + 50;
              peer.ping = now + (id / players) * 7000;
            }
            peer.current = packet;
            if (packet.event?.type === 'move' && packet.event.who === 'me') {
              if (!peer.pending || peer.pending.seq !== packet.me.moves) errors.push('unexpected sequence');
              else {
                if (live) latency.push(now - peer.pending.at);
                confirmations++;
                peer.pending = null;
              }
            }
            break;
          case 'result': {
            const receipt = id + '-' + packet.id;
            if (results.has(receipt)) errors.push('duplicate settlement');
            results.add(receipt);
            peer.send('ack', { id: packet.id });
            if (peer.pending) drops++;
            peer.pending = null;
            peer.current = null;
            if (live) peer.send('rematch', { id: packet.id });
            break;
          }
          case 'error':
            if (
              packet.code === 'board_changed' &&
              peer.pending &&
              peer.current?.me.rises > peer.pending.rises
            ) {
              // Exactly one rejected in-flight command, verified by the
              // authority's rise event. Replan against the new board.
              changed++;
              peer.pending = null;
              peer.next = now + 150;
              break;
            }
            if (packet.code !== 'not_in_match') errors.push(packet.code);
            break;
        }
      });
    }
    await until(() => hello === players);
    for (const peer of clients) peer.send(practice ? 'practice' : 'queue');
    await until(() => starts.size === players / humansPerGame);
    const admissionMs = round(performance.now() - admission);
    const startup = await metrics('measure');
    const initialBytes = bytes;
    const wire = () => clients.reduce((sum, peer) => sum + peer.wire(), 0);
    const initialWire = wire();
    const negotiated = clients.filter((peer) => peer.socket.extensions.includes('permessage-deflate')).length;
    live = true;
    const end = performance.now() + 1000 * seconds;
    let healthAt = 0;
    const healthChecks = [];
    while (performance.now() < end) {
      if (errors.length) throw Error(errors.join(','));
      const now = performance.now();
      for (const peer of clients) {
        if (now >= peer.ping) {
          peer.ping = now + 7000;
          peer.send('ping');
        }
        if (!peer.current || peer.pending || now < peer.next) continue;
        const { id, me } = peer.current;
        const cmd = choose(me);
        if (!cmd) continue;
        const seq = me.moves + 1;
        peer.pending = { at: performance.now(), seq, rises: me.rises };
        peer.send('move', { id, seq, rises: me.rises, ...cmd });
        commands++;
        peer.next = now + ms;
      }
      if (now >= healthAt) {
        healthAt = now + 2500;
        healthChecks.push(
          fetch(http + '/healthz')
            .then((r) => r.json())
            .then((h) => assert.ok(h.arena)),
        );
      }
      await delay(12);
    }
    live = false;
    await Promise.all(healthChecks);
    const measured = await metrics('measure');
    const output = bytes - initialBytes;
    const down = wire() - initialWire;
    // Finish all live matches through the normal surrender API.
    await delay(500);
    const closing = new Set();
    for (const peer of clients) {
      const id = peer.current?.id;
      if (id && !closing.has(id)) {
        closing.add(id);
        peer.send('leave', { id });
      }
    }
    await until(() => results.size === humansPerGame * starts.size);
    stopping = true;
    for (const peer of clients) peer.socket.close();
    await until(() => clients.every((c) => c.socket.readyState === WebSocket.CLOSED));
    await delay(150);
    const exit = once(server, 'exit');
    const memory = await metrics('stop');
    await exit;
    assert.deepEqual(errors, []);
    assert.equal(commands, confirmations + drops + changed);
    const db = new DatabaseSync(join(path, 'load.sqlite'), { readOnly: true });
    const persistence = db
      .prepare(
        `
      SELECT COUNT(*) AS players, SUM(wins+losses+draws) AS results,
        (SELECT COUNT(*) FROM active) AS live,
        (SELECT MAX(n) FROM (SELECT COUNT(*) AS n FROM history GROUP BY key)) AS largestHistory
      FROM players
    `,
      )
      .get();
    if (practice) {
      const practiceStats = db
        .prepare(
          `
        SELECT sum(json_extract(data,'$.wins')+json_extract(data,'$.losses')+json_extract(data,'$.draws')) AS settled,
        max(json_array_length(data,'$.history')) AS retained
        FROM casual WHERE kind='practice'`,
        )
        .get();
      assert.equal(practiceStats.settled, results.size);
      assert.ok(practiceStats.retained <= 10);
      persistence.practice = practiceStats;
      assert.ok(aiMoves > 0);
    }
    db.close();
    assert.equal(persistence.players, players);
    assert.equal(persistence.live, 0);
    assert.equal(persistence.results, practice ? 0 : results.size);
    assert.ok(persistence.largestHistory <= 30);
    return {
      players,
      msPerMove: ms,
      compressedConnections: negotiated,
      admissionMs,
      startup,
      measured,
      commands,
      confirmations,
      endedDuringSubmission: drops,
      boardChangedDuringSubmission: changed,
      settledMatches: results.size / humansPerGame,
      aiMoves,
      persistence,
      healthChecks: healthChecks.length,
      errors: errors.length,
      latencyMs: distribution(latency),
      totalSentBytes: bytes,
      meanPayloadKiBPerPlayerSecond: round(output / (players * measured.seconds * 1024)),
      downBytesWithHandshake: wire(),
      meanDownKiBPerPlayerSecond: round(down / (players * measured.seconds * 1024)),
      ...memory,
    };
  } finally {
    stopping = true;
    for (const peer of clients) peer.socket.terminate();
    if (server.exitCode === null && server.signalCode === null) server.kill('SIGTERM');
    await rm(path, { recursive: true, force: true });
  }
}

if (process.argv[2] === '--isolated') {
  await child();
} else {
  const args = Object.fromEntries(process.argv.slice(2).map((pair) => pair.split('=')));
  const seconds = Number(args.seconds || 60),
    ms = Number(args.ms || 1100);
  assert.ok(seconds >= 10 && ms >= 150);
  const digests = {};
  for (const file of ['rules.js', 'ladder.js', 'hub.js', 'index.js', 'computer.js', '../public/lines.js']) {
    digests[file] = createHash('sha256')
      .update(await readFile(new URL('../server/' + file, import.meta.url)))
      .digest('hex');
  }
  const report = {
    kind: 'Local WebSocket clients, isolated Node authority + SQLite. Not Render, browser or human sessions.',
    node: process.version,
    mode: args.practice === 'true' ? 'practice' : 'ranked',
    rules: 'Production clock, distinct guest credentials, one independent database per cohort',
    files: digests,
    cohorts: [],
  };
  for (const players of (args.players || '20,60,120,200').split(',').map(Number)) {
    assert.ok(players >= 2 && !(players % 2) && players <= 200);
    const result = await cohort(players, seconds, ms, args.compress !== 'false', args.practice === 'true');
    console.log(JSON.stringify(result));
    report.cohorts.push(result);
    if (args.out) await writeFile(args.out, JSON.stringify(report, null, 2) + '\n');
  }
}

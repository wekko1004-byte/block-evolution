// Engine cost only. No screen, CSS, compositing or browser frame rate here.
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { writeFileSync } from 'node:fs';
import {
  campaignHint,
  createGame,
  fits,
  fresh,
  modeXPCap,
  pickRun,
  place,
  risePush,
  settle,
} from '../public/solo.js';

assert.equal(typeof global.gc, 'function', 'run with node --expose-gc');
const n = 20000;
const modes = ['classic', 'speed', 'evolution', 'campaign'];
const samples = Object.fromEntries(modes.map((k) => [k, new Float64Array(n)]));
const memory = [];
const results = { node: process.version, moves: 4 * n, samples: {}, engineHeapBytes: memory };
const ms = (x) => Math.round(x * 1000) / 1000;
let seed = 0,
  level = 0;
function usage() {
  global.gc();
  const bytes = process.memoryUsage().heapUsed;
  memory.push(bytes);
}
function legal(g) {
  for (let i = 0; i < 3; i++)
    if (g.parts[i]) {
      for (let r = g.b.length - 1; r >= 0; r--)
        for (let c = 0; c < 8; c++) {
          if (fits(g.parts[i], r, c, g.b)) return [i, r, c];
        }
    }
  throw Error('no move in active game');
}

const p = fresh();
p.evoXP = modeXPCap;
let maxStateBytes = 0,
  largestRecordTable = 0;
function batch(mode, begin, end) {
  let g;
  for (let index = begin; index < end; index++) {
    if (mode === 'speed' && g && !g.ended && g.moves % 4 === 0) risePush(g);
    if (!g || g.ended) {
      if (g) settle(p, g);
      if (mode === 'campaign') level = (level % 300) + 1;
      g = createGame(mode, p, level, ++seed);
    }
    if (g.runPending) assert.ok(pickRun(g, g.runOffers[seed % 3]));
    const move =
      mode === 'campaign' ? campaignHint(g) : mode === 'classic' ? g.dealPlan[g.moves % 3] : legal(g);
    assert.ok(move);
    const start = performance.now(),
      effect = place(g, ...move);
    samples[mode][index] = performance.now() - start;
    assert.ok(effect);
    if (index % 50 === 0) maxStateBytes = Math.max(maxStateBytes, Buffer.byteLength(JSON.stringify(g)));
  }
  if (g) settle(p, g);
  largestRecordTable = Math.max(largestRecordTable, p.records[mode].length);
  assert.ok(largestRecordTable <= 10);
}

for (const mode of modes) batch(mode, 0, 500); // warm up and populate caches
usage();
for (let offset = 0; offset < n; offset += 2000) {
  for (const mode of modes) batch(mode, offset, offset + 2000);
  usage();
}
for (const mode of modes) {
  const a = samples[mode].sort();
  results.samples[mode] = {
    meanMs: ms(a.reduce((s, v) => s + v, 0) / n),
    p50Ms: ms(a[Math.floor(n * 0.5)]),
    p95Ms: ms(a[Math.floor(n * 0.95)]),
    p99Ms: ms(a[Math.floor(n * 0.99)]),
    maxMs: ms(a[n - 1]),
    over16ms: a.filter((t) => t > 16.67).length,
  };
}
results.maxStateBytesSampled = maxStateBytes;
results.profileBytes = Buffer.byteLength(JSON.stringify(p));
results.largestRecordTable = largestRecordTable;
results.heapDeltaLastFiveSamples = memory.at(-1) - memory.at(-5);
console.log(results);
if (process.argv[2]) writeFileSync(process.argv[2], JSON.stringify(results, null, 2) + '\n');

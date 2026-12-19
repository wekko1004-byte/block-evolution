// git show 8bf3a4f:index.html | node tests/solo-migration.mjs
// Two local Playwright origins, no live user data or external requests.
// Real V30 UI settlement -> V40 UI settlement -> reload, restore on a second
// origin from the downloaded file, then reopen V30 to confirm no overwrite.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, webkit } from 'playwright';
import { LEGACY_KEY, PROFILE_KEY, modeProgress } from '../public/solo.js';

const legacy = readFileSync(0);
assert.equal(
  createHash('sha256').update(legacy).digest('hex'),
  '81849ffafe41dc5455a091c6c3f72e1f11f246e2f9af42227abb9e30fd8e17a6',
);
const root = fileURLToPath(new URL('../public', import.meta.url));
const origin = 'http://game.test';
const preview = 'http://preview.test';
const fixture = {
  modeRules: 26,
  xpRules: 29,
  levels: { light: 4, forge: 2 },
  equipped: ['light', 'trim', 'forge'],
  best: 95,
  evoXP: 74,
  games: 31,
  points: 7,
  skin: 'midnight',
  bossStageBest: 62,
  bossChapter: 7,
  bossWins: 6,
  bossComplete: false,
  puzzleUnlocked: 77,
  puzzleCleared: { 1: true, 76: true },
  campaignBest: { 1: 262, 76: 501 },
  ach: { boss: true, first: true },
  archive25: { best: 3300 },
  records: {
    boss: [{ score: 90500, lines: 90, stage: 62, day: '2025-10-10' }],
    classic: [{ score: 32400, lines: 54, day: '2025-11-10' }],
    speed: [{ score: 47900, lines: 78, day: '2025-10-12' }],
  },
};
const content = {
  '.js': 'application/javascript',
  '.css': 'text/css',
  '.webp': 'image/webp',
  '.html': 'text/html',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
};
async function serve(route) {
  const url = new URL(route.request().url());
  if (![origin, preview].includes(url.origin)) return route.abort();
  if (url.pathname === '/v30')
    return route.fulfill({ body: legacy, contentType: 'text/html; charset=utf-8' });
  const file = resolve(root, url.pathname === '/' ? 'index.html' : url.pathname.slice(1));
  const mime = content[extname(file)];
  if (!file.startsWith(root + sep) || !mime) return route.fulfill({ status: 404 });
  return route.fulfill({ path: file, contentType: mime });
}

async function playOld(page) {
  await page.goto(origin + '/v30');
  await page.locator('button[data-mode="evolution"]').tap();
  await page.locator('button[data-run="bonus"]').tap();
  for (let count = 0; count < 12; count++) {
    // Read the old UI geometry and select a legal placement. Do not invoke
    // a mutating rule from the page or write to the live game's score.
    const drop = await page.evaluate(() => {
      let move = g.dealPlan[g.moves % 3];
      if (!move || !fits(g.parts[move[0]], move[1], move[2], g.b)) {
        const i = g.parts.findIndex((p) => p && positions(p, g.b).length > 0);
        move = [i, ...positions(g.parts[i], g.b)[0]];
      }
      const [i, r, c] = move;
      const piece = document.querySelector('#tray [data-slot="' + i + '"]').getBoundingClientRect();
      const cells = document.querySelectorAll('#board .cell');
      const y = Math.max(...g.parts[i].s.map((a) => a[0]));
      const x = Math.max(...g.parts[i].s.map((a) => a[1]));
      const first = cells[r * 8 + c].getBoundingClientRect();
      const last = cells[(r + y) * 8 + c + x].getBoundingClientRect();
      return {
        from: [piece.left + piece.width / 2, piece.top + piece.height / 2],
        to: [(first.left + last.right) / 2, (first.top + last.bottom) / 2],
        before: g.moves,
      };
    });
    await page.mouse.move(...drop.from);
    await page.mouse.down();
    await page.mouse.move(...drop.to, { steps: 4 });
    await page.mouse.up();
    const played = await page.evaluate(() => ({ moves: g.moves, score: g.score, choice: g.runPending }));
    assert.equal(played.moves, drop.before + 1);
    if (played.choice) await page.locator('[data-run]').first().tap();
    if (played.score >= 200) break;
  }
  await page.locator('#reset').tap();
  await page.locator('#quitGame').tap();
  await page.locator('#resultHome').waitFor();
}
const contents = (page, key) => page.evaluate((key) => localStorage.getItem(key), key);
async function openBackup(page) {
  await page.locator('[data-action=settings]').first().tap();
  await page.locator('#backup').tap();
}
for (const engine of [chromium, webkit]) {
  const browser = await engine.launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 414, height: 896 },
      isMobile: true,
      hasTouch: true,
      serviceWorkers: 'block',
      reducedMotion: 'reduce',
      acceptDownloads: true,
    });
    const errors = [];
    page.setDefaultTimeout(10000);
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route('**/*', serve);
    await page.addInitScript(
      ({ key, fixture }) => {
        if (location.pathname === '/v30' && !localStorage.getItem(key))
          localStorage.setItem(key, JSON.stringify(fixture));
      },
      { key: LEGACY_KEY, fixture },
    );
    await playOld(page);
    const raw = await contents(page, LEGACY_KEY),
      old = JSON.parse(raw);
    assert.equal(old.games, fixture.games + 1);
    assert.ok(old.best >= 200 && old.evoXP > fixture.evoXP);
    assert.equal(modeProgress(old.evoXP).level, 2);
    assert.equal(await contents(page, PROFILE_KEY), null);
    await page.goto(origin);
    await page.locator('[data-mode=classic]').waitFor();
    assert.match(await page.locator('.player').innerText(), /Lv\.\s*2/);
    assert.equal(await page.locator('button[data-mode=boss]').count(), 0);
    await page.locator('[data-action=records]').tap();
    assert.match(await page.locator('[data-record=boss]').innerText(), /90,500/);
    await page.locator('[data-action=home]').tap();
    await page.locator('[data-mode=classic]').tap();
    await page.locator('[data-slot="0"]').tap();
    const board = await page.locator('.be-grid').boundingBox();
    await page.touchscreen.tap(board.x + board.width * 0.5, board.y + board.height * 0.5);
    await page.waitForFunction(() => document.getElementById('score').textContent !== '0');
    await page.locator('[data-action=pause]').tap();
    await page.locator('#end').tap();
    await page.locator('#quit').tap();
    const updated = JSON.parse(await contents(page, PROFILE_KEY));
    assert.equal(updated.games, old.games + 1);
    assert.deepEqual(updated.records.evolution, old.records.evolution);
    assert.deepEqual(updated.records.boss, old.records.boss);
    assert.equal(updated.records.classic.length, old.records.classic.length + 1);
    for (const k of [
      'best',
      'points',
      'evoXP',
      'bossStageBest',
      'bossChapter',
      'bossWins',
      'puzzleUnlocked',
      'puzzleCleared',
      'campaignBest',
      'archive25',
      'skin',
      'equipped',
    ])
      assert.deepEqual(updated[k], old[k], k);
    for (const [id, v] of Object.entries(old.levels)) assert.equal(updated.levels[id], v, id);
    assert.equal(await contents(page, LEGACY_KEY), raw);
    await page.reload();
    await openBackup(page);
    const download = page.waitForEvent('download');
    await page.locator('#export').tap();
    const result = await download;
    const buffer = readFileSync(await result.path());
    assert.deepEqual(JSON.parse(buffer), updated);
    await page.goto(preview);
    await openBackup(page);
    assert.equal(await contents(page, LEGACY_KEY), null);
    assert.equal(await contents(page, PROFILE_KEY), null);
    await page.locator('#file').setInputFiles({ name: 'backup.json', mimeType: 'application/json', buffer });
    await page.waitForFunction((key) => !!localStorage.getItem(key), PROFILE_KEY);
    const imported = JSON.parse(await contents(page, PROFILE_KEY));
    assert.deepEqual(imported, updated);
    await page.goto(origin + '/v30');
    await page.locator('[data-mode=evolution]').first().waitFor();
    assert.equal(await contents(page, LEGACY_KEY), raw);
    assert.deepEqual(JSON.parse(await contents(page, PROFILE_KEY)), updated);
    assert.deepEqual(errors, []);
    console.log(
      engine.name(),
      browser.version(),
      'same-origin V30 -> V40, reload, backup -> new origin, reopen V30 passed',
      {
        oldGames: old.games,
        newGames: updated.games,
        level: modeProgress(updated.evoXP).level,
        oldHighScore: old.best,
        preservedBossScore: updated.records.boss[0].score,
      },
    );
  } finally {
    await browser.close();
  }
}

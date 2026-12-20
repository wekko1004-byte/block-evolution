// Use actual game CSS, pointer handling and touch input. --compare supplies
// the three candidate row counts in a local browser only.
import { chromium, webkit } from 'playwright';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createService } from '../server/index.js';
import { SPEED_ROWS } from '../public/solo.js';
const comparing = process.argv.includes('--compare');
const dir = 'test-results/height';
await mkdir(dir, { recursive: true });
const service = await createService({ ARENA_DB: ':memory:' });
await new Promise((r) => service.server.listen(0, '127.0.0.1', r));
const url = 'http://127.0.0.1:' + service.server.address().port;
const source = await readFile('public/solo.js', 'utf8');
const sizes = [
  [320, 568],
  [375, 667],
  [390, 844],
  [414, 736],
  [414, 896],
  [430, 932],
  [568, 320],
  [844, 390],
];
async function run(engine) {
  const browser = await engine.launch();
  const p = await browser.newPage({
    viewport: { width: 414, height: 896 },
    isMobile: true,
    deviceScaleFactor: 2,
    hasTouch: true,
    serviceWorkers: 'block',
  });
  const output = [],
    errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  p.setDefaultTimeout(8500);
  let h = SPEED_ROWS;
  if (comparing)
    await p.route('**/solo.js', (route) =>
      route.fulfill({
        contentType: 'text/javascript',
        body: source.replace(/const SPEED_ROWS = \d+;/, 'const SPEED_ROWS = ' + h + ';'),
      }),
    );
  const tap = (s) => p.locator(s).first().tap();
  try {
    for (h of comparing ? [8, 10, 12] : [SPEED_ROWS]) {
      const start = async () => {
        await p.goto(url);
        await p.evaluate(async () => {
          const { Board, dropPoint } = await import('./board.js');
          const original = Board.prototype.update;
          Board.prototype.update = function (g, fx) {
            Object.assign(window, { board: this, game: g, fx });
            return original.call(this, g, fx);
          };
          window.pos = (i, r, c) => dropPoint(board.canvas, game.parts[i], r, c);
        });
        await tap('[data-mode=speed]');
        await p.waitForFunction(() => window.game?.mode === 'speed');
        assert.equal(await p.evaluate(() => game.b.length), h);
        assert.equal(await p.locator('#combo,.scoreboard').count(), 0);
      };
      await start();
      for (const [width, height] of sizes) {
        await p.setViewportSize({ width, height });
        await p.evaluate(async () => {
          for (let j = 0; j < 4; j++) await new Promise(requestAnimationFrame);
        });
        const box = await p.evaluate(() => {
          const rect = (sel) => document.querySelector(sel).getBoundingClientRect();
          const g = rect('.be-stage'),
            tray = rect('.be-tray'),
            status = rect('#status'),
            note = rect('#note');
          for (const el of document.querySelectorAll(
            '.be-stage,.be-tray button,.next-hand canvas,.race-score,.playing header button,#status,#note',
          )) {
            const b = el.getBoundingClientRect();
            if (
              b.left < -0.6 ||
              b.right > innerWidth + 0.6 ||
              b.top < -0.6 ||
              b.bottom > innerHeight + 0.6 ||
              b.height < 3
            )
              throw Error('clipped ' + el.tagName + ' ' + el.className);
          }
          const side = tray.right < g.left;
          if (
            side
              ? status.bottom > note.top + 1 || note.bottom > tray.top + 1
              : g.bottom > tray.top + 1 || status.bottom > g.top + 1 || tray.bottom > note.top + 1
          )
            throw Error('overlap');
          for (const el of document.querySelectorAll('.be-tray button')) {
            const b = el.getBoundingClientRect();
            if (
              b.width < 44 ||
              b.height < 44 ||
              !el.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2))
            )
              throw Error('tray touch target');
          }
          return { w: g.width, h: g.height, step: g.width / 8, tray: tray.height };
        });
        assert.ok(Math.abs(box.h - box.step * h) < 0.5);
        output.push({ rows: h, width, height, ...box });
        if ([320, 414, 568, 844].includes(width))
          await p.screenshot({
            path: dir + '/' + engine.name() + '-' + h + '-' + width + 'x' + height + '.png',
            scale: 'css',
          });
      }
      console.log(
        engine.name(),
        h,
        output
          .filter((x) => x.rows === h)
          .map((x) => x.step.toFixed(1))
          .join(' '),
      );
      await p.setViewportSize({ width: 414, height: 896 });
      // Resizing and capturing many screenshots must not consume the opening
      // time budget for the input checks. Use fresh games with real clocks.
      await start();
      await p.waitForTimeout(170);
      const play = async ([i, r, c]) => {
        const { x, y, moves } = await p.evaluate(
          ([i, r, c]) => ({ ...window.pos(i, r, c), moves: game.moves }),
          [i, r, c],
        );
        await tap('[data-slot="' + i + '"]');
        await p.touchscreen.tap(x, y);
        await p.waitForFunction((m) => game.moves === m + 1, moves);
      };
      assert.equal(await p.evaluate(() => game.riseCount), 0);
      assert.equal(await p.evaluate(() => board.options.hideCombo), true);
      const [first, second, last] = await p.evaluate(() => game.dealPlan);
      const drag = async ([i, r, c], erases = false, hold = false) => {
        const end = await p.evaluate(
          ([i, r, c]) => ({ ...window.pos(i, r, c), moves: game.moves }),
          [i, r, c],
        );
        const box = await p.locator('[data-slot="' + i + '"]').boundingBox();
        await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await p.mouse.down();
        await p.mouse.move(end.x, end.y, { steps: 6 });
        await p.waitForFunction(
          ([r, c]) => board.preview?.valid && board.preview.r === r && board.preview.c === c,
          [r, c],
        );
        if (hold) {
          await p.waitForFunction(() => game.riseCount === 1, null, { timeout: 17000 });
          assert.equal(await p.evaluate(() => board.preview?.valid), false);
          await p.mouse.up();
          assert.equal(await p.evaluate(() => game.moves), 0);
          assert.equal(await p.evaluate(() => game.score), 0);
          return;
        }
        if (erases)
          assert.equal(await p.evaluate(() => board.preview.rows.includes(game.b.length - 2)), true);
        await p.mouse.up();
        await p.waitForFunction((m) => game.moves === m + 1, end.moves);
      };
      await drag(first);
      await play(second);
      await drag(last, true);
      assert.equal(await p.evaluate(() => fx.retreat), 1);
      await p.waitForTimeout(230);
      const single = await p.evaluate(() => game.parts.findIndex((x) => x.s.length === 1));
      assert.ok(single >= 0);
      await play([single, h - 1, 7]);
      assert.equal(await p.evaluate(() => game.b.at(-1)[7] !== null), true);
      if (h === SPEED_ROWS) {
        await p.waitForTimeout(260);
        await p.screenshot({ path: dir + '/' + engine.name() + '-played.png', scale: 'css' });
      }
      await tap('[data-action=pause]');
      assert.doesNotMatch(await p.locator('.sheet').innerText(), /連擊/);
      if (!comparing) {
        await p.setViewportSize({ width: 568, height: 320 });
        await start();
        const plan = await p.evaluate(() => game.dealPlan);
        const next = await p.evaluate(() => game.nextParts);
        await drag(plan[0], false, true);
        assert.deepEqual(await p.evaluate(() => game.nextParts), next);
        for (const [i, r, c] of plan) await play([i, r - 1, c]);
        assert.equal(await p.evaluate(() => fx.retreat), 1);
        assert.deepEqual(await p.evaluate(() => game.parts), next);
        console.log(
          engine.name(),
          'landscape held across rise, invalid return, legal replacement and retreat passed',
        );
      }
    }
    assert.deepEqual(errors, []);
    return { engine: engine.name(), version: browser.version(), sizes: output };
  } finally {
    await browser.close();
  }
}
try {
  const results = await Promise.all([run(chromium), run(webkit)]);
  await writeFile(
    dir + (comparing ? '/compare.json' : '/final.json'),
    JSON.stringify(results, null, 2) + '\n',
  );
} finally {
  await service.stop();
}

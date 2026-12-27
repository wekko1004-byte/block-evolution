// Mobile touch regression for the V40 classic and speed revision. This
// observes game snapshots and places pieces via ordinary screen taps only.
import assert from 'node:assert/strict';
import { writeFile, mkdir } from 'node:fs/promises';
import { chromium, webkit } from 'playwright';
import { SPEED_ROWS } from '../public/solo.js';
import { createService } from '../server/index.js';

const remote = process.env.PREVIEW_ORIGIN?.replace(/\/$/, '');
if (remote) assert.equal(remote, 'https://block-evolution-v40.onrender.com');
const local = remote ? null : await createService({ ARENA_DB: ':memory:' });
if (local) await new Promise((r) => local.server.listen(0, '127.0.0.1', r));
const origin = remote || 'http://127.0.0.1:' + local.server.address().port;
const results = { started: new Date(), origin: remote || 'loopback', clients: [] };
const sizes = [
  [320, 568],
  [375, 667],
  [390, 844],
  [414, 896],
  [430, 932],
  [768, 1024],
  [568, 320],
  [844, 390],
];
const launch = remote && process.env.HTTPS_PROXY ? { proxy: { server: process.env.HTTPS_PROXY } } : {};
await mkdir('test-results', { recursive: true });
async function check(engine) {
  const browser = await engine.launch(launch);
  const name = engine.name(),
    info = { name, version: browser.version(), checked: [], errors: [] };
  results.clients.push(info);
  const p = await browser.newPage({
    viewport: { width: 414, height: 896 },
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 2,
    locale: 'zh-TW',
  });
  const tap = (s) => p.locator(s).first().tap();
  const shot = async (label) => {
    if (!process.env.SHOTS) return;
    await p.screenshot({ path: 'test-results/' + name + '-' + label + '.png', scale: 'css' });
  };
  const view = async () =>
    p.evaluate(() => {
      const g = window.game;
      return {
        round: g.round,
        moves: g.moves,
        lines: g.lines,
        score: g.score,
        combo: g.combo,
        rises: g.riseCount,
        parts: g.parts,
        next: g.nextParts,
        reason: g.reason,
        plan: g.dealPlan,
        height: window.heightOf(g.b),
        hasMove: window.anyMove(g),
        faces: Array.from(document.querySelectorAll('.next-hand canvas'), (c) =>
          c.getAttribute('aria-label'),
        ),
        slots: Array.from(document.querySelectorAll('[data-slot]'), (c) => c.getAttribute('aria-label')),
      };
    });
  const put = async (move) => {
    const loc = await p.evaluate((move) => {
      const g = window.game;
      if (!move) {
        // Stack awkward shapes near the centre to exercise the no-move finish.
        let best = -Infinity;
        for (const [i, part] of g.parts.entries()) {
          if (!part) continue;
          for (let r = 0; r < g.b.length; r++)
            for (let c = 0; c < 8; c++) {
              if (!window.canFit(part, r, c, g.b)) continue;
              const b = g.b.map((row) => row.slice());
              for (const [y, x] of part.s) b[r + y][c + x] = part.color;
              const s = part.s.length * 8 - Math.abs(r - 3) - Math.abs(c - 3) - window.countLines(b).n * 100;
              if (s > best) {
                best = s;
                move = [i, r, c];
              }
            }
        }
      }
      if (!move) return null;
      const [i, r, c] = move;
      return { i, r, c, moves: g.moves };
    }, move);
    assert.ok(loc);
    await tap('[data-slot="' + loc.i + '"]');
    // A WebKit rotation may finish while the tray tap is being dispatched.
    // Read the target from the board the user now sees, not the previous frame.
    const point = await p.evaluate(({ i, r, c }) => {
      const g = window.game;
      if (!window.canFit(g.parts[i], r, c, g.b)) throw Error('Planned cell is no longer free');
      return window.target(document.querySelector('.be-grid'), g.parts[i], r, c);
    }, loc);
    await p.touchscreen.tap(point.x, point.y);
    await p.waitForFunction((m) => window.game.moves === m + 1, loc.moves);
    assert.deepEqual(
      await p.evaluate(() => [window.fx.i, window.fx.r, window.fx.c]),
      [loc.i, loc.r, loc.c],
      name + ' landed outside the selected cells on move ' + (loc.moves + 1),
    );
  };
  const fit = async (sel) => {
    const faults = await p.locator(sel).evaluateAll((ns) =>
      ns.flatMap((n) => {
        const { width, height, left, top, right, bottom } = n.getBoundingClientRect();
        if (
          width > 3 &&
          height > 3 &&
          left >= -1 &&
          top >= -1 &&
          right <= innerWidth + 1 &&
          bottom <= innerHeight + 1 &&
          n.scrollWidth <= n.clientWidth + 2
        )
          return [];
        return [
          n.outerHTML.slice(0, 90) +
            ' ' +
            [width, height, left, top, right, bottom, n.scrollWidth, n.clientWidth],
        ];
      }),
    );
    assert.deepEqual(faults, [], sel + ' clipped on ' + JSON.stringify(p.viewportSize()) + ' ' + faults);
  };
  const checkSizes = async (mode) => {
    let portrait;
    for (const [width, height] of sizes) {
      await p.setViewportSize({ width, height });
      await p.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [width, height]);
      await p.evaluate(async () => {
        for (let f = 0; f < 4; f++) await new Promise(requestAnimationFrame);
      });
      if (width === 414) portrait = await p.locator('.be-stage').boundingBox();
      await fit('.be-grid,.be-tray button,#note,.playing header,.scoreboard,.race-score');
      if (mode === 'speed') {
        await fit('#countdown,.incoming,.next-hand,.next-hand>span,.next-hand canvas');
        await p.evaluate(() => {
          for (const c of document.querySelectorAll('.next-hand canvas')) {
            const r = c.getBoundingClientRect(),
              b = c.parentElement.getBoundingClientRect();
            if (r.left < b.left - 1 || r.right > b.right + 1 || r.top < b.top - 1 || r.bottom > b.bottom + 1)
              throw Error('preview overlaps slot');
            if (
              !c
                .getContext('2d')
                .getImageData(0, 0, c.width, c.height)
                .data.some((v) => v)
            )
              throw Error('empty preview');
          }
        });
      }
      info.checked.push(mode + ' ' + width + 'x' + height);
      if ([320, 414, 568].includes(width)) await shot(mode + '-' + width);
    }
    await p.setViewportSize({ width: 414, height: 896 });
    // A fixed sleep used to let us calculate a tap from landscape dimensions
    // while the page had already started transitioning back to portrait.
    await p.waitForFunction((initial) => {
      const frame = document.querySelector('.be-stage').getBoundingClientRect();
      return (
        innerWidth === 414 &&
        innerHeight === 896 &&
        ['x', 'y', 'width', 'height'].every((k) => Math.abs(initial[k] - frame[k]) < 1)
      );
    }, portrait);
  };
  try {
    p.on('pageerror', (e) => info.errors.push(e.message));
    p.setDefaultTimeout(10000);
    await p.goto(origin, { timeout: 105000 });
    await p.locator('.hub').waitFor({ timeout: 90000 });
    await p.evaluate(async () => {
      const { Board, dropPoint } = await import('./board.js');
      const { fits, hasMove } = await import('./solo.js');
      const { full, playHeight } = await import('./lines.js');
      const update = Board.prototype.update;
      Board.prototype.update = function (g, fx) {
        Object.assign(window, { game: g, fx });
        return update.call(this, g, fx);
      };
      Object.assign(window, {
        canFit: fits,
        anyMove: hasMove,
        target: dropPoint,
        countLines: full,
        heightOf: playHeight,
      });
    });
    await tap('[data-mode=speed]');
    await p.locator('.next-hand').waitFor();
    const before = await view();
    assert.equal(before.height, SPEED_ROWS - 1);
    assert.equal(await p.locator('#combo,.scoreboard').count(), 0);
    assert.equal(before.faces.length, 3);
    assert.equal(before.next.length, 3);
    await tap('[data-action=pause]');
    const frozen = await p.locator('#countdown').textContent();
    await p.waitForTimeout(450);
    assert.equal(await p.locator('#countdown').textContent(), frozen);
    await tap('#resume');
    const since = Date.now();
    await checkSizes('speed');
    await p.waitForFunction(() => game.riseCount === 1, null, { timeout: 18000 });
    info.firstRiseAfterResume = (Date.now() - since) / 1000;
    const raised = await view();
    assert.equal(raised.height, SPEED_ROWS - 2);
    assert.equal(raised.score, 0);
    assert.equal(raised.lines, 0);
    assert.deepEqual(raised.parts, before.parts);
    assert.deepEqual(raised.next, before.next);
    const plan = raised.plan.map(([i, r, c]) => [i, r - 1, c]);
    for (const [index, m] of plan.entries()) {
      await put(m);
      if (index !== 2) assert.deepEqual((await view()).next, before.next);
      if (index === 1) {
        await p.waitForTimeout(590);
        await shot('speed-ready');
      }
    }
    await p.waitForTimeout(375);
    const after = await view();
    assert.ok(after.lines >= 1);
    assert.equal(after.height, Math.min(SPEED_ROWS, raised.height + after.lines));
    assert.deepEqual(after.parts, before.next);
    assert.deepEqual(after.slots, before.faces);
    info.speed = {
      before: before.height,
      raised: raised.height,
      scoreOnRise: raised.score,
      lines: after.lines,
      after: after.height,
      previewMatched: after.slots.length,
      score: after.score,
    };
    await shot('speed-dropped');
    await tap('[data-action=pause]');
    await tap('#end');
    await tap('#quit');
    await tap('[data-mode=classic]');
    assert.equal(await p.locator('#status,#countdown,.next-hand,#runInfo').count(), 0);
    assert.equal(await p.locator('#combo').count(), 1);
    await checkSizes('classic');
    for (let hand = 0; hand < 12; hand++) {
      const plan = (await view()).plan;
      assert.equal(plan.length, 3);
      for (const m of plan) await put(m);
      if (hand === 3) {
        await p.waitForTimeout(650);
        await shot('classic-play');
      }
    }
    const classic = await view();
    assert.equal(classic.rises, 0);
    assert.equal(classic.moves, 36);
    assert.equal(classic.reason, null);
    await tap('[data-action=pause]');
    await tap('#resume');
    for (let i = 0; i < 90 && !(await view()).reason; i++) await put(null);
    const lost = await view();
    assert.equal(lost.rises, 0);
    assert.equal(lost.reason, 'stuck');
    assert.equal(lost.hasMove, false);
    await p.locator('#again').waitFor();
    const result = await p.locator('.result').innerText();
    assert.match(result, /沒有可放置的方塊/);
    assert.doesNotMatch(result, /上升|升層|挑戰|升列/);
    await tap('#again');
    assert.equal((await view()).score, 0);
    info.classic = {
      moves: lost.moves,
      rises: lost.rises,
      reason: lost.reason,
      hasMove: lost.hasMove,
      lines: lost.lines,
    };
    assert.deepEqual(info.errors, []);
    console.log(name, JSON.stringify(info));
  } catch (e) {
    await shot('error');
    console.error(name, info.errors, e.message);
    throw e;
  } finally {
    await browser.close();
  }
}
try {
  const completed = await Promise.allSettled([check(chromium), check(webkit)]);
  for (const item of completed) if (item.status === 'rejected') throw item.reason;
  results.finished = new Date();
  await writeFile(
    'test-results/' + (remote ? 'deployed' : 'local') + '-two-modes.json',
    JSON.stringify(results, null, 2) + '\n',
  );
} finally {
  await local?.stop();
}

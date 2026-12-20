// node tests/board.mjs [chromium|webkit] [--perf] [--record]
// Headless browser checks. Routes are served from the actual public board module.
// No contact with the live lobby or user's saved games.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { chromium, webkit } from 'playwright';

const sizes = [
  [320, 568],
  [360, 740],
  [375, 667],
  [390, 844],
  [414, 896],
  [430, 932],
  [768, 1024],
  [844, 390],
];
const js = await readFile(new URL('../public/board.js', import.meta.url), 'utf8');
const lines = await readFile(new URL('../public/lines.js', import.meta.url), 'utf8');
const css = await readFile(new URL('../public/board.css', import.meta.url), 'utf8');
const soundSource = await readFile(new URL('../public/sound.js', import.meta.url), 'utf8');
const markup = `<!doctype html><html lang="zh-Hant">
<meta name=viewport content="width=device-width,initial-scale=1,viewport-fit=cover">
<link rel="stylesheet" href="./board.css">
<style>
*{box-sizing:border-box}
[hidden]{display:none!important}
html,body{width:100%;height:100%;margin:0;background:#071630}
body{display:grid;place-items:center}
#game{width:min(94vw,446px);height:calc(100% - 159px)}
</style>
<div id="game"></div>
<button type="button" id="other" style="position:absolute;top:0;left:0;width:70px;height:44px">暫停</button></html>`;

async function setup(page) {
  await page.route('https://board.invalid/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/lines.js') return route.fulfill({ body: lines, contentType: 'text/javascript' });
    if (path === '/sound.js') return route.fulfill({ body: soundSource, contentType: 'text/javascript' });
    if (path === '/board.js') return route.fulfill({ body: js, contentType: 'text/javascript' });
    if (path === '/board.css') return route.fulfill({ body: css, contentType: 'text/css' });
    return route.fulfill({ body: markup, contentType: 'text/html' });
  });
  await page.goto('https://board.invalid/');
  await page.evaluate(async () => {
    const { Board, dropPoint, gem } = await import('./board.js');
    const host = document.getElementById('game');
    const colors = ['#169bf4', '#ab43ee', '#ffc53a', '#f24767', '#42cb62', '#ff9728', '#8796b2'];
    const shapes = [
      [[0, 0]],
      [
        [0, 0],
        [0, 1],
        [1, 0],
        [1, 1],
      ],
      [
        [0, 0],
        [1, 0],
        [1, 1],
      ],
      [
        [0, 0],
        [1, 0],
        [2, 0],
        [3, 0],
        [4, 0],
      ],
      [
        [0, 0],
        [0, 1],
        [0, 2],
        [0, 3],
        [0, 4],
      ],
      [
        [0, 1],
        [1, 0],
        [1, 1],
        [2, 0],
      ],
      Array.from({ length: 9 }, (_, i) => [Math.floor(i / 3), i % 3]),
    ];
    const blank = () => Array.from({ length: 8 }, () => Array(8).fill(null));
    const events = [];
    const api = (window.test = { events, shapes, dropPoint, blank, colors, host, clicks: 0, touches: [] });
    document.getElementById('other').onclick = () => api.clicks++;
    document.addEventListener(
      'touchstart',
      (e) => {
        if (e.target.closest('#game')) api.touches.push(e.defaultPrevented);
      },
      { passive: true },
    );
    api.newBoard = () => {
      api.board?.destroy();
      api.board = new Board(host, {
        onMove: (...move) => events.push(['move', ...move]),
        onPick: (i) => events.push(['pick', i]),
        onCancel: () => events.push(['cancel']),
        onSnap: () => events.push(['snap']),
      });
    };
    api.reset = (start = 0) => {
      api.board.cancel();
      api.board.setDisabled(false);
      api.state = {
        b: blank(),
        parts: [0, 1, 2].map((i) => ({ c: colors[i], s: shapes[(start + i) % shapes.length] })),
      };
      api.board.update(api.state);
      events.length = 0;
    };
    api.cross = () => {
      api.reset();
      const b = api.state.b;
      for (let k = 0; k < 8; k++)
        if (k !== 4) {
          b[4][k] = colors[k % 6];
          b[k][4] = colors[k % 6];
        }
      api.board.update(api.state);
    };
    api.point = (i, r, c, touch = false) => dropPoint(api.board.canvas, api.state.parts[i], r, c, touch);
    api.start = (i) => {
      const rect = api.board.slots[i].getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    };
    // Explicitly synthetic pointer events for boundary, cancellation and
    // same-frame races. Native Playwright and CDP input are covered separately.
    api.send = (type, point, i = 0, id = 20, touch = true) => {
      const elem = type === 'pointerdown' ? api.board.slots[i] : window;
      elem.dispatchEvent(
        new PointerEvent(type, {
          isPrimary: true,
          bubbles: true,
          cancelable: true,
          pointerType: touch ? 'touch' : 'mouse',
          pointerId: id,
          button: 0,
          clientX: point.x,
          clientY: point.y,
        }),
      );
    };
    api.check = (condition, message) => {
      if (!condition) throw new Error(message);
    };
    api.burst = (n, combo) => {
      const part = { s: Array.from({ length: n }, (_, j) => [j, 0]), c: colors[3] };
      const row = 2;
      const state = api.state;
      state.parts[0] = part;
      state.combo = combo;
      state.b = Array.from({ length: 8 }, (_, r) =>
        Array.from({ length: 8 }, (_, c) =>
          r >= row && r < row + n && c !== 4 ? colors[(c * 5 + r * 3) % 6] : null,
        ),
      );
      api.board.update(state);
      // In-place game mutation is intentionally used to catch stale FX builds.
      state.b.slice(row, row + n).forEach((rr) => rr.fill(null));
      state.parts[0] = null;
      api.board.update(state, { n, r: row, c: 4, i: 0, gain: n * 120 });
    };
    api.newBoard();
    api.reset();
    api.images = await Promise.all(
      colors.map(async (color) => {
        const box = document.createElement('div');
        box.innerHTML = gem(color);
        const image = box.firstElementChild;
        await image.decode();
        return image.naturalWidth;
      }),
    );
  });
}

async function layouts(page) {
  const captures = [];
  for (const [width, height] of sizes) {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const record = await page.evaluate(() => {
      const { board, host, shapes, dropPoint, start, point, send, events, reset, check } = test;
      const first = host.getBoundingClientRect();
      const grid = board.canvas.getBoundingClientRect();
      const tray = board.hand.getBoundingClientRect();
      for (const rect of [grid, tray]) {
        check(
          rect.top >= first.top - 1 &&
            rect.bottom <= first.bottom + 1 &&
            rect.left >= first.left - 1 &&
            rect.right <= first.right + 1,
          'UI outside host ' + JSON.stringify({ rect, first }),
        );
      }
      check(grid.width === grid.height && grid.width > 100 && tray.height >= 44, 'size');
      let placements = 0,
        lowestGap = 1000;
      // Cover all four corners for seven piece footprints, both pointer types.
      for (let i = 0; i < shapes.length; i++) {
        reset(i);
        const part = test.state.parts[0];
        const h = Math.max(...part.s.map(([r]) => r)) + 1;
        const w = Math.max(...part.s.map(([, c]) => c)) + 1;
        for (const [r, c] of [
          [0, 0],
          [0, 8 - w],
          [8 - h, 0],
          [8 - h, 8 - w],
        ]) {
          const touch = dropPoint(grid, part, r, c, true);
          const gap = touch.y - (grid.top + ((r + h) * grid.width) / 8);
          lowestGap = Math.min(gap, lowestGap);
          check(touch.y < innerHeight && touch.x < innerWidth && gap >= 27.99, 'finger clearance');
          for (const finger of [true, false]) {
            const before = events.length;
            send('pointerdown', start(0), 0, 20, finger);
            // Let pointerup arrive without a rendered pointermove.
            send('pointerup', point(0, r, c, finger), 0, 20, finger);
            check(
              events.length > before && events.at(-1).join() === 'move,0,' + r + ',' + c,
              'corner ' + JSON.stringify({ i, r, c, finger, events }),
            );
            placements++;
          }
        }
      }
      return {
        viewport: [innerWidth, innerHeight],
        grid: grid.width,
        tray: tray.height,
        placements,
        minLift: Math.round(lowestGap * 100) / 100,
      };
    });
    captures.push(record);
  }
  await page.setViewportSize({ width: 414, height: 896 });
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  return captures;
}

async function mouseAndKeys(page) {
  const { start, dest } = await page.evaluate(() => {
    test.cross();
    return { start: test.start(0), dest: test.point(0, 4, 4) };
  });
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(dest.x, dest.y, { steps: 3 });
  await page.waitForFunction(
    () => test.board.preview?.valid && test.board.preview.r === 4 && test.board.preview.c === 4,
  );
  const { rows, cols } = await page.evaluate(() => test.board.preview);
  assert.deepEqual(rows, [4]);
  assert.deepEqual(cols, [4]);
  await page.mouse.up();
  assert.deepEqual(await page.evaluate(() => test.events.at(-1)), ['move', 0, 4, 4]);
  await page.evaluate(() => test.reset());
  await page.locator('[data-slot="1"]').focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  assert.deepEqual(await page.evaluate(() => test.events.at(-1)), ['move', 1, 1, 1]);
}

async function taps(page) {
  const { start, dest } = await page.evaluate(() => {
    test.reset();
    return { start: test.start(0), dest: test.point(0, 3, 2) };
  });
  await page.touchscreen.tap(start.x, start.y);
  assert.equal(await page.evaluate(() => test.board.selected), 0);
  await page.touchscreen.tap(dest.x, dest.y);
  assert.deepEqual(await page.evaluate(() => test.events.at(-1)), ['move', 0, 3, 2]);
}

async function chromiumTouch(page) {
  const cdp = await page.context().newCDPSession(page);
  const send = (type, p) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: p ? [{ ...p, id: 1 }] : [] });
  const gestures = await page.evaluate(() => {
    test.reset();
    return [0, 1, 2, 1, 0, 1, 2, 0].map((i, index) => {
      const r = (index % 3) + 2,
        c = (index % 4) + 1;
      return { start: test.start(i), end: test.point(i, r, c, true), expected: ['move', i, r, c] };
    });
  });
  // No pause between movement, release and pressing the next piece.
  for (const { start, end } of gestures) {
    await send('touchStart', start);
    await send('touchMove', end);
    await send('touchEnd');
  }
  const moves = await page.evaluate(() => test.events.filter((e) => e[0] === 'move'));
  assert.deepEqual(
    moves,
    gestures.map((m) => m.expected),
  );
  await page.touchscreen.tap(30, 20);
  await page.waitForFunction(() => test.clicks === 1);
  await cdp.detach();
  return moves.length;
}

async function audioAndOverlay(page) {
  await page.evaluate(async () => {
    test.reset();
    const original = window.AudioContext || window.webkitAudioContext;
    window.AudioContext = function (...args) {
      const ctx = (test.audio = new original(...args));
      test.starts = 0;
      const create = ctx.createBufferSource.bind(ctx);
      ctx.createBufferSource = () => {
        const node = create(),
          start = node.start.bind(node);
        node.start = (...args) => {
          test.starts++;
          start(...args);
        };
        return node;
      };
      return ctx;
    };
    const { sound } = await import('./sound.js');
    test.sound = sound;
    test.other = document.getElementById('other');
    test.board.options.onPick = () => sound.play('pick');
    test.board.options.onMove = () => {
      sound.play('drop');
      // A newly displayed upgrade panel sits exactly under the release point.
      test.other.style.width = '100%';
      test.other.style.height = '100%';
    };
    test.clicks = 0;
    test.touches = [];
  });
  const [a, b] = await page.evaluate(() => [test.start(0), test.point(0, 3, 3)]);
  await page.touchscreen.tap(a.x, a.y);
  await page.touchscreen.tap(b.x, b.y);
  await page.waitForFunction(() => test.audio?.state === 'running' && test.starts > 0);
  await page.waitForTimeout(420);
  const overlay = await page.evaluate(() => ({
    prevented: test.touches,
    overlay: test.other.style.height,
    clicks: test.clicks,
    audio: test.audio.state,
  }));
  assert.deepEqual(overlay, { prevented: [true, true], overlay: '100%', clicks: 0, audio: 'running' });
  await page.touchscreen.tap(b.x, b.y);
  await page.waitForFunction(() => test.clicks === 1);
  return overlay;
}

async function checks(page) {
  return page.evaluate(async () => {
    const { board, events, reset, start, point, send, colors, check } = test;
    const tick = () => new Promise((r) => requestAnimationFrame(r));
    reset(3);
    const finger = start(0);
    send('pointerdown', finger);
    check(
      !board.preview && !board.carrier.hidden && events.length === 1,
      'lifting a vertical bar should not mark the board before movement',
    );
    check(finger.y - board.carrier.getBoundingClientRect().bottom >= 27.9, 'lifted bar clears finger');
    send('pointerup', finger);
    check(board.selected === 0 && !events.some((e) => e[0] === 'move'), 'tap selects without placement');
    reset();
    check(
      test.images.every((n) => n > 0),
      'all seven icon textures decode',
    );
    check(board.hint(0, 2, 1) && board.preview?.hint, 'hint');
    send('pointerdown', start(1), 1);
    check(!board.preview?.hint, 'hint persists through press');
    send('pointerdown', start(0), 0, 31);
    send('pointerup', point(0, 1, 1, true), 0, 31);
    check(board.pointer?.i === 1 && !events.some((e) => e[0] === 'move'), 'wrong pointer');
    send('pointercancel', start(1), 1);
    check(!board.pointer && board.carrier.hidden, 'pointer cancellation');
    reset();
    test.state.b[1][1] = colors[3];
    board.update(test.state);
    check(!board.hint(0, 1, 1), 'invalid hint');
    send('pointerdown', start(0));
    send('pointerup', point(0, 1, 1, true));
    check(events.at(-1)[0] === 'cancel' && !events.some((e) => e[0] === 'move'), 'occupied target');
    // Invalid return animation must not swallow the next input.
    send('pointerdown', start(0));
    send('pointerup', point(0, 1, 2, true));
    check(events.at(-1).join() === 'move,0,1,2', 'instant retry');
    // Magnet: nearest rounded spot is occupied but its neighbor is only .59 away.
    const near = point(0, 1, 1, true);
    near.x += board.step * 0.41;
    send('pointerdown', start(0));
    send('pointerup', near);
    check(events.at(-1).join() === 'move,0,1,2', 'soft attraction');
    const far = point(0, 1, 1, true);
    far.x += board.step * 0.18;
    send('pointerdown', start(0));
    send('pointerup', far);
    check(events.at(-1)[0] === 'cancel', 'excessive snap radius');
    // A row arrives while a finger hovers over a valid spot. A stale preview
    // cannot be used for an invalid drop.
    reset();
    send('pointerdown', start(0));
    const destination = point(0, 4, 4, true);
    send('pointermove', destination);
    await tick();
    check(board.preview?.valid, 'pre-wave hover');
    test.state.b[4][4] = colors[6];
    board.update(test.state, { rise: true });
    check(board.pointer && !board.preview.valid, 'live wave projection');
    send('pointerup', destination);
    check(!events.some((e) => e[0] === 'move'), 'wave race');
    reset();
    send('pointerdown', start(0));
    test.state.parts[0].c = colors[3];
    board.update(test.state);
    check(!board.pointer, 'server correction');
    send('pointerdown', start(0));
    board.setDisabled(true);
    send('pointerup', destination);
    send('pointerdown', start(0));
    check(board.slots.every((el) => el.disabled) && !board.pointer, 'pause');
    board.setDisabled(false);
    for (const [target, name] of [
      [window, 'blur'],
      [window, 'pagehide'],
      [document, 'visibilitychange'],
    ]) {
      send('pointerdown', start(0));
      target.dispatchEvent(new Event(name));
      check(!board.pointer && board.carrier.hidden, name);
    }
    reset();
    // A suspended mobile page may receive a fresh, blank 2D backing store.
    test.state.b[0][0] = colors[1];
    board.update(test.state);
    const read = () => board.base.getImageData(board.canvas.width / 16, board.canvas.height / 16, 1, 1).data;
    const pixel = read().join();
    board.base.clearRect(0, 0, 8, 8);
    check(read()[3] === 0, 'blank backing store');
    board.canvas.dispatchEvent(new Event('contextrestored'));
    check(read().join() === pixel && read()[3] === 255, 'repaint after restore');
    // A timed rise independently completes a column.
    reset();
    test.state.riseNext = Array(8).fill(null);
    test.state.riseNext[2] = colors[2];
    for (let i = 1; i < 8; i++) test.state.b[i][2] = colors[3];
    board.update(test.state);
    const stable = point(0, 2, 2);
    test.state.b = test.blank();
    board.update(test.state, {
      rise: true,
      n: 1,
      erased: Array.from({ length: 8 }, (_, i) => 2 + i * 8),
      gain: 100,
    });
    const raised = board.groups.at(-1);
    check(raised.cols.join() === '2' && raised.cells[7].skin === 2, 'clear on timed rise');
    check(point(0, 2, 2).y === stable.y, 'unshifted drop frame');
    board.setReduced(true);
    board.setReduced(false);
    reset();
    const bursts = [];
    for (let n = 1; n <= 4; n++) {
      test.burst(n, n === 4 ? 9 : n);
      const burst = board.groups.at(-1);
      check(burst.cells.length === 8 * n && burst.rows.length === n, 'clear geometry ' + n);
      check(burst.shards.length > 0 && burst.shards.length <= (board.economy ? 24 : 116), 'shard budget');
      const expectShake = n >= 3;
      check(!!board.shakeAnim === expectShake, 'shake threshold ' + n);
      if (n === 4) check(board.host.dataset.heat === '2' && board.banner.textContent.includes('×9'), 'combo');
      bursts.push({ n, shards: burst.shards.length, duration: burst.duration });
      // Exercise the renderer at phases that rapid inputs might skip.
      for (const ms of [1, 48, 135, 192]) board.renderOverlay(burst.start + ms);
      const before = events.length;
      send('pointerdown', start(1), 1);
      send('pointerup', point(1, 0, 0, true), 1);
      check(events.length > before && events.at(-1).join() === 'move,1,0,0', 'input during clear');
    }
    board.setReduced(true);
    test.burst(4, 10);
    check(board.groups.at(-1).shards.length === 0 && !board.shakeAnim, 'reduced effects');
    board.setReduced(false);
    return bursts;
  });
}

async function stress(page) {
  return page.evaluate(async () => {
    const { host, newBoard, reset, start, send, check } = test;
    // Observe release of canvas backing stores, listeners and RAF jobs. This
    // does not claim to measure native GPU or system-level memory usage.
    const previous = [];
    test.board.destroy();
    const proto = EventTarget.prototype;
    const add = proto.addEventListener,
      remove = proto.removeEventListener;
    const live = new Set();
    let registrations = 0;
    proto.addEventListener = function (type, fn, options) {
      if (this === window || this === document) {
        live.add(fn);
        registrations++;
      }
      return add.call(this, type, fn, options);
    };
    proto.removeEventListener = function (type, fn, options) {
      if (this === window || this === document) live.delete(fn);
      return remove.call(this, type, fn, options);
    };
    try {
      for (let i = 0; i < 80; i++) {
        newBoard();
        reset();
        const board = test.board;
        test.burst(4, 10);
        send('pointerdown', start(1), 1);
        previous.push(board);
        check(live.size > 0, 'global listener instrumentation');
        board.destroy();
        check(live.size === 0, 'unreleased window or document listener');
        check(
          [...board.unit.querySelectorAll('canvas')].every((c) => c.width === 1 && c.height === 1),
          'canvas disposal',
        );
        check(
          !board.unit.isConnected &&
            !board.pointer &&
            !board.frame &&
            !board.inputFrame &&
            !board.listeners.length &&
            !board.groups.length,
          'unreleased board',
        );
      }
    } finally {
      proto.addEventListener = add;
      proto.removeEventListener = remove;
    }
    newBoard();
    reset();
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    check(host.querySelectorAll('canvas').length === 6 && !previous.some((b) => b.pointer), 'dom leak');
    return { destroyCycles: previous.length, registrations, remainingListeners: live.size };
  });
}

async function benchmark(page) {
  return page.evaluate(async () => {
    const { board, start, send, point } = test;
    const samples = [];
    const frame = () => new Promise((r) => requestAnimationFrame(r));
    const quantile = (list, p) => +list[Math.ceil(list.length * p) - 1].toFixed(2);
    for (const scenario of ['idle', 'drag', 'single', 'four', 'reducedFour']) {
      const delta = [];
      test.reset();
      board.setReduced(scenario === 'reducedFour');
      // Finish a previous scene so it cannot skew the next scenario.
      const deadline = performance.now() + 8000;
      while (board.groups.length || board.bannerAnim?.playState === 'running') {
        if (performance.now() > deadline) throw Error('effects did not settle');
        await frame();
      }
      if (scenario === 'drag') send('pointerdown', start(1), 1);
      let previous;
      for (let i = 0; i < 128; i++) {
        const now = await frame();
        if (i >= 8) delta.push(now - previous);
        previous = now;
        if (scenario === 'drag') {
          const p = point(1, 3, 3, true);
          p.x += 2.8 * board.step * Math.sin(i * 0.16);
          p.y += 2.8 * board.step * Math.cos(i * 0.22);
          send('pointermove', p, 1);
        } else if (scenario === 'single' && i % 45 === 8) test.burst(1, 1);
        else if ((scenario === 'four' || scenario === 'reducedFour') && i % 22 === 8) test.burst(4, 10);
      }
      if (scenario === 'drag') send('pointercancel', start(1), 1);
      const mean = delta.reduce((s, v) => s + v, 0) / delta.length;
      delta.sort((a, b) => a - b);
      samples.push({
        scenario,
        frames: delta.length,
        meanFps: +(1000 / mean).toFixed(1),
        p50ms: quantile(delta, 0.5),
        p95ms: quantile(delta, 0.95),
        maxMs: quantile(delta, 1),
        over25ms: delta.filter((dt) => dt > 25).length,
        economy: board.economy,
      });
    }
    test.board.setReduced(false);
    return samples;
  });
}

const report = { started: new Date().toISOString(), results: [] };
const engines = { chromium, webkit };
const chosen = process.argv.slice(2).filter((k) => k in engines);
for (const name of chosen.length ? chosen : Object.keys(engines)) {
  const browser = await engines[name].launch();
  try {
    const errors = [];
    const page = await browser.newPage({
      viewport: { width: 414, height: 896 },
      deviceScaleFactor: 2,
      hasTouch: true,
      isMobile: true,
      locale: 'zh-TW',
    });
    page.on('pageerror', (err) => errors.push(err.message));
    page.setDefaultTimeout(5000);
    await setup(page);
    const result = {
      engine: name,
      version: browser.version(),
      browserSettings: await page.evaluate(() => ({
        width: innerWidth,
        height: innerHeight,
        dpr: devicePixelRatio,
        cores: navigator.hardwareConcurrency,
        memory: navigator.deviceMemory ?? null,
      })),
      viewports: await layouts(page),
    };
    await mouseAndKeys(page);
    await taps(page);
    result.bursts = await checks(page);
    if (name === 'chromium') result.cdpQuickDrags = await chromiumTouch(page);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.waitForFunction(() => test.board.quiet);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.waitForFunction(() => !test.board.quiet);
    if (process.argv.includes('--perf')) result.frames = await benchmark(page);
    Object.assign(result, await stress(page));
    result.afterTouch = await audioAndOverlay(page);
    assert.deepEqual(errors, []);
    report.results.push(result);
    console.log(JSON.stringify(result));
  } finally {
    await browser.close();
  }
}

if (process.argv.includes('--record')) {
  assert.equal(report.results.length, 2, 'record both engines together');
  assert.ok(
    report.results.every((r) => r.frames),
    'include --perf when recording',
  );
  report.finished = new Date().toISOString();
  await writeFile(
    new URL('../docs/board-checks.json', import.meta.url),
    JSON.stringify(report, null, 2) + '\n',
  );
}

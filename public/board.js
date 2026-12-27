// V40. The renderer owns only snapshots of game state. All validation and
// scoring remain in the rules engine (or the match server).
import { full as complete, playHeight, WALL } from './lines.js';
const skins = [
  // Legacy ID, icy glint, sky, face, body, reflected light, shadow
  ['#169bf4', '#daffff', '#90daff', '#55b5f7', '#2d77d8', '#52def7', '#254191'],
  ['#ab43ee', '#f7e2ff', '#d6b8ff', '#b288f5', '#8054d3', '#ee8cfa', '#523382'],
  ['#ffc53a', '#fffde8', '#ffed9b', '#ffd361', '#e99a32', '#ffe272', '#ac5322'],
  ['#f24767', '#ffedea', '#ffa7ac', '#f97a91', '#db4668', '#ff9a76', '#90274d'],
  ['#42cb62', '#ecfffd', '#9af2cf', '#57d5ad', '#199d92', '#b4ef97', '#136273'],
  ['#ff9728', '#fff5d9', '#ffcc95', '#ffa45b', '#eb6d3d', '#ffd578', '#a33f32'],
  ['#8796b2', '#e4f1ff', '#b8c7da', '#8c9db7', '#5c708e', '#98b5da', '#37435e'],
];
const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
const pi2 = Math.PI * 2;
const skinFor = new Map(skins.map((p, i) => [p[0], i]));
function skinIndex(color) {
  if (Number.isInteger(color) && skins[color]) return color;
  return skinFor.get(String(color).toLowerCase()) ?? 0;
}
const sprites = [],
  urls = [];
function gradient(ctx, x, y, x2, y2, ...colors) {
  const fill = ctx.createLinearGradient(x, y, x2, y2);
  colors.forEach((color, i) => fill.addColorStop(i / (colors.length - 1), color));
  return fill;
}
function polygon(ctx, coords) {
  ctx.beginPath();
  ctx.moveTo(coords[0], coords[1]);
  for (let i = 2; i < coords.length; i += 2) ctx.lineTo(coords[i], coords[i + 1]);
  ctx.closePath();
}
function rounded(ctx, x, y, w, h, rad) {
  // roundRect was added in Safari 16. Use arcTo on older devices.
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}
function bevel(ctx, x, y, w, h, cut, rad) {
  const l = x,
    t = y,
    r = x + w,
    b = y + h;
  const corners = [
    [l + cut, t],
    [r - cut, t],
    [r, t + cut],
    [r, b - cut],
    [r - cut, b],
    [l + cut, b],
    [l, b - cut],
    [l, t + cut],
  ];
  ctx.beginPath();
  ctx.moveTo(l + w / 2, t);
  for (let i = 1; i <= 8; i++) {
    ctx.arcTo(...corners[i % 8], ...corners[(i + 1) % 8], rad);
  }
  ctx.closePath();
}

// Render one miniature cut-glass sculpture per palette entry, off the hot path.
// All sizes (board, tray, drag, icons and opponent board) share this atlas.
function sprite(index) {
  if (sprites[index]) return sprites[index];
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 144;
  const ctx = canvas.getContext('2d');
  ctx.scale(1.44, 1.44);
  const [, ice, sky, face, body, bounce, shade] = skins[index];
  const fill = (paint, alpha = 1) => {
    ctx.globalAlpha = alpha;
    ctx.fillStyle = paint;
    ctx.fill();
    ctx.globalAlpha = 1;
  };
  const facet = (paint, points, alpha) => {
    polygon(ctx, points);
    fill(paint, alpha);
  };
  const stroke = (paint, width) => {
    ctx.strokeStyle = paint;
    ctx.lineWidth = width;
    ctx.stroke();
  };
  const grad = (...args) => gradient(ctx, ...args);
  // Shadow lip and a polished eight-sided girdle.
  bevel(ctx, 2.2, 4.4, 95.6, 95, 10.6, 9);
  fill('#071729', 0.62);
  bevel(ctx, 2.1, 1.6, 95.8, 95.6, 11.2, 9);
  fill(grad(0, 0, 0, 96, sky, body, shade));
  stroke('#010f3170', 1.8);
  ctx.save();
  ctx.clip();
  facet(grad(48, 1, 49, 18, ice, sky, face), [0, 1, 98, 1, 78, 19, 20, 19]);
  facet(grad(0, 1, 0, 95, ice, face, body), [0, 4, 18, 22, 18, 75, 0, 96]);
  facet(grad(96, 18, 79, 27, body, shade, body), [98, 2, 98, 94, 79, 76, 79, 22]);
  facet(grad(49, 78, 51, 96, shade, body, shade), [3, 95, 20, 75, 79, 75, 97, 95]);
  facet(grad(6, 6, 19, 21, ice, sky), [0, 14, 14, 0, 27, 15, 16, 27]);
  facet(grad(91, 5, 83, 23, sky, body), [85, 0, 99, 14, 82, 24, 73, 14]);
  facet(grad(83, 78, 95, 92, body, shade), [83, 69, 99, 84, 85, 99, 72, 81]);
  facet(grad(10, 91, 21, 80, shade, face), [0, 84, 16, 69, 27, 80, 14, 98]);
  // Refraction along the bottom of the cut.
  facet(bounce, [7, 87, 21, 80, 73, 80, 91, 93, 57, 89, 24, 92], 0.36);
  facet(ice, [87, 22, 95, 9, 96, 73], 0.3);
  facet(ice, [4, 19, 5, 12, 15, 25, 11, 66], 0.34);
  facet(ice, [16, 4, 35, 1, 68, 3, 34, 8], 0.66);
  bevel(ctx, 3.4, 3, 93, 92.5, 10.4, 8.4);
  stroke(grad(9, 0, 57, 95, ice, '#ffffff12', '#ffffff21'), 1.7);
  // Table, thin saturated edge, reflections and curved caustic.
  bevel(ctx, 13, 12, 72.5, 70, 9, 8.5);
  fill(grad(23, 12, 72, 86, sky, face, body));
  stroke(grad(7, 15, 40, 90, ice, '#ffffff52', body), 1.4);
  ctx.clip();
  facet(ice, [5, 37, 49, -3, 58, -3, 12, 59], 0.1);
  facet(shade, [85, 28, 59, 82, 88, 93], 0.13);
  facet(face, [0, 54, 24, 45, 64, 82, 12, 86], 0.33);
  const inner = ctx.createRadialGradient(79, 85, 0, 79, 85, 48);
  inner.addColorStop(0, bounce);
  inner.addColorStop(1, bounce + '00');
  ctx.fillStyle = inner;
  ctx.globalAlpha = 0.8;
  ctx.fillRect(20, 27, 80, 74);
  ctx.globalAlpha = 1;
  ctx.beginPath();
  ctx.moveTo(10, 81);
  ctx.bezierCurveTo(43, 78, 58, 70, 87, 45);
  ctx.lineTo(92, 91);
  ctx.closePath();
  fill(grad(54, 69, 60, 83, ice, bounce), 0.19);
  ctx.beginPath();
  ctx.moveTo(3, 47);
  ctx.bezierCurveTo(27, 32, 39, 43, 84, 18);
  ctx.lineTo(93, 0);
  ctx.lineTo(7, 0);
  ctx.closePath();
  fill(grad(29, 8, 32, 47, ice, '#ffffff30'), 0.4);
  ctx.restore();
  // Two small specular glints. No per-frame expensive filters.
  ctx.save();
  ctx.translate(17, 15);
  ctx.rotate(-0.55);
  rounded(ctx, -9, -2.7, 18, 5.4, 2.7);
  fill('#ffffff', 0.78);
  ctx.restore();
  rounded(ctx, 26, 11.3, 16, 2.8, 1.4);
  fill('#ffffff', 0.53);
  ctx.beginPath();
  ctx.arc(10, 26, 1.9, 0, pi2);
  fill(ice, 0.87);
  if (index === 6) {
    // Inert attack blocks have a steel socket so hue is not their only cue.
    bevel(ctx, 27, 25, 45, 45, 11, 3);
    fill(grad(40, 24, 55, 74, shade, face));
    stroke(ice + '83', 2.5);
    bevel(ctx, 35, 33, 29, 29, 8, 2.6);
    fill(grad(43, 33, 55, 66, sky, body));
    stroke('#2336539e', 2);
  }
  sprites[index] = canvas;
  return canvas;
}

export function paintGem(ctx, color, x, y, size) {
  ctx.drawImage(sprite(skinIndex(color)), x, y, size, size);
}
export function gem(color) {
  const i = skinIndex(color);
  urls[i] ||= sprite(i).toDataURL('image/webp', 0.97);
  return '<img class="be-gem" alt="" draggable="false" src="' + urls[i] + '">';
}

function dimensions(part) {
  let h = 1,
    w = 1;
  for (const [y, x] of part.s) {
    h = Math.max(h, y + 1);
    w = Math.max(w, x + 1);
  }
  return { h, w };
}
const lift = (step) => clamp(step * 0.92, 28, 44);

// Public inverse of the input mapping, useful for tutorials and QA. A finger
// sits below the entire footprint, not just below the shape's center.
export function dropPoint(gridOrRect, part, r, c, touch = false) {
  // Measure the clipping frame so a rising tween cannot offset tutorials.
  const area = gridOrRect.closest?.('.be-stage') || gridOrRect;
  const rect = area.getBoundingClientRect?.() ?? area;
  const step = rect.width / 8,
    { h, w } = dimensions(part);
  return {
    x: rect.left + (c + w / 2) * step,
    y: rect.top + (r + h / 2) * step + (touch ? (h * step) / 2 + lift(step) : 0),
  };
}

function fits(b, part, r, c) {
  return part.s.every(
    ([y, x]) => r + y >= 0 && c + x >= 0 && r + y < b.length && c + x < 8 && !b[r + y][c + x],
  );
}

// Hysteresis keeps a hand steady at a seam. Nearby free alternatives must be
// genuinely close to the pointer, so dropping on an occupied cell is harmless.
function snap(b, part, h, w, y, x, previous) {
  const r = clamp(Math.round(y), 0, b.length - h),
    c = clamp(Math.round(x), 0, 8 - w);
  if (y < -0.76 || x < -0.76 || y > b.length - h + 0.76 || x > 8 - w + 0.76)
    return { valid: false, r: Math.round(y), c: Math.round(x) };
  const yy = clamp(y, 0, b.length - h),
    xx = clamp(x, 0, 8 - w);
  if (
    previous?.valid &&
    Math.abs(previous.r - yy) < 0.56 &&
    Math.abs(previous.c - xx) < 0.56 &&
    fits(b, part, previous.r, previous.c)
  )
    return previous;
  if (fits(b, part, r, c)) return { r, c, valid: true };
  let best = 0.7;
  const result = { r, c, valid: false };
  for (let row = Math.floor(yy); row <= Math.ceil(yy); row++) {
    for (let col = Math.floor(xx); col <= Math.ceil(xx); col++) {
      const d = Math.hypot(row - yy, col - xx);
      if (d < best && fits(b, part, row, col)) {
        best = d;
        result.r = row;
        result.c = col;
        result.valid = true;
      }
    }
  }
  return result;
}

function compose(b, p, r, c) {
  const copy = b.map((row) => row.slice());
  if (p && fits(b, p, r, c)) for (const [dy, dx] of p.s) copy[r + dy][c + dx] = p.color || p.c;
  return copy;
}

function sizeCanvas(canvas, width, height, ratio, logicalWidth = width, logicalHeight = height) {
  const w = Math.max(1, Math.round(width * ratio)),
    h = Math.max(1, Math.round(height * ratio));
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(w / logicalWidth, 0, 0, h / logicalHeight, 0, 0);
  ctx.clearRect(0, 0, logicalWidth, logicalHeight);
  return ctx;
}
function drawPart(canvas, part, ratio, step) {
  const { h, w } = dimensions(part);
  const ctx = sizeCanvas(canvas, step * w, step * h, ratio, w, h);
  ctx.imageSmoothingQuality = 'high';
  for (const [r, c] of part.s) paintGem(ctx, part.color || part.c, c, r, 1);
}
export function previewPart(canvas, part, i) {
  const { w } = dimensions(part);
  drawPart(canvas, part, 1, 36);
  canvas.style.setProperty('--cells', w);
  canvas.setAttribute('aria-label', describe(i, part));
}
function stampTarget(ctx, c, r) {
  ctx.save();
  ctx.translate(c + 0.5, r + 0.48);
  ctx.beginPath();
  ctx.arc(0, 0, 0.33, 0, pi2);
  ctx.fillStyle = '#391c25a8';
  ctx.fill();
  ctx.strokeStyle = '#ffe3a5';
  ctx.lineWidth = 0.04;
  ctx.stroke();
  polygon(
    ctx,
    [0, -0.27, 0.077, -0.077, 0.25, 0, 0.077, 0.077, 0, 0.27, -0.077, 0.077, -0.25, 0, -0.077, -0.077],
  );
  ctx.fillStyle = '#ffea99';
  ctx.fill();
  ctx.restore();
}
// Matte gunmetal, inset bolts and brass latches distinguish solid floor
// segments from both normal gems and the arena's grey, clearable gems.
const plates = [];
function plate(latched) {
  const id = +latched;
  if (plates[id]) return plates[id];
  const image = document.createElement('canvas');
  image.width = image.height = 128;
  const p = image.getContext('2d');
  p.scale(1.28, 1.28);
  const frame = (x, y, w, h, ...stops) => {
    bevel(p, x, y, w, h, 9, 4);
    p.fillStyle = gradient(p, x, y, x, y + h, ...stops);
    p.fill();
  };
  frame(1, 2, 98, 97, '#a2b1c6', '#475672', '#213150', '#111d32');
  frame(3, 6, 94, 87, '#6a7b92', '#465871', '#34425b');
  frame(11, 15, 78, 68, '#1c2b43', '#3c4a62', '#53657d');
  frame(13, 18, 74, 63, '#304057', '#384861', '#25354c');
  if (latched) {
    p.strokeStyle = '#f1c77f';
    p.lineWidth = 6;
    p.beginPath();
    p.arc(50, 44, 11, Math.PI, 0);
    p.lineTo(61, 51);
    p.lineTo(39, 51);
    p.lineTo(39, 44);
    p.stroke();
    rounded(p, 31, 45, 38, 26, 5);
    p.fillStyle = gradient(p, 0, 45, 0, 71, '#ffdfa6', '#d8a567');
    p.fill();
    p.fillStyle = '#4b423b';
    rounded(p, 47, 52, 6, 11, 2);
    p.fill();
  } else {
    for (const x of [26, 44, 62]) {
      polygon(p, [x - 7, 64, x + 7, 34, x + 16, 34, x + 2, 64]);
      p.fillStyle = '#71829977';
      p.fill();
    }
  }
  for (const x of [10, 90])
    for (const y of [14, 83]) {
      p.fillStyle = '#a9b9cc99';
      p.fillRect(x - 2, y - 2, 4, 5);
      p.fillStyle = '#1a293e';
      p.fillRect(x - 2, y - 3, 4, 4);
    }
  plates[id] = image;
  return image;
}
function drawField(ctx, b, targets, heat, previous) {
  // Work in cells, not physical pixels. Static layer never repaints on a drag.
  ctx.imageSmoothingQuality = 'high';
  const backdrop = gradient(ctx, 1, 0, 7, b.length, '#0a1c34', '#08162a');
  if (!previous) {
    ctx.fillStyle = backdrop;
    ctx.fillRect(0, 0, 8, b.length);
  }
  const pocket = gradient(
    ctx,
    1,
    0,
    7,
    b.length,
    ['#1a3452', '#1f3d57', '#28405a'][heat],
    '#142b47',
    '#152b46',
  );
  const lips = Array.from({ length: b.length }, (_, r) =>
    gradient(ctx, 0, r, 0, r + 1, '#01122e52', '#071e350a', '#ffffff04', '#8bb7ed14'),
  );
  for (let r = 0; r < b.length; r++)
    for (let c = 0; c < 8; c++) {
      const v = b[r][c],
        marked = targets.has(r * 8 + c);
      if (previous) {
        if (previous.b[r][c] === v && previous.targets.has(r * 8 + c) === marked) continue;
        ctx.fillStyle = backdrop;
        ctx.fillRect(c, r, 1, 1);
      }
      if (v === WALL) ctx.drawImage(plate(c === 1 || c === 6), c, r, 1, 1);
      else if (v) paintGem(ctx, v, c, r, 1);
      else {
        rounded(ctx, c + 0.035, r + 0.035, 0.93, 0.93, 0.125);
        ctx.fillStyle = pocket;
        ctx.fill();
        ctx.fillStyle = lips[r];
        ctx.fill();
        ctx.strokeStyle = '#779ccf21';
        ctx.lineWidth = 0.019;
        ctx.stroke();
      }
      if (marked) stampTarget(ctx, c, r);
    }
}
function drawPreview(ctx, part, preview) {
  const { valid, r, c, hint, rows, cols } = preview;
  ctx.save();
  if (valid && (rows.length || cols.length)) {
    ctx.fillStyle = '#ffdf8740';
    ctx.strokeStyle = '#ffe295';
    ctx.lineWidth = 0.055;
    for (const row of rows) {
      rounded(ctx, 0.045, row + 0.045, 7.91, 0.91, 0.15);
      ctx.fill();
      ctx.stroke();
    }
    for (const col of cols) {
      rounded(ctx, col + 0.045, 0.045, 0.91, preview.height - 0.09, 0.15);
      ctx.fill();
      ctx.stroke();
    }
  }
  if (hint) ctx.setLineDash([0.105, 0.055]);
  for (const [y, x] of part.s) {
    const col = c + x,
      row = r + y;
    if (row < 0 || row >= preview.rowCount || col < 0 || col >= 8) continue;
    rounded(ctx, col + 0.045, row + 0.045, 0.91, 0.91, 0.145);
    if (valid) {
      ctx.globalAlpha = hint ? 0.5 : 0.78;
      paintGem(ctx, part.color || part.c, col, row, 1);
      ctx.globalAlpha = 1;
      ctx.strokeStyle = hint ? '#fff0a2' : '#e2ffff';
    } else {
      ctx.fillStyle = '#ff4e653f';
      ctx.fill();
      ctx.strokeStyle = '#ff9281';
    }
    ctx.lineWidth = hint ? 0.055 : 0.04;
    ctx.stroke();
  }
  ctx.restore();
}

function snapshot(state) {
  return {
    b: state.b.map((row) => row.slice()),
    parts: Array.from({ length: 3 }, (_, i) => {
      const p = state.parts[i];
      return p ? { s: p.s.map(([y, x]) => [y, x]), color: p.color || p.c } : null;
    }),
    targets: new Set(state.targets || []),
    riseNext: state.riseNext?.slice(),
    combo: state.combo || 0,
  };
}
function samePart(a, b) {
  return (
    a === b ||
    !!(
      a &&
      b &&
      a.color === b.color &&
      a.s.length === b.s.length &&
      a.s.every(([r, c], i) => r === b.s[i][0] && c === b.s[i][1])
    )
  );
}
function sameField(a, b) {
  return (
    a &&
    a.targets.size === b.targets.size &&
    [...a.targets].every((i) => b.targets.has(i)) &&
    a.b.every((row, r) => row.every((v, c) => v === b.b[r][c]))
  );
}
const colorNames = ['藍', '紫', '金', '紅', '綠', '橙', '灰'];
function describe(i, p) {
  if (!p) return '第' + (i + 1) + '格，已使用';
  const { h, w } = dimensions(p);
  const pattern = Array.from({ length: h }, (_, r) =>
    Array.from({ length: w }, (_, c) => (p.s.some(([y, x]) => y === r && x === c) ? '實' : '空')).join(''),
  ).join('，');
  return '第' + (i + 1) + '格，' + colorNames[skinIndex(p.color)] + '色方塊，' + pattern;
}

const template = `
  <div class="be-unit">
    <div class="be-field">
      <div class="be-stage">
        <canvas class="be-grid" role="img" aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown Enter Escape" tabindex="-1"></canvas>
        <canvas class="be-fx" aria-hidden="true"></canvas>
      </div>
    </div>
    <div class="be-banner" role="status" aria-atomic="true"></div>
    <div class="be-tray" aria-label="候選方塊" role="group">
      <button type="button" data-slot="0" disabled><canvas aria-hidden="true"></canvas></button>
      <button type="button" data-slot="1" disabled><canvas aria-hidden="true"></canvas></button>
      <button type="button" data-slot="2" disabled><canvas aria-hidden="true"></canvas></button>
    </div>
    <div class="be-carrier" hidden aria-hidden="true"><canvas></canvas></div>
  </div>`;

export class Board {
  constructor(host, options = {}) {
    this.host = host;
    this.options = options;
    host.classList.add('be-board');
    host.innerHTML = template;
    const el = (name) => host.querySelector('.be-' + name);
    this.unit = el('unit');
    this.field = el('field');
    this.stage = el('stage');
    this.canvas = el('grid');
    this.rows = options.rows ?? 8;
    this.gridLabel = '棋盤，橫向 8 格，縱向 ' + this.rows + ' 格';
    this.canvas.setAttribute('aria-label', this.gridLabel);
    this.overlay = el('fx');
    this.banner = el('banner');
    this.hand = el('tray');
    this.slots = Array.from(this.hand.children);
    this.carrier = el('carrier');
    this.flying = this.carrier.firstElementChild;
    this.groups = [];
    this.selected = null;
    this.disabled = false;
    this.frame = 0;
    this.lastTick = 0;
    this.slowFrames = 0;
    this.economy = navigator.hardwareConcurrency <= 4 || navigator.deviceMemory <= 4;
    this.host.classList.toggle('be-economy', this.economy);
    this.motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    this.setReduced(!!options.reduced);
    this.listeners = [];
    const listen = (target, event, method, opts) => {
      const fn = method.bind(this);
      target.addEventListener(event, fn, opts);
      this.listeners.push(() => target.removeEventListener(event, fn, opts));
    };
    // These two surfaces act on pointerup. Suppress the browser's delayed
    // compatibility click without swallowing a fresh tap elsewhere in the UI.
    const directTouch = (event) => {
      if (event.cancelable) event.preventDefault();
    };
    listen(this.hand, 'touchstart', directTouch, { passive: false });
    listen(this.stage, 'touchstart', directTouch, { passive: false });
    listen(host, 'pointerdown', this.pointerDown, { passive: false });
    listen(window, 'pointermove', this.pointerMove, { passive: false });
    listen(window, 'pointerup', this.pointerUp, { passive: false });
    listen(window, 'pointercancel', this.pointerCancel);
    listen(host, 'lostpointercapture', this.pointerCancel);
    listen(window, 'keydown', this.keyDown);
    listen(host, 'click', this.assistClick);
    listen(window, 'blur', this.cancel);
    listen(window, 'pagehide', this.cancel);
    listen(window, 'pageshow', this.restore);
    listen(document, 'visibilitychange', this.restore);
    listen(this.canvas, 'contextrestored', this.restore);
    listen(this.overlay, 'contextrestored', this.restore);
    listen(window, 'resize', this.measure);
    if (this.motion.addEventListener) listen(this.motion, 'change', () => this.setReduced(this.preference));
    if (window.ResizeObserver) {
      this.resize = new ResizeObserver(() => this.measure());
      this.resize.observe(host);
    }
    this.measure();
  }

  restore(event) {
    if (event.type === 'pageshow' && !event.persisted) return;
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = this.lastTick = 0;
    this.groups.length = 0;
    this.cancel();
    this.bannerAnim?.cancel();
    this.digitAnim?.cancel();
    if (document.hidden || !this.state) return;
    // Mobile browsers may discard GPU backing stores while suspended. A full
    // repaint on return also covers restores where no dimensions changed.
    this.sizeKey = null;
    this.measure();
  }

  measure() {
    if (this.destroyed) return;
    const width = this.host.clientWidth,
      height = this.host.clientHeight;
    if (!width || !height) return;
    if (this.pointer && (width !== this.hostWidth || height !== this.hostHeight)) this.cancel();
    this.hostWidth = width;
    this.hostHeight = height;
    const aspect = this.rows / 8;
    const compact = this.rows > 8 && height < width * (aspect + 0.335);
    const estimate = Math.min(width, height / (aspect + (compact ? 0.28 : 0.335)));
    const gap = clamp(Math.round(estimate * (compact ? 0.05 : 0.061)), compact ? 14 : 16, 28);
    const hand = clamp(Math.round(estimate * (compact ? 0.23 : 0.274)), 52, 122);
    // A side tray frees the full height except for the space needed to
    // touch the last row with the piece lifted above the finger.
    const side = !!getComputedStyle(this.host).getPropertyValue('--side-tray');
    const available = side ? height - lift(Math.min(width / 8, height / this.rows)) - 6 : height - gap - hand;
    const pad = Math.max(2, Math.round(Math.min(width, available / aspect) * 0.022));
    // Only the interior grid grows. Padding remains uniform and every cell
    // stays square, so drawing, taps and lifted drags use the same scale.
    const size = Math.max(8, Math.floor(Math.min(width, (available - 2 * pad) / aspect + 2 * pad)));
    const fieldHeight = (size - 2 * pad) * aspect + 2 * pad;
    const ratio = Math.min(window.devicePixelRatio || 1, this.economy ? 1.65 : 2.25);
    const key = [side, size, pad, gap, hand, ratio].join(',');
    if (key === this.sizeKey) return;

    this.cancel();
    this.sizeKey = key;
    this.size = size;
    this.trayHeight = side ? this.hand.clientHeight : hand;
    this.trayWidth = side ? this.hand.clientWidth : size;
    this.step = (size - 2 * pad) / 8;
    this.ratio = ratio;
    for (const [name, value] of Object.entries({ size, height: fieldHeight, gap, hand, padding: pad })) {
      this.unit.style.setProperty('--be-' + name, value + 'px');
    }
    this.base = sizeCanvas(this.canvas, this.step * 8, this.step * this.rows, ratio, 8, this.rows);
    this.fx = sizeCanvas(
      this.overlay,
      this.step * 8,
      this.step * this.rows,
      Math.min(ratio, this.economy ? 1.25 : 1.8),
      8,
      this.rows,
    );
    if (this.state) {
      drawField(this.base, this.state.b, this.state.targets, this.heat);
      this.slots.forEach((_, i) => this.drawSlot(i, false));
    }
  }

  update(state, fx) {
    if (this.destroyed) return;
    if (!this.size) this.measure();
    const previous = this.state,
      next = snapshot(state);
    const fieldChanged = !sameField(previous, next);
    const active = this.pointer?.i ?? this.selected ?? this.preview?.i;
    if (active != null && !samePart(previous?.parts[active], next.parts[active])) this.cancel();
    const heat = next.combo >= 8 ? 2 : next.combo >= 4 ? 1 : 0;
    if (this.base && (fieldChanged || this.heat !== heat)) {
      drawField(this.base, next.b, next.targets, heat, heat === this.heat ? previous : null);
    }
    if (this.heat !== heat) this.host.dataset.heat = String(heat);
    this.heat = heat;
    this.state = next;
    this.slots.forEach((_, i) => {
      if (!previous || !samePart(previous.parts[i], next.parts[i])) {
        this.drawSlot(i, !!previous);
      }
    });
    if (fieldChanged) {
      // Reproject the current drag if a wave arrives during the gesture.
      if (this.pointer) {
        this.pointer.refresh = true;
        this.project();
      } else if (this.preview) {
        const { i, r, c, hint } = this.preview;
        if (hint) this.cancel();
        else this.showPreview(i, { r, c, valid: fits(next.b, next.parts[i], r, c) });
      }
    }
    if (previous && fx && this.fx && !document.hidden) this.effects(previous, fx);
  }

  drawSlot(i, animate) {
    const button = this.slots[i],
      part = this.state.parts[i],
      canvas = button.firstElementChild;
    button.disabled = this.disabled || !part;
    button.classList.toggle('is-empty', !part);
    button.setAttribute('aria-label', describe(i, part));
    button.setAttribute('aria-pressed', String(this.selected === i));
    canvas.hidden = !part;
    if (!this.size) return;
    if (!part) return;
    const { h, w } = dimensions(part);
    const step = Math.min(
      this.trayWidth === this.size ? this.step * 0.585 : Math.min(this.step * 0.8, this.trayWidth * 0.07),
      (this.trayWidth * 0.287) / w,
      (this.trayHeight * 0.8) / h,
    );
    drawPart(canvas, part, this.ratio, step);
    canvas.style.width = step * w + 'px';
    canvas.style.height = step * h + 'px';
    if (animate && !this.quiet) {
      canvas.animate?.(
        [
          { opacity: 0.48, transform: 'translateY(5px) scale(.82)' },
          { opacity: 1, transform: 'translateY(0) scale(1.035)', offset: 0.75 },
          { transform: 'scale(1)' },
        ],
        { duration: 165, easing: 'ease-out' },
      );
    }
  }

  setReduced(value) {
    this.preference = !!value;
    this.quiet = this.preference || this.motion.matches;
    this.host.classList.toggle('be-quiet', this.quiet);
    if (this.quiet) {
      this.unit.getAnimations?.({ subtree: true }).forEach((a) => a.cancel());
      this.groups.length = 0;
      this.stopMotion();
      this.renderOverlay();
    }
  }

  setDisabled(value) {
    const disabled = !!value;
    if (disabled === this.disabled) return;
    this.disabled = disabled;
    if (disabled) this.cancel();
    this.slots.forEach((button, i) => (button.disabled = disabled || !this.state?.parts[i]));
  }

  hint(i, r, c) {
    const p = this.state?.parts[i];
    if (this.disabled || !p || !Number.isInteger(r) || !Number.isInteger(c) || !fits(this.state.b, p, r, c))
      return false;
    this.cancel();
    this.slots[i].classList.add('is-selected');
    this.showPreview(i, { r, c, valid: true }, true);
    return true;
  }

  showPreview(i, point, hint = false) {
    const { r, c, valid } = point;
    const before = this.preview?.n || 0;
    const lines = valid ? complete(compose(this.state.b, this.state.parts[i], r, c)) : { rows: [], cols: [] };
    this.preview = { i, r, c, hint, valid, rowCount: this.rows, height: playHeight(this.state.b), ...lines };
    if (before !== (lines.n || 0)) this.options.onPreview?.();
    if (this.selected != null) {
      this.canvas.setAttribute(
        'aria-label',
        '第' +
          (r + 1) +
          '橫列，第' +
          (c + 1) +
          '直行，' +
          (valid ? '可放置，消除 ' + (lines.rows.length + lines.cols.length) + ' 線' : '無法放置'),
      );
    }
    this.renderOverlay();
  }

  clearPreview() {
    if (!this.preview) return;
    const hadLines = !!this.preview.n;
    if (this.preview.hint) this.slots[this.preview.i].classList.remove('is-selected');
    this.preview = null;
    if (hadLines) this.options.onPreview?.();
    this.canvas.setAttribute('aria-label', this.gridLabel);
    this.renderOverlay();
  }

  select(i) {
    if (this.selected != null) {
      this.slots[this.selected].classList.remove('is-selected');
      this.slots[this.selected].setAttribute('aria-pressed', 'false');
    }
    this.selected = i;
    if (i != null) {
      this.slots[i].classList.add('is-selected');
      this.slots[i].setAttribute('aria-pressed', 'true');
    }
    this.canvas.tabIndex = i == null ? -1 : 0;
  }

  pointerDown(event) {
    if (this.disabled || this.pointer || event.isPrimary === false || event.button !== 0 || !this.size)
      return;
    const slot = event.target.closest('[data-slot]');
    const fromGrid = !slot && this.stage.contains(event.target);
    if (!slot && !fromGrid) return;
    const i = slot ? Number(slot.dataset.slot) : this.selected;
    const part = this.state?.parts[i];
    if (!part) return;
    if (event.cancelable) event.preventDefault();
    this.stopMotion();
    this.clearPreview();
    const initial = this.selected;
    if (!fromGrid) this.select(null);
    const rect = this.canvas.getBoundingClientRect(),
      unit = this.unit.getBoundingClientRect();
    if (!rect.width) return;
    const { h, w } = dimensions(part),
      step = rect.width / 8;
    const touch = !fromGrid && event.pointerType !== 'mouse';
    const capture = slot || this.canvas;
    this.pointer = {
      id: event.pointerId,
      capture,
      i,
      h,
      w,
      step,
      rect,
      unit,
      part,
      fromGrid,
      touch,
      initial,
      x0: event.clientX,
      y0: event.clientY,
      x: event.clientX,
      y: event.clientY,
      moved: false,
      lift: touch ? (h * step) / 2 + lift(step) : 0,
    };
    try {
      capture.setPointerCapture(event.pointerId);
    } catch {
      /* Window fallback. */
    }
    if (!fromGrid) {
      this.slots[i].firstElementChild.getAnimations?.().forEach((a) => a.cancel());
      this.slots[i].classList.add('is-picked');
      this.options.onPick?.(i);
      this.carrier.style.width = w * step + 'px';
      this.carrier.style.height = h * step + 'px';
      drawPart(this.flying, part, this.ratio, step);
      this.carrier.hidden = false;
      if (!this.quiet)
        this.liftAnim = this.flying.animate?.(
          [
            { transform: 'scale(.56) translateY(14%)' },
            { transform: 'scale(1.035)', offset: 0.77 },
            { transform: 'scale(1)' },
          ],
          { duration: 108, easing: 'ease-out' },
        );
    }
    this.project();
  }

  pointerMove(event) {
    const d = this.pointer;
    if (!d || d.id !== event.pointerId) return;
    if (event.cancelable) event.preventDefault();
    this.updatePoint(d, event);
    if (!this.inputFrame)
      this.inputFrame = requestAnimationFrame(() => {
        this.inputFrame = 0;
        if (this.pointer === d) this.project();
      });
  }

  updatePoint(d, event) {
    d.x = event.clientX;
    d.y = event.clientY;
    if (Math.hypot(d.x - d.x0, d.y - d.y0) > (d.touch ? 6 : 3)) d.moved = true;
  }

  project(releasing = false) {
    const d = this.pointer;
    if (!d) return;
    const { i, rect, step, w, h, part, x, y, unit } = d;
    const rawX = (x - rect.left) / step - w / 2;
    const rawY = (y - d.lift - rect.top) / step - h / 2;
    const prev = this.preview;
    // A tall lifted piece can overlap the board while the fingertip is
    // still in its tray. Wait for the same movement threshold as placement
    // before showing a target or reporting a snap.
    const point = d.fromGrid || d.moved ? snap(this.state.b, part, h, w, rawY, rawX, prev) : null;
    if (!d.fromGrid) {
      let col = rawX,
        row = rawY,
        opacity = '.95';
      if (point?.valid) {
        // Ease toward the legal cell while preserving direct finger motion.
        const distance = Math.hypot(rawX - point.c, rawY - point.r);
        const weight = 0.78 - 0.44 * Math.min(1, distance);
        col += weight * (point.c - rawX);
        row += weight * (point.r - rawY);
        opacity = '.29';
      } else if (point && point.r < this.rows && point.c < 8 && point.r + h > 0 && point.c + w > 0) {
        opacity = '.56';
      }
      const left = rect.left - unit.left + col * step;
      const top = rect.top - unit.top + row * step;
      this.carrier.style.transform = 'translate3d(' + left + 'px,' + top + 'px,0)';
      this.carrier.style.opacity = opacity;
    }
    // The next paint after release already contains the authoritative board.
    if (releasing || !point) return point;
    const { valid, r, c } = point;
    if (!prev || prev.r !== r || prev.c !== c || prev.valid !== valid || d.refresh) {
      d.refresh = false;
      if (valid && !prev?.valid) this.options.onSnap?.();
      this.showPreview(i, point);
    }
  }

  release() {
    const d = this.pointer;
    if (!d) return;
    this.pointer = null;
    this.slots[d.i].classList.remove('is-picked');
    if (this.inputFrame) {
      cancelAnimationFrame(this.inputFrame);
      this.inputFrame = 0;
    }
    try {
      if (d.capture.hasPointerCapture(d.id)) d.capture.releasePointerCapture(d.id);
    } catch {
      /* Already released by the UA. */
    }
    this.liftAnim?.cancel();
    this.liftAnim = null;
  }

  returnToTray(d) {
    if (this.quiet || !this.carrier.animate || d.fromGrid) {
      this.carrier.hidden = true;
      return;
    }
    const home = this.slots[d.i].firstElementChild.getBoundingClientRect();
    const x = home.left - d.unit.left + (home.width - d.w * d.step) / 2;
    const y = home.top - d.unit.top + (home.height - d.h * d.step) / 2;
    const scale = home.width / (d.w * d.step);
    const anim = this.carrier.animate(
      [
        { transform: this.carrier.style.transform, opacity: 0.95 },
        { transform: 'translate3d(' + x + 'px,' + y + 'px,0) scale(' + scale + ')', opacity: 0.34 },
      ],
      { duration: 170, easing: 'cubic-bezier(.23,.77,.27,1)' },
    );
    this.returnAnim = anim;
    anim.onfinish = () => {
      if (this.returnAnim === anim) {
        this.carrier.hidden = true;
        this.returnAnim = null;
      }
    };
  }

  pointerUp(event) {
    const d = this.pointer;
    if (!d || d.id !== event.pointerId) return;
    if (event.cancelable) event.preventDefault();
    this.updatePoint(d, event);
    // Flush even a same-frame move/up at the actual release coordinate.
    const target = this.project(true);
    this.release();
    this.clearPreview();
    if (!d.moved && !d.fromGrid) {
      this.returnToTray(d);
      if (d.initial !== d.i) this.select(d.i);
      else this.options.onCancel?.();
      return;
    }
    this.select(null);
    if (target?.valid && fits(this.state.b, d.part, target.r, target.c)) {
      this.carrier.hidden = true;
      this.options.onMove?.(d.i, target.r, target.c);
    } else {
      this.returnToTray(d);
      this.options.onCancel?.();
    }
  }

  pointerCancel(event) {
    if (this.pointer?.id === event.pointerId) this.cancel();
  }

  // Keyboard and assistive click need no uninterrupted drag gesture.
  assistClick(event) {
    if (this.disabled || event.detail !== 0 || this.pointer) return;
    const slot = event.target.closest('[data-slot]');
    if (slot) this.activate(Number(slot.dataset.slot));
  }

  activate(i) {
    const p = this.state?.parts[i];
    if (!p) return;
    this.cancel();
    this.select(i);
    this.options.onPick?.(i);
    let r = 0,
      c = 0;
    for (let j = 0; j < this.rows * 8; j++)
      if (fits(this.state.b, p, j >> 3, j % 8)) {
        r = j >> 3;
        c = j % 8;
        break;
      }
    this.showPreview(i, { r, c, valid: fits(this.state.b, p, r, c) });
    this.canvas.focus({ preventScroll: true });
  }

  keyDown(event) {
    if (this.disabled || event.altKey || event.metaKey || event.ctrlKey) return;
    if (event.key === 'Escape' && (this.pointer || this.selected != null || this.preview)) {
      this.cancel();
      return;
    }
    if (this.pointer || this.selected == null || event.target !== this.canvas) return;
    const i = this.selected,
      p = this.state.parts[i];
    const { h, w } = dimensions(p);
    const q = this.preview || { r: 0, c: 0, valid: fits(this.state.b, p, 0, 0) };
    const moves = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
    const offset = moves[event.key];
    if (offset) {
      event.preventDefault();
      const r = clamp(q.r + offset[0], 0, this.rows - h),
        c = clamp(q.c + offset[1], 0, 8 - w);
      this.showPreview(i, { r, c, valid: fits(this.state.b, p, r, c) });
    } else if (event.key === ' ' || event.key === 'Enter') {
      event.preventDefault();
      if (!q.valid || event.repeat) return;
      this.cancel();
      this.options.onMove?.(i, q.r, q.c);
      this.slots.find((button) => !button.disabled)?.focus({ preventScroll: true });
    }
  }

  stopMotion() {
    this.returnAnim?.cancel();
    this.returnAnim = null;
    this.shakeAnim?.cancel();
    this.shakeAnim = null;
    this.riseAnim?.cancel();
    this.riseAnim = null;
    if (!this.pointer) this.carrier.hidden = true;
  }

  cancel() {
    if (this.destroyed) return;
    this.release();
    this.stopMotion();
    this.select(null);
    this.clearPreview();
  }

  destroy() {
    if (this.destroyed) return;
    this.cancel();
    this.destroyed = true;
    this.listeners.forEach((remove) => remove());
    this.listeners = [];
    this.resize?.disconnect();
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.unit.getAnimations?.({ subtree: true }).forEach((a) => a.cancel());
    this.bannerAnim?.cancel();
    this.digitAnim?.cancel();
    this.groups.length = 0;
    // Explicitly return backing stores to the iOS canvas budget.
    this.unit.querySelectorAll('canvas').forEach((c) => {
      c.width = c.height = 1;
    });
    this.unit.remove();
    this.host.classList.remove('be-board', 'be-quiet', 'be-economy');
    delete this.host.dataset.heat;
  }

  effects(previous, fx) {
    const burst = makeBurst(previous, this.state, fx, this.quiet, this.economy);
    if (burst) {
      // The oldest effects dim immediately when a new turn starts.
      this.groups.push(burst);
      if (this.groups.length > (this.economy ? 2 : 3)) this.groups.shift();
      this.renderOverlay();
      this.tick();
    }
    if (fx.gain || fx.n) this.scoreBanner(fx);
    if (this.quiet || this.pointer) return;
    if (fx.n >= 3) {
      const amt = fx.n >= 4 ? 2.4 : 1.45;
      this.shakeAnim?.cancel();
      // Moving only the overlay avoids rerasterizing the entire board frame
      // on lower-powered compositors.
      this.shakeAnim = (this.economy ? this.overlay : this.field).animate?.(
        [
          [0, 0],
          [-1, 0.44],
          [0.78, -0.72],
          [-0.45, 0.42],
          [0.22, 0.18],
          [0, 0],
        ].map(([x, y]) => ({ transform: 'translate3d(' + x * amt + 'px,' + y * amt + 'px,0)' })),
        { duration: fx.n >= 4 ? 170 : 124 },
      );
    }
    if (fx.rise || fx.retreat) {
      this.riseAnim?.cancel();
      const offset = (fx.retreat ? -100 * Math.min(2, fx.retreat) : 80) / this.rows;
      this.riseAnim = this.canvas.animate?.(
        [
          { transform: 'translateY(' + offset + '%)' },
          { transform: fx.retreat ? 'translateY(.45%)' : 'translateY(-.45%)', offset: 0.82 },
          { transform: 'translateY(0)' },
        ],
        { duration: 168, easing: 'ease-out' },
      );
    }
  }

  scoreBanner(fx) {
    this.bannerAnim?.cancel();
    this.digitAnim?.cancel();
    const label = ['', '單消', '雙消', '三消', '四消'][fx.n] || (fx.n >= 5 ? fx.n + ' 線' : '');
    const combo = this.state.combo;
    this.banner.textContent = label;
    const gain = document.createElement('strong');
    if (fx.n && combo > 1 && !this.options.hideCombo) {
      const chain = document.createElement('b');
      chain.textContent = 'COMBO ×' + combo;
      this.banner.append(chain);
    }
    gain.textContent = fx.gain ? '+' + fx.gain.toLocaleString() : '';
    this.banner.append(gain);
    const duration = fx.n ? (combo >= 3 || fx.n >= 3 ? 1130 : 870) : 530;
    const frames = this.quiet
      ? [{ opacity: 1 }, { opacity: 1, offset: 0.74 }, { opacity: 0 }]
      : [
          { opacity: 0.1, transform: 'scale(.77) translateY(12%)' },
          { opacity: 1, transform: 'scale(1.06)', offset: 0.12 },
          { opacity: 1, transform: 'scale(1)', offset: 0.24 },
          { opacity: 1, transform: 'scale(1)', offset: 0.69 },
          { opacity: 0, transform: 'translateY(-12%) scale(.98)' },
        ];
    this.bannerAnim = this.banner.animate?.(frames, { duration, easing: 'ease-out' });
    if (fx.n && !this.quiet)
      this.digitAnim = gain.animate?.(
        [
          { transform: 'translateY(2px)' },
          { transform: 'translateY(-2px) scale(1.18)' },
          { transform: 'translateY(0)' },
        ],
        { duration: 245, easing: 'ease-out' },
      );
  }

  tick() {
    if (this.frame || !this.groups.length || this.destroyed) return;
    this.frame = requestAnimationFrame((now) => {
      this.frame = 0;
      const dt = this.lastTick ? now - this.lastTick : 0;
      this.lastTick = now;
      if (!this.economy && !this.quiet) {
        // Ignore the idle gap between turns. Repeated missed frame deadlines
        // under load reduce both the shard budget and the pass count.
        if (dt > 24 && dt < 1100 && this.groups.length) this.slowFrames += dt > 60 ? 3 : 1;
        else if (dt > 0 && dt <= 24) this.slowFrames = Math.max(0, this.slowFrames - 1);
        if (this.slowFrames >= 5) {
          this.economy = true;
          this.host.classList.add('be-economy');
          if (this.groups.length > 2) this.groups.shift();
          this.fx = sizeCanvas(this.overlay, this.step * 8, this.step * this.rows, 1, 8, this.rows);
          this.groups.forEach((group) => {
            group.shards.length = Math.min(24, group.shards.length);
          });
        }
      }
      // Limit only decorative particle redraws on slower hardware. Pointer
      // projection and the synchronous release path always bypass this budget.
      if (!this.economy || this.pointer || now - this.lastFxDraw >= 28) this.renderOverlay(now);
      if (this.groups.length) this.tick();
      else this.lastTick = 0;
    });
  }

  renderOverlay(now = performance.now()) {
    if (!this.fx || (!this.hasOverlay && !this.preview && !this.groups.length)) return;
    this.lastFxDraw = now;
    this.fx.clearRect(0, 0, 8, this.rows);
    const ctx = this.fx;
    for (let i = this.groups.length - 1; i >= 0; i--) {
      const group = this.groups[i];
      const ms = Math.max(0, now - group.start);
      // A new gesture gently retires previous bursts. They cannot reappear at
      // full strength after a very fast release or obscure a fresh preview.
      if (this.pointer || this.preview?.hint) group.retireAt ??= now + 88;
      if (ms > group.duration || group.retireAt <= now) {
        this.groups.splice(i, 1);
        continue;
      }
      const tail = group.retireAt ? 0.24 * Math.min(1, (group.retireAt - now) / 88) : 1;
      const alpha = tail * (i === this.groups.length - 1 ? 1 : 0.32);
      paintBurst(ctx, group, ms * group.speed, alpha, this.quiet, this.economy || !!group.retireAt);
    }
    this.hasOverlay = !!this.preview || !!this.groups.length;
    if (this.preview) drawPreview(ctx, this.state.parts[this.preview.i], this.preview);
  }
}

// Effects are disposable, time-based drawings. No animation owns game state,
// installs a timeout, keeps a board snapshot, or delays the next input.
function makeBurst(previous, state, fx, quiet, economy) {
  const part = previous.parts[fx.i];
  const placed = [];
  if (part && Number.isInteger(fx.r) && Number.isInteger(fx.c)) {
    for (const [y, x] of part.s) placed.push((fx.r + y) * 8 + fx.c + x);
  }
  const n = fx.n || 0;
  let filled = placed.length ? compose(previous.b, part, fx.r, fx.c) : previous.b;
  if (n && !placed.length && fx.rise) {
    // Only clearable rows (e.g. arena garbage) can have a rise effect with hits.
    filled = [...previous.b.slice(1), previous.riseNext || state.b[state.b.length - 1]];
  }
  const height = playHeight(filled);
  const full = n ? complete(filled) : { rows: [], cols: [] };
  const rows = Array.isArray(fx.rows) ? fx.rows : full.rows;
  const cols = Array.isArray(fx.cols) ? fx.cols : full.cols;
  const ids = new Set(fx.erased || []);
  for (const auto of fx.auto || []) for (const id of auto.erased || []) ids.add(id);
  for (const r of rows) for (let x = 0; x < 8; x++) ids.add(r * 8 + x);
  for (const c of cols) for (let y = 0; y < height; y++) ids.add(y * 8 + c);
  if (!ids.size && !placed.length && !fx.rise) return null;
  const locations = placed.length ? placed : [...ids];
  let x = 4,
    y = 4;
  if (locations.length) {
    x = locations.reduce((v, id) => v + (id % 8) + 0.5, 0) / locations.length;
    y = locations.reduce((v, id) => v + (id >> 3) + 0.5, 0) / locations.length;
  }
  if (cols.length) x = cols.reduce((s, v) => s + v + 0.5, 0) / cols.length;
  if (rows.length) y = rows.reduce((s, v) => s + v + 0.5, 0) / rows.length;
  const combo = state.combo;
  const power = Math.min(3, Math.floor(combo / 3));
  const shards = [],
    cells = [],
    land = [];
  const budget = quiet ? 0 : economy ? 24 : 116;
  const density = Math.min(4, Math.max(1, n)) + Math.min(2, power);
  const count = ids.size ? Math.min(budget, ids.size * density) : 0;
  let index = 0;
  for (const id of ids) {
    const r = id >> 3,
      c = id % 8;
    if (r < 0 || c < 0 || r >= filled.length || c >= 8) continue;
    const skin = skinIndex(filled[r][c] || part?.color);
    const delay = quiet ? 0 : Math.hypot(c + 0.5 - x, r + 0.5 - y) * (n >= 4 ? 25 : n === 1 ? 11 : 16);
    const special = !rows.includes(r) && !cols.includes(c);
    cells.push({ c, r, skin, delay, special });
    // Even distribution when a large chain exhausts the particle budget.
    const perCell = Math.floor(((index + 1) * count) / ids.size) - Math.floor((index * count) / ids.size);
    for (let k = 0; k < perCell; k++) {
      const a = Math.random() * pi2;
      const distance = (0.48 + Math.random() * 0.72) * (1 + Math.min(4, n) * 0.13);
      const h = 0.038 + Math.random() * 0.104;
      shards.push({
        x: c + 0.3 + Math.random() * 0.4,
        y: r + 0.34 + Math.random() * 0.32,
        dx: Math.cos(a) * distance,
        dy: Math.sin(a) * distance - 0.28,
        at: delay + Math.random() * 38,
        duration: 225 + Math.random() * 145,
        h,
        spin: 2 + Math.random() * 6,
        a,
        color: skins[skin][k % 2 ? 2 : 3],
        shine: skins[skin][1],
        spark: k % 3 === 2 || (power >= 2 && k === 1),
      });
    }
    index++;
  }
  if (!fx.rise && !fx.retreat)
    for (const id of placed) {
      const r = id >> 3,
        c = id % 8,
        color = state.b[r]?.[c];
      if (!ids.has(id) && color) land.push({ r, c, skin: skinIndex(color) });
    }
  const speed = economy && !quiet && ids.size && !fx.rise ? 1.72 : 1;
  return {
    start: performance.now(),
    speed,
    duration: quiet ? 138 : ids.size ? Math.ceil((n >= 4 ? 655 : 535) / speed) : 192,
    n,
    x,
    y,
    power,
    rows,
    cols,
    cells,
    land,
    shards,
    height,
    rowCount: filled.length,
    rise: fx.rise,
  };
}

// Four irregular cuts baked into one texture per colour. The high-detail path
// can shatter a whole board without a per-frame clip, filter or offscreen blur.
const fractureTiles = [],
  halos = [];
const cuts = [
  [0, 0, 43, 0, 59, 35, 52, 53, 29, 47, 0, 65],
  [43, 0, 100, 0, 100, 40, 73, 55, 52, 53, 59, 35],
  [100, 40, 100, 100, 63, 100, 50, 71, 52, 53, 73, 55],
  [63, 100, 0, 100, 0, 65, 29, 47, 52, 53, 50, 71],
];
const sides = [
  [-1, -0.84],
  [0.92, -1],
  [1, 0.88],
  [-0.97, 1],
];
function fractures(skin) {
  if (fractureTiles[skin]) return fractureTiles[skin];
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  for (let k = 0; k < 4; k++) {
    ctx.save();
    ctx.translate(k * 64, 0);
    ctx.scale(0.64, 0.64);
    polygon(ctx, cuts[k]);
    ctx.clip();
    ctx.drawImage(sprite(skin), 0, 0, 100, 100);
    ctx.globalCompositeOperation = 'source-atop';
    ctx.lineWidth = 4;
    ctx.strokeStyle = skins[skin][1];
    ctx.stroke();
    ctx.restore();
  }
  return (fractureTiles[skin] = canvas);
}
function aura(ctx, x, y, size, skin, alpha) {
  if (!halos[skin]) {
    const c = document.createElement('canvas');
    c.width = c.height = 80;
    const p = c.getContext('2d');
    const light = p.createRadialGradient(40, 40, 0, 40, 40, 40);
    light.addColorStop(0, skins[skin][1]);
    light.addColorStop(0.16, skins[skin][2] + 'b3');
    light.addColorStop(0.52, skins[skin][3] + '44');
    light.addColorStop(1, skins[skin][3] + '00');
    p.fillStyle = light;
    p.fillRect(0, 0, 80, 80);
    halos[skin] = c;
  }
  ctx.globalAlpha = alpha;
  ctx.drawImage(halos[skin], x - size / 2, y - size / 2, size, size);
}

function paintBurst(ctx, g, ms, alpha, quiet, economy) {
  const { n, x, y, land, cells, rows, cols, power } = g;
  ctx.save();
  if (quiet) {
    ctx.globalAlpha = alpha * 0.37 * (1 - ms / g.duration);
    ctx.fillStyle = '#fff0bb';
    for (const cell of cells) ctx.fillRect(cell.c + 0.05, cell.r + 0.05, 0.9, 0.9);
    ctx.fillStyle = '#c4f5ff';
    for (const cell of land) ctx.fillRect(cell.c + 0.05, cell.r + 0.05, 0.9, 0.9);
    if (g.rise) ctx.fillRect(0, g.rowCount - 1, 8, 1);
    ctx.restore();
    return;
  }
  if (ms < 175 && land.length) {
    const t = ms / 175;
    const s = 1 + 0.13 * Math.sin(t * Math.PI) * Math.pow(1 - t, 1.2);
    ctx.globalAlpha = alpha;
    for (const { r, c, skin } of land) {
      ctx.drawImage(sprite(skin), c + 0.5 - s / 2, r + 1 - s, s, s);
      if (t < 0.6) {
        ctx.globalAlpha = alpha * (0.6 - t) * 0.6;
        ctx.strokeStyle = skins[skin][1];
        ctx.lineWidth = 0.045;
        rounded(ctx, c + 0.02, r + 0.02, 0.96, 0.96, 0.14);
        ctx.stroke();
        ctx.globalAlpha = alpha;
      }
    }
  }
  if (g.rise && ms < 190) {
    ctx.fillStyle = '#ffc781';
    ctx.globalAlpha = alpha * 0.25 * (1 - ms / 190);
    ctx.fillRect(0, g.rowCount - 1, 8, 1);
  }
  for (const cell of cells) {
    const t = (ms - cell.delay) / 137;
    if (t >= 1) continue;
    const { r, c, skin, special } = cell;
    const scale = 1 - Math.max(0, t) * 0.5;
    ctx.globalAlpha = alpha * (1 - Math.max(0, t) ** 1.4) * 0.91;
    if (t < 0 || economy) {
      ctx.drawImage(sprite(skin), c + 0.5 - scale / 2, r + 0.5 - scale / 2, scale, scale);
    } else {
      const atlas = fractures(skin);
      const distance = 0.36 * t;
      for (let k = 0; k < 4; k++) {
        const [dx, dy] = sides[k];
        ctx.drawImage(
          atlas,
          k * 64,
          0,
          64,
          64,
          c + 0.5 - scale / 2 + dx * distance,
          r + 0.5 - scale / 2 + dy * distance,
          scale,
          scale,
        );
      }
    }
    if (t >= 0) {
      aura(ctx, c + 0.5, r + 0.5, 1.75 + 0.65 * t, special ? 1 : skin, alpha * (1 - t) * 0.84);
      if (special) shock(ctx, c + 0.5, r + 0.5, t, 0.91, alpha, '#e7baff');
    }
  }
  if (n) {
    // Glints sweep along the lines that actually disappeared.
    let order = 0;
    for (const row of rows) {
      ribbon(ctx, 4, row + 0.5, false, 8, (ms - (n >= 4 ? order++ * 30 : 0)) / 258, n, alpha);
    }
    for (const col of cols) {
      ribbon(
        ctx,
        col + 0.5,
        g.height / 2,
        true,
        g.height,
        (ms - (n >= 4 ? order++ * 30 : 0)) / 258,
        n,
        alpha,
      );
    }
    if (n >= 2 && (!rows.length || !cols.length)) {
      ribbon(ctx, x, y, !!rows.length, Math.min(4.5, 1.3 + n * 0.8), ms / 221, n, alpha * 0.76);
    }
    if (n >= 2 || power) {
      aura(ctx, x, y, 2.2 + Math.min(ms, 300) / 125, 0, alpha * 0.59 * Math.max(0, 1 - ms / 330));
      shock(ctx, x, y, ms / 348, 1.48 + n * 0.48, alpha, '#c2f7ff');
      if (n >= 3 || (!economy && power >= 2)) {
        shock(ctx, x, y, (ms - 63) / 354, 1.2 + n * 0.42, alpha, '#ffdf9f');
      }
      if (n >= 4 || (!economy && power >= 3)) {
        corona(ctx, x, y, ms / 472, alpha);
        if (n >= 4 && !economy) {
          for (let i = 0; i < rows.length; i++) {
            shock(ctx, x, rows[i] + 0.5, (ms - i * 39) / 227, 1.28, 0.72 * alpha, '#fff2c2');
          }
          for (let i = 0; i < cols.length; i++) {
            shock(ctx, cols[i] + 0.5, y, (ms - i * 39) / 227, 1.28, 0.72 * alpha, '#fff2c2');
          }
        }
      }
    }
  }
  for (const p of g.shards) shard(ctx, p, ms, alpha, economy);
  ctx.restore();
}

function ribbon(ctx, x, y, vertical, length, t, n, alpha) {
  if (t < 0 || t >= 1) return;
  ctx.save();
  ctx.translate(x, y);
  if (vertical) ctx.rotate(Math.PI * 0.5);
  const height = 0.046 + 0.024 * Math.min(n, 4);
  const head = (1 - Math.pow(1 - t, 1.55)) * length - length * 0.5;
  const shine = gradient(
    ctx,
    head - 1.9,
    0,
    head + 0.45,
    0,
    '#fffacd00',
    '#fff0b968',
    '#fff9df',
    '#ffffff00',
  );
  ctx.globalAlpha = alpha * (1 - t) * 0.6;
  ctx.fillStyle = n >= 3 ? '#ffe6aa' : '#cdf5ff';
  ctx.fillRect(-length * 0.5, -height * 0.18, length, height * 0.36);
  aura(ctx, head, 0, 0.82 + 0.19 * Math.min(n, 4), n >= 3 ? 2 : 0, alpha * 0.7 * (1 - t * t));
  ctx.globalAlpha = alpha * (1 - t * t);
  ctx.fillStyle = shine;
  polygon(ctx, [head - 1.9, 0, head - 0.27, -height, head + 0.45, 0, head - 0.27, height]);
  ctx.fill();
  ctx.fillStyle = '#fffcef';
  polygon(ctx, [
    head - 0.49,
    0,
    head - 0.04,
    -0.035,
    head,
    -height * 2.1,
    head + 0.04,
    -0.036,
    head + 0.22,
    0,
    head + 0.04,
    0.036,
    head,
    height * 2.1,
    head - 0.04,
    0.035,
  ]);
  ctx.fill();
  ctx.restore();
}

function shock(ctx, x, y, t, radius, alpha, color) {
  if (t < 0 || t >= 1) return;
  const r = radius * (1 - (1 - t) ** 2);
  ctx.beginPath();
  ctx.arc(x, y, r, 0, pi2);
  ctx.strokeStyle = color;
  ctx.lineWidth = 0.025 + 0.085 * (1 - t);
  ctx.globalAlpha = alpha * 0.55 * (1 - t);
  ctx.stroke();
}

function corona(ctx, x, y, t, alpha) {
  if (t < 0 || t >= 1) return;
  const r = 0.25 + 2.8 * (1 - (1 - t) ** 3);
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(t * 0.95);
  ctx.globalAlpha = alpha * 0.85 * (1 - t);
  for (let k = 0; k < 8; k++) {
    const a = (pi2 * k) / 8;
    ctx.strokeStyle = k % 2 ? '#c9f7ff' : '#ffe7a4';
    ctx.lineWidth = 0.035;
    ctx.beginPath();
    ctx.arc(0, 0, r, a, a + 0.51);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(Math.cos(a) * r * 0.78, Math.sin(a) * r * 0.78);
    ctx.lineTo(Math.cos(a) * r * 1.1, Math.sin(a) * r * 1.1);
    ctx.stroke();
  }
  ctx.restore();
}

function shard(ctx, p, ms, alpha, economy) {
  const t = (ms - p.at) / p.duration;
  if (t < 0 || t >= 1) return;
  const flight = t * (2 - t);
  const x = p.x + p.dx * flight,
    y = p.y + p.dy * flight + 0.72 * t * t;
  const r = p.h * (1 - t * 0.73);
  ctx.globalAlpha = alpha * (1 - t * t) * 0.95;
  if (p.spark) {
    ctx.fillStyle = p.shine;
    polygon(ctx, [
      x,
      y - r * 1.8,
      x + r * 0.23,
      y - r * 0.21,
      x + r * 1.1,
      y,
      x + r * 0.23,
      y + r * 0.21,
      x,
      y + r * 1.8,
      x - r * 0.23,
      y + r * 0.21,
      x - r * 1.1,
      y,
      x - r * 0.23,
      y - r * 0.21,
    ]);
    ctx.fill();
  } else {
    const u = Math.cos(p.a + p.spin * t) * r,
      v = Math.sin(p.a + p.spin * t) * r;
    ctx.fillStyle = p.color;
    polygon(ctx, [
      x + u * 1.6,
      y + v * 1.6,
      x - v * 0.8,
      y + u * 0.8,
      x - u * 0.93,
      y - v * 0.93,
      x + v * 0.58,
      y - u * 0.58,
    ]);
    ctx.fill();
    if (!economy) {
      ctx.fillStyle = p.shine;
      polygon(ctx, [x + u * 1.6, y + v * 1.6, x - u * 0.93, y - v * 0.93, x + v * 0.58, y - u * 0.58]);
      ctx.fill();
    }
  }
}

import { playSolo } from './game.js';
import { icon } from './icons.js';
import { sound } from './sound.js';
import { duel, inviteCode, resumeDuel } from './duel.js';
import {
  RUN,
  SPEED_ROWS,
  runDef,
  masteryThresholds,
  modeProgress,
  loadProfile,
  saveProfile,
  mergeProfiles,
  best,
  PROFILE_KEY,
} from './solo.js';

const $ = (id) => document.getElementById(id);
const app = $('app'),
  overlay = $('overlay');
const number = new Intl.NumberFormat('zh-TW');
const num = (n) => number.format(n);
const modes = {
  evolution: ['進化模式', '技能養成'],
  classic: ['經典模式', '自在消線'],
  arena: ['競技對戰', '即時 1 對 1'],
  speed: ['極速模式', SPEED_ROWS + ' 排消線'],
  campaign: ['解謎冒險', '300 關挑戰'],
};
const tool = (id, name, sym = id) =>
  `<button type="button" class="icon-btn" data-action="${id}" aria-label="${name}">${icon(sym)}</button>`;
const bar = (n, d) =>
  `<span class="bar"><i style="width:${d ? Math.min(100, (100 * n) / d) : 100}%"></i></span>`;
const progress = (p) =>
  `<div class="progress"><div class="row"><b>進化等級 ${p.level}</b><small>${p.need ? num(p.xp) + ' / ' + num(p.need) + ' EXP' : '已滿級'}</small></div>${bar(p.xp, p.need)}</div>`;
const top = (name, extra = tool('settings', '設定')) =>
  `<header class="topbar">${tool('home', '返回首頁', 'back')}<h2>${name}</h2>${extra}</header>`;
const supportsReduced = matchMedia('(prefers-reduced-motion: reduce)');
const fxKey = 'block-evolution-reduced-v40';
let fx = false;
try {
  fx = localStorage.getItem(fxKey) === 'true';
} catch {}
const reduced = () => fx || supportsReduced.matches;
function motion() {
  document.body.toggleAttribute('data-reduced', reduced());
  document.dispatchEvent(new Event('gamefx'));
}
motion();
supportsReduced.addEventListener?.('change', motion);
$('stars').innerHTML = Array.from(
  { length: 29 },
  (_, i) =>
    `<i style="left:${(i * 53 + 11) % 100}%;top:${(i * i * 17 + 13) % 97}%;animation-delay:-${(i * 0.71).toFixed(2)}s"></i>`,
).join('');
let profile = loadProfile(),
  cleanup,
  toastTimer,
  closeHandler,
  returnFocus,
  scene;
function toast(message) {
  clearTimeout(toastTimer);
  $('toast').textContent = message;
  $('toast').hidden = false;
  toastTimer = setTimeout(() => ($('toast').hidden = true), 2400);
}
function hide() {
  overlay.hidden = true;
  overlay.innerHTML = '';
  app.inert = false;
  closeHandler = null;
  if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
  returnFocus = null;
}
function modal(html, onClose, cls = '') {
  if (overlay.hidden) returnFocus = document.activeElement;
  closeHandler = onClose;
  app.inert = true;
  overlay.hidden = false;
  overlay.innerHTML = `<section class="sheet panel ${cls}" role="dialog" aria-modal="true" tabindex="-1">${html}</section>`;
  const heading = overlay.firstChild.querySelector('h2');
  if (heading) {
    heading.id = 'dialog-title';
    overlay.firstChild.setAttribute('aria-labelledby', heading.id);
  }
  overlay.firstChild.focus({ preventScroll: true });
}
function sheet(title, html, back = hide) {
  modal(`<div class="row sheet-head"><h2>${title}</h2>${tool('close', '關閉')}</div>${html}`, back);
}
function change(next, html = '') {
  cleanup?.();
  cleanup = null;
  hide();
  scene = next;
  document.body.dataset.scene = next;
  delete document.body.dataset.heat;
  sound.scene(next);
  app.innerHTML = html;
  app.scrollTop = 0;
}
function badge(id) {
  if (id === 'gravity') return '<span aria-hidden="true" class="skill-img nav-art gravity"></span>';
  const i = [
    'light',
    'bonus',
    'guard',
    'reroll',
    'heavy',
    'spin',
    'trim',
    'gap',
    'resonance',
    'dual',
    'mirror',
    'edge',
    'forge',
    'shift',
    'slide',
    'undo',
  ].indexOf(id);
  return i < 0 || i >= 16
    ? `<span aria-hidden="true" class="skill-img special">${icon(id, 32)}</span>`
    : `<span aria-hidden="true" class="skill-img" style="background-position:${((i % 4) * 100) / 3}% ${(Math.floor(i / 4) * 100) / 3}%"></span>`;
}
function home() {
  const p = modeProgress(profile.evoXP);
  const caption = (id) =>
    id === 'campaign'
      ? Object.keys(profile.puzzleCleared).length === 300
        ? '300 關全破'
        : '第 ' + profile.puzzleUnlocked + ' 關 ／ 300'
      : modes[id][1];
  const cards = Object.keys(modes)
    .map(
      (id, i) => `<button class="mode" data-mode="${id}" style="--pos:${i * 25}%">
 <span class="mode-art"></span><span class="mode-copy"><strong>${modes[id][0]}</strong><small>${caption(id)}</small></span>
 <i class="glint" style="--x:${[73, 65, 58, 78, 71][i]}%;--y:${[23, 35, 26, 18, 6][i]}%;animation-delay:-${i + 1}s"></i></button>`,
    )
    .join('');
  change(
    'home',
    `<section class="hub"><header class="row"><button class="player" data-action="skills" aria-label="進化等級 ${p.level}，開啟技能圖鑑"><img src="art/icon.svg" alt=""><span><b>進化 Lv. ${p.level}</b>${bar(p.xp, p.need)}</span></button>${tool('settings', '設定')}</header>
 <h1 class="hero"><img src="art/title.webp" alt="方塊進化"><small>BLOCK EVOLUTION</small></h1>
 <div class="modes">${cards}</div>
 <nav aria-label="更多功能">${[
   ['skills', '技能圖鑑'],
   ['records', '遊戲紀錄'],
   ['guide', '玩法說明'],
 ]
   .map(
     ([k, t]) =>
       `<button data-action="${k}"><span aria-hidden="true" class="nav-art ${k}"></span>${t}</button>`,
   )
   .join('')}</nav></section>`,
  );
}
function arena() {
  change('arena');
  cleanup = duel(app, { home, settings: () => settings(), closeSettings: hide, reduced });
}
// iOS can dispatch a delayed compatibility click to a new element that
// appeared beneath the finger on pointerup (e.g. a level-up choice).
// Remember where a press began. A fresh press always works immediately.
let press;
document.addEventListener(
  'pointerdown',
  (event) => {
    if (event.isPrimary) press = { button: event.target.closest('button'), at: performance.now() };
  },
  true,
);
document.addEventListener(
  'click',
  (e) => {
    const btn = e.target.closest('button');
    if (!btn || btn.disabled) return;
    if (e.isTrusted && e.detail > 0 && press && performance.now() - press.at < 1500 && btn !== press.button) {
      e.preventDefault();
      e.stopImmediatePropagation();
      return;
    }
    if (!btn.closest('.be-tray')) sound.play('tap');
  },
  true,
);
document.addEventListener('click', (e) => {
  const btn = e.target.closest('button');
  if (!btn || btn.disabled) return;
  const { action, mode } = btn.dataset;
  if (mode === 'arena') arena();
  else if (mode === 'campaign') map();
  else if (mode) start(mode);
  if (action === 'close') closeHandler?.();
  if (action === 'home') home();
  if (action === 'settings') settings();
  if (action === 'skills') skills();
  if (action === 'records') records();
  if (action === 'guide') guide();
});
document.addEventListener('keydown', (e) => {
  if (overlay.hidden) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    closeHandler?.();
    return;
  }
  if (e.key !== 'Tab') return;
  const els = [...overlay.querySelectorAll('button:not(:disabled),input:not([hidden]),[href]')];
  if (!els.length) return;
  const first = els[0],
    last = els.at(-1);
  if (e.shiftKey && [first, overlay.firstChild].includes(document.activeElement)) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && document.activeElement === last) {
    e.preventDefault();
    first.focus();
  }
});
window.addEventListener('storage', (e) => {
  if (e.key !== PROFILE_KEY || !e.newValue) return;
  profile = mergeProfiles(profile, loadProfile());
  if (scene === 'home' && overlay.hidden) home();
});
window.addEventListener('hashchange', () => {
  if (scene === 'home' && overlay.hidden && inviteCode()) arena();
});
if (resumeDuel() || inviteCode()) arena();
else home();

function settings(back = hide) {
  const { sfx, music, haptic } = sound.prefs;
  const slider = (id, name, v) =>
    `<label class="option" for="${id}">${icon(id)}${name}<input type="range" min="0" max="100" value="${Math.round(100 * v)}" id="${id}"><output for="${id}">${Math.round(100 * v)}%</output></label>`;
  const toggle = (id, name, v, symbol = id) =>
    `<button class="option" role="switch" aria-checked="${v}" id="${id}">${icon(symbol)}${name}<i></i></button>`;
  sheet(
    '設定',
    `<div class="options">${slider('music', '音樂', music)}${slider('sfx', '音效', sfx)}
 ${toggle('haptic', '震動', haptic)}${toggle('reduced', '降低特效', reduced(), 'skills')}</div>
 <p class="sub">${scene === 'arena' ? '設定期間對戰照常進行。' : ''}${navigator.vibrate ? '' : '此瀏覽器不支援震動。'}${supportsReduced.matches ? '已依系統偏好降低動態效果。' : ''}</p>
 ${scene === 'home' ? '<button class="secondary wide" id="backup">' + icon('save') + '單機存檔管理</button>' : ''}
 <p class="version">方塊進化　V40 試玩版</p>`,
    back,
  );
  for (const k of ['music', 'sfx']) {
    $(k).oninput = (e) => {
      const v = +e.target.value;
      e.target.nextElementSibling.textContent = v + '%';
      sound.set(k, v / 100);
    };
    if (k === 'sfx') $(k).onchange = () => sound.play('drop');
  }
  $('haptic').onclick = (e) => {
    sound.set('haptic', !sound.prefs.haptic);
    e.currentTarget.setAttribute('aria-checked', sound.prefs.haptic);
    sound.buzz('drop');
  };
  $('reduced').disabled = supportsReduced.matches;
  $('reduced').onclick = (e) => {
    fx = !fx;
    e.currentTarget.setAttribute('aria-checked', fx);
    try {
      localStorage.setItem(fxKey, String(fx));
    } catch {}
    motion();
  };
  if ($('backup')) $('backup').onclick = backup;
}
function backup() {
  sheet(
    '單機存檔',
    `<div class="info-box">${progress(modeProgress(profile.evoXP))}
 <div class="row"><small>單機對局</small><b>${num(profile.games)} 局</b></div><div class="row"><small>解謎進度</small><b>第 ${profile.puzzleUnlocked} 關</b></div></div>
 <p class="sub">存檔保存在這個瀏覽器。可匯入 V30 或 V40 的 JSON，合併時保留較高進度與最佳紀錄。競技身分與戰績不包含在內。</p>
 <div class="row actions"><button class="secondary" id="import">匯入存檔</button><button class="primary" id="export">匯出備份</button></div>
 <input type="file" id="file" accept="application/json,.json" hidden>`,
    () => settings(),
  );
  $('export').onclick = () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(profile)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'block-evolution-v40-' + new Date().toISOString().slice(0, 10) + '.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  };
  $('import').onclick = () => $('file').click();
  $('file').onchange = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      if (file.size > 2 * 1024 * 1024) throw new Error();
      const incoming = JSON.parse(await file.text());
      if (!e.target.isConnected) return;
      if (
        !incoming?.levels ||
        !Number.isSafeInteger(incoming.games) ||
        !incoming.records ||
        typeof incoming.records !== 'object'
      )
        throw new Error();
      const merged = mergeProfiles(profile, incoming);
      if (!saveProfile(merged)) {
        toast('無法寫入存檔，請檢查儲存空間');
        return;
      }
      profile = merged;
      home();
      backup();
      toast('已合併單機存檔');
    } catch {
      e.target.value = '';
      toast('請選擇有效的遊戲存檔');
    }
  };
}
function guide() {
  sheet(
    '玩法說明',
    `<div class="lesson" aria-hidden="true">${Array.from({ length: 8 }, (_, i) => '<i class="' + (i > 2 && i < 6 ? 'ghost' : '') + '"></i>').join('')}</div>
 <h3>填滿一整行或一整列</h3>
 <p>將下方方塊拖進棋盤，放手前會預覽消除範圍。也能先點方塊，再點棋盤放置。每組三塊用完才會補牌。</p>
 <p>連續消除能提高得分，同時消除多線還有額外獎勵。為大片方塊保留空間。</p>
 <div class="tips">${Object.entries({
   evolution: '每 200 分累積 1 點永久經驗。局內升級時三選一，放置與消除會為技能充能，充滿後自動施放。',
   classic: '不限時。自由安排每組三塊的順序，直到手上剩下的方塊都放不下。',
   arena:
     '雙消以上可攻擊，收到警告時消線可防禦。優先配對真人，等候 8 秒可由電腦補位。好友對戰和電腦練習不計段位。',
   speed:
     SPEED_ROWS +
     ' 排棋盤，底層灰色障礙不能放牌。每 12 秒升一層，逐漸加快到每 5 秒一層，觸頂就結束。填滿可用區的橫線或直線，每消一線就退一層。上方預告下一組三塊，卡手時空位會補單格。',
   campaign: '在指定步數內達成目標。十字要同時消除橫直線，連消需連續兩手消除。',
 })
   .map(([m, s]) => `<div>${icon(m)}<p><b>${modes[m][0]}</b>${s}</p></div>`)
   .join('')}</div>`,
  );
}
const rarities = ['普通', '稀有', '史詩', '傳說', '神話'];
function skills() {
  const p = modeProgress(profile.evoXP);
  const open = RUN.filter((x) => x.unlock <= p.level).length;
  const groups = Array.from({ length: 5 }, (_, tier) => {
    const cards = RUN.filter((x) => x.rarity === tier);
    return `<section class="branch" data-tier="${tier}"><h3>${rarities[tier]}</h3><div class="nodes">${cards
      .map(
        ({
          id,
          name,
          unlock,
        }) => `<button class="node panel ${unlock > p.level ? 'locked' : ''}" data-skill="${id}">${badge(id)}<b>${name}</b>
 <small>${unlock > p.level ? icon('lock', 14) + ' Lv. ' + unlock : '熟練 ' + profile.levels[id]}</small></button>`,
      )
      .join('')}</div></section>`;
  }).join('');
  change(
    'evolution',
    `${top('技能圖鑑', tool('guide', '玩法說明', 'help'))}<div class="panel meta">${progress(p)}<div class="row"><small>已解鎖 ${open} / ${RUN.length}</small><small>${open === RUN.length ? '全部解鎖' : '下個技能　Lv.' + RUN[open].unlock}</small></div></div>
 <div class="scroll tree">${groups}</div><button class="primary" data-mode="evolution">${icon('play', 18)}開始進化</button>`,
  );
  app.querySelectorAll('[data-skill]').forEach((btn) => (btn.onclick = () => skillDetail(btn.dataset.skill)));
}
function skillDetail(id) {
  const s = runDef(id),
    l = profile.levels[id],
    locked = s.unlock > modeProgress(profile.evoXP).level;
  sheet(
    s.name,
    `<div class="skill-hero" data-tier="${s.rarity}">${badge(id)}<b>${rarities[s.rarity]}　${locked ? '進化 Lv. ' + s.unlock + ' 解鎖' : '已解鎖'}</b></div>
 <div class="skill-list">${[1, 2, 3, 4, 5].map((v) => `<div><b>Lv.${v}</b><span>${s.desc(v)}</span><small>${Math.max(8, s.cost - v + 1)} 能量</small></div>`).join('')}</div>
 <div class="info-box"><div class="row"><b>永久熟練度 ${l}</b><small>${l === 5 ? '已滿級' : num(profile.skillUses[id]) + ' / ' + num(masteryThresholds[l]) + ' 次'}</small></div>
 ${bar(profile.skillUses[id], masteryThresholds[l])}<p class="sub">每次施放累積熟練度。初次選取時，起始充能增加 ${l - 1} 點。</p></div>`,
  );
}
const achievements = {
  first: '初次挑戰',
  score5k: '突破五千分',
  lines20: '單局消除 20 線',
  speed1k: '極速千分',
  master: '技能滿級',
  puzzle30: '解謎 30 關',
  puzzle300: '解謎全通關',
};
function records() {
  change(
    'history',
    `${top('遊戲紀錄')}<div class="scroll history">
 <div class="panel stats"><div><small>累計局數</small><b>${num(profile.games)}</b></div><div><small>通關數</small><b>${Object.keys(profile.puzzleCleared).length}</b></div><div><small>進化等級</small><b>${modeProgress(profile.evoXP).level}</b></div></div>
 <h3>最高分</h3>
 ${['evolution', 'classic', 'speed', 'campaign', ...(profile.records.boss.length || profile.bossStageBest ? ['boss'] : [])].map((m) => `<button class="panel record" data-record="${m}">${icon(m === 'boss' ? 'shield' : m)}<b>${m === 'boss' ? '魔王挑戰（典藏）' : modes[m][0]}</b><strong>${num(best(profile, m))}</strong>${icon('next', 18)}</button>`).join('')}
 <button class="secondary wide" data-mode="arena">${icon('arena')}查看競技戰績</button>
 <h3>成就</h3><div class="ach">${Object.entries({
   ...achievements,
   ...(profile.ach.boss ? { boss: '魔王征服者' } : {}),
   ...(profile.ach.daily ? { daily: '每日解謎' } : {}),
 })
   .map(
     ([k, name]) =>
       `<div class="${profile.ach[k] ? 'won' : ''}">${icon(profile.ach[k] ? 'star' : 'lock', 19)}${name}</div>`,
   )
   .join('')}</div></div>`,
  );
  app.querySelectorAll('[data-record]').forEach(
    (btn) =>
      (btn.onclick = () => {
        const m = btn.dataset.record;
        sheet(
          m === 'boss' ? '魔王挑戰' : modes[m][0],
          `${m === 'boss' ? '<p>舊版最佳進度　第 ' + profile.bossStageBest + ' 關</p>' : ''}<div class="scores">${profile.records[m].map((x, i) => `<div><b>${i + 1}</b><span>${x.day || '舊紀錄'}<small>${x.stage ? '第 ' + x.stage + ' 關・' : ''}消除 ${x.lines} 線</small></span><strong>${num(x.score)}</strong></div>`).join('') || '<p class="sub">尚無結算紀錄</p>'}</div>`,
        );
      }),
  );
}
const lands = [
  '星光湖畔',
  '霧林小徑',
  '翡翠石門',
  '琉璃瀑布',
  '月影上游',
  '浮空群島',
  '極光山谷',
  '星屑遺跡',
  '蒼藍天際',
  '銀河之巔',
];
function map(page = Math.floor((profile.puzzleUnlocked - 1) / 30)) {
  const first = page * 30 + 1;
  change(
    'campaign',
    `${top('解謎冒險', tool('guide', '玩法說明', 'help'))}
 <div class="chapter panel"><div><small>第 ${page + 1} 章</small><h2>${lands[page]}</h2></div></div>
 <div class="scroll map"><div class="levels">${Array.from({ length: 30 }, (_, i) => {
   const l = first + i,
     cleared = profile.puzzleCleared[l],
     locked = l > profile.puzzleUnlocked;
   return `<button data-stage="${l}" aria-label="第 ${l} 關${cleared ? ' 已過關' : locked ? ' 未解鎖' : ''}" class="panel ${cleared ? 'solved' : locked ? '' : 'now'}" ${locked ? 'disabled' : ''}>${l}${locked ? icon('lock', 15) : cleared ? icon('star', 16) : icon('play', 15)}</button>`;
 }).join('')}</div></div>
 <div class="row pager">${tool('prev', '上一章', 'back')}<b>${first} – ${first + 29}　／　300</b>${tool('next', '下一章')}</div>`,
  );
  for (const dir of [-1, 1]) {
    const b = app.querySelector(dir < 0 ? '[data-action=prev]' : '[data-action=next]');
    b.disabled = page + dir < 0 || page + dir > 9;
    b.onclick = () => map(page + dir);
  }
  app
    .querySelectorAll('[data-stage]:enabled')
    .forEach((btn) => (btn.onclick = () => start('campaign', +btn.dataset.stage)));
}

function start(mode, level = 1) {
  if (mode === 'campaign' && (level < 1 || level > profile.puzzleUnlocked)) return;
  change(mode);
  cleanup = playSolo(app, mode, level, {
    title: modes[mode][0],
    index: Object.keys(modes).indexOf(mode),
    profile: () => profile,
    settings,
    tool,
    bar,
    progress,
    badge,
    hide,
    toast,
    modal,
    reduced,
    again: (next) => start(mode, next),
    quit: mode === 'campaign' ? () => map(Math.floor((level - 1) / 30)) : home,
  });
}

// Only a finished, secure release needs a service worker. HTTP development
// sessions opt in via the offline test to avoid retaining stale test assets.
if (
  'serviceWorker' in navigator &&
  (location.protocol === 'https:' || new URLSearchParams(location.search).has('offline'))
) {
  navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).catch(() => {});
}

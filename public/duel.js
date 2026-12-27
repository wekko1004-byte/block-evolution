import { Board, paintGem } from './board.js';
import { icon } from './icons.js';
import { sound } from './sound.js';
import { planAttack } from './lines.js';

const tokenKey = 'block-evolution-arena-v40';
const resumeKey = 'block-evolution-active-v40';
const humanOnlyKey = 'block-evolution-arena-human-only-v40';
const modes = { ranked: '真人排位', friend: '好友對戰', practice: '電腦練習' };
const outcomes = { win: '勝利', loss: '落敗', draw: '和局' };
export const inviteCode = () => location.hash.match(/^#room=([1-9]\d{5})$/)?.[1];
function takeInvite() {
  const code = inviteCode();
  if (code) {
    try {
      history.replaceState(history.state, '', location.pathname + location.search);
    } catch {}
  }
  return code;
}
const ranks = [
  ['青銅', 0, '#f1ae79', '#af5f45'],
  ['白銀', 1000, '#c3dffa', '#708fc7'],
  ['黃金', 1200, '#ffe98b', '#ce7b35'],
  ['白金', 1400, '#8bf6df', '#297d9a'],
  ['鑽石', 1600, '#86e6ff', '#4968d9'],
  ['大師', 1800, '#ffc6f6', '#9352d5'],
];
const format = new Intl.NumberFormat('zh-Hant');
const num = (n) => format.format(n);
const delta = (n) => (n === 0 ? '±0' : (n > 0 ? '+' : '') + n);
const text = (s) =>
  String(s ?? '').replace(
    /[&<>"']/g,
    (x) =>
      ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
      })[x],
  );
const clock = (seconds) =>
  [Math.floor(seconds / 60), seconds % 60].map((n) => String(n).padStart(2, '0')).join(':');
const markSession = (active) => {
  try {
    if (active) sessionStorage.setItem(resumeKey, Date.now());
    else sessionStorage.removeItem(resumeKey);
  } catch {}
};
let memoryToken;
function readToken() {
  try {
    const value = JSON.parse(localStorage.getItem(tokenKey));
    if (typeof value?.token === 'string' && value.token.length <= 128) {
      const proof = typeof value.proof === 'string' && value.proof.length <= 30000 ? value.proof : undefined;
      return { token: value.token, proof };
    }
  } catch {}
  return memoryToken;
}
function saveToken(value) {
  memoryToken = value;
  try {
    if (value) localStorage.setItem(tokenKey, JSON.stringify(value));
    else localStorage.removeItem(tokenKey);
    return true;
  } catch {
    return false;
  }
}

// A per-tab flag lets a reloaded game resume without opening sockets in solo play.
export function resumeDuel() {
  try {
    return Math.abs(Date.now() - Number(sessionStorage.getItem(resumeKey))) < 60_000;
  } catch {
    return false;
  }
}

// Original faceted rank crest. One SVG per view, with the rank palette driving the metal.
function crest(rank) {
  const tier = ranks.findIndex((r) => r[0] === rank);
  const [, , light, shade] = ranks[tier] || ranks[1];
  return `<svg aria-hidden="true" viewBox="0 0 178 132" class="duel-crest">
    <defs>
      <linearGradient id="duel-metal" x2=".24" y2="1">
        <stop stop-color="#fff"/><stop offset=".32" stop-color="${light}"/>
        <stop offset=".63" stop-color="${shade}"/><stop offset="1" stop-color="${light}"/>
      </linearGradient>
      <linearGradient id="duel-core" x2=".6" y2="1">
        <stop stop-color="#415878"/><stop offset=".65" stop-color="#122748"/><stop offset="1" stop-color="${shade}"/>
      </linearGradient>
      <g id="duel-fin">
        <path fill="url(#duel-metal)" d="M47 44 3 32l9 17 31 17zM46 73 16 58l10 16 28 16z"/>
        <path fill="${shade}" d="m3 32 15 11 29 8-4 15-31-17zM16 58l21 16 12 5 5 11-28-16z"/>
        <path fill="${light}" d="m29 83 22 12 11 14-20-12z"/>
      </g>
    </defs>
    <use href="#duel-fin"/><use href="#duel-fin" transform="translate(178,0) scale(-1,1)"/>
    <path fill="#0c203b" stroke="${shade}" stroke-width="1.5" d="M89 7 141 34l-7 48-45 44-45-44-7-48Z"/>
    <path fill="url(#duel-metal)" d="M89 11 137 36l-7 44-41 41-41-41-7-44Z"/>
    <path fill="${shade}" opacity=".8" d="m41 36 15 10 5 26-13 8zm96 0-15 10-5 26 13 8z"/>
    <path fill="url(#duel-core)" stroke="#e6f5ff" stroke-opacity=".62" stroke-width="1.5" d="m89 22 37 19-5 34-32 33-32-33-5-34Z"/>
    <path fill="none" stroke="${light}" stroke-width="1" opacity=".55" d="m89 27 32 17-4 29-28 29-28-29-4-29Z"/>
    <g transform="translate(89 60)">
      <path d="M0-25 22-4 0 25-22-4Z" fill="url(#duel-metal)"/>
      <path d="M0-25-10-4 0 25-22-4Z" fill="${light}"/>
      <path d="M0-25 10-4 0 25 22-4Z" fill="${shade}"/>
      <path fill="white" d="M0-25 10-4 0-9-10-4Z"/>
      <path fill="${light}" d="M0-9v34L10-4Z"/>
      <path fill="white" opacity=".7" d="m-10-4 10-5v34Z"/>
    </g>
    ${tier >= 2 ? '<path fill="url(#duel-metal)" d="m64 9 13 1L89 0l12 10 13-1-9 9-16-8-16 8Z"/>' : ''}
    <path fill="white" d="m122 24 2 9 8 2-8 2-2 9-2-9-8-2 8-2Z"/>
  </svg>`;
}

// A separate emblem keeps computer practice visually distinct from ranked play.
function computerBadge() {
  return `<svg aria-hidden="true" viewBox="0 0 178 132" class="duel-crest">
    <defs>
      <linearGradient id="duel-alloy" x2=".28" y2="1">
        <stop stop-color="#ecfcff"/><stop offset=".45" stop-color="#a2dee9"/>
        <stop offset=".87" stop-color="#5195b4"/><stop offset="1" stop-color="#b0eff2"/>
      </linearGradient>
      <linearGradient id="duel-glass" x2=".25" y2="1">
        <stop stop-color="#386787"/><stop offset=".7" stop-color="#122b4e"/><stop offset="1" stop-color="#173e61"/>
      </linearGradient>
    </defs>
    <path d="M89 19v18" stroke="#95dbe6" stroke-width="7"/>
    <path d="m89 4 10 10-10 10-10-10Z" fill="#ff9978" stroke="#ffd9ac" stroke-width="2"/>
    <path d="m89 4 10 10H79Z" fill="#ffd4a5"/>
    <path fill="url(#duel-alloy)" d="m42 50-17 8v30l17 7zm94 0 17 8v30l-17 7z"/>
    <path d="M56 33h66l18 19v43l-19 19H57L38 95V52Z" fill="#386183" stroke="#153955" stroke-width="3"/>
    <path d="M56 30h66l18 18v43l-19 18H57L38 91V48Z" fill="url(#duel-alloy)" stroke="#d1f6ff" stroke-width="1.5"/>
    <rect x="47" y="43" width="84" height="51" rx="17" stroke="#285271" stroke-width="3" fill="url(#duel-glass)"/>
    <path d="M55 56q4-8 11-8h27" fill="none" stroke="#97c6df" stroke-width="3" stroke-linecap="round" opacity=".5"/>
    <path stroke-linecap="round" stroke-width="10" stroke="#89fff2" d="M69 63v10m40-10v10"/>
    <path d="M82 79q7 8 14 0" fill="none" stroke="#89fff2" stroke-linecap="round" stroke-width="4"/>
    <path d="M13 38h19M22 29v18m121 57h17m-8-8v16" stroke-linecap="round" stroke="#a5e6ff" stroke-width="3"/>
  </svg>`;
}

function action(id, label, glyph, cls = 'secondary', attrs = '') {
  return `<button type="button" data-duel="${id}" class="${cls}" ${attrs}>${glyph ? icon(glyph, 20) : ''}${label}</button>`;
}

function tool(id, label, glyph) {
  return `<button type="button" data-duel="${id}" class="icon-btn" aria-label="${label}">${icon(glyph)}</button>`;
}

function heading() {
  return `<div class="duel-header">${tool('home', '返回主選單', 'back')}<h2>競技對戰</h2>
    ${action('rules', '規則', '', 'duel-link')}</div>`;
}

function record(row, ranked) {
  return `<li>
    <b class="duel-${row.result}">${outcomes[row.result]}</b>
    <span>${text(row.opponent)}</span>
    <strong>${num(row.score)} <em>·</em> ${num(row.opScore)}</strong>
    ${ranked ? `<em class="duel-${row.result}">${delta(row.delta)}</em>` : ''}
  </li>`;
}

function winRate(wins, total) {
  return total ? Math.round((100 * wins) / total) + '%' : '—';
}

function historyView(profile, tab) {
  const ranked = tab === 'ranked';
  const source = ranked ? profile : profile?.[tab];
  const { wins = 0, losses = 0, draws = 0, history = [] } = source || {};
  const total = wins + losses + draws;
  const summary =
    !ranked && profile && total
      ? `<div class="duel-practice-summary">${num(total)} 局　${num(wins)} 勝 <span>勝率 <b>${winRate(wins, total)}</b></span></div>`
      : '';
  const empty = `完成${modes[tab]}後，在這裡查看戰績。`;
  return (
    summary +
    (history.length
      ? `<ol>${history.map((row) => record(row, ranked)).join('')}</ol>`
      : `<div class="duel-empty">${icon('trophy', 24)}<span>${profile ? empty : '連線後顯示戰績'}</span></div>`)
  );
}

function policy(humanOnly, wait) {
  return humanOnly || !wait ? '只搜尋真人，可隨時取消' : `優先配真人，${wait} 秒後由同級電腦補位`;
}

function lobby(profile, humanOnly, tab, wait) {
  const { rank, name, rating, wins, losses, draws } = profile || {};
  const total = wins + losses + draws;
  const tier = ranks.findIndex((r) => r[0] === rank);
  const next = ranks[tier + 1];
  const pct = tier < 0 ? 0 : next ? (100 * (rating - ranks[tier][1])) / (next[1] - ranks[tier][1]) : 100;
  return `${heading()}
    <div class="duel-scroll">
      <div class="panel duel-profile">
        <div class="duel-level">
          ${crest(rank)}
          <div class="duel-identity">
            <button data-duel="rename" aria-label="變更暱稱" class="duel-link" disabled>
              <span>${text(name || '競技玩家')}</span>
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="m4 15 12-12 5 5-12 12-6 1zm10-10 5 5"/></svg>
            </button>
            <strong>${text(rank || '段位')} <em>${profile ? num(rating) : '—'}</em></strong>
            <div class="duel-meter"><i style="width:${pct}%"></i></div>
            <small>${profile ? (next ? `距${next[0]}還差 ${num(next[1] - rating)} 分` : '最高段位') : '連線後顯示積分'}</small>
          </div>
        </div>
        <div class="duel-stats">
          <div><b>${profile ? num(total) : '—'}</b>排位場次</div>
          <div><b>${profile ? num(wins) : '—'}</b>勝場</div>
          <div><b>${winRate(wins, total)}</b>勝率</div>
        </div>
      </div>
      <div class="duel-entry">
        <div id="duel-policy" class="duel-subtitle">${policy(humanOnly, wait)}</div>
        ${action('queue', '尋找對手', 'arena', 'primary', 'disabled')}
        <div class="duel-controls">
          <div class="duel-network"><span id="duel-net" role="status"></span>
            ${action('retry', '重新連線', 'refresh', 'duel-link', 'hidden')}
          </div>
          <button type="button" data-duel="humanOnly" role="switch" aria-checked="${humanOnly}" aria-describedby="duel-policy">只配真人<i></i></button>
        </div>
        <div class="duel-shortcuts">
          ${action('invite', '好友對戰', 'users', 'secondary', 'disabled')}
          ${action('train', '電腦練習', 'robot', 'secondary', 'disabled')}
        </div>
      </div>
      <div class="duel-records">
        <div class="duel-history-tabs" role="group" aria-label="對戰紀錄">
          ${Object.entries(modes)
            .map(
              ([id, title]) =>
                `<button type="button" data-duel="${id}" aria-pressed="${tab === id}" aria-controls="duel-history">${id === 'ranked' ? '排位' : title.slice(0, 2)}戰績</button>`,
            )
            .join('')}
        </div>
        <div id="duel-history" data-tab="${tab}" tabindex="0">${historyView(profile, tab)}</div>
      </div>
    </div>`;
}

function search(profile, humanOnly) {
  return `<div class="duel-search">
    <div class="duel-radar"><i></i><i></i><i></i>${crest(profile.rank)}</div>
    <div class="duel-subtitle">${text(profile.name)}　·　${text(profile.rank)} ${num(profile.rating)}</div>
    <h2>${humanOnly ? '只配真人' : '搜尋真人對手中'}</h2>
    <b id="duel-elapsed">00:00</b>
    <p id="duel-search-info" role="status"></p>
  </div>
  ${action('cancel', '取消搜尋', 'close')}`;
}

function roomView(code) {
  return `<div class="duel-room">
    <div class="panel duel-invite">
      ${icon('users', 36)}
      <h2>好友對戰</h2>
      <p>把房號或連結給一位好友</p>
      <strong id="duel-code" aria-label="房號 ${code.split('').join(' ')}">${code}</strong>
      ${action('copy', '複製邀請連結', 'copy', 'primary')}
      <p id="duel-room-time" role="timer"></p>
    </div>
    <p>好友加入後即開始，這場不計段位。</p>
    ${action('cancel', '關閉房間', 'close')}
  </div>`;
}

function rules() {
  return `<div class="duel-rules">
    <h3>${icon('users', 18)} 配對方式</h3>
    <p>優先配對實力相近的真人。等候 8 秒仍無對手，會自動配對同級電腦。開啟「只配真人」即可繼續等候真人。</p>
    <p>「電腦練習」可立即開局。電腦依前幾局的手速、消線和勝負調整下一局的強度，對局中不會改變難度。</p>
    <p>「好友對戰」可建立房間或輸入好友的六位房號。房號有效 3 分鐘，僅能使用一次。好友和電腦戰績獨立，不計段位。</p>
    <h3>${icon('arena', 18)} 攻擊方式</h3>
    <p>雙方使用相同牌序，不套用技能。填滿橫列或直行即可消除。</p>
    <div class="duel-attacks">
      ${['單消', '雙消', '三消', '四消以上'].map((label, i) => `<div>${label}<b>${i} 列</b></div>`).join('')}
    </div>
    <p>連續消除滿 3 手，雙消以上再加 1 列。沒有消除就會中斷連擊。</p>
    <h3>${icon('shield', 18)} 先抵銷，再攻擊</h3>
    <p>障礙列至少有 4 秒預警。消除可抵銷來襲的障礙，單消也能擋 1 列。剩餘攻擊會送往對手棋盤。</p>
    <h3>${icon('clock', 18)} 勝負判定</h3>
    <p>觸頂或無法放置即落敗。3 分鐘後高分者勝，同分延長 30 秒，再同分算和局。斷線可在 25 秒內重連，計時不暫停。</p>
    <h3>${icon('trophy', 18)} 段位積分</h3>
    <p>積分從 1,000 開始，依雙方實力與勝負增減。首輪三手下完前認輸會判負，雙方積分不變。競技身分保存在這個瀏覽器，清除網站資料會失去存取權。</p>
    <div class="duel-tiers">${ranks.map(([name, min]) => `<span>${name} <b>${num(min)}</b></span>`).join('')}</div>
  </div>`;
}

function matchView(state) {
  return `<div class="duel-header">
    ${tool('quit', '離開對戰', 'close')}
    <div class="duel-time" role="timer" aria-label="對戰剩餘時間">${icon('clock', 18)}<span id="duel-clock">03:00</span></div>
    ${tool('settings', '設定', 'settings')}
  </div>
  <div class="panel duel-hud">
    <div class="duel-me">
      <div class="duel-label">我 <small>${state.op.ai ? '練習' : state.kind === 'friend' ? '好友局' : text(state.me.rank)}</small></div>
      <b id="duel-score">0</b>
      <span>${icon('attack', 14)}<span id="duel-attack" aria-label="我方攻擊">0</span>
        ${icon('shield', 14)}<span id="duel-blocked" aria-label="我方抵銷">0</span>
      </span>
    </div>
    <div id="duel-op">
      <div class="duel-label">${state.op.ai ? icon('robot', 15) : ''}<span>${text(state.op.name)}</span><small>${text(state.op.rank)}</small></div>
      <b id="duel-op-score">0</b>
      <span>${icon('attack', 14)}<span id="duel-op-attack" aria-label="對手攻擊">0</span>
        ${state.op.ai ? `${icon('shield', 14)}<span id="duel-op-blocked" aria-label="電腦抵銷">0</span>` : '<small id="duel-op-status"></small>'}
      </span>
    </div>
    <canvas id="duel-mini" width="192" height="192" aria-label="對手即時棋盤"></canvas>
  </div>
  <div id="duel-warning" class="duel-warning" role="status">
    <span id="duel-signal">${icon('shield', 16)}</span>
    <b id="duel-notice"></b>
    <span id="duel-gaps" hidden>${'<i></i>'.repeat(8)}</span>
    <span id="duel-arrival" aria-hidden="true"></span>
  </div>
  <div class="duel-stage"></div>
  <div id="duel-countdown" hidden></div>`;
}

function resultView(final) {
  const { result, reason, profile, me, op } = final;
  const kind = final.kind || 'ranked';
  const ranked = kind === 'ranked';
  const win = result === 'win';
  const subtitle = {
    time: '時間到，依分數判定',
    overtime: '延長賽結束',
    draw: '雙方平手',
    overflow: win ? '對手棋盤觸頂' : '棋盤觸頂',
    blocked: win ? '對手無法放置' : '沒有可放置的方塊',
    disconnect: win ? '對手斷線逾時' : '未能及時重新連線',
    forfeit: win ? '對手認輸' : '本局認輸',
  }[reason];
  const oldRank = me.rank;
  return `<div class="duel-scroll">
    <div class="duel-end">
      <small>${modes[kind]}</small>
      ${op.ai ? computerBadge() : crest(profile.rank)}
      <h2 class="duel-${result}">${outcomes[result]}</h2>
      <p>${subtitle || '對戰結束'}${ranked && reason === 'forfeit' && !final.delta && (win ? op : me).moves < 3 ? ' · 首輪未完成，積分不變' : ''}</p>
      ${
        ranked
          ? `<div class="duel-rating">
        ${oldRank && oldRank !== profile.rank ? `${oldRank} → ` : ''}${text(profile.rank)}
        <b>${num(profile.rating)}</b><em class="duel-${result}">${delta(final.delta)}</em>
      </div>`
          : `<div class="duel-casual">${op.ai ? '電腦 · ' + text(op.rank) : '好友對戰'}　不計段位</div>`
      }
    </div>
    <div class="duel-summary panel">
      <div><b>我</b><span></span><b>${text(op.name)}</b></div>
      ${[
        ['score', '得分'],
        ['attack', '攻擊列數'],
        ['cancelled', '抵銷列數'],
        ['maxCombo', '最大連擊'],
      ]
        .map(
          ([key, label]) =>
            `<div><strong>${num(me[key])}</strong><span>${label}</span><strong>${num(op[key])}</strong></div>`,
        )
        .join('')}
    </div>
    <div class="duel-actions">
      <div id="duel-rematch-msg" role="status"></div>
      ${action('rematch', '再戰一局', 'refresh', 'primary')}
      ${action('requeue', ranked ? '重新配對' : '尋找對手', 'users')}
      ${action('lobby', '返回競技大廳', '', 'duel-link')}
    </div>
  </div>`;
}

// Only the board and tray are predicted. Scores, attacks, deals and results
// always come from the server. Rebuild pending moves after every snapshot.
function project(player, move) {
  const { i, r, c } = move;
  const part = player.parts[i];
  if (!part || !part.s.every(([y, x]) => player.b[r + y]?.[c + x] === null)) return null;
  const b = player.b.map((row) => row.slice());
  const parts = player.parts.slice();
  parts[i] = null;
  for (const [y, x] of part.s) b[r + y][c + x] = part.c;
  const rows = [],
    cols = [],
    erased = [];
  for (let j = 0; j < 8; j++) {
    if (b[j].every(Boolean)) rows.push(j);
    if (b.every((row) => row[j])) cols.push(j);
  }
  const n = rows.length + cols.length;
  const combo = n ? player.combo + 1 : 0;
  if (n)
    b.forEach((row, y) =>
      row.forEach((_, x) => {
        if (rows.includes(y) || cols.includes(x)) {
          b[y][x] = null;
          erased.push(y * 8 + x);
        }
      }),
    );
  const gain = part.s.length * 10 + Math.round(100 * n * (1 + Math.min(6, combo - 1) * 0.14));
  return {
    player: { b, parts, combo },
    fx: { i, r, c, rows, cols, n, gain, erased },
  };
}

function miniBoard(canvas, b) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.clearRect(0, 0, 192, 192);
  for (let y = 0; y < 8; y++)
    for (let x = 0; x < 8; x++) {
      if (b[y][x]) paintGem(ctx, b[y][x], 24 * x + 1, 24 * y + 1, 22);
      else {
        ctx.fillStyle = '#19314f';
        ctx.fillRect(24 * x + 2, 24 * y + 2, 20, 20);
      }
    }
}

export function duel(host, { home, settings, closeSettings, reduced }) {
  const room = document.createElement('section');
  room.className = 'duel';
  host.replaceChildren(room);
  const find = (s) => room.querySelector(s);
  const el = (id) => find('#duel-' + id);
  const btn = (id) => find(`[data-duel="${id}"]`);
  const set = (id, value) => {
    const node = el(id);
    if (node && node.textContent !== String(value)) node.textContent = String(value);
  };
  const audio = (kind, combo = 1, lines = 1) => {
    if (document.hidden) return;
    sound.play(kind, combo, lines);
    sound.buzz(kind);
  };
  let disposed = false;
  let screen, sheet, focusBefore;
  let tab = 'ranked',
    humanOnly = false,
    wait = 8,
    aiAt = 0,
    invite,
    supportsRooms = false,
    starting = false;
  // A shared invite only fills the form. The visitor still has to join.
  let requestedCode = takeInvite();
  try {
    humanOnly = localStorage.getItem(humanOnlyKey) === 'true';
  } catch {}
  let profile,
    match,
    final,
    rematch,
    board,
    projected,
    pending = [];
  let socket,
    online = false,
    retryTimer,
    attempts = 0,
    blocked = '',
    sentPing = 0,
    lastPacket = 0;
  let serverOffset = Date.now() - performance.now(),
    queueSince = 0,
    resuming = resumeDuel(),
    waitUntil = 0;
  let message = '',
    messageUntil = 0,
    cancelling = false,
    abandoning = false,
    sessionTick = 0;
  let lowMotion = reduced(),
    errorUntil = 0,
    submitLock = 0;
  const now = () => performance.now() + serverOffset;
  const touchable = () =>
    online &&
    match &&
    match.me.connected &&
    !resuming &&
    !sheet &&
    !host.inert &&
    !abandoning &&
    now() >= match.start &&
    now() < match.end &&
    !document.hidden;

  function screenView(key, html) {
    board?.destroy();
    board = null;
    sheet = focusBefore = null;
    screen = room.dataset.screen = key;
    room.dataset.result = final?.result || '';
    room.dataset.kind = match?.kind || final?.kind || '';
    room.dataset.reduced = String(lowMotion);
    room.innerHTML = `<div class="duel-content">${html}</div><div class="duel-toast" role="status" hidden></div>`;
    updateNetwork();
  }

  function showLobby() {
    match = final = rematch = null;
    if (invite) markSession(false);
    invite = null;
    starting = false;
    cancelling = false;
    delete document.body.dataset.heat;
    pending = [];
    queueSince = aiAt = 0;
    screenView('lobby', lobby(profile, humanOnly, tab, wait));
    if (requestedCode && online && supportsRooms && !resuming) {
      showInvite(requestedCode);
      requestedCode = null;
    }
  }

  function showHistory(name) {
    tab = name;
    for (const key of Object.keys(modes)) btn(key).setAttribute('aria-pressed', String(key === tab));
    el('history').dataset.tab = tab;
    el('history').innerHTML = historyView(profile, tab);
  }

  function showInvite(code = '') {
    dialog(
      '好友對戰',
      `<div class="duel-friend">
      ${action('host', '建立房間', 'users', 'primary')}
      <div class="duel-divider">或輸入好友房號</div>
      <form>
        <input id="duel-join-code" aria-label="六位房號" placeholder="六位房號" value="${code}" inputmode="numeric" maxlength="6" autocomplete="off" enterkeyhint="go"/>
        <p id="duel-join-hint" role="status">加入後即開始，好友對戰不計段位。</p>
        <button data-duel="join" class="secondary">加入房間</button>
      </form></div>`,
    );
    updateNetwork();
    if (code) btn('join').focus({ preventScroll: true });
  }

  function handleInvite() {
    if (screen !== 'lobby' || starting || resuming || !inviteCode()) return;
    requestedCode = takeInvite();
    if (online && supportsRooms) {
      showInvite(requestedCode);
      requestedCode = null;
    }
  }

  function request(type, payload) {
    if (online && !starting && !resuming && send(type, payload)) {
      starting = true;
      updateNetwork();
    }
  }

  function submit(e) {
    e.preventDefault();
    const input = el('join-code');
    if (!input) return saveName(e);
    const code = input.value.normalize('NFKC').trim();
    if (!/^[1-9]\d{5}$/.test(code)) return set('join-hint', '請輸入 6 位數字房號。');
    request('join', { code });
  }

  async function copyInvite() {
    const current = invite;
    if (!current) return;
    try {
      const link = new URL(location.pathname, location.origin);
      link.hash = 'room=' + current.code;
      await navigator.clipboard.writeText(link.href);
      if (invite === current && !disposed) toast('已複製連結，傳給一位好友即可');
    } catch {
      if (invite === current && !disposed) toast('無法自動複製，請把六位房號告訴好友');
    }
  }

  function toast(message) {
    const node = find('.duel-toast');
    node.hidden = false;
    node.textContent = message;
    errorUntil = performance.now() + 2600;
  }

  function closeSheet() {
    if (!sheet) return;
    sheet.remove();
    sheet = null;
    find('.duel-content').inert = false;
    focusBefore?.focus?.({ preventScroll: true });
    focusBefore = null;
    tick();
  }

  function dialog(title, content) {
    if (sheet) closeSheet();
    focusBefore = document.activeElement;
    sheet = document.createElement('div');
    sheet.className = 'duel-shade';
    sheet.innerHTML = `<div role="dialog" aria-modal="true" aria-labelledby="duel-dialog-heading" class="duel-dialog panel">
      <div><h2 id="duel-dialog-heading">${title}</h2>${tool('close', '關閉', 'close')}</div>
      ${content}
    </div>`;
    room.append(sheet);
    find('.duel-content').inert = true;
    (el('name') || btn('close')).focus({ preventScroll: true });
    board?.setDisabled(true);
  }

  function showQuit() {
    dialog(
      '要離開對戰嗎？',
      `<p>離開會判負。對戰倒數仍在進行。</p>
      ${action('continue', '繼續對戰', 'play', 'primary')}
      ${action('leave', online ? '認輸' : '放棄並返回主選單', '', 'duel-link')}`,
    );
  }

  function rename() {
    dialog(
      '變更暱稱',
      `<form>
      <input id="duel-name" value="${text(profile.name)}" maxlength="24" autocomplete="off" autocorrect="off" spellcheck="false" aria-label="競技暱稱" enterkeyhint="done">
      <p id="duel-name-hint" role="status">1 到 12 個字，可用文字、數字、空格、底線或減號。</p>
      <button data-duel="saveName" class="primary">儲存暱稱</button></form>`,
    );
    el('name').select();
  }

  function saveName(e) {
    e.preventDefault();
    if (!el('name')) return;
    const name = el('name').value.normalize('NFC').trim().replace(/ +/g, ' ');
    if (!online) return set('name-hint', '連線中斷，請稍後再試。');
    if (!/^[\p{L}\p{N} _-]{1,12}$/u.test(name) || !/[\p{L}\p{N}]/u.test(name))
      return set('name-hint', '請輸入 1 到 12 個字，至少含一個文字或數字。');
    if (send('rename', { name })) btn('saveName').disabled = true;
  }

  function announce(value, duration = 1250) {
    message = value;
    messageUntil = performance.now() + duration;
  }

  function syncBoard() {
    projected = match.me;
    for (const move of pending) {
      const preview = project(projected, move);
      if (!preview) break;
      projected = preview.player;
    }
    const event = match.event;
    const rise = event?.type === 'rise' && event.who === 'me';
    board.update(projected, rise ? { rise: event.risen, erased: event.erased } : undefined);
  }

  function onMove(i, r, c) {
    if (!touchable()) return false;
    const move = { id: match.id, seq: match.me.moves + pending.length + 1, i, r, c, rises: match.me.rises };
    const preview = project(projected, move);
    if (!preview || !send('move', move)) return false;
    pending.push(move);
    projected = preview.player;
    board.update(projected, preview.fx);
    audio('drop');
    if (preview.fx.n) audio('clear', projected.combo, preview.fx.n);
    return true;
  }

  function fly(event) {
    const grid = find('.be-grid'),
      target = el('mini');
    if (!grid || !target.animate || lowMotion || document.hidden) return;
    const origin = room.getBoundingClientRect();
    const from = grid.getBoundingClientRect(),
      to = target.getBoundingClientRect();
    const dx = to.left + to.width / 2 - origin.left;
    const dy = to.top + to.height / 2 - origin.top;
    for (let i = 0; i < Math.min(event.attack, 4); i++) {
      const shot = document.createElement('i');
      shot.className = 'duel-shot';
      room.append(shot);
      const x = from.left + (from.width * (event.c + 0.5)) / 8 - origin.left;
      const y = from.top + (from.height * (event.r + 0.5)) / 8 - origin.top;
      const frames = [
        [x, y, 0.45, 0],
        [x + (dx - x) * 0.2 + 16 * i, y + (dy - y) * 0.35, 1, 0.92],
        [dx, dy, 1, 1],
        [dx, dy, 2.5, 0],
      ].map(([a, b, s, opacity]) => ({ transform: `translate3d(${a}px,${b}px,0) scale(${s})`, opacity }));
      const animation = shot.animate(frames, { duration: 420, delay: i * 45, easing: 'ease-out' });
      animation.onfinish = animation.oncancel = () => shot.remove();
    }
    target.animate(
      [{ filter: 'brightness(1)' }, { filter: 'brightness(1.7)' }, { filter: 'brightness(1)' }],
      { duration: 190, delay: 270 },
    );
  }

  function effects(event) {
    if (!event) return;
    if (event.type === 'overtime') {
      announce('同分，進入延長賽', 2200);
      audio('match');
    }
    if (event.who === 'me') {
      if (event.type === 'rise') {
        audio('rise');
        announce(`障礙升起 ${event.risen} 列`);
      }
      if (event.attack) {
        fly(event);
        audio('attack');
        announce(`送出 ${event.attack} 列`);
      }
      if (event.cancelled) {
        audio('defend');
        if (!lowMotion) {
          el('warning').animate?.(
            [
              { boxShadow: 'inset 0 0 0 1px #9af9ffcc', backgroundColor: '#489a9f6e' },
              { boxShadow: 'inset 0 0 0 1px #9af9ff00', backgroundColor: 'transparent' },
            ],
            { duration: 510, easing: 'ease-out' },
          );
        }
        announce(`抵銷 ${event.cancelled} 列` + (event.attack ? `　送出 ${event.attack} 列` : ''));
      }
    } else if (event.attack) {
      audio('alarm');
    } else if (event.cancelled) {
      announce(`${match.op.ai ? '電腦' : '對手'}抵銷了 ${event.cancelled} 列`);
    } else if (event.type === 'resume') {
      announce('對手已回來');
    }
  }

  function receiveState(data) {
    const opening = match?.id !== data.id || screen !== 'match';
    const before = match;
    match = data;
    starting = false;
    invite = null;
    requestedCode = null;
    final = rematch = null;
    resuming = abandoning = cancelling = false;
    submitLock = 0;
    if (opening) {
      pending = [];
      message = '';
      messageUntil = 0;
      screenView('match', matchView(data));
      board = new Board(find('.duel-stage'), {
        onMove,
        onPick: () => sound.play('pick'),
        onCancel: () => sound.play('return'),
        onPreview: () => {
          if (board && touchable()) displayMatch();
        },
        reduced: lowMotion,
      });
      markSession(true);
      audio('match');
    }
    const { me, op, event } = data;
    pending = pending.filter((move) => move.seq > me.moves && move.rises === me.rises);
    if (opening || !event || event.who === 'me') syncBoard();
    if (opening || !event || event.who === 'op') miniBoard(el('mini'), op.b);
    el('op').dataset.connected = String(op.connected);
    set('score', num(me.score));
    set('attack', me.attack);
    set('blocked', me.cancelled);
    set('op-score', num(op.score));
    set('op-attack', op.attack);
    if (op.ai) set('op-blocked', op.cancelled);
    document.body.dataset.heat = me.combo >= 8 ? '2' : me.combo >= 4 ? '1' : '0';
    if (!opening && me.score !== before.me.score && !lowMotion) {
      el('score').animate?.([{ transform: 'scale(1.1)' }, { transform: 'scale(1)' }], { duration: 180 });
    }
    effects(event);
    tick();
  }

  function receiveResult(data) {
    send('ack', { id: data.id });
    if (final?.id === data.id) return;
    closeSettings?.();
    markSession(false);
    profile = data.profile;
    tab = data.kind || 'ranked';
    starting = false;
    invite = null;
    match = null;
    final = data;
    resuming = abandoning = false;
    submitLock = 0;
    rematch = { until: data.now + 45_000, me: false, op: false };
    delete document.body.dataset.heat;
    screenView('result', resultView(data));
    audio(data.result === 'win' ? 'win' : data.result === 'loss' ? 'lose' : 'match');
    tick();
  }

  function queue() {
    if (!online || resuming || starting || !send('queue', queueOptions())) return;
    final = rematch = null;
    cancelling = false;
    queueSince = aiAt = 0;
    screenView('queue', search(profile, humanOnly || !wait));
    tick();
  }

  function queueOptions() {
    return wait ? { allowAI: !humanOnly } : {};
  }

  function updateNetwork() {
    room.dataset.online = String(online);
    if (screen === 'lobby') {
      const status =
        {
          invalid_token: '登入已失效，請建立新玩家',
          replaced: '已在另一個分頁登入',
        }[blocked] || (online ? (resuming ? '恢復對戰中' : '已連線') : attempts ? '暫時無法連線' : '連線中…');
      set('net', status);
      const busy = !online || resuming || !profile || starting;
      btn('queue').disabled = btn('rename').disabled = busy;
      btn('train').disabled = busy || !wait;
      btn('invite').disabled = busy || !supportsRooms;
      btn('humanOnly').disabled = !wait || starting;
      if (btn('host')) btn('host').disabled = btn('join').disabled = busy || !supportsRooms;
      btn('retry').hidden = online || !(attempts || blocked);
      btn('retry').textContent = blocked === 'invalid_token' ? '建立玩家' : '重新連線';
      if (btn('saveName')) btn('saveName').disabled = !online;
    } else if (match) {
      board?.setDisabled(!touchable());
    }
  }

  function displayMatch() {
    const time = now();
    const remaining = Math.max(0, Math.ceil((match.end - Math.max(time, match.start)) / 1000));
    const count = Math.ceil((match.start - time) / 1000);
    const { me, op } = match;
    const syncing = !online || resuming;
    const alert = !syncing && me.pending[0];
    const warning = el('warning');
    const countdown = el('countdown');
    board.setDisabled(!touchable());
    countdown.hidden = count <= 0 || !online || resuming;
    if (!countdown.hidden) set('countdown', count);
    set('clock', (match.overtime ? '延長 ' : '') + clock(remaining));
    el('clock').classList.toggle('urgent', remaining <= 10);
    if (!op.ai)
      set(
        'op-status',
        syncing
          ? '同步中'
          : op.connected
            ? '在線'
            : `離線 ${Math.max(0, Math.ceil((op.reconnectUntil - time) / 1000))}`,
      );
    let notice = me.combo >= 2 ? `連擊 × ${me.combo}` : '雙消以上可攻擊';
    if (message && messageUntil > performance.now()) notice = message;
    if (!remaining) notice = '確認結果中…';
    if (count > 0)
      notice = op.ai
        ? '電腦練習 · 不計段位'
        : (match.kind === 'friend' ? '好友　' : '對手　') + op.name + ' · ' + op.rank;
    const rows = me.pending.reduce((sum, item) => sum + item.rows, 0);
    if (alert) {
      notice = `來襲 ${rows} 列`;
      if (message.startsWith('抵銷') && messageUntil > performance.now())
        notice = message.split('　')[0] + ' · ' + notice;
      set('arrival', Math.max(0, (alert.at - time) / 1000).toFixed(1) + ' 秒');
      const proportion = Math.max(0, Math.min(1, (alert.at - time) / 4000));
      warning.style.setProperty('--remaining', proportion.toFixed(3));
      if (el('gaps').dataset.gap !== String(alert.gap)) {
        el('gaps').dataset.gap = alert.gap;
        [...el('gaps').children].forEach((node, index) =>
          node.classList.toggle('empty', index >= alert.gap && index < alert.gap + 3),
        );
      }
    } else {
      set('arrival', '');
    }
    warning.classList.toggle('alert', !!alert);
    // Keep the warning timer and gap visible. Don't promise an exchange
    // while an earlier move is still awaiting confirmation.
    const preview = !pending.length && touchable() && board.preview?.n;
    if (preview) {
      const { attack, cancelled } = planAttack(preview, me.combo + 1, rows);
      notice = cancelled
        ? `可擋 ${cancelled}/${rows} 列` + (attack ? ` · 送 ${attack} 列` : '')
        : attack
          ? `${preview} 線 · 可送 ${attack} 列`
          : '可消 1 線';
    }
    warning.classList.toggle('preview', !!preview);
    el('gaps').hidden = !alert;
    if (abandoning) notice = '確認認輸中…';
    if (syncing) notice = '連線中斷，正在重連…';
    const signal = syncing
      ? 'refresh'
      : alert || notice.startsWith('抵銷')
        ? 'shield'
        : preview > 1
          ? 'attack'
          : 'arena';
    if (el('signal').dataset.icon !== signal) {
      el('signal').dataset.icon = signal;
      el('signal').innerHTML = icon(signal, 16);
    }
    set('notice', notice);
    if (performance.now() - sessionTick > 8000) {
      markSession(true);
      sessionTick = performance.now();
    }
  }

  function displayResult() {
    if (final.op.ai) {
      btn('rematch').disabled = !online || starting;
      btn('requeue').disabled = !online || starting;
      const adjustment = final.profile.practice.rating - final.op.rating;
      const msg =
        adjustment > 0 ? '下局電腦會加快節奏' : adjustment < 0 ? '下局電腦會放慢節奏' : '下局維持目前強度';
      set('rematch-msg', online ? msg : '正在重新連線…');
      return;
    }
    const seconds = Math.max(0, Math.ceil((rematch.until - now()) / 1000));
    const invalid = !online || !seconds || rematch.unavailable;
    btn('rematch').disabled = invalid || rematch.me || submitLock > performance.now();
    btn('requeue').disabled = !online;
    set(
      'rematch-msg',
      !online
        ? '正在重新連線…'
        : rematch.unavailable
          ? '對手已離開'
          : !seconds
            ? '再戰邀請已結束'
            : rematch.me
              ? `等待對手同意　${seconds} 秒`
              : rematch.op
                ? `對手邀請再戰　${seconds} 秒`
                : `${seconds} 秒內可邀請再戰`,
    );
  }

  function motionChange() {
    if (lowMotion !== reduced()) {
      lowMotion = reduced();
      room.dataset.reduced = String(lowMotion);
      board?.setReduced(lowMotion);
      if (lowMotion) room.querySelectorAll('.duel-shot').forEach((node) => node.remove());
    }
  }

  function tick() {
    if (disposed) return;
    const stamp = performance.now();
    if (stamp >= errorUntil && errorUntil) {
      find('.duel-toast').hidden = true;
      errorUntil = 0;
    }
    if (online && resuming && stamp > waitUntil) {
      markSession(false);
      resuming = false;
      showLobby();
      toast('找不到進行中的對戰');
    }
    if (screen === 'queue') {
      const elapsed = queueSince ? Math.max(0, Math.floor((now() - queueSince) / 1000)) : 0;
      set('elapsed', clock(elapsed));
      const info = aiAt
        ? now() < aiAt
          ? `再等 ${Math.ceil((aiAt - now()) / 1000)} 秒，無真人時由電腦補位`
          : '正在確認對手…'
        : elapsed >= 60
          ? '已開放所有段位，等待其他玩家加入'
          : elapsed >= 10
            ? '正在擴大積分範圍'
            : '優先配對實力相近的玩家';
      set('search-info', !online ? '連線中斷，重連後繼續搜尋' : cancelling ? '取消搜尋中…' : info);
    }
    if (screen === 'room' && invite) {
      const seconds = Math.max(0, Math.ceil((invite.until - now()) / 1000));
      set(
        'room-time',
        !online || resuming ? '重新連線中…' : cancelling ? '關閉中…' : `等待好友加入　${clock(seconds)}`,
      );
      btn('copy').disabled = !online || !seconds || resuming || cancelling;
      if (performance.now() - sessionTick > 8000) {
        markSession(true);
        sessionTick = performance.now();
      }
    }
    if (screen === 'match') displayMatch();
    if (screen === 'result') displayResult();
    if (!socket || document.hidden) return;
    if (stamp - lastPacket > (online ? 12500 : 16000)) offline();
    else if (online && (!sentPing || stamp - sentPing > 5000)) ping();
  }

  function send(type, payload = {}) {
    if (!socket || socket.readyState !== WebSocket.OPEN) return false;
    try {
      socket.send(JSON.stringify({ type, ...payload }));
      return true;
    } catch {
      offline();
      return false;
    }
  }

  function ping() {
    sentPing = performance.now();
    send('ping');
  }

  function fail(code) {
    starting = false;
    updateNetwork();
    if (code === 'room_expired' && screen === 'room') {
      showLobby();
      toast('房間已到期，請重新建立');
      return;
    }
    if (el('join-hint') && ['invalid_room', 'host_offline', 'rate', 'server_busy'].includes(code)) {
      set(
        'join-hint',
        {
          invalid_room: '找不到房間，請確認房號或請好友重開。',
          host_offline: '房主正在重連，請稍後再試。',
          rate: '請稍等一秒再試。',
          server_busy: '目前房間已滿，請稍後再試。',
        }[code],
      );
      return;
    }
    if (code === 'replaced' || code === 'invalid_token') {
      blocked = code;
      markSession(false);
      profile = null;
      resuming = false;
      offline();
      showLobby();
      return;
    }
    if (code === 'invalid_name') {
      set('name-hint', '暱稱格式不正確，請換一個。');
      if (btn('saveName')) btn('saveName').disabled = false;
      return;
    }
    if (code === 'opponent_left' || code === 'expired') {
      if (rematch) rematch.unavailable = true;
      return;
    }
    if (code === 'in_match') return;
    if (code === 'board_changed' && match) {
      // The rise snapshot already discarded the outdated predictions.
      // Preserve any newer input the player made on the refreshed board.
      announce('障礙已升起，請重新放置', 1800);
      return;
    }
    if (match) {
      abandoning = false;
      pending = [];
      announce('局面已變更，請重新放置');
    } else {
      if (screen === 'queue') showLobby();
      if (btn('saveName')) btn('saveName').disabled = false;
      toast(
        { rate: '操作太快，請稍後再試。', server_busy: '競技伺服器忙碌中，請稍後再試。' }[code] ||
          '操作未完成，請再試一次。',
      );
    }
  }

  function receive(data) {
    lastPacket = performance.now();
    // Only reset the monotonic clock on a fresh sync or delivery of a timed
    // screen. The previous result may be replayed long after its timestamp.
    if (
      data.type === 'pong' ||
      data.type === 'room' ||
      data.type === 'queued' ||
      (data.type === 'state' && (resuming || data.id !== match?.id))
    ) {
      const latency = data.type === 'pong' ? Math.min(250, (lastPacket - sentPing) / 2) : 0;
      serverOffset = data.now + latency - lastPacket;
    }
    if (data.type === 'hello') {
      online = true;
      attempts = 0;
      identity = {
        token: data.token,
        proof: data.proof || (identity?.token === data.token ? identity.proof : undefined),
      };
      const durable = saveToken(identity);
      profile = data.profile;
      wait = Number(data.computerWait || 0) / 1000;
      supportsRooms = !!data.rooms;
      if (match || invite || resuming) {
        resuming = true;
        waitUntil = lastPacket + 3000;
      }
      if (screen === 'lobby' && sheet && !resuming) {
        // Keep a rules sheet or unfinished name edit open across a reconnect.
        find('.duel-content').innerHTML = lobby(profile, humanOnly, tab, wait);
        focusBefore = btn(el('name') ? 'rename' : el('join-code') ? 'invite' : 'rules');
      } else if (screen === 'lobby') showLobby();
      else if (screen === 'queue') send('queue', queueOptions());
      updateNetwork();
      if (!durable) toast('瀏覽器未開放儲存，重載後可能失去競技身分。');
      ping();
      return;
    }
    if (identity && data.proof) {
      identity.proof = data.proof;
      saveToken(identity);
    }
    switch (data.type) {
      case 'profile':
        profile = data.profile;
        if (screen === 'lobby') showLobby();
        break;
      case 'queued':
        if (screen === 'queue') {
          queueSince = data.since;
          aiAt = data.aiAt || 0;
          tick();
        }
        break;
      case 'room':
        invite = data;
        resuming = starting = cancelling = false;
        markSession(true);
        screenView('room', roomView(data.code));
        tick();
        break;
      case 'cancelled':
        if ((screen === 'queue' || screen === 'room') && cancelling) showLobby();
        break;
      case 'state':
        receiveState(data);
        break;
      case 'result':
        receiveResult(data);
        break;
      case 'rematch':
        if (final?.id === data.id) rematch = data;
        break;
      case 'error':
        fail(data.code);
        break;
    }
  }

  let identity = readToken();

  function connect() {
    clearTimeout(retryTimer);
    if (disposed || blocked || document.hidden || socket) return;
    if (navigator.onLine === false) return offline();
    lastPacket = performance.now();
    identity = readToken();
    let ws;
    try {
      ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/arena`);
    } catch {
      offline();
      return;
    }
    socket = ws;
    ws.onopen = () => {
      if (ws === socket) send('hello', identity || {});
    };
    ws.onmessage = (event) => {
      if (ws !== socket || disposed) return;
      let data;
      try {
        data = JSON.parse(event.data);
      } catch {
        return;
      }
      if (data && typeof data === 'object') receive(data);
    };
    ws.onclose = (event) => {
      if (ws !== socket || disposed) return;
      if (event.code === 4001) fail('replaced');
      else offline();
    };
    updateNetwork();
  }

  function offline() {
    clearTimeout(retryTimer);
    const old = socket;
    socket = null;
    if (old) {
      old.onopen = old.onmessage = old.onclose = null;
      old.close();
    }
    online = false;
    starting = false;
    if (disposed) return;
    if (match) {
      pending = [];
      board.update(match.me);
      resuming = true;
      abandoning = false;
    }
    queueSince = aiAt = 0;
    if ((screen === 'queue' || screen === 'room') && cancelling) showLobby();
    if (!blocked) {
      attempts++;
      retryTimer = setTimeout(connect, Math.min(5000, 300 * 2 ** Math.min(attempts - 1, 5)));
    }
    updateNetwork();
  }

  function resume() {
    if (document.hidden) {
      board?.cancel();
      if (match) markSession(true);
      return;
    }
    if (socket && performance.now() - lastPacket > 10_000) offline();
    if (!socket) connect();
    else if (online) ping();
    tick();
  }

  function click(e) {
    if (e.target === sheet) return closeSheet();
    const button = e.target.closest('[data-duel]');
    if (!button || button.disabled) return;
    switch (button.dataset.duel) {
      case 'home':
        markSession(false);
        home();
        break;
      case 'rules':
        dialog('對戰規則', rules());
        break;
      case 'rename':
        rename();
        break;
      case 'humanOnly':
        humanOnly = !humanOnly;
        try {
          localStorage.setItem(humanOnlyKey, String(humanOnly));
        } catch {}
        button.setAttribute('aria-checked', String(humanOnly));
        set('policy', policy(humanOnly, wait));
        break;
      case 'ranked':
      case 'friend':
      case 'practice':
        showHistory(button.dataset.duel);
        break;
      case 'invite':
        showInvite();
        break;
      case 'host':
        request('host');
        break;
      case 'copy':
        copyInvite();
        break;
      case 'train':
        request('practice');
        break;
      case 'retry':
        if (blocked === 'invalid_token') saveToken(null);
        blocked = '';
        attempts = 0;
        connect();
        updateNetwork();
        break;
      case 'queue':
      case 'requeue':
        queue();
        break;
      case 'cancel':
        // A match may have started in flight. Wait for the authority's reply.
        if (online && send('cancel')) {
          cancelling = true;
          button.disabled = true;
        } else showLobby();
        break;
      case 'quit':
        showQuit();
        break;
      case 'continue':
      case 'close':
        closeSheet();
        break;
      case 'settings':
        settings();
        break;
      case 'leave':
        if (online && send('leave', { id: match.id })) {
          abandoning = true;
          closeSheet();
        } else {
          markSession(false);
          home();
        }
        break;
      case 'rematch':
        if (final.op.ai) {
          request('practice');
          displayResult();
          break;
        }
        if (send('rematch', { id: final.id })) {
          submitLock = performance.now() + 2000;
          button.disabled = true;
        }
        break;
      case 'lobby':
        if (online) send('leave');
        showLobby();
        break;
    }
  }

  function keydown(e) {
    if (!sheet) return;
    if (e.key === 'Escape') {
      e.stopPropagation();
      closeSheet();
    } else if (e.key === 'Tab') {
      const controls = sheet.querySelectorAll('input, button:not(:disabled)');
      const first = controls[0],
        last = controls[controls.length - 1];
      if (document.activeElement === (e.shiftKey ? first : last)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      }
    }
  }

  showLobby();
  room.addEventListener('click', click);
  room.addEventListener('submit', submit);
  room.addEventListener('keydown', keydown);
  window.addEventListener('online', resume);
  window.addEventListener('offline', offline);
  window.addEventListener('pageshow', resume);
  window.addEventListener('pagehide', offline);
  window.addEventListener('hashchange', handleInvite);
  document.addEventListener('visibilitychange', resume);
  document.addEventListener('gamefx', motionChange);
  const timer = setInterval(tick, 100);
  connect();

  return () => {
    disposed = true;
    clearInterval(timer);
    if (online && (screen === 'queue' || screen === 'room')) send('cancel');
    if (online && screen === 'result') send('leave');
    offline();
    window.removeEventListener('online', resume);
    window.removeEventListener('offline', offline);
    window.removeEventListener('pageshow', resume);
    window.removeEventListener('pagehide', offline);
    window.removeEventListener('hashchange', handleInvite);
    document.removeEventListener('visibilitychange', resume);
    document.removeEventListener('gamefx', motionChange);
    delete document.body.dataset.heat;
    board?.destroy();
    room.remove();
  };
}

import { Board, gem } from './board.js';
import { icon } from './icons.js';
import { sound } from './sound.js';
import {
  createGame,
  place,
  risePush,
  settle,
  best,
  saveProfile,
  campaignHint,
  runDef,
  runSlots,
  xpNeed,
  chargeNeed,
  pickRun,
  earnedModeXP,
  modeXPCap,
} from './solo.js';

const $ = (id) => document.getElementById(id);
const fmt = new Intl.NumberFormat('zh-TW');
const num = (n) => fmt.format(n);
const endReason = { stuck: '沒有可放置的方塊', limit: '步數已用完', top: '方塊升到頂端', win: '挑戰成功' };
const label = (n, t) => `<div><small>${t}</small><b>${num(n)}</b></div>`;
const notify = (name, combo, n) => {
  sound.play(name, combo, n);
  sound.buzz(name);
};
const write = (id, text) => {
  if ($(id).textContent !== String(text)) $(id).textContent = text;
};

export function playSolo(host, mode, level, ui) {
  const { title, index, profile, settings, tool, bar, progress, badge, hide, modal, reduced, again, quit } =
    ui;
  const g = createGame(mode, profile(), level);
  const evo = mode === 'evolution',
    speed = mode === 'speed',
    puzzle = mode === 'campaign';
  const high = puzzle ? profile().campaignBest[level] || 0 : best(profile(), mode);
  let active = true,
    paused = false,
    remaining = g.riseMs,
    lastTick = performance.now(),
    clock = 0;
  let resultTimer,
    flashTimer,
    pulse,
    warning = false;
  host.innerHTML = `<section class="playing">
  <header class="row">
   ${tool('pause', '暫停遊戲')}
   <h2>${icon(mode, 23)}${puzzle ? '第 ' + level + ' 關' : title}</h2>
   ${puzzle ? tool('hint', '提示') : tool('options', '設定', 'settings')}
  </header>
  <div class="scoreboard">
   <div><small>${icon('crown', 17)}${puzzle ? '本關最佳' : '最佳'}</small><b id="high"></b></div>
   <div class="score"><small>得分</small><strong id="score">0</strong></div>
   <div><small>連擊</small><b id="combo">× 0</b></div>
  </div>
  <div id="status" class="panel"></div>
  <div id="table"></div>
  <div id="note" role="status"></div>
 </section>`;
  const board = new Board($('table'), {
    onPick: () => notify('pick'),
    onMove: move,
    onCancel: () => sound.play('return'),
    reduced: reduced(),
  });
  const bind = (key, fn) => (host.querySelector('[data-action="' + key + '"]').onclick = fn);
  bind('pause', () => pause());
  if (puzzle) bind('hint', hint);
  else bind('options', () => pause(true));
  function note(text, ms = 0) {
    clearTimeout(flashTimer);
    write('note', text);
    if (ms)
      flashTimer = setTimeout(() => {
        if (active) defaultNote();
      }, ms);
  }
  function defaultNote() {
    if (g.ended) return;
    if (puzzle) {
      const tips = {
        targets: '消除有星號的方塊',
        cross: '同一手消除橫線與直線',
        burst: '同一手消除兩線以上',
        chain: '連續兩手都有消除',
        empty: '把棋盤上的所有方塊清空',
      };
      note((!g.condition && tips[g.kind]) || '點燈泡可查看下一步');
    } else if (evo) {
      const room = modeXPCap - profile().evoXP;
      note(
        !room
          ? '進化等級已滿　·　技能熟練度持續累積'
          : earnedModeXP(g)
            ? '本局進化經驗　+' + num(Math.min(room, earnedModeXP(g))) + ' EXP'
            : '每 200 分獲得 1 點進化經驗',
      );
    } else if (g.b[0].some(Boolean)) note('頂排有方塊，升列前請先清空');
    else if (g.challengeRound === g.round && !g.challengeWon) note('突發挑戰　本輪消線 +450');
    else if (!g.moves) note('拖曳方塊，填滿橫線或直線');
    else note('已消除 ' + num(g.lines) + ' 線　·　上升 ' + num(g.riseCount) + ' 列');
  }
  function render(fx) {
    board.update(g, fx);
    document.body.dataset.heat = String(g.combo >= 8 ? 2 : g.combo >= 4 ? 1 : 0);
    write('high', num(Math.max(g.score, high)));
    write('score', num(g.score));
    $('high').toggleAttribute('data-long', Math.max(g.score, high) >= 100000);
    $('score').toggleAttribute('data-long', g.score >= 100000);
    write('combo', '× ' + g.combo);
    if (fx?.gain && !reduced()) {
      pulse?.cancel();
      pulse = $('score').animate(
        [
          { transform: 'scale(.98)' },
          { transform: 'scale(1.11)', color: '#ffdc89', offset: 0.3 },
          { transform: 'scale(1)' },
        ],
        { duration: 255 },
      );
    }
    const status = $('status');
    if (puzzle) {
      status.innerHTML = `<div class="row goal">${icon('star', 22)}<b>${g.objective}</b><small>剩 ${g.stageLimit - g.stageMoves} 步</small></div>`;
    } else if (evo) {
      const skills = Object.entries(g.runSkills);
      status.innerHTML = `<button id="runInfo" aria-label="查看本局技能"><span class="run-level"><b>Lv. ${g.runLevel}</b>${bar(g.xp, xpNeed(g.runLevel))}</span><span class="powers">${skills.map(([id, v]) => `<span class="power ${fx?.auto?.some((a) => a.id === id) ? 'fired' : ''}">${badge(id)}<b>${v.level}</b>${bar(v.charge, chargeNeed(g, id))}</span>`).join('') || '選取技能'}</span>${icon('info', 18)}</button>`;
      $('runInfo').onclick = () => {
        if (!g.runPending && !g.ended) {
          suspend();
          runInfo(resume);
        }
      };
    } else {
      if (!status.firstChild || fx?.rise)
        status.innerHTML = `<div class="row incoming"><span>${icon(speed ? 'clock' : 'grid', 19)}<b id="countdown"></b></span>
   <div class="next-row" aria-label="下一列預覽">${g.riseNext.map((c) => (c ? gem(c) : '<i></i>')).join('')}</div></div>
   ${bar(g.riseIn, g.riseEvery)}`;
      updateClock();
    }
    defaultNote();
    if (fx?.auto?.length) note(fx.auto.map((a) => runDef(a.id).name).join('、') + ' 發動', 1750);
    if (fx?.challenge) {
      note('挑戰成功　+450', 1700);
      sound.play('skill');
    }
    if (g.ended) finish();
    else if (g.runPending) choice();
  }
  function move(i, r, c) {
    if (!active || paused || g.ended || g.runPending) return;
    const offered = g.challengeRound === g.round && !g.challengeWon;
    const fx = place(g, i, r, c);
    if (!fx) {
      board.cancel();
      sound.play('return');
      return;
    }
    fx.challenge = offered && fx.n > 0;
    if (fx.riseRemoved) {
      fx.n += fx.riseRemoved;
      fx.erased.push(...fx.riseHits);
    }
    sound.play('drop');
    if (fx.n) notify('clear', g.combo, fx.n);
    else sound.buzz('drop');
    if (fx.rise) notify('rise');
    if (fx.auto.length) sound.play('skill');
    render({ ...fx, i, r, c });
  }
  function hint() {
    if (paused || g.ended) return;
    const step = campaignHint(g);
    if (step) {
      board.hint(...step);
      note('使用第 ' + (step[0] + 1) + ' 塊，放在標示位置');
    } else {
      suspend();
      modal(
        `<h2>這一步走不通</h2><p>剩下的方塊已無法完成目標，換個順序再試試。</p>
   <div class="row actions"><button class="secondary" id="stay">返回棋盤</button><button class="primary" id="retry">重試本關</button></div>`,
        resume,
      );
      $('stay').onclick = resume;
      $('retry').onclick = () => {
        bank();
        again(level);
      };
    }
  }
  function updateClock() {
    const left = speed ? Math.max(0, remaining) : g.riseIn;
    write('countdown', speed ? (left / 1000).toFixed(1) + ' 秒升列' : left + ' 手升列');
    $('status').querySelector('.bar i').style.width =
      Math.min(100, (left / (speed ? g.riseMs : g.riseEvery)) * 100) + '%';
    const urgent = left <= (speed ? 3000 : 3);
    $('status').classList.toggle('urgent', urgent);
    if (urgent && !warning) notify('alarm');
    warning = urgent;
  }
  function tick() {
    if (!speed || paused || !active || g.ended || document.hidden) return;
    const now = performance.now(),
      dt = now - lastTick;
    lastTick = now;
    remaining -= dt;
    if (remaining <= 0) {
      const event = risePush(g);
      remaining = g.riseMs;
      if (!event.lost) notify('rise');
      if (event.removed) notify('clear', 1, event.removed);
      render({ rise: !event.lost, n: event.removed, erased: event.hits, gain: event.removed * 100 });
    } else updateClock();
  }
  function suspend() {
    paused = true;
    board.setDisabled(true);
    sound.scene('pause');
  }
  function resume() {
    if (!active || g.ended) return;
    hide();
    paused = false;
    board.setDisabled(false);
    sound.scene(mode);
    lastTick = performance.now();
  }
  function pause(options = false) {
    if (!active || g.ended || g.runPending) return;
    suspend();
    if (options) {
      settings(resume);
      return;
    }
    const back = () => pause();
    modal(
      `<div class="row sheet-head"><h2>已暫停</h2>${tool('close', '繼續遊戲')}</div>
    <div class="stats panel">${label(g.score, '得分')}${label(g.lines, '消除線數')}${label(g.maxCombo, '最高連擊')}</div>
    <div class="stack"><button id="resume" class="primary">${icon('play', 19)}繼續遊戲</button>
    ${evo ? '<button class="secondary" id="skillsNow">本局技能</button>' : ''}
    <button class="secondary" id="prefs">${icon('settings', 19)}設定</button>
    <button class="leave" id="end">結算並離開</button></div>`,
      resume,
    );
    $('resume').onclick = resume;
    $('prefs').onclick = () => settings(back);
    if (evo) $('skillsNow').onclick = () => runInfo(back);
    $('end').onclick = () => finish(true);
  }
  function runInfo(back) {
    modal(
      `<div class="row sheet-head"><h2>本局技能</h2>${tool('close', '關閉')}</div>
  <p class="sub">局內 Lv. ${g.runLevel}　·　${g.xp} / ${xpNeed(g.runLevel)} EXP　·　${Object.keys(g.runSkills).length} / ${runSlots(g.runLevel)} 格</p>
  <div class="stack">${Object.entries(g.runSkills)
    .map(
      ([
        id,
        v,
      ]) => `<div class="offer panel">${badge(id)}<div><div class="row"><b>${runDef(id).name} Lv.${v.level}</b><small>${v.charge}/${chargeNeed(g, id)}</small></div>
  <small>${runDef(id).desc(v.level)}</small>${bar(v.charge, chargeNeed(g, id))}</div></div>`,
    )
    .join('')}</div>
  <p class="sub">放置 +1，消除每線 +2。能量滿且條件符合時自動施放。</p>`,
      back,
    );
  }
  function choice() {
    suspend();
    if (g.runPicks) notify('level');
    const back = () => (g.moves ? finish(true) : quit());
    modal(
      `<div class="choice-head"><small>局內等級　Lv. ${g.runLevel}</small><h2>${g.runPicks ? '進化升級' : '選擇起始技能'}</h2>
  <p class="sub">選取一張，充能完成後自動施放。</p></div>
  <div class="stack cards">${g.runOffers
    .map((id) => {
      const s = runDef(id),
        v = (g.runSkills[id]?.level || 0) + 1;
      return `<button class="panel offer" data-pick="${id}" data-tier="${s.rarity}">${badge(id)}<span><span class="row"><b>${s.name}</b><em>${!s.cost ? '立即生效' : v > 1 ? '升至 Lv.' + v : '新技能'}</em></span><small>${s.desc(v)}</small></span></button>`;
    })
    .join(
      '',
    )}</div><button class="leave wide" id="stopChoice">${g.moves ? '結算並離開' : '返回首頁'}</button>`,
      null,
      'choice',
    );
    $('stopChoice').onclick = back;
    $('overlay')
      .querySelectorAll('[data-pick]')
      .forEach(
        (btn) =>
          (btn.onclick = () => {
            if (!active || !pickRun(g, btn.dataset.pick)) return;
            resume();
            notify('skill');
            render();
            note(runDef(btn.dataset.pick).name + '　已選取', 1300);
          }),
      );
  }
  function bank() {
    const report = settle(profile(), g);
    if (!saveProfile(profile())) ui.toast('無法儲存進度，請匯出單機存檔');
    return report;
  }
  function finish(voluntary = false) {
    if (g.settled) return;
    clearInterval(clock);
    board.setDisabled(true);
    const won = g.reason === 'win',
      record = g.score > high && high > 0;
    const { earned, before, after, unlocked, mastery } = bank();
    const heading = won
      ? '挑戰成功'
      : voluntary
        ? '本局結算'
        : record
          ? '新紀錄！'
          : puzzle
            ? '再試一次'
            : '遊戲結束';
    if (!voluntary) notify(won || record ? 'win' : 'lose');
    sound.scene('pause');
    const show = () => {
      if (!active) return;
      if (evo && after.level > before.level) sound.play('level');
      modal(
        `<div class="mode-banner" style="--pos:${index * 25}%"><small>${puzzle ? '第 ' + level + ' 關' : title}</small><h2>${heading}</h2></div>
    <div class="total"><strong>${num(g.score)}</strong>
    <div>${evo ? '<b>+' + num(earned) + ' EXP</b>　' : ''}${!won && !voluntary ? endReason[g.reason] || '本局結算' : record ? '刷新最佳紀錄' : '最佳 ' + num(Math.max(high, g.score))}</div></div>
    <div class="stats">${label(g.lines, '消除線數')}${label(g.maxCombo, '最高連擊')}${evo ? label(g.used, '技能施放') : puzzle ? label(g.moves, '使用步數') : label(g.riseCount, '上升列數')}</div>
    ${
      evo
        ? `<div class="info-box">${after.level > before.level ? '<b class="level-up">等級提升　Lv. ' + before.level + ' → ' + after.level + '</b>' : ''}${progress(after)}
    ${unlocked.length ? '<b>新技能　' + unlocked.join('、') + '</b>' : ''}
    ${mastery.map((x) => '<small>' + runDef(x.id).name + ' 熟練度提升至 ' + x.level + '</small>').join('')}</div>`
        : ''
    }
    <div class="row actions"><button id="quit" class="secondary">${puzzle ? '關卡地圖' : '返回首頁'}</button>
    <button id="again" class="primary">${puzzle ? (won && level < 300 ? '下一關' : '重試本關') : '再玩一局'}</button></div>`,
        quit,
        'result',
      );
      $('quit').onclick = quit;
      $('again').onclick = () => again(puzzle && won && level < 300 ? level + 1 : level);
    };
    if (voluntary || reduced()) show();
    else resultTimer = setTimeout(show, 440);
  }
  const onVisibility = () => {
    if (document.hidden && !paused) pause();
  };
  const fxChange = () => board.setReduced(reduced());
  const onEscape = (e) => {
    if (e.key === 'Escape' && $('overlay').hidden && !board.pointer && board.selected == null) {
      e.preventDefault();
      e.stopPropagation();
      pause();
    }
  };
  document.addEventListener('visibilitychange', onVisibility);
  document.addEventListener('gamefx', fxChange);
  window.addEventListener('keydown', onEscape, true);
  render();
  lastTick = performance.now();
  if (speed) clock = setInterval(tick, 70);
  return () => {
    active = false;
    clearInterval(clock);
    clearTimeout(resultTimer);
    clearTimeout(flashTimer);
    pulse?.cancel();
    board.destroy();
    document.removeEventListener('visibilitychange', onVisibility);
    document.removeEventListener('gamefx', fxChange);
    window.removeEventListener('keydown', onEscape, true);
  };
}

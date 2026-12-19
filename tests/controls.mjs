// Audit every stage and skill button via DOM activation. Touch, keyboard and
// mouse hit testing are separate suites in ui.mjs, board.mjs and multi-browser.js.
import { chromium, webkit } from 'playwright';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { createService } from '../server/index.js';
import { fresh, modeXPCap, PROFILE_KEY } from '../public/solo.js';
async function testControls() {
  const server = await createService({ ARENA_DB: ':memory:' });
  await new Promise((resolve) => server.server.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + server.server.address().port;
  const results = {
    started: new Date(),
    type: 'DOM button sweep with a fully unlocked, isolated test profile. Includes separate Playwright taps for unavailable arena and history.',
    engines: [],
  };
  try {
    for (const engine of [chromium, webkit]) {
      const browser = await engine.launch();
      try {
        const p = await browser.newPage({
          viewport: { width: 320, height: 568 },
          hasTouch: true,
          isMobile: true,
          reducedMotion: 'reduce',
        });
        const errors = [];
        p.on('pageerror', (e) => errors.push(e.message));
        p.setDefaultTimeout(12000);
        const profile = fresh();
        profile.puzzleUnlocked = 300;
        profile.evoXP = modeXPCap;
        profile.best = 1072461;
        profile.bossStageBest = 75;
        for (const records of Object.values(profile.records))
          records.push({ day: '2025-01-12', score: 1632567, lines: 602 });
        await p.addInitScript(
          ([k, value]) => {
            if (!localStorage.getItem(k)) localStorage.setItem(k, JSON.stringify(value));
            localStorage.setItem(
              'block-evolution-feedback-v40',
              JSON.stringify({ music: 0, sfx: 0, haptic: false }),
            );
          },
          [PROFILE_KEY, profile],
        );
        await p.goto(url);
        await p.locator('.hub').waitFor();
        const audit = await p.evaluate(async () => {
          const { campaignPuzzle, RUN } = await import('./solo.js');
          const found = new Set(),
            dialogs = new Set();
          let clicks = 0,
            stages = 0,
            skills = 0;
          const must = (value, label) => {
            if (!value) throw Error(label);
          };
          const get = (sel) => document.querySelector(sel);
          function press(sel) {
            const btn = get(sel);
            must(btn?.matches('button:enabled') && !btn.closest('[hidden],[inert]'), 'unavailable ' + sel);
            must(btn.getAttribute('aria-label') || btn.textContent.trim(), 'unlabelled ' + sel);
            btn.click();
            if (!get('#overlay').hidden) {
              const modal = get('#overlay [role="dialog"]');
              must(
                modal.getAttribute('aria-labelledby') === 'dialog-title' &&
                  modal.querySelector('#dialog-title')?.innerText,
                'missing dialog title at ' + sel,
              );
              dialogs.add(modal.className);
            }
            clicks++;
            found.add(
              sel.replace(/\[data-stage="\d+"\]/, '[stage]').replace(/\[data-skill="\w+"\]/, '[skill]'),
            );
          }
          const action = (k) => press('[data-action=' + k + ']');
          const mode = (k) => press('[data-mode=' + k + ']');
          function help() {
            action('guide');
            must(get('.lesson'), 'help');
            action('close');
          }
          press('.player');
          help();
          for (const s of RUN) {
            press('[data-skill="' + s.id + '"]');
            must(get('#dialog-title')?.innerText === s.name, 'wrong skill ' + s.id);
            action('close');
            skills++;
          }
          action('home');
          action('records');
          action('settings');
          action('close');
          for (const mode of ['classic', 'evolution', 'campaign', 'boss', 'speed']) {
            press('[data-record=' + mode + ']');
            must(get('.scores strong').textContent === '1,632,567', 'score ' + mode);
            action('close');
          }
          action('home');
          mode('classic');
          must(get('#high').textContent === '1,632,567', 'high score content');
          must(get('#high').scrollWidth <= get('#high').clientWidth + 1, 'high score clipped');
          action('pause');
          action('close');
          action('pause');
          press('#end');
          press('#quit');
          mode('campaign');
          help();
          must(get('[data-action=next]').disabled, 'beyond final page');
          for (let i = 0; i < 9; i++) action('prev');
          must(get('[data-action=prev]').disabled, 'before page 1');
          for (let level = 1; level <= 300; level++) {
            if (level !== 1 && (level - 1) % 30 === 0) action('next');
            press('[data-stage="' + level + '"]');
            must(get('.playing h2').innerText.trim() === '第 ' + level + ' 關', 'title ' + level);
            must(get('.goal b').innerText === campaignPuzzle(level).objective, 'objective ' + level);
            action('hint');
            must(get('#note').textContent.includes('標示位置'), 'opening hint ' + level);
            action('pause');
            press('#end');
            press('#quit');
            must(get('[data-stage="' + level + '"]'), 'map ' + level);
            stages++;
            if (level % 5 === 0) await new Promise(requestAnimationFrame);
          }
          action('home');
          must(document.querySelectorAll('.mode').length === 5, 'home modes');
          return { stages, skills, clicks, actions: [...found], dialogs: [...dialogs] };
        });
        assert.equal(audit.stages, 300);
        assert.equal(audit.skills, 17);
        const tap = (sel) => p.locator(sel).first().tap();
        await tap('nav [data-action=records]');
        await tap('[data-mode=arena]');
        await p.locator('[data-duel=queue]:enabled').waitFor();
        await tap('[data-duel=home]');
        await p.context().setOffline(true);
        await p.evaluate(() => window.dispatchEvent(new Event('offline')));
        await tap('[data-mode=arena]');
        await p.locator('[data-duel=retry]').waitFor();
        assert.ok(await p.locator('[data-duel=queue]').isDisabled());
        await tap('[data-duel=home]');
        await tap('[data-mode=classic]');
        await p.locator('.be-tray button:enabled').first().waitFor();
        await tap('[data-action=pause]');
        await tap('#end');
        await tap('#quit');
        await p.locator('.hub').waitFor();
        assert.deepEqual(errors, []);
        console.log(engine.name(), audit.stages, audit.skills, audit.clicks, 'PASS');
        results.engines.push({
          engine: engine.name(),
          version: browser.version(),
          ...audit,
          historyToArena: true,
          lobbyOfflineToClassic: true,
        });
      } finally {
        await browser.close();
      }
    }
    results.finished = new Date();
    if (process.argv.includes('--record'))
      await writeFile('docs/controls.json', JSON.stringify(results, null, 2) + '\n');
  } finally {
    await server.stop();
  }
}
await testControls();

// V30 reference only. Supply the exact committed source on stdin:
// git show 8bf3a4f:index.html | node tests/solo-sim.mjs test=v30 n=120 out=docs/solo-v30.json
// The digest is checked before evaluating any code. Only the unmodified
// standalone rules script is loaded, never the UI or any external source.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

export async function loadV30() {
  const html = readFileSync(0, 'utf8');
  const hash = createHash('sha256').update(html).digest('hex');
  assert.equal(
    hash,
    '81849ffafe41dc5455a091c6c3f72e1f11f246e2f9af42227abb9e30fd8e17a6',
    'Expected git show 8bf3a4f:index.html on stdin',
  );
  const rules = html.split('<script id="engine">')[1].split('</script>')[0];
  const names = [
    'RUN',
    'SKILLS',
    'hasMove',
    'canRescue',
    'create',
    'pickRun',
    'autoRun',
    'campaignPuzzle',
    'modeXPCap',
    'modeProgress',
    'place',
    'risePush',
    'creditModeXP',
  ];
  const module = rules + '\nexport {' + names.join(',') + '};\n';
  const v = await import('data:text/javascript;base64,' + Buffer.from(module).toString('base64'));

  // The original page handles end-of-game decisions outside its engine.
  // Mirror its check(), showRunChoice(), endDrag() and tickClock() branches.
  function end(g, reason) {
    g.ended = true;
    g.reason = reason;
  }
  function check(g) {
    if (g.runPending || v.hasMove(g)) return;
    // Manual loadouts were already disabled by create() in this version.
    assert.ok(g.mode === 'campaign' || !v.canRescue(g));
    end(g, 'stuck');
  }
  return {
    ...v,
    hash,
    fresh() {
      return {
        levels: Object.fromEntries(v.SKILLS.map(({ id }) => [id, 1])),
        equipped: ['light', 'spin', 'reroll'],
        evoXP: 0,
      };
    },
    createGame(mode, p, level, seed) {
      const g = v.create(seed, p.levels, p.equipped, mode, level, v.modeProgress(p.evoXP).level);
      g.targets = [];
      g.kind = 'lines';
      g.challengeCount ??= 0;
      g.riseCount ??= 0;
      return g;
    },
    pickRun(g, id) {
      const picked = v.pickRun(g, id);
      if (picked) {
        v.autoRun(g);
        check(g);
      }
      return picked;
    },
    place(g, i, r, c) {
      const event = v.place(g, i, r, c);
      if (event?.dailyWin) end(g, 'win');
      else if (event?.dailyFail) end(g, 'limit');
      else check(g);
      return event;
    },
    risePush(g) {
      const event = v.risePush(g);
      if (event.lost) end(g, 'top');
      else check(g);
      return event;
    },
    settle(p, g) {
      return v.creditModeXP(p, g);
    },
  };
}

// asterism-r3 2026-12-06: after the result the game offers its own next steps, and sky credit is honest.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { HOUSE_AUTHOR, skyCredit } from '../src/shared/sky.ts';

const html = readFileSync(new URL('../src/client/game.html', import.meta.url), 'utf8');
const ts = readFileSync(new URL('../src/client/game.ts', import.meta.url), 'utf8');
const resultCard = html.slice(html.indexOf('id="resultModal"'), html.indexOf('<!-- Vote Card Larger Preview Modal -->'));

test('result card shows the loop sentence and Draw, Vote, Sky Atlas next actions', () => {
  assert.match(resultCard, /Draw and name a sky, vote for a favorite, and the winner becomes tomorrow's puzzle\./);
  for (const [id, label, view] of [['goCreateBtn', 'Draw', 'create'], ['goVoteBtn', 'Vote', 'vote'], ['goAtlasBtn', 'Sky Atlas', 'atlas']]) {
    assert.match(resultCard, new RegExp(`class="btn secondary" id="${id}">${label}</button>`), `${id} missing or unthemed`);
    assert.match(ts, new RegExp(`\\$\\('${id}'\\)\\.addEventListener\\('click', \\(\\) => \\{ closeResultModal\\(\\); switchView\\('${view}'\\); \\}\\);`), `${id} not wired to ${view}`);
  }
});

test('house sky is never credited to a player; community sky names its creator', () => {
  assert.equal(skyCredit(HOUSE_AUTHOR), 'House sky');
  assert.equal(skyCredit('cedar_eclipse'), 'Community sky — drawn by u/cedar_eclipse');
  assert.doesNotMatch(html, /cedar_eclipse/, 'no placeholder creator in the static markup');
});

test('onboarding counts tries the same way the HUD does', () => {
  assert.doesNotMatch(html, /3 checks/);
  assert.match(html, /You get 3 tries\./);
});

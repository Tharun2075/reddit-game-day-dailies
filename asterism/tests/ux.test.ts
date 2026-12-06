// Owner phone test 2026-11-23: the demo points only at tappable stars, each hint adds new information,
// right lines stay marked after a miss, and sound stays silent when it is off.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addUtcDays, edgeKey, generateSky } from '../src/shared/sky.ts';
import { HINT_MAX, hintButtonLabel, hintText, knownCorrect, missText, pickDemoPair } from '../src/shared/hints.ts';
import { advanceHint, applyTry, newSolveState, scoreAttempt } from '../src/shared/rules.ts';
import { createSound, MAX_GAIN, type AudioLike } from '../src/client/sound.ts';

test('demo trail: both stars are real, distinct and tappable (nearest star to their own spot) on 200 skies', () => {
  for (let i = 0; i < 200; i++) {
    const sky = generateSky(addUtcDays('2026-11-01', i));
    const pair = pickDemoPair(sky);
    assert.ok(pair, `no demo pair on ${sky.dateStr}`);
    const [a, b] = pair;
    assert.notEqual(a, b);
    for (const id of pair) {
      const s = sky.stars.find((x) => x.id === id);
      assert.ok(s, `demo star ${id} is not in the sky`);
      // A tap on its centre resolves to this star: every other star is clearly further away.
      const nearestOther = Math.min(...sky.stars.filter((o) => o.id !== id).map((o) => Math.hypot(o.x - s.x, o.y - s.y)));
      assert.ok(nearestOther >= 0.06, `star ${id} on ${sky.dateStr} is crowded (${nearestOther})`);
      assert.ok(s.x > 0.2 && s.x < 0.8 && s.y > 0.3 && s.y < 0.8, 'demo star sits in the open middle of the sky');
    }
  }
});

test('hint texts add information the score line does not', () => {
  const target = [edgeKey(1, 2), edgeKey(2, 3), edgeKey(3, 4), edgeKey(4, 5)];
  const player = [edgeKey(1, 2), edgeKey(7, 8), edgeKey(8, 9)];
  const a = scoreAttempt(player, target);
  const score = missText(a.matched, player.length);
  const texts = [1, 2, 3].map((lv) => hintText(lv));
  assert.equal(new Set(texts).size, 3, 'each step says something different');
  for (const t of texts) {
    assert.notEqual(t, score);
    assert.doesNotMatch(t, /\d+\s*(\/|of)\s*\d+/, 'a hint must not repeat a count');
    assert.doesNotMatch(t, /lines? left|matched/i);
    assert.doesNotMatch(t, /starting star/i, 'renamed to "a star in the shape"');
  }
  assert.match(texts[0]!, /part of the shape/);
  assert.doesNotMatch(texts[0]!, /start/i, 'H1 star may sit mid-shape: never call it a start point');
  // The ladder really reveals more each step: a star, then a line, then the outline.
  let st = applyTry(newSolveState(), player, target).state;
  assert.equal(st.hintLevel, 1);
  assert.ok(st.hintStarId !== null && target.some((e) => e.split('-').map(Number).includes(st.hintStarId!)));
  st = advanceHint(st, target, 2);
  assert.ok(st.hintEdge && target.includes(st.hintEdge) && !player.includes(st.hintEdge), 'H2 shows a line not yet found');
  st = advanceHint(st, target, 9);
  assert.equal(st.hintLevel, HINT_MAX);
  assert.equal(hintButtonLabel(HINT_MAX), 'No more hints');
});

test('after a miss the right lines are named and stay marked, also across later tries', () => {
  const target = [edgeKey(1, 2), edgeKey(2, 3), edgeKey(3, 4)];
  const try1 = [edgeKey(1, 2), edgeKey(2, 3), edgeKey(5, 6)];
  let st = applyTry(newSolveState(), try1, target).state;
  assert.deepEqual(knownCorrect(st.edgesTried, target), [edgeKey(1, 2), edgeKey(2, 3)]);
  assert.match(missText(2, 3), /2 of your 3 lines are right, kept in gold/);
  assert.match(missText(0, 3), /None of your lines/);
  // Try 2 drops one right line by mistake: it is still known (marked) afterwards.
  st = applyTry(st, [edgeKey(1, 2), edgeKey(6, 7), edgeKey(7, 8)], target).state;
  assert.deepEqual(knownCorrect(st.edgesTried, target), [edgeKey(1, 2), edgeKey(2, 3)]);
});

function fakeAudio() {
  const calls: { freq: number; peak: number }[] = [];
  let made = 0;
  const make = (): AudioLike => {
    made++;
    return {
      currentTime: 0,
      destination: {},
      createOscillator: () => {
        const o = { type: '', frequency: { value: 0 }, connect: (n: unknown) => n, start: () => { calls.push({ freq: o.frequency.value, peak: lastPeak }); }, stop: () => {} };
        return o;
      },
      createGain: () => ({
        gain: { setValueAtTime: () => {}, linearRampToValueAtTime: (v: number) => { lastPeak = v; }, exponentialRampToValueAtTime: () => {} },
        connect: (n: unknown) => n,
      }),
    };
  };
  let lastPeak = 0;
  return { calls, make, made: () => made };
}

test('sound: no audio call at all while off; quiet chimes and a 3-note phrase when on', () => {
  let on = false;
  const f = fakeAudio();
  const s = createSound(() => on, f.make);
  s.star(0.9); s.solved(); s.miss();
  assert.equal(f.made(), 0, 'no AudioContext while off');
  assert.equal(f.calls.length, 0);
  on = true;
  s.star(0.2); s.star(0.95);
  assert.equal(f.calls.length, 2, 'one chime per linked star');
  assert.ok(f.calls[1]!.freq > f.calls[0]!.freq, 'brighter star rings higher');
  s.solved();
  assert.equal(f.calls.length, 5, '3-note phrase on solving');
  for (const c of f.calls) assert.ok(c.peak > 0 && c.peak <= MAX_GAIN && MAX_GAIN <= 0.15);
  assert.equal(f.made(), 1, 'one AudioContext, made lazily');
});

// verify-ux 2026-11-23: the how-to demo never draws a real answer line, and hint 1 says only what is true of its star.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addUtcDays, buildSeeds, edgeKey, fallbackPuzzle, generateSky, parseEdge } from '../src/shared/sky.ts';
import { DEMO_MIN_BRIGHTNESS, hintText, pickDemoPair, pickHintStar, starLineCount } from '../src/shared/hints.ts';

function assertTappable(sky: ReturnType<typeof generateSky>, id: number): void {
  const s = sky.stars.find((x) => x.id === id);
  assert.ok(s, `demo star ${id} is not in the sky`);
  const nearestOther = Math.min(...sky.stars.filter((o) => o.id !== id).map((o) => Math.hypot(o.x - s.x, o.y - s.y)));
  assert.ok(nearestOther >= 0.06, `star ${id} on ${sky.dateStr} is crowded`);
  assert.ok(s.x > 0.2 && s.x < 0.8 && s.y > 0.3 && s.y < 0.8, 'demo star sits in the open middle of the sky');
}

test('demo pair is never a line of the answer, stays tappable and is deterministic (365 days)', () => {
  let offShape = 0;
  let dim = 0;
  for (let i = 0; i < 365; i++) {
    const day = addUtcDays('2026-11-01', i);
    const sky = generateSky(day);
    const house = fallbackPuzzle(day, []).edges;
    // Worst case: a player-drawn answer that contains exactly the pair the old answer-blind pick chose.
    const blind = pickDemoPair(sky)!;
    const nasty = [...house, edgeKey(blind[0], blind[1])];
    for (const answer of [house, nasty]) {
      const pair = pickDemoPair(sky, answer);
      assert.ok(pair, `no demo pair on ${day}`);
      assert.ok(!answer.includes(edgeKey(pair[0], pair[1])), `demo ${pair} is an answer line on ${day}`);
      assert.notEqual(pair[0], pair[1]);
      pair.forEach((id) => assertTappable(sky, id));
      const shape = new Set(answer.flatMap((e) => parseEdge(e)));
      if (answer === house && !pair.some((id) => shape.has(id))) offShape++;
      if (answer === house && pair.some((id) => sky.stars[id]!.brightness < DEMO_MIN_BRIGHTNESS)) dim++;
      assert.deepEqual(pickDemoPair(generateSky(day), answer), pair, 'same pick every time for the same day');
    }
  }
  // Soft rule: the demo prefers stars outside the shape, so it does not point at shape stars either.
  // Bright stars first; a dim (still well-spaced) pair only on the rare sky with no bright pair (10 in 3650 days).
  assert.ok(dim <= 4, `dim demo pair on ${dim}/365 days`);
  assert.ok(offShape >= 350, `demo used only non-shape stars on ${offShape}/365 days`);
});

test('demo pair avoids the answer on every seed constellation (incl. the day-one puzzle)', () => {
  const { puzzle, atlas } = buildSeeds('2026-11-21');
  for (const p of [puzzle, ...atlas]) {
    const pair = pickDemoPair(generateSky(p.dateStr), p.edges);
    assert.ok(pair, `no demo pair for ${p.name}`);
    assert.ok(!p.edges.includes(edgeKey(pair[0], pair[1])), `${p.name}: demo is an answer line`);
  }
});

test('hint 1 text is true for every star of every puzzle: right line count, no start-point claim', () => {
  const puzzles = [...Array.from({ length: 365 }, (_, i) => fallbackPuzzle(addUtcDays('2026-11-01', i), [])), ...Object.values(buildSeeds('2026-11-21')).flat()];
  let checked = 0;
  for (const p of puzzles) {
    const stars = new Set(p.edges.flatMap((e) => parseEdge(e)));
    for (const id of stars) {
      const n = starLineCount(id, p.edges)!;
      const real = p.edges.filter((e) => parseEdge(e).includes(id)).length;
      assert.equal(n, real);
      const t = hintText(1, n);
      assert.match(t, /part of the shape/);
      assert.doesNotMatch(t, /start/i);
      assert.match(t, n === 1 ? /\b1 line touches it\./ : new RegExp(`\\b${n} lines touch it\\.`));
      checked++;
    }
    // The star the server really picks is in the shape.
    const h = pickHintStar([], p.edges);
    assert.ok(h !== null && stars.has(h));
  }
  assert.ok(checked > 1000, `checked ${checked} star choices`);
  assert.equal(hintText(1), 'Hint 1: This gold star is part of the shape.', 'no count when unknown (old saved rounds)');
  assert.equal(hintText(1, null), 'Hint 1: This gold star is part of the shape.');
});

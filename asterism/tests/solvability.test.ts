// T11: every seeded and generated puzzle is solvable with its own edges, and only uses stars that exist in its sky.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addUtcDays, buildSeeds, fallbackPuzzle, generateSky, hashString, mulberry32, parseEdge, type Puzzle } from '../src/shared/sky.ts';
import { scoreAttempt } from '../src/shared/rules.ts';

function assertSolvable(p: Puzzle): void {
  const n = generateSky(p.dateStr).stars.length;
  assert.ok(p.edges.length >= 3, `${p.dateStr} ${p.name}: ${p.edges.length} lines`);
  for (const k of p.edges) {
    const [a, b] = parseEdge(k);
    assert.ok(Number.isInteger(a) && Number.isInteger(b) && a >= 0 && a < b && b < n, `${p.dateStr} ${p.name}: edge ${k} not in a ${n}-star sky`);
  }
  const s = scoreAttempt(p.edges.slice().reverse(), p.edges);
  assert.ok(s.exact && s.matched === s.total && s.extraWrong === 0, `${p.dateStr} ${p.name}: true edges do not score 100%`);
}

test('T11 solvability: all 21 seed constellations score 100% with their true edges', () => {
  const { puzzle, atlas } = buildSeeds('2026-11-21');
  const all = [puzzle, ...atlas];
  assert.equal(all.length, 21);
  all.forEach(assertSolvable);
});

test('T11 solvability: 200 seeded random skies (house puzzles) score 100% with their true edges', () => {
  const rand = mulberry32(hashString('T11'));
  const dates = new Set<string>();
  while (dates.size < 200) dates.add(addUtcDays('2026-01-01', Math.floor(rand() * 3650)));
  for (const d of dates) assertSolvable(fallbackPuzzle(d, []));
});

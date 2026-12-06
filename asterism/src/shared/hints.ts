// Hint ladder, miss feedback and the first-play demo move. Pure: shared by the server, the client and the tests.
// Rule: every hint step adds information the score line does not (owner phone test 2026-11-23).
import { edgeKey, parseEdge, type Sky } from './sky.ts';

export const HINT_MAX = 3;

/** What the player may see of the answer while still playing. */
export type HintInfo = {
  level: number;
  /** H1: one star that belongs to the shape. */
  starId: number | null;
  /** H1: how many lines of the shape touch that star (it may sit mid-shape, so it is not a start point). */
  starLines?: number | null;
  /** H2: one correct line, shown dashed. */
  edge: string | null;
  /** H3: the whole shape, traced faintly. */
  outline: string[] | null;
};

/** Every line the player has ever drawn that is in the shape (union over all tries), in target order. */
export function knownCorrect(tried: string[][], target: string[]): string[] {
  const seen = new Set(tried.flat());
  return target.filter((k) => seen.has(k));
}

/** H1 star: an end of a line the player has not found yet, preferring a star no found line touches. */
export function pickHintStar(known: string[], target: string[]): number | null {
  const k = new Set(known);
  const touched = new Set(known.flatMap((e) => parseEdge(e)));
  const missing = target.filter((e) => !k.has(e));
  for (const e of missing) for (const id of parseEdge(e)) if (!touched.has(id)) return id;
  const first = missing[0] ?? target[0];
  return first === undefined ? null : parseEdge(first)[0];
}

/** H2 line: a missing line, preferring one that starts at the H1 star so the two hints build on each other. */
export function pickHintEdge(known: string[], target: string[], starId: number | null): string | null {
  const k = new Set(known);
  const missing = target.filter((e) => !k.has(e));
  return missing.find((e) => starId !== null && parseEdge(e).includes(starId)) ?? missing[0] ?? null;
}

/** How many lines of the shape touch a star. */
export function starLineCount(starId: number | null, target: string[]): number | null {
  if (starId === null) return null;
  return target.filter((e) => parseEdge(e).includes(starId)).length;
}

// H1 never calls the star a start point: it may sit in the middle of the shape (verify-ux 2026-11-23).
export const HINT_TEXT: Record<number, string> = {
  1: 'Hint 1: This gold star is part of the shape.',
  2: 'Hint 2: The dashed gold line is one real line of the shape. Link those two stars.',
  3: 'Hint 3: The whole shape is traced faintly. Follow it with your own lines.',
};
export function hintText(level: number, starLines?: number | null): string {
  const lv = Math.min(HINT_MAX, Math.max(1, level));
  const base = HINT_TEXT[lv]!;
  if (lv !== 1 || !starLines || starLines < 1) return base;
  return `${base} ${starLines === 1 ? '1 line touches it' : `${starLines} lines touch it`}.`;
}
export function hintButtonLabel(level: number): string {
  return level >= HINT_MAX ? 'No more hints' : `Hint ${level + 1}`;
}

/** After a miss: say which of the player's lines are right, so nobody has to undo everything. */
export function missText(matched: number, drawn: number): string {
  if (matched === 0) return 'None of your lines are in the shape yet. Try other stars.';
  if (matched === drawn) return `All ${drawn} of your lines are right (gold). The shape has more lines.`;
  return `${matched} of your ${drawn} lines ${matched === 1 ? 'is' : 'are'} right, kept in gold. Change the blue ones.`;
}

/**
 * The first-play demo move: two real, tappable stars near the middle of the sky,
 * far enough apart to show a line and far enough from every other star that a tap lands on them.
 * `answer` = today's puzzle lines: a pair that is a real line is skipped, so the demo never gives one away,
 * and stars outside the shape are preferred so the demo does not point at shape stars either.
 * Picked on the server (/api/init), deterministic per sky and puzzle.
 */
/** Demo stars must be easy to see: brightness 0.67 = radius about 2.6, the brighter ~57% of a sky. */
export const DEMO_MIN_BRIGHTNESS = 0.67;
export function pickDemoPair(sky: Sky, answer: Iterable<string> = []): [number, number] | null {
  const avoid = new Set(answer);
  const shapeStars = new Set([...avoid].flatMap((e) => parseEdge(e)));
  // Bright stars only; a dim pair is a last resort for a sky that has no bright one.
  for (const minB of [DEMO_MIN_BRIGHTNESS, 0]) {
    const pair = bestDemoPair(sky, avoid, shapeStars, minB);
    if (pair) return pair;
  }
  return null;
}

function bestDemoPair(sky: Sky, avoid: Set<string>, shapeStars: Set<number>, minB: number): [number, number] | null {
  const stars = sky.stars.filter((s) => s.x > 0.2 && s.x < 0.8 && s.y > 0.3 && s.y < 0.8 && s.brightness >= minB);
  const nearest = (id: number, x: number, y: number) =>
    Math.min(...sky.stars.filter((o) => o.id !== id).map((o) => Math.hypot(o.x - x, o.y - y)));
  let best: [number, number] | null = null;
  let bestScore = Infinity;
  for (const a of stars) {
    for (const b of stars) {
      if (a.id >= b.id) continue;
      if (avoid.has(edgeKey(a.id, b.id))) continue;
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (d < 0.14 || d > 0.32) continue;
      if (nearest(a.id, a.x, a.y) < 0.06 || nearest(b.id, b.x, b.y) < 0.06) continue;
      const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      // Central, mostly level, and bright enough to spot at once.
      const score = Math.hypot(mx - 0.5, my - 0.56) + Math.abs(a.y - b.y) * 0.5 + (1 - Math.min(a.brightness, b.brightness)) * 0.35 +
        (shapeStars.has(a.id) ? 10 : 0) + (shapeStars.has(b.id) ? 10 : 0);
      if (score < bestScore) { bestScore = score; best = [a.id, b.id]; }
    }
  }
  return best;
}

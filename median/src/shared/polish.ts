import type { DayResultsPayload, HistogramBin, Question, QuestionResult, TeaserResponse } from './types';

/** Ease-out cubic between `from` and `to`; `t` is clamped to 0..1 and the result rounded. */
export function countUpValue(from: number, to: number, t: number): number {
  const p = Math.min(1, Math.max(0, t));
  const eased = 1 - Math.pow(1 - p, 3);
  return Math.round(from + (to - from) * eased);
}

/** "+12", "−5" (real minus sign) or "±0" for the score delta pill. */
export function formatDelta(delta: number): string {
  if (delta > 0) return `+${delta}`;
  if (delta < 0) return `−${Math.abs(delta)}`;
  return '±0';
}

const NICE_MULTIPLIERS = [1, 2, 2.5, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 5000, 10000];

/** Slider tick values: a "nice" multiple of question.step so there are at most maxGaps gaps. */
export function tickValues(question: Question, maxGaps = 10): number[] {
  const range = question.max - question.min;
  if (!(range > 0) || !(question.step > 0)) return [question.min];
  let size = question.step;
  for (const m of NICE_MULTIPLIERS) {
    size = question.step * m;
    if (range / size <= maxGaps) break;
  }
  const ticks: number[] = [];
  for (let v = question.min; v <= question.max + 1e-9; v += size) {
    ticks.push(Math.round(v * 1e6) / 1e6);
  }
  if (ticks[ticks.length - 1] !== question.max) ticks.push(question.max);
  return ticks;
}

/** Value at cumulative fraction `f` of the votes, linear inside the bin that holds it. */
function quantileFromBins(bins: HistogramBin[], total: number, f: number): number {
  const target = total * f;
  let seen = 0;
  for (const bin of bins) {
    if (bin.count > 0 && seen + bin.count >= target) {
      const inside = (target - seen) / bin.count;
      return bin.start + (bin.end - bin.start) * inside;
    }
    seen += bin.count;
  }
  return bins[bins.length - 1]?.end ?? 0;
}

/** Spread of the middle half of votes (IQR) as a share of the slider range, 0..1; null when too few votes. */
export function divisiveness(question: Question, result: QuestionResult, minVotes = 3): number | null {
  const total = result.bins.reduce((sum, b) => sum + b.count, 0);
  const range = question.max - question.min;
  if (total < minVotes || !(range > 0)) return null;
  const iqr = quantileFromBins(result.bins, total, 0.75) - quantileFromBins(result.bins, total, 0.25);
  return Math.min(1, Math.max(0, iqr / range));
}

export interface DivisiveQuestion {
  index: number;
  question: Question;
  spreadPct: number;
}

/** The question where the crowd agreed least, or null when no question has enough votes. */
export function mostDivisive(questions: Question[], results: QuestionResult[]): DivisiveQuestion | null {
  const byId = new Map(questions.map((q) => [q.id, q]));
  let best: DivisiveQuestion | null = null;
  results.forEach((result, index) => {
    const question = byId.get(result.questionId);
    if (!question) return;
    const d = divisiveness(question, result);
    if (d === null) return;
    const spreadPct = Math.round(d * 100);
    if (!best || spreadPct > best.spreadPct) best = { index, question, spreadPct };
  });
  return best;
}

export function scoreToSquare(score: number): string {
  if (score >= 90) return '🟩';
  if (score >= 70) return '🟨';
  if (score >= 45) return '🟧';
  return '⬜';
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "2026-11-23" -> "Nov 23" (words, no timezone maths); unknown shapes come back unchanged. */
export function formatDayWords(dayKey: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dayKey);
  const month = m ? MONTHS[Number(m[2]) - 1] : undefined;
  return m && month ? `${month} ${Number(m[3])}` : dayKey;
}

/**
 * Plain-text share result, readable pasted in a chat and as a Reddit comment (see toRedditComment).
 * Line 1 "MEDIAN · Nov 23 · 412/500", line 2 the squares, line 3 (only parts that exist)
 * "Closest read Q3 (96/100) · 3-day streak 🔥". Never Markdown: text shown or copied outside
 * Reddit's renderer must not carry ** or #.
 */
export function buildShareComment(results: DayResultsPayload, streakDays: number): string {
  const squares = results.results.map((r) => scoreToSquare(r.score)).join('');
  const best = results.results.reduce<{ i: number; s: number } | null>(
    (acc, r, i) => (!acc || r.score > acc.s ? { i, s: r.score } : acc),
    null,
  );
  const lines = [`MEDIAN · ${formatDayWords(results.dayKey)} · ${results.totalScore}/${results.maxScore}`];
  if (squares) lines.push(squares);
  const tail: string[] = [];
  if (best) tail.push(`Closest read Q${best.i + 1} (${best.s}/100)`);
  if (streakDays >= 2) tail.push(`${Math.floor(streakDays)}-day streak 🔥`);
  if (tail.length) lines.push(tail.join(' · '));
  return lines.join('\n');
}

/** Same text for Reddit's renderer, where a single newline would fold into one line: hard breaks. */
export function toRedditComment(text: string): string {
  return text.split('\n').join('  \n');
}

/** Names the player at the start of the posted reply (Reddit may post it as the app until approval). No name: unchanged. */
export function withPlayerName(text: string, username: string | null | undefined): string {
  const name = (username ?? '').replace(/^\/?u\//i, '').trim();
  return name ? `u/${name}: ${text}` : text;
}

/** User flair text for the optional streak-flair setting (Reddit caps flair at 64 chars). */
export function streakFlairText(streakDays: number): string | null {
  if (!(streakDays >= 1)) return null;
  return `🔥 ${Math.floor(streakDays)}-day MEDIAN streak`.slice(0, 64);
}

/** Streak pill text that explains itself: "0-day streak", "3-day streak". */
export function streakLabel(days: number): string {
  return `${Math.max(0, Math.floor(days))}-day streak`;
}

/** Splash button text: players who already finished today see their score instead of "Play today". */
export function splashCta(teaser: Pick<TeaserResponse, 'myScore' | 'maxScore'> | null): string {
  if (!teaser || teaser.myScore === null) return 'Play today';
  return `You scored ${teaser.myScore}/${teaser.maxScore} · See results`;
}

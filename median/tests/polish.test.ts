import { describe, expect, it } from 'vitest';
import {
  buildShareComment,
  countUpValue,
  divisiveness,
  formatDayWords,
  formatDelta,
  mostDivisive,
  streakFlairText,
  tickValues,
  toRedditComment,
} from '../src/shared/polish';
import type { DayResultsPayload, Question, QuestionResult } from '../src/shared/types';

const q = (id: string, min: number, max: number, step: number): Question => ({
  id, prompt: id, min, max, step, unit: '', lowLabel: '', highLabel: '', defaultValue: min,
});
const res = (questionId: string, counts: number[], lo: number, width: number, score = 50): QuestionResult => ({
  questionId, totalResponses: counts.reduce((a, b) => a + b, 0), median: lo, playerGuess: lo, playerOwn: lo,
  score, diffFromMedian: 0, priorValues: [], priorIncluded: false,
  bins: counts.map((count, i) => ({ start: lo + i * width, end: lo + (i + 1) * width, label: '', count, percent: 0 })),
});

describe('count-up and delta', () => {
  it('starts at from, ends at to, eases out, clamps t', () => {
    expect(countUpValue(0, 300, 0)).toBe(0);
    expect(countUpValue(0, 300, 1)).toBe(300);
    expect(countUpValue(0, 300, 0.5)).toBeGreaterThan(150);
    expect(countUpValue(200, 180, 2)).toBe(180);
  });
  it('formats deltas with a sign', () => {
    expect(formatDelta(12)).toBe('+12');
    expect(formatDelta(-5)).toBe('−5');
    expect(formatDelta(0)).toBe('±0');
  });
});

describe('slider ticks', () => {
  it('keeps at most 10 gaps on nice multiples and ends on max', () => {
    expect(tickValues(q('a', 0, 100, 1))).toEqual([0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100]);
    const t = tickValues(q('b', 0, 24, 0.5));
    expect(t.length - 1).toBeLessThanOrEqual(12);
    expect(t[t.length - 1]).toBe(24);
    expect(tickValues(q('c', 0, 5, 1))).toEqual([0, 1, 2, 3, 4, 5]);
  });
});

describe('divisiveness', () => {
  it('is null with too few votes and larger for a split crowd', () => {
    const qq = q('a', 0, 100, 1);
    expect(divisiveness(qq, res('a', [1, 0, 0, 0, 0, 0, 0, 0, 0, 1], 0, 10))).toBeNull();
    const tight = divisiveness(qq, res('a', [0, 0, 0, 0, 10, 0, 0, 0, 0, 0], 0, 10))!;
    const split = divisiveness(qq, res('a', [10, 0, 0, 0, 0, 0, 0, 0, 0, 10], 0, 10))!;
    expect(split).toBeGreaterThan(tight);
    expect(split).toBeLessThanOrEqual(1);
  });
  it('picks the most divisive question index', () => {
    const qs = [q('a', 0, 100, 1), q('b', 0, 100, 1)];
    const rs = [res('a', [0, 0, 0, 0, 10, 0, 0, 0, 0, 0], 0, 10), res('b', [5, 0, 0, 0, 0, 0, 0, 0, 0, 5], 0, 10)];
    expect(mostDivisive(qs, rs)?.index).toBe(1);
    expect(mostDivisive(qs, [])).toBeNull();
  });
});

describe('share comment and flair', () => {
  const payload: DayResultsPayload = {
    dayKey: '2026-11-21', totalPlayers: 9, totalScore: 312, maxScore: 500, computedAt: 0,
    results: [res('a', [1], 0, 1, 95), res('b', [1], 0, 1, 40)],
  };
  it('is short, has the score, squares, best question and streak', () => {
    const text = buildShareComment(payload, 4);
    expect(text).toContain('312/500');
    expect(text).toContain('🟩⬜');
    expect(text).toContain('Q1 (95/100)');
    expect(text).toContain('4-day streak');
    expect(text.length).toBeLessThan(200);
    expect(buildShareComment(payload, 1)).not.toContain('streak');
  });
  it('is plain text: no Markdown marks, three lines, date in words', () => {
    for (const streak of [0, 1, 4]) {
      const t = buildShareComment(payload, streak);
      expect(t).not.toContain('**');
      expect(t).not.toContain('__');
      expect(t).not.toContain('#');
    }
    expect(buildShareComment(payload, 4)).toBe(
      'MEDIAN · Nov 21 · 312/500\n🟩⬜\nClosest read Q1 (95/100) · 4-day streak 🔥',
    );
    expect(buildShareComment(payload, 0).split('\n')).toEqual([
      'MEDIAN · Nov 21 · 312/500',
      '🟩⬜',
      'Closest read Q1 (95/100)',
    ]);
  });
  it('words the date and keeps hard line breaks for Reddit', () => {
    expect(formatDayWords('2026-11-03')).toBe('Nov 3');
    expect(formatDayWords('2026-12-31')).toBe('Dec 31');
    expect(formatDayWords('garbage')).toBe('garbage');
    expect(toRedditComment('a\nb')).toBe('a  \nb');
  });
  it('builds flair text only for a real streak', () => {
    expect(streakFlairText(0)).toBeNull();
    expect(streakFlairText(3)).toBe('🔥 3-day MEDIAN streak');
  });
});

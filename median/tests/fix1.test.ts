import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { splashCta, streakLabel } from '../src/shared/polish';
import {
  canAdvance,
  completedAnswers,
  initialProgress,
  neutralValue,
  provisionalNote,
  sanitizeProgress,
} from '../src/shared/progress';
import { ensureQuestionsForDay, getUserProgress, KEYS, PLAYER_DAY_TTL_S, recordUserSubmission, saveUserProgress, AlreadyPlayedError } from '../src/server/store';
import { fakeRedis } from './fakeRedis';

const DAY = '2026-11-21';

describe('fix-1 bug 2: progress saved per step on the server', () => {
  it('saves, resumes after reload, and is cleared on submit', async () => {
    const r = fakeRedis();
    const qs = await ensureQuestionsForDay(r, DAY);
    const p = initialProgress(qs);
    p.drafts[0] = { questionId: qs[0]!.id, guess: qs[0]!.min, own: qs[0]!.max };
    p.drafts[1] = { questionId: qs[1]!.id, guess: qs[1]!.min, own: null };
    await saveUserProgress(r, { dayKey: DAY, todayKey: DAY, userId: 't2_a', progress: { ...p, index: 1, phase: 'own' } });
    expect(r.ttls.get(KEYS.progress(DAY))).toBe(PLAYER_DAY_TTL_S);

    const resumed = await getUserProgress(r, DAY, 't2_a', qs);
    expect(resumed.index).toBe(1);
    expect(resumed.phase).toBe('own');
    expect(resumed.drafts[0]).toEqual({ questionId: qs[0]!.id, guess: qs[0]!.min, own: qs[0]!.max });

    const answers = qs.map((q) => ({ questionId: q.id, guess: q.min, own: q.max }));
    await recordUserSubmission(r, { dayKey: DAY, todayKey: DAY, userId: 't2_a', username: 'a', answers });
    expect((await getUserProgress(r, DAY, 't2_a', qs)).index).toBe(0);
    await expect(
      saveUserProgress(r, { dayKey: DAY, todayKey: DAY, userId: 't2_a', progress: p })
    ).rejects.toBeInstanceOf(AlreadyPlayedError);
  });

  it('never resumes past the first untouched slider, and drops junk values', async () => {
    const qs = await ensureQuestionsForDay(fakeRedis(), DAY);
    const s = sanitizeProgress(qs, {
      index: 4,
      phase: 'own',
      drafts: [{ questionId: qs[0]!.id, guess: 'x', own: 1e9 }],
    });
    expect(s.index).toBe(0);
    expect(s.phase).toBe('guess');
    expect(s.drafts[0]!.guess).toBeNull();
    expect(s.drafts[0]!.own).toBe(qs[0]!.max);
  });
});

describe('fix-1 bug 3+7: sliders start neutral and must be moved', () => {
  it('starts mid-range, not at the default or the guess, and blocks advancing untouched', async () => {
    const qs = await ensureQuestionsForDay(fakeRedis(), DAY);
    const p = initialProgress(qs);
    for (const q of qs) {
      const n = neutralValue(q);
      expect(n).toBeGreaterThanOrEqual(q.min);
      expect(n).toBeLessThanOrEqual(q.max);
    }
    expect(canAdvance(p.drafts[0], 'guess')).toBe(false);
    expect(completedAnswers(p)).toBeNull();
    p.drafts[0] = { ...p.drafts[0]!, guess: qs[0]!.min };
    expect(canAdvance(p.drafts[0], 'guess')).toBe(true);
    expect(canAdvance(p.drafts[0], 'own')).toBe(false);
  });

  it('marks the score provisional while the crowd is small', () => {
    expect(provisionalNote(1)).toBe('Score is provisional until 5 players answer (1 so far).');
    expect(provisionalNote(5)).toBeNull();
  });
});

describe('fix-1 bug 5: splash shows the finished score', () => {
  it('says "You scored X · See results" after playing', () => {
    expect(splashCta(null)).toBe('Play today');
    expect(splashCta({ myScore: null, maxScore: 500 })).toBe('Play today');
    expect(splashCta({ myScore: 312, maxScore: 500 })).toBe('You scored 312/500 · See results');
  });
});

describe('fix-1 bug 8 + 10: dark mode and desktop width', () => {
  const css = readFileSync(new URL('../src/client/styles.css', import.meta.url), 'utf8');
  it('has a dark-mode block that reuses only existing light-palette colours', () => {
    const dark = css.slice(css.indexOf('@media (prefers-color-scheme: dark)'));
    expect(dark.length).toBeGreaterThan(0);
    const root = css.slice(0, css.indexOf('}'));
    const palette = new Set(root.match(/#[0-9a-f]{6}/gi)!.map((c) => c.toLowerCase()));
    const block = dark.slice(0, dark.indexOf('@media (min-width'));
    for (const c of block.match(/#[0-9a-f]{6}/gi) ?? []) expect(palette.has(c.toLowerCase())).toBe(true);
  });
  it('widens the layout above 600px', () => {
    expect(css).toMatch(/@media \(min-width: 600px\)[\s\S]*max-width: 760px/);
  });
});

describe('fix-1 bug 11: streak pill explains itself', () => {
  it('reads as an N-day streak', () => {
    expect(streakLabel(0)).toBe('0-day streak');
    expect(streakLabel(3)).toBe('3-day streak');
  });
});

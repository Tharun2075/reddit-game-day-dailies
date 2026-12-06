import { describe, expect, it } from 'vitest';
import { pickQuestionIdsForDay, QUESTIONS } from '../src/shared/questions';
import { addUtcDays, computeMedianFromCounts, scoreGuess } from '../src/shared/stats';
import { priorsFor } from '../src/server/priors';
import {
  activeStreak,
  AlreadyPlayedError,
  DayRolloverError,
  ensureQuestionsForDay,
  KEYS,
  nextStreak,
  PLAYER_DAY_TTL_S,
  recordUserSubmission,
} from '../src/server/store';
import { approveSuggestion, parseSuggestion, rejectReason, storePending } from '../src/server/suggestions';
import { fakeRedis } from './fakeRedis';

const DAY = '2026-11-21';
const q0 = QUESTIONS[0]!;
const answersFor = (qs: { id: string; defaultValue: number }[]) =>
  qs.map((q) => ({ questionId: q.id, guess: q.defaultValue, own: q.defaultValue }));

describe('scoring', () => {
  it('gives 100 for an exact guess and falls with distance, never below 0', () => {
    expect(scoreGuess(q0, 50, 50)).toBe(100);
    const near = scoreGuess(q0, q0.min + 1, q0.min);
    const far = scoreGuess(q0, q0.max, q0.min);
    expect(near).toBeGreaterThan(far);
    expect(far).toBe(0);
  });
  it('computes the median from counts, odd and even', () => {
    expect(computeMedianFromCounts({ '1': 1, '2': 1, '9': 1 }).median).toBe(2);
    expect(computeMedianFromCounts({ '2': 1, '4': 1 }).median).toBe(3);
    expect(computeMedianFromCounts({}).total).toBe(0);
  });
  it('labels priors as in-range values, three per question', () => {
    for (const q of QUESTIONS) {
      const p = priorsFor(q);
      expect(p).toHaveLength(3);
      for (const v of p) expect(v >= q.min && v <= q.max).toBe(true);
    }
  });
});

describe('seeding', () => {
  it('has 60 unique seed questions', () => {
    expect(new Set(QUESTIONS.map((q) => q.id)).size).toBe(60);
  });
  it('picks the same 5 questions for the same day, and avoids recent ones', () => {
    const a = pickQuestionIdsForDay(DAY, [], 5);
    expect(pickQuestionIdsForDay(DAY, [], 5)).toEqual(a);
    expect(new Set(a).size).toBe(5);
    const b = pickQuestionIdsForDay(addUtcDays(DAY, 1), a, 5);
    expect(b.filter((id) => a.includes(id))).toHaveLength(0);
  });
  it('schedules approved community questions first, then consumes them', async () => {
    const r = fakeRedis();
    await approveSuggestion(r, { id: 't1_abc', body: 'SUGGEST: How many hours do you sleep? [0-12 hours]', score: 40, authorName: 'alice' });
    const qs = await ensureQuestionsForDay(r, DAY);
    expect(qs).toHaveLength(5);
    expect(qs[0]).toMatchObject({ id: 'c_abc', source: 'community', suggestedBy: 'alice', max: 12 });
    expect(await r.zRange(KEYS.approved, 0, -1)).toHaveLength(0);
    expect(await ensureQuestionsForDay(r, DAY)).toEqual(qs);
  });
  it('two concurrent schedule builds agree on one schedule', async () => {
    const r = fakeRedis();
    const [a, b] = await Promise.all([ensureQuestionsForDay(r, DAY), ensureQuestionsForDay(r, DAY)]);
    expect(a).toEqual(b);
  });
});

describe('suggestions', () => {
  it('accepts en-dash ranges and rejects double approval', async () => {
    const q = parseSuggestion('SUGGEST: Hours of sleep? [4–12 hours]', 't1_dash', 'u');
    expect(q?.min).toBe(4);
    expect(q?.max).toBe(12);
    expect(q?.unit).toBe(' hours');
    expect(parseSuggestion('SUGGEST: hi', 't1_short', 'u')).toBeNull();
    const r = fakeRedis();
    const c = { id: 't1_dup', body: 'SUGGEST: Cups of tea a day? [0-10 cups]', score: 5, authorName: 'u' };
    expect((await approveSuggestion(r, c)).ok).toBe(true);
    expect((await approveSuggestion(r, c)).ok).toBe(false);
  });

  it('parses range and unit, rejects links and filtered words', () => {
    const q = parseSuggestion('SUGGEST: How many books did you read this year? [0-50 books]', 't1_x', 'bob');
    expect(q).toMatchObject({ min: 0, max: 50, step: 1, unit: ' books' });
    expect(parseSuggestion('just a comment', 't1_y', 'bob')).toBeNull();
    expect(rejectReason('visit https://example.org')).not.toBe('');
    expect(rejectReason('what the fuck')).not.toBe('');
    expect(parseSuggestion('SUGGEST: how much shit is fine? [0-10]', 't1_z', 'bob')).toBeNull();
  });
  it('keeps only top-voted valid suggestions as pending', async () => {
    const r = fakeRedis();
    const top = await storePending(r, [
      { id: 't1_a', body: 'SUGGEST: Cups of tea per day? [0-10 cups]', score: 3, authorName: 'a' },
      { id: 't1_b', body: 'nice game', score: 99, authorName: 'b' },
      { id: 't1_c', body: 'SUGGEST: Minutes to commute? [0-120 min]', score: 9, authorName: 'c' },
    ], 1);
    expect(top.map((p) => p.commentId)).toEqual(['t1_c']);
  });
});

describe('rollover and streaks', () => {
  it('refuses a submit for a day that is no longer today', async () => {
    const r = fakeRedis();
    const qs = await ensureQuestionsForDay(r, DAY);
    await expect(
      recordUserSubmission(r, { dayKey: DAY, todayKey: addUtcDays(DAY, 1), userId: 't2_u', username: 'u', answers: answersFor(qs) })
    ).rejects.toBeInstanceOf(DayRolloverError);
  });
  it('grows on consecutive days, resets after a gap', () => {
    let s = { current: 0, best: 0, lastPlayedDay: null as string | null };
    s = nextStreak(s, DAY);
    s = nextStreak(s, addUtcDays(DAY, 1));
    expect(s.current).toBe(2);
    expect(nextStreak(s, addUtcDays(DAY, 1)).current).toBe(2);
    expect(activeStreak(s, addUtcDays(DAY, 3)).current).toBe(0);
    expect(nextStreak(s, addUtcDays(DAY, 4))).toMatchObject({ current: 1, best: 2 });
  });
  it('crosses month and year boundaries in UTC', () => {
    expect(addUtcDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addUtcDays('2026-03-01', -1)).toBe('2026-02-28');
  });
});

describe('vote atomicity', () => {
  it('counts a double-fired submit exactly once', async () => {
    const r = fakeRedis();
    const qs = await ensureQuestionsForDay(r, DAY);
    const p = { dayKey: DAY, todayKey: DAY, userId: 't2_u', username: 'u', answers: answersFor(qs) };
    const out = await Promise.allSettled(Array.from({ length: 5 }, () => recordUserSubmission(r, p)));
    expect(out.filter((o) => o.status === 'fulfilled')).toHaveLength(1);
    const rejected = out.filter((o): o is PromiseRejectedResult => o.status === 'rejected');
    expect(rejected.every((o) => o.reason instanceof AlreadyPlayedError)).toBe(true);
    expect(await r.get(KEYS.players(DAY))).toBe('1');
    const counts = await r.hGetAll(KEYS.counts(DAY, qs[0]!.id));
    expect(Object.values(counts).map(Number).reduce((a, b) => a + b, 0)).toBe(1);
    // Per-player day hash expires so Redis use stays bounded; shared counts keep no TTL.
    expect(r.ttls.get(KEYS.played(DAY))).toBe(PLAYER_DAY_TTL_S);
    expect(r.ttls.has(KEYS.counts(DAY, qs[0]!.id))).toBe(false);
  });
  it('mixes labelled priors into the median until 5 real players, then drops them', async () => {
    const r = fakeRedis();
    const qs = await ensureQuestionsForDay(r, DAY);
    const first = await recordUserSubmission(r, { dayKey: DAY, todayKey: DAY, userId: 't2_0', username: 'p0', answers: answersFor(qs) });
    expect(first.results.results[0]).toMatchObject({ priorIncluded: true, totalResponses: 1 });
    let last = first;
    for (let i = 1; i < 5; i++) {
      last = await recordUserSubmission(r, { dayKey: DAY, todayKey: DAY, userId: `t2_${i}`, username: `p${i}`, answers: answersFor(qs) });
    }
    expect(last.results.results[0]).toMatchObject({ priorIncluded: false, median: qs[0]!.defaultValue });
  });
});

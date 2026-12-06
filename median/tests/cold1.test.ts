import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createDailyPostWith, postPermalink } from '../src/server/core/dailyPost';
import { priorsFor } from '../src/server/priors';
import {
  ensureQuestionsForDay,
  getScoreAtSubmit,
  KEYS,
  MAX_RECENT_HISTORY,
  QUESTIONS_PER_DAY,
  recordUserSubmission,
} from '../src/server/store';
import { scoreMovedNote } from '../src/shared/progress';
import { QUESTIONS } from '../src/shared/questions';
import { addUtcDays } from '../src/shared/stats';
import { fakeRedis } from './fakeRedis';

const DAY = '2026-11-22';

async function play(r: ReturnType<typeof fakeRedis>, userId: string, pick: (min: number, max: number) => number) {
  const questions = await ensureQuestionsForDay(r, DAY);
  const answers = questions.map((q) => ({ questionId: q.id, guess: pick(q.min, q.max), own: pick(q.min, q.max) }));
  return recordUserSubmission(r, { dayKey: DAY, todayKey: DAY, userId, username: userId, answers });
}

describe('cold-1: first player and quiet days', () => {
  it('cold1 own answer: player 1 does not pull their own target', async () => {
    const r = fakeRedis();
    const { results } = await play(r, 'u1', (_min, max) => max);
    const questions = await ensureQuestionsForDay(r, DAY);
    results.results.forEach((res, i) => {
      // Only the 3 house answers count, so the target is the middle one, not dragged to max.
      expect(res.median).toBe(priorsFor(questions[i]!)[1]);
      expect(res.totalResponses).toBe(1);
    });
  });

  it('cold1 score moved: a later visit is told the score changed', async () => {
    const r = fakeRedis();
    const first = await play(r, 'u1', (min) => min);
    expect(await getScoreAtSubmit(r, DAY, 'u1')).toBe(first.results.totalScore);
    expect(scoreMovedNote(first.results.totalScore, first.results.totalScore)).toBeNull();
    expect(scoreMovedNote(null, 50)).toBeNull();
    expect(scoreMovedNote(120, 340)).toMatch(/was 120, now 340/);
  });

  it('cold1 repeats: a seed question does not return until the bank is used up', async () => {
    expect(MAX_RECENT_HISTORY).toBe(QUESTIONS.length - QUESTIONS_PER_DAY);
    const r = fakeRedis();
    const seen = new Set<string>();
    const days = Math.floor(QUESTIONS.length / QUESTIONS_PER_DAY);
    for (let d = 0; d < days; d++) {
      for (const q of await ensureQuestionsForDay(r, addUtcDays(DAY, d))) {
        expect(seen.has(q.id)).toBe(false);
        seen.add(q.id);
      }
    }
  });

  it('cold1 scheduler retry: a failed post is retried at once and runs every half hour', async () => {
    const r = fakeRedis();
    let calls = 0;
    const submit = async () => {
      calls++;
      if (calls === 1) throw new Error('reddit down');
      return { id: 't3_abc', url: 'u' };
    };
    await expect(createDailyPostWith(r, DAY, submit)).rejects.toThrow('reddit down');
    expect((await createDailyPostWith(r, DAY, submit)).created).toBe(true);
    expect((await createDailyPostWith(r, DAY, submit)).created).toBe(false);
    expect(calls).toBe(2);
    const cron = JSON.parse(readFileSync('devvit.json', 'utf8')).scheduler.tasks['daily-post'].cron as string;
    expect(cron.split(' ')[1]).toBe('*');
  });

  it("cold1 old-post link: yesterday's post can link to today's post", async () => {
    const r = fakeRedis();
    await createDailyPostWith(r, DAY, async () => ({ id: 't3_xyz9', url: 'u' }));
    const id = (await r.get(KEYS.post(DAY)))!;
    expect(postPermalink('MedianDaily', id)).toBe('https://www.reddit.com/r/MedianDaily/comments/xyz9/');
    const app = readFileSync('src/client/App.tsx', 'utf8');
    expect(app).toContain('navigateTo(data.todayPostUrl');
    expect(app).toContain('DAILY_POST_UTC');
  });

  it('cold1 owner ttl: the schedule owner key expires', async () => {
    const r = fakeRedis();
    await ensureQuestionsForDay(r, DAY);
    expect(r.ttls.get(`${KEYS.schedule(DAY)}:owner`)).toBeGreaterThan(0);
  });
});

import { context, reddit } from '@devvit/web/server';
import { getUtcDayKey } from '../../shared/stats.js';
import type { RedisLike } from '../store.js';
import { createDailyPostWith } from './dailyPost.js';
import { createPinnedWith, ensureScoreThreadWith, SCORE_THREAD_TEXT } from './scoreThread.js';

async function submitDailyPost(dayKey: string): Promise<{ id: string; url: string }> {
  const subredditName = context.subredditName;
  if (!subredditName) throw new Error('Missing subredditName in Devvit server context.');
  const post = await reddit.submitCustomPost({
    subredditName,
    title: `MEDIAN: guess the crowd, ${dayKey}`,
    entry: 'default',
    // Each post keeps its own day, so an old post shows that day's set, not today's.
    postData: { dayKey },
  });
  return { id: post.id, url: post.url };
}

/** Posts the pinned app comment that shared scores reply under. */
async function createPinnedScoreThread(postId: string): Promise<string> {
  return createPinnedWith(
    (id) => reddit.submitComment({ id: id as `t3_${string}`, text: SCORE_THREAD_TEXT, runAs: 'APP' }),
    postId
  );
}

/** The post's pinned score thread id; created once, on post create or on the first share. */
export async function ensureScoreThread(r: RedisLike, postId: string): Promise<string> {
  return ensureScoreThreadWith(r, postId, createPinnedScoreThread);
}

/** Creates the day's post once (with its pinned score thread); a second call the same day returns the stored post id. */
export async function ensureDailyPost(r: RedisLike, dayKey: string = getUtcDayKey()) {
  return createDailyPostWith(r, dayKey, submitDailyPost, (postId) => ensureScoreThread(r, postId));
}

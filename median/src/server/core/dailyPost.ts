import type { RedisLike } from '../store.js';
import { KEYS } from '../store.js';

export type SubmitDailyPost = (dayKey: string) => Promise<{ id: string; url: string }>;

/**
 * Creates the day's post once; a second call the same day returns the stored post id.
 * Callers: install trigger, every scheduler run, the first visit of the day and the mod menu,
 * so a failed or late cron can never leave a day without a post.
 */
export async function createDailyPostWith(
  r: RedisLike,
  dayKey: string,
  submit: SubmitDailyPost,
  afterCreate?: (postId: string) => Promise<unknown>
) {
  const existing = await r.get(KEYS.post(dayKey));
  if (existing) return { id: existing, created: false, url: '' };
  // Callers can overlap: one wins a short lock (token compare works whatever set() returns),
  // the rest report the post as existing.
  const lockKey = `${KEYS.post(dayKey)}:lock`;
  const token = `${Date.now()}-${Math.random()}`;
  await r.set(lockKey, token, { nx: true, expiration: new Date(Date.now() + 60_000) });
  if ((await r.get(lockKey)) !== token) {
    return { id: (await r.get(KEYS.post(dayKey))) ?? '', created: false, url: '' };
  }
  let post: { id: string; url: string };
  try {
    post = await submit(dayKey);
  } catch (e) {
    // Free the lock so the next scheduler run or visitor retries at once.
    await r.del(lockKey).catch(() => undefined);
    throw e;
  }
  await r.set(KEYS.post(dayKey), post.id);
  // The pinned score thread; a failure here never blocks the post (the first share retries it).
  if (afterCreate) {
    await afterCreate(post.id).catch((e) => console.error('score thread failed', String(e)));
  }
  return { id: post.id, created: true, url: post.url };
}

/** Link to a post from its id, e.g. t3_abc -> https://www.reddit.com/r/sub/comments/abc/ */
export function postPermalink(subredditName: string, postId: string): string {
  return `https://www.reddit.com/r/${subredditName}/comments/${postId.replace(/^t3_/, '')}/`;
}

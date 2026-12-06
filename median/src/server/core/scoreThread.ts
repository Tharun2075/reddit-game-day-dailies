import type { RedisLike } from '../store.js';
import { KEYS } from '../store.js';

/** Text of the one pinned app comment that every shared score replies under. */
export const SCORE_THREAD_TEXT = 'Share your result here 👇 (replies only, please)';

/** Posts the pinned comment on a post and returns its id (t1_...). */
export type CreatePinned = (postId: string) => Promise<string>;

const LOCK_STALE_MS = 60_000;
const WAIT_STEP_MS = 250;
const WAIT_STEPS = 24;

const pause = (ms: number) => new Promise<void>((res) => setTimeout(res, ms));

/**
 * Returns the id of the post's pinned score thread, creating it once if missing.
 * Callers: post creation (eager) and the share flow (lazy, for older posts).
 * Overlapping callers: one wins hSetNX on the lock hash and creates; the rest wait for its id,
 * so a post never gets a second pinned comment.
 */
export async function ensureScoreThreadWith(
  r: RedisLike,
  postId: string,
  createPinned: CreatePinned,
  wait: (ms: number) => Promise<void> = pause
): Promise<string> {
  const key = KEYS.scoreThread(postId);
  const stored = await r.get(key);
  if (stored) return stored;
  for (let attempt = 0; attempt < 2; attempt++) {
    if ((await r.hSetNX(KEYS.scoreThreadLock, postId, String(Date.now()))) === 1) {
      try {
        // Re-read: another caller may have finished between our get and our lock.
        const again = await r.get(key);
        if (again) return again;
        const id = await createPinned(postId);
        await r.set(key, id);
        return id;
      } finally {
        await r.hDel(KEYS.scoreThreadLock, [postId]).catch(() => 0);
      }
    }
    for (let i = 0; i < WAIT_STEPS; i++) {
      await wait(WAIT_STEP_MS);
      const id = await r.get(key);
      if (id) return id;
      if ((await r.hGet(KEYS.scoreThreadLock, postId)) === undefined) break;
    }
    const id = await r.get(key);
    if (id) return id;
    // A holder that died leaves its lock; clear it only once it is clearly stale.
    const since = Number((await r.hGet(KEYS.scoreThreadLock, postId)) ?? 0);
    if (since && Date.now() - since > LOCK_STALE_MS) await r.hDel(KEYS.scoreThreadLock, [postId]);
  }
  throw new Error('The score thread is still being set up. Please try again in a moment.');
}

/** The two Reddit calls the pinned comment needs; injected so tests can fake them. */
export type PinnedComment = { id: string; distinguish: (sticky: boolean) => Promise<unknown> };

/**
 * Posts the pinned comment and returns its id even when the pin fails:
 * the comment exists either way, so storing its id stops a second comment on the next share.
 */
export async function createPinnedWith(submit: (postId: string) => Promise<PinnedComment>, postId: string): Promise<string> {
  const comment = await submit(postId);
  try {
    await comment.distinguish(true);
  } catch (e) {
    console.error('pin failed', e);
  }
  return comment.id;
}

/** What getCommentById tells us about a stored thread: gone (deleted/removed) or still there. */
export type ThreadState = { removed?: boolean; body?: string } | undefined;

/**
 * Replies under the post's thread. If the reply fails and the stored thread is gone
 * (a mod deleted or removed it), clears the key, ensures the thread once more and retries once.
 */
export async function replyUnderThreadWith<T>(
  r: RedisLike,
  postId: string,
  ensure: () => Promise<string>,
  reply: (threadId: string) => Promise<T>,
  lookup: (threadId: string) => Promise<ThreadState>
): Promise<T> {
  const threadId = await ensure();
  try {
    return await reply(threadId);
  } catch (e) {
    const found = await lookup(threadId).catch(() => undefined);
    const gone = !found || found.removed === true || found.body === '[deleted]' || found.body === '[removed]';
    if (!gone) throw e;
    // Clear only the dead id: another share may already have stored a fresh thread.
    if ((await r.get(KEYS.scoreThread(postId))) === threadId) await r.del(KEYS.scoreThread(postId));
    return reply(await ensure());
  }
}

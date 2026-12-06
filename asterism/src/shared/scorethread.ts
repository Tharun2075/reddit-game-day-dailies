// One pinned app comment per daily post; every shared score is a reply under it, never a top-level comment.
// Kept free of Devvit imports so tests can drive it with fakes.
//   scoreThread:<postId>        comment id of the pinned thread comment
//   gates field thread:<postId> SETNX lock so two concurrent shares never pin two comments

export const THREAD_PROMPT = 'Share your result here 👇 (replies only, please)';

export const threadKey = (postId: string): string => `scoreThread:${postId}`;
export const threadLockKey = (postId: string): string => `thread:${postId}`;

/** The pinned comment's text: tonight's credit line (when a player drew the sky) followed by the share prompt. */
export const threadText = (credit: string | null): string => (credit ? `${credit}\n\n${THREAD_PROMPT}` : THREAD_PROMPT);

export interface ThreadStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  claim(key: string): Promise<boolean>;
  release(key: string): Promise<void>;
  /** When the lock was claimed (ms epoch, the value claim stored), or null if free. */
  claimedAt(key: string): Promise<number | null>;
  /** Forget a stored value (the thread id of a comment that no longer exists). */
  clear(key: string): Promise<void>;
  /** Is this app comment still there (not deleted or removed)? */
  alive(id: string): Promise<boolean>;
  /** The app's own pinned comment on the post (older posts pinned a credit comment), if any. */
  findPinned(postId: string): Promise<{ id: string; text: string } | null>;
  /** Edit an app comment's text. */
  edit(id: string, text: string): Promise<void>;
  /** Submit an app comment on the post, pin (distinguish + sticky) it, return its id. */
  pin(postId: string, text: string): Promise<string>;
  /** Pause between reads while another caller holds the lock. */
  wait(ms: number): Promise<void>;
}

/** A lock older than this was left by a killed request (gateway timeout mid-create) and may be taken over. */
export const STALE_LOCK_MS = 60_000;

/**
 * Thread comment id for the post, making and pinning it once if missing.
 * A caller that loses the lock waits for the winner's id; null = no thread yet (caller must not post top-level).
 */
export async function ensureThread(s: ThreadStore, postId: string, credit: string | null = null, tries = 10, now = Date.now): Promise<string | null> {
  const known = await s.get(threadKey(postId));
  if (known) return known;
  const lock = threadLockKey(postId);
  if (!(await s.claim(lock))) {
    for (let i = 0; i < tries; i++) {
      await s.wait(300);
      const id = await s.get(threadKey(postId));
      if (id) return id;
    }
    // The holder never stored an id: if its claim is stale it died mid-create, so take the lock over once.
    const at = await s.claimedAt(lock);
    if (at === null || now() - at <= STALE_LOCK_MS) return null;
    await s.release(lock);
    if (!(await s.claim(lock))) return null;
  }
  try {
    const again = await s.get(threadKey(postId));
    if (again) return again;
    // An older post may already carry the app's pinned credit comment: adopt it instead of pinning a second one.
    const old = await s.findPinned(postId);
    let id: string;
    if (old) {
      if (!old.text.includes(THREAD_PROMPT)) await s.edit(old.id, `${old.text}\n\n${THREAD_PROMPT}`);
      id = old.id;
    } else {
      id = await s.pin(postId, threadText(credit));
    }
    await s.set(threadKey(postId), id);
    return id;
  } catch (e) {
    await s.release(threadLockKey(postId));
    throw e;
  }
}

export type Submit = (parentId: string, text: string, runAs: 'USER' | 'APP') => Promise<string>;

/** Post a shared score as a reply under the thread: as the player first, else as the app; both carry a u/name: prefix. Throws if no thread. */
export async function replyUnderThread(s: ThreadStore, submit: Submit, postId: string, user: string, text: string, credit: string | null = null): Promise<{ id: string; asUser: boolean }> {
  // Reddit posts a non-owner's USER comment as the app without throwing, so the name goes in the text on every path (once).
  const body = user ? `u/${user}: ${text}` : text;
  const reply = async (thread: string): Promise<{ id: string; asUser: boolean }> => {
    try {
      return { id: await submit(thread, body, 'USER'), asUser: true };
    } catch (e) {
      console.error('share as user failed, falling back to app', e);
      return { id: await submit(thread, body, 'APP'), asUser: false };
    }
  };
  // Older posts have no thread yet: made (once, under a lock) on the first share. Never post top-level.
  const thread = await ensureThread(s, postId, credit);
  if (!thread) throw new Error('score thread not ready, try again');
  try {
    return await reply(thread);
  } catch (e) {
    // A mod may have deleted the thread comment while redis still holds its id: forget it, remake once, retry once.
    if (await s.alive(thread).catch(() => true)) throw e;
    console.error('score thread gone, remaking', thread);
    await s.clear(threadKey(postId));
    await s.release(threadLockKey(postId));
    const fresh = await ensureThread(s, postId, credit);
    if (!fresh || fresh === thread) throw e;
    return reply(fresh);
  }
}

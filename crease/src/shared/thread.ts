// One pinned app comment per post; every shared score is a reply under it.
// No Devvit imports, so node:test can run it with fakes.

export const SCORE_THREAD_TEXT =
  'Share your result here 👇 (replies only, please)'

/** A score-thread lock older than this is taken over. */
export const STALE_LOCK_MS = 60_000

export type ScoreThreadDeps = {
  /** t1 of the post's score thread if one is stored. */
  get(postId: string): Promise<string | undefined>
  /** Short lock (set nx); false if another run holds it. */
  claim(postId: string): Promise<boolean>
  release(postId: string): Promise<unknown>
  /** ms since the current lock was claimed; undefined if no lock. */
  lockAge?(postId: string): Promise<number | undefined>
  /** Posts the thread comment as the app; returns its t1. */
  submit(postId: string): Promise<string>
  store(postId: string, t1: string): Promise<unknown>
  /** Distinguish + sticky. */
  pin(t1: string): Promise<unknown>
  wait(ms: number): Promise<unknown>
}

/**
 * Returns the post's score thread, creating and pinning it once. A run that
 * loses the lock waits for the winner's id instead of making a second one;
 * undefined only if the winner never stored one in time.
 */
export async function ensureScoreThread(
  postId: string,
  d: ScoreThreadDeps,
  waits = 6,
): Promise<string | undefined> {
  const have = await d.get(postId)
  if (have) return have
  if (!(await d.claim(postId))) {
    for (let i = 0; i < waits; i++) {
      await d.wait(500)
      const raced = await d.get(postId)
      if (raced) return raced
    }
    // A winner killed mid-create (gateway timeout) leaves a stale lock.
    const age = await d.lockAge?.(postId)
    if (age === undefined || age <= STALE_LOCK_MS) return undefined
    await d.release(postId)
    if (!(await d.claim(postId))) return d.get(postId)
  }
  let t1: string
  try {
    const again = await d.get(postId)
    if (again) return again
    t1 = await d.submit(postId)
    await d.store(postId, t1)
  } catch (err) {
    await d.release(postId)
    throw err
  }
  try {
    await d.pin(t1)
  } catch (err) {
    // The comment exists and is stored; never make a second one to retry a pin.
    console.error(
      'score thread pin failed',
      err instanceof Error ? err.message : err,
    )
  }
  return t1
}

export type SubmitComment = (o: {
  id: string
  text: string
  runAs?: 'USER'
}) => Promise<unknown>

/**
 * Posts the player's share text as a reply to the score thread, as the player.
 * Until Reddit allows user actions for this account, the app posts it, naming
 * the player.
 */
export async function replyToThread(
  threadId: string,
  text: string,
  username: string | null | undefined,
  submit: SubmitComment,
): Promise<'user' | 'app'> {
  // Reddit posts as the app (no error) for non-owner players until approval,
  // so the name goes in the text on every path, once.
  const named = `${username ? `u/${username}: ` : ''}${text}`
  try {
    await submit({id: threadId, text: named, runAs: 'USER'})
    return 'user'
  } catch (err) {
    console.log(`share as user failed, posting as app: ${err}`)
    await submit({id: threadId, text: named})
    return 'app'
  }
}

export type ShareDeps = {
  ensure(postId: string): Promise<string | undefined>
  /** false if the comment is gone or removed. */
  alive(t1: string): Promise<boolean>
  /** Forgets the stored thread id. */
  clear(postId: string): Promise<unknown>
  submit: SubmitComment
}

/**
 * Replies under the post's score thread. If a mod deleted the thread, the
 * stored id is cleared, the thread made once more and the reply tried again
 * once. undefined if no thread is ready.
 */
export async function shareToThread(
  postId: string,
  text: string,
  username: string | null | undefined,
  d: ShareDeps,
): Promise<'user' | 'app' | undefined> {
  const thread = await d.ensure(postId)
  if (!thread) return undefined
  try {
    return await replyToThread(thread, text, username, d.submit)
  } catch (err) {
    const alive = await d.alive(thread).catch(() => false)
    if (alive) throw err
    console.log(`score thread ${thread} gone, making a new one`)
    await d.clear(postId)
    const fresh = await d.ensure(postId)
    if (!fresh) return undefined
    return replyToThread(fresh, text, username, d.submit)
  }
}

export type ShareGate = {
  claim: () => Promise<boolean>
  release: () => Promise<unknown>
}

/**
 * One successful share per player per post. `claim` is an atomic once-only
 * gate (hSetNX); a failed or empty attempt hands the slot back so a retry works.
 */
export async function shareOnce<T>(
  gate: ShareGate,
  run: () => Promise<T>,
): Promise<T | 'already'> {
  if (!(await gate.claim())) return 'already'
  try {
    const out = await run()
    if (!out) await gate.release()
    return out
  } catch (err) {
    await gate.release()
    throw err
  }
}

// Pure rules for cold start, moderation and fair play. No Devvit imports, so
// node:test can run them with fakes.
import type {FoldId, Pt, PuzzleStats} from './api.ts'

/** Raw attempt as the client reports it; the server recomputes the holes. */
export type RawAttempt = {folds: FoldId[]; punch: Pt}

function sameAttempt(a: RawAttempt, b: RawAttempt): boolean {
  return (
    a.folds.length === b.folds.length &&
    a.folds.every((f, i) => f === b.folds[i]) &&
    a.punch?.x === b.punch?.x &&
    a.punch?.y === b.punch?.y
  )
}

/**
 * Server-side append: attempts already stored are never dropped or rewritten.
 * A list that extends the stored one adds its new tail; any other list (a
 * client that hid a miss, a reload, a second device) adds only its last
 * attempt, so every reported fold counts as one try.
 */
export function appendAttempts(
  stored: readonly RawAttempt[],
  sent: readonly RawAttempt[],
  max: number,
): RawAttempt[] {
  const keep = stored.slice(0, max)
  const extends_ =
    sent.length >= keep.length &&
    keep.every((a, i) => sent[i] !== undefined && sameAttempt(a, sent[i]))
  const added = extends_ ? sent.slice(keep.length) : sent.slice(-1)
  return [...keep, ...added].slice(0, max)
}

export type DailyPostDeps = {
  /** t3 of the day's post if it exists. */
  existing(dateKey: string): Promise<string | undefined>
  /** Short lock; false if another run holds it. */
  claim(dateKey: string): Promise<boolean>
  release(dateKey: string): Promise<unknown>
  submit(dateKey: string): Promise<{id: string; url: string}>
  record(dateKey: string, t3: string): Promise<unknown>
  urlFor(t3: string): string
}
export type DailyPostResult =
  | {status: 'created' | 'exists'; postId: string; url: string}
  | {status: 'busy'}

/**
 * One daily post per UTC day, whoever asks (install, every cron run, the mod
 * menu, the first visit of the day). A failed submit releases the claim so the
 * next run retries.
 */
export async function ensureDailyPost(
  dateKey: string,
  d: DailyPostDeps,
): Promise<DailyPostResult> {
  const have = await d.existing(dateKey)
  if (have) return {status: 'exists', postId: have, url: d.urlFor(have)}
  if (!(await d.claim(dateKey))) {
    const raced = await d.existing(dateKey)
    return raced
      ? {status: 'exists', postId: raced, url: d.urlFor(raced)}
      : {status: 'busy'}
  }
  try {
    const post = await d.submit(dateKey)
    await d.record(dateKey, post.id)
    return {status: 'created', postId: post.id, url: post.url}
  } catch (err) {
    await d.release(dateKey)
    throw err
  }
}

export function postUrl(subreddit: string, t3: string): string {
  return `https://www.reddit.com/r/${subreddit}/comments/${t3.replace(/^t3_/, '')}/`
}

/** Per-user daily quota, an INCR counter that expires with the day. */
export type Counter = {
  incrBy(key: string, n: number): Promise<number>
  expire(key: string, seconds: number): Promise<unknown>
}
export const MAKER_POSTS_PER_DAY = 3

export async function takeSlot(
  c: Counter,
  key: string,
  limit: number,
  ttlSeconds = 2 * 86_400,
): Promise<boolean> {
  const n = await c.incrBy(key, 1)
  if (n === 1) await c.expire(key, ttlSeconds)
  return n <= limit
}

/** Shown before play to a viewer Reddit did not log in. */
export function loginNote(username: string | null | undefined): string | null {
  return username ? null : 'Log in to Reddit to save your result and streak.'
}

/** Stats only grow, so the copy with more plays is the fresher one. */
export function newerStats(
  a: PuzzleStats | null | undefined,
  b: PuzzleStats | null | undefined,
): PuzzleStats | null {
  if (!a) return b ?? null
  if (!b) return a
  return b.played >= a.played ? b : a
}

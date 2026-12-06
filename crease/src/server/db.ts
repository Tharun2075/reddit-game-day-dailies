import {redis} from '@devvit/web/server'
import type {
  CommunityPuzzle,
  DailyState,
  PostKind,
  PuzzleStats,
  Streak,
} from '../shared/api.ts'

// Redis layout:
//   post:{t3}                  PostKind json (which puzzle a post shows)
//   daily-posts                hash dateKey -> t3 of that day's daily post
//   daily-lock:{dateKey}       claim token while the daily post is created (expires 120 s)
//   user:{t2}:streak           Streak json
//   user:{t2}:daily:{dateKey}  DailyState json
//   user:{t2}:solved           hash puzzleId -> 1 (community puzzles finished)
//   puzzle:{id}                CommunityPuzzle json
//   community                  zset puzzleId scored by createdAt
//   stats:{puzzleId}           hash played/solved/tries1..3/lost
//   stats:{puzzleId}:users     hash t2 -> 1 (each player counted once, HSETNX)

async function getJson<T>(key: string): Promise<T | undefined> {
  const raw = await redis.get(key)
  return raw ? (JSON.parse(raw) as T) : undefined
}

async function setJson(key: string, v: unknown): Promise<void> {
  await redis.set(key, JSON.stringify(v))
}

export const dbGetPost = (t3: string) => getJson<PostKind>(`post:${t3}`)
export const dbSetPost = (t3: string, k: PostKind) => setJson(`post:${t3}`, k)

/**
 * Claims the daily slot; false if that day's post exists or another run holds
 * the claim. The claim is a lock key that expires, so a crash mid-create can't
 * block the day forever.
 */
export async function dbClaimDaily(dateKey: string): Promise<boolean> {
  if ((await redis.hGet('daily-posts', dateKey))?.startsWith('t3_'))
    return false
  const key = `daily-lock:${dateKey}`
  const token = `${Date.now()}-${Math.random()}`
  await redis.set(key, token, {
    nx: true,
    expiration: new Date(Date.now() + 120_000),
  })
  return (await redis.get(key)) === token
}
export const dbSetDailyPost = (dateKey: string, t3: string) =>
  redis.hSet('daily-posts', {[dateKey]: t3})
export const dbReleaseDaily = (dateKey: string) =>
  redis.del(`daily-lock:${dateKey}`)
/** t1 of the pinned "share your result" comment on a post. */
export async function dbGetScoreThread(t3: string) {
  const t1 = await redis.get(`scoreThread:${t3}`)
  return t1?.startsWith('t1_') ? t1 : undefined
}
export const dbSetScoreThread = (t3: string, t1: string) =>
  redis.set(`scoreThread:${t3}`, t1)
/** Set-nx lock with a token re-read. */
export async function dbClaimScoreThread(t3: string): Promise<boolean> {
  const key = `scoreThread-lock:${t3}`
  const token = `${Date.now()}-${Math.random()}`
  await redis.set(key, token, {
    nx: true,
    expiration: new Date(Date.now() + 60_000),
  })
  return (await redis.get(key)) === token
}
/** ms since the score-thread lock was claimed (token starts with Date.now()). */
export async function dbScoreThreadLockAge(t3: string) {
  const v = await redis.get(`scoreThread-lock:${t3}`)
  const at = v ? Number.parseInt(v, 10) : Number.NaN
  return Number.isFinite(at) ? Date.now() - at : undefined
}
/** One successful share per player per post: hSetNX is the atomic gate. */
export async function dbClaimShare(t3: string, t2: string): Promise<boolean> {
  return (await redis.hSetNX(`shared:${t3}`, t2, '1')) === 1
}
export const dbHasShared = async (t3: string, t2: string) =>
  (await redis.hGet(`shared:${t3}`, t2)) === '1'
export const dbReleaseShare = (t3: string, t2: string) =>
  redis.hDel(`shared:${t3}`, [t2])
export const dbClearScoreThread = (t3: string) => redis.del(`scoreThread:${t3}`)
export const dbReleaseScoreThread = (t3: string) =>
  redis.del(`scoreThread-lock:${t3}`)
export async function dbGetDailyPost(dateKey: string) {
  const t3 = await redis.hGet('daily-posts', dateKey)
  return t3?.startsWith('t3_') ? t3 : undefined
}
/** One player's board on a community puzzle; tries are appended server-side. */
export const dbGetPlay = (t2: string, puzzleId: string) =>
  getJson<DailyState>(`user:${t2}:play:${puzzleId}`)
export const dbSetPlay = (t2: string, puzzleId: string, s: DailyState) =>
  setJson(`user:${t2}:play:${puzzleId}`, s)

export async function dbGetStreak(t2: string): Promise<Streak> {
  return (
    (await getJson<Streak>(`user:${t2}:streak`)) ?? {
      count: 0,
      best: 0,
      lastDate: null,
    }
  )
}
export const dbSetStreak = (t2: string, s: Streak) =>
  setJson(`user:${t2}:streak`, s)

export const dbGetDaily = (t2: string, dateKey: string) =>
  getJson<DailyState>(`user:${t2}:daily:${dateKey}`)
export const dbSetDaily = (t2: string, dateKey: string, s: DailyState) =>
  setJson(`user:${t2}:daily:${dateKey}`, s)

export async function dbGetSolved(t2: string): Promise<string[]> {
  return redis.hKeys(`user:${t2}:solved`)
}
export async function dbMarkSolved(t2: string, id: string): Promise<void> {
  await redis.hSet(`user:${t2}:solved`, {[id]: '1'})
}

export const dbGetPuzzle = (id: string) =>
  getJson<CommunityPuzzle>(`puzzle:${id}`)
export async function dbAddPuzzle(p: CommunityPuzzle): Promise<void> {
  await setJson(`puzzle:${p.id}`, p)
  await redis.zAdd('community', {member: p.id, score: p.createdAt})
}
export async function dbListPuzzles(limit = 30): Promise<CommunityPuzzle[]> {
  const ids = await redis.zRange('community', 0, limit - 1, {
    by: 'rank',
    reverse: true,
  })
  if (!ids.length) return []
  const raws = await redis.mGet(ids.map(m => `puzzle:${m.member}`))
  return raws.flatMap(r => (r ? [JSON.parse(r) as CommunityPuzzle] : []))
}

const STAT_FIELDS = ['played', 'solved', 'tries1', 'tries2', 'tries3', 'lost']

export async function dbGetStats(id: string): Promise<PuzzleStats> {
  const h = await redis.hGetAll(`stats:${id}`)
  const out: Record<string, number> = {}
  for (const f of STAT_FIELDS) out[f] = Number(h[f] ?? 0)
  return out as PuzzleStats
}

/** Counts one finished play per user: won after n tries, or lost. */
export async function dbRecordFinish(
  id: string,
  t2: string,
  won: boolean,
  tries: number,
): Promise<PuzzleStats> {
  const key = `stats:${id}`
  // HSETNX is the claim: two racing requests from one user count once.
  if ((await redis.hSetNX(`${key}:users`, t2, '1')) !== 1) return dbGetStats(id)
  await redis.hIncrBy(key, 'played', 1)
  if (won) {
    await redis.hIncrBy(key, 'solved', 1)
    await redis.hIncrBy(key, `tries${Math.min(3, Math.max(1, tries))}`, 1)
  } else await redis.hIncrBy(key, 'lost', 1)
  return dbGetStats(id)
}

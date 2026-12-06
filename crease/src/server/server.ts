import {once} from 'node:events'
import type {IncomingMessage, ServerResponse} from 'node:http'
import {context, reddit, redis, settings} from '@devvit/web/server'
import type {
  PartialJsonValue,
  TriggerResponse,
  UiResponse,
} from '@devvit/web/shared'
import {
  type Attempt,
  type CommunityPuzzle,
  Endpoint,
  EndpointMethod,
  type ErrorRsp,
  type InitRsp,
  type MakerReq,
  type MakerRsp,
  type PostKind,
  type ResultReq,
  type ResultRsp,
  type ShareReq,
  type ShareRsp,
} from '../shared/api.ts'
import {
  buildStarterCommunityPuzzles,
  formatShortDate,
  formatUTCDateKey,
  generateDailyPuzzle,
  MAX_TRIES,
} from '../shared/crease.ts'
import {
  appendAttempts,
  ensureDailyPost,
  MAKER_POSTS_PER_DAY,
  postUrl,
  takeSlot,
} from '../shared/guard.ts'
import {
  checkAttempt,
  dateFromKey,
  finishStreak,
  holesFor,
  isDateKey,
  liveStreak,
  validFolds,
  validPt,
} from '../shared/logic.ts'
import {
  ensureScoreThread,
  SCORE_THREAD_TEXT,
  shareOnce,
  shareToThread,
} from '../shared/thread.ts'
import {isShareText} from '../shared/ux.ts'
import {
  dbAddPuzzle,
  dbClaimDaily,
  dbClaimScoreThread,
  dbClaimShare,
  dbClearScoreThread,
  dbGetDaily,
  dbGetDailyPost,
  dbGetPlay,
  dbGetPost,
  dbGetPuzzle,
  dbGetScoreThread,
  dbGetSolved,
  dbGetStats,
  dbGetStreak,
  dbHasShared,
  dbListPuzzles,
  dbMarkSolved,
  dbRecordFinish,
  dbReleaseDaily,
  dbReleaseScoreThread,
  dbReleaseShare,
  dbScoreThreadLockAge,
  dbSetDaily,
  dbSetDailyPost,
  dbSetPlay,
  dbSetPost,
  dbSetScoreThread,
  dbSetStreak,
} from './db.ts'
import {cleanMakerName} from './names.ts'

type AnyRsp =
  | InitRsp
  | ResultRsp
  | MakerRsp
  | ShareRsp
  | UiResponse
  | TriggerResponse
  | ErrorRsp

class HttpErr extends Error {
  readonly status: number
  constructor(status: number, msg: string) {
    super(msg)
    this.status = status
  }
}

export async function onReq(
  reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  try {
    await route(reqMsg, rspMsg)
  } catch (err) {
    const status = err instanceof HttpErr ? err.status : 500
    const msg =
      err instanceof HttpErr ? err.message : 'server error, please try again'
    console.error(err instanceof Error ? err.stack : err)
    writeJson<ErrorRsp>(status, {error: msg, status}, rspMsg)
  }
}

async function route(
  reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  const endpoint = reqMsg.url?.slice(1).split('?')[0] as Endpoint
  const method = EndpointMethod[endpoint]

  let rsp: AnyRsp
  if (method !== reqMsg.method) {
    rsp = {error: 'not found', status: 404}
  } else {
    switch (endpoint) {
      case Endpoint.Init:
        rsp = await routeInit()
        break
      case Endpoint.Result:
        rsp = await routeResult(await readJson<ResultReq>(reqMsg))
        break
      case Endpoint.Maker:
        rsp = await routeMaker(await readJson<MakerReq>(reqMsg))
        break
      case Endpoint.Share:
        rsp = await routeShare(await readJson<ShareReq>(reqMsg))
        break
      case Endpoint.OnMenuNewPost:
        rsp = await routeMenuNewPost()
        break
      case Endpoint.OnAppInstall:
      case Endpoint.OnDailyCron:
        await createDailyPost(todayKey())
        rsp = {}
        break
      default:
        endpoint satisfies never
        rsp = {error: 'not found', status: 404}
        break
    }
  }

  writeJson<PartialJsonValue>('status' in rsp ? rsp.status : 200, rsp, rspMsg)
}

function todayKey(): string {
  return formatUTCDateKey(new Date())
}

function requireUser(): string {
  if (!context.userId) throw new HttpErr(401, 'log in to play')
  return context.userId
}

/** Which puzzle this post shows; posts we did not record show today's daily. */
async function postKind(): Promise<PostKind> {
  const d = context.postData as Partial<PostKind> | undefined
  if (d?.kind === 'daily' && isDateKey(d.dateKey))
    return {kind: 'daily', dateKey: d.dateKey as string}
  if (d?.kind === 'maker' && typeof d.puzzleId === 'string')
    return {kind: 'maker', puzzleId: d.puzzleId}
  const t3 = context.postId
  const stored = t3 ? await dbGetPost(t3) : undefined
  return stored ?? {kind: 'daily', dateKey: todayKey()}
}

async function routeInit(): Promise<InitRsp> {
  const post = await postKind()
  const uid = context.userId
  let community = await dbListPuzzles()
  if (!community.length) {
    for (const p of buildStarterCommunityPuzzles() as CommunityPuzzle[])
      await dbAddPuzzle(p)
    community = await dbListPuzzles()
  }
  // A maker post older than the newest list still needs its own puzzle.
  if (post.kind === 'maker' && !community.some(p => p.id === post.puzzleId)) {
    const own = await dbGetPuzzle(post.puzzleId)
    if (own) community = [own, ...community]
  }
  const statsId =
    post.kind === 'daily' ? `daily-${post.dateKey}` : post.puzzleId
  const today = todayKey()
  let todayT3 = await dbGetDailyPost(today)
  if (!todayT3) {
    // Every missed cron run is healed by the first visitor of the day.
    try {
      const r = await createDailyPost(today)
      if (r.status !== 'busy') todayT3 = r.postId
    } catch (err) {
      console.error(
        'daily post on init failed',
        err instanceof Error ? err.message : err,
      )
    }
  }
  const onToday =
    post.kind !== 'daily' ||
    post.dateKey === today ||
    todayT3 === context.postId
  return {
    post,
    username: context.username ?? null,
    streak: uid
      ? liveStreak(await dbGetStreak(uid), todayKey())
      : {count: 0, best: 0, lastDate: null},
    daily:
      uid && post.kind === 'daily'
        ? ((await dbGetDaily(uid, post.dateKey)) ?? null)
        : null,
    community,
    solved: uid ? await dbGetSolved(uid) : [],
    stats: await dbGetStats(statsId),
    shared:
      uid && context.postId ? await dbHasShared(context.postId, uid) : false,
    todayPostUrl:
      todayT3 && !onToday
        ? postUrl(context.subredditName ?? '', todayT3)
        : null,
  }
}

async function routeResult(req: ResultReq): Promise<ResultRsp> {
  const uid = requireUser()
  const isDaily = isDateKey(req.dateKey)
  let target
  let puzzleId: string
  if (isDaily) {
    if ((req.dateKey as string) > todayKey())
      throw new HttpErr(400, 'that daily is not out yet')
    puzzleId = `daily-${req.dateKey}`
    target = generateDailyPuzzle(dateFromKey(req.dateKey as string)).targetHoles
  } else {
    const p = await dbGetPuzzle(String(req.puzzleId))
    if (!p) throw new HttpErr(404, 'no such puzzle')
    puzzleId = p.id
    target = p.targetHoles
  }

  // Replay every attempt server-side; the client's verdict is not trusted.
  const prior = isDaily
    ? await dbGetDaily(uid, req.dateKey as string)
    : await dbGetPlay(uid, puzzleId)
  if (prior && prior.status !== 'playing')
    return {streak: await dbGetStreak(uid), stats: await dbGetStats(puzzleId)}
  // Stored tries are kept; the client can only add, never drop a miss.
  const sent = Array.isArray(req.state?.attempts) ? req.state.attempts : []
  const attempts = appendAttempts(prior?.attempts ?? [], sent, MAX_TRIES).map(
    a => checkAttempt(target, a as Attempt),
  )
  if (attempts.some(a => a === null)) throw new HttpErr(400, 'bad attempt')
  const ok = attempts as NonNullable<(typeof attempts)[number]>[]
  const won = ok.some(a => a.won)
  const status = won ? 'won' : ok.length >= MAX_TRIES ? 'lost' : 'playing'

  let streak = await dbGetStreak(uid)
  let stats = await dbGetStats(puzzleId)
  if (isDaily) {
    await dbSetDaily(uid, req.dateKey as string, {status, attempts: ok})
    if (status !== 'playing') {
      const next = finishStreak(streak, req.dateKey as string, todayKey(), won)
      if (next !== streak) {
        streak = next
        await dbSetStreak(uid, streak)
      }
      await maybeStreakFlair(next.count)
    }
  } else {
    await dbSetPlay(uid, puzzleId, {status, attempts: ok})
    if (won) await dbMarkSolved(uid, puzzleId)
  }
  if (status !== 'playing')
    stats = await dbRecordFinish(puzzleId, uid, won, ok.length)
  streak = liveStreak(streak, todayKey())
  return {streak, stats}
}

/** Mod setting `streakFlair` (default off): show the daily streak as user flair. Never blocks a result. */
async function maybeStreakFlair(count: number): Promise<void> {
  try {
    if (!context.username || !(await settings.get<boolean>('streakFlair')))
      return
    await reddit.setUserFlair({
      subredditName: context.subredditName,
      username: context.username,
      text: count > 0 ? `Crease streak ${count}` : 'Crease',
    })
  } catch (err) {
    console.error(
      'streak flair failed',
      err instanceof Error ? err.message : err,
    )
  }
}

async function routeMaker(req: MakerReq): Promise<MakerRsp> {
  const uid = requireUser()
  if (
    !validFolds(req.folds) ||
    !req.folds.length ||
    !validPt(req.punch, req.folds)
  )
    throw new HttpErr(400, 'bad puzzle')
  const holes = holesFor(req.folds, req.punch)
  if (holes.length < 2) throw new HttpErr(400, 'pattern needs 2+ holes')
  const name = cleanMakerName(req.name)
  if (!name)
    throw new HttpErr(
      400,
      'pick another name: that one did not pass the word filter',
    )
  if (
    !(await takeSlot(redis, `maker:${uid}:${todayKey()}`, MAKER_POSTS_PER_DAY))
  )
    throw new HttpErr(
      429,
      `you can post ${MAKER_POSTS_PER_DAY} puzzles a day; try again tomorrow`,
    )
  const puzzle: CommunityPuzzle = {
    id: `u-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`,
    name,
    folds: req.folds,
    punch: req.punch,
    targetHoles: holes,
    createdAt: Date.now(),
    author: context.username ?? undefined,
  }
  const post = await reddit.submitCustomPost({
    subredditName: context.subredditName,
    title: `Crease puzzle: "${name}" by u/${puzzle.author ?? 'someone'}`,
    entry: 'default',
    postData: {kind: 'maker', puzzleId: puzzle.id},
    textFallback: {text: `A Crease fold-and-punch puzzle: "${name}".`},
  })
  puzzle.postUrl = post.url
  await dbAddPuzzle(puzzle)
  await dbSetPost(post.id, {kind: 'maker', puzzleId: puzzle.id})
  return {puzzle, postUrl: post.url}
}

async function routeShare(req: ShareReq): Promise<ShareRsp> {
  const uid = requireUser()
  const t3 = context.postId
  if (!t3) throw new HttpErr(400, 'no post')
  // Only our own spoiler-free one-line result: "Crease · Nov 23 · solved in 2/3 ...".
  const text = String(req.text ?? '')
  if (!isShareText(text)) throw new HttpErr(400, 'bad share')
  // Never top-level: a reply under the post's one pinned app comment.
  const done = await shareOnce(
    {
      claim: () => dbClaimShare(t3, uid),
      release: () => dbReleaseShare(t3, uid),
    },
    () =>
      shareToThread(t3, text, context.username, {
        ensure: scoreThread,
        alive: async t1 => {
          const c = await reddit.getCommentById(t1 as `t1_${string}`)
          return !c.removed && !c.spam && c.authorName !== '[deleted]'
        },
        clear: dbClearScoreThread,
        submit: o => reddit.submitComment({...o, id: o.id as `t1_${string}`}),
      }),
  )
  if (done === 'already') throw new HttpErr(409, 'already shared')
  if (!done) throw new HttpErr(503, 'please try sharing again in a moment')
  return {ok: true}
}

/** The post's pinned "share your result" comment, made once by the app. */
function scoreThread(t3: string) {
  return ensureScoreThread(t3, {
    get: dbGetScoreThread,
    claim: dbClaimScoreThread,
    release: dbReleaseScoreThread,
    lockAge: dbScoreThreadLockAge,
    submit: async id => {
      const c = await reddit.submitComment({
        id: id as `t3_${string}`,
        text: SCORE_THREAD_TEXT,
        runAs: 'APP',
      })
      return c.id
    },
    store: dbSetScoreThread,
    pin: async t1 =>
      (await reddit.getCommentById(t1 as `t1_${string}`)).distinguish(true),
    wait: ms => new Promise(r => setTimeout(r, ms)),
  })
}

/** Creates the daily post once per UTC day, whoever asks; safe to call often. */
async function createDailyPost(dateKey: string) {
  const r = await ensureDailyPostOnly(dateKey)
  if (r.status !== 'busy') {
    try {
      await scoreThread(r.postId)
    } catch (err) {
      // Shares create it later if this fails.
      console.error(
        'score thread failed',
        err instanceof Error ? err.message : err,
      )
    }
  }
  return r
}

function ensureDailyPostOnly(dateKey: string) {
  return ensureDailyPost(dateKey, {
    existing: dbGetDailyPost,
    claim: dbClaimDaily,
    release: dbReleaseDaily,
    submit: async () => {
      const p = generateDailyPuzzle(dateFromKey(dateKey))
      return reddit.submitCustomPost({
        subredditName: context.subredditName,
        title: `Crease daily · ${formatShortDate(dateFromKey(dateKey))} · ${p.difficultyLabel}`,
        entry: 'default',
        postData: {kind: 'daily', dateKey},
        textFallback: {
          text: `Today's Crease: fold the paper, punch once, match the holes. ${p.difficultyLabel}.`,
        },
      })
    },
    record: async (d, t3) => {
      await dbSetPost(t3, {kind: 'daily', dateKey: d})
      await dbSetDailyPost(d, t3)
    },
    urlFor: t3 => postUrl(context.subredditName ?? '', t3),
  })
}

/** Mod menu: never a second post for the day, however many clicks. */
async function routeMenuNewPost(): Promise<UiResponse> {
  const r = await createDailyPost(todayKey())
  if (r.status === 'busy')
    return {
      showToast: {
        text: "Today's Crease is being posted; try again in a minute.",
      },
    }
  return {
    showToast: {
      text:
        r.status === 'created'
          ? "Today's Crease post created."
          : "Today's Crease is already posted; opening it.",
      appearance: 'success',
    },
    navigateTo: r.url,
  }
}

const MAX_BODY = 64 * 1024

async function readJson<T>(reqMsg: IncomingMessage): Promise<T> {
  const chunks: Uint8Array[] = []
  let size = 0
  reqMsg.on('data', chunk => {
    size += chunk.length
    if (size <= MAX_BODY) chunks.push(chunk)
  })
  await once(reqMsg, 'end')
  if (size > MAX_BODY) throw new HttpErr(413, 'request too large')
  try {
    return JSON.parse(`${Buffer.concat(chunks)}`)
  } catch {
    throw new HttpErr(400, 'bad json')
  }
}

function writeJson<T extends PartialJsonValue>(
  status: number,
  json: Readonly<T>,
  rsp: ServerResponse,
): void {
  const body = JSON.stringify(json)
  const len = Buffer.byteLength(body)
  rsp.writeHead(status, {
    'Content-Length': len,
    'Content-Type': 'application/json',
  })
  rsp.end(body)
}

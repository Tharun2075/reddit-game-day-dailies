import { serve } from '@hono/node-server';
import { context, createServer, getServerPort, reddit, redis, settings } from '@devvit/web/server';
import type { MenuItemRequest, UiResponse } from '@devvit/web/shared';
import { Hono } from 'hono';
import type { Context } from 'hono';
import { buildShareComment, streakFlairText, toRedditComment, withPlayerName } from '../shared/polish.js';
import { addUtcDays, getUtcDayKey } from '../shared/stats.js';
import type {
  ApiErrorResponse,
  ResultsResponse,
  SubmitRequest,
  ShareResponse,
  SubmitResponse,
  TeaserResponse,
  ProgressRequest,
  TodayResponse,
} from '../shared/types.js';
import { ensureDailyPost, ensureScoreThread } from './core/post.js';
import { replyUnderThreadWith } from './core/scoreThread.js';
import { postPermalink } from './core/dailyPost.js';
import {
  AlreadyPlayedError,
  DayRolloverError,
  KEYS,
  PLAYER_DAY_TTL_S,
  ValidationError,
  buildDayResults,
  ensureQuestionsForDay,
  getUserStreak,
  getUserSubmission,
  getUserProgress,
  getScoreAtSubmit,
  saveUserProgress,
  recordUserSubmission,
} from './store.js';
import type { RedisLike } from './store.js';
import { approveSuggestion, storePending } from './suggestions.js';

const r: RedisLike = redis;
const app = new Hono();

const fail = (c: Context, status: 400 | 401 | 403 | 409 | 500, error: string, code?: string) =>
  c.json<ApiErrorResponse>(code ? { error, code } : { error }, status);
const errText = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);

async function player(): Promise<{ userId: string; username: string } | null> {
  const userId = context.userId;
  if (!userId) return null;
  const username = (await reddit.getCurrentUsername().catch(() => undefined)) ?? 'redditor';
  return { userId, username };
}

/** The post's own day (older posts stay on their day), else today. */
function postDayKey(todayKey: string): string {
  const postDay = context.postData?.dayKey;
  return typeof postDay === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(postDay) && postDay <= todayKey
    ? postDay
    : todayKey;
}

// The splash loads in every feed view, so its teaser is cached per day for 30 s.
const TEASER_TTL_MS = 30_000;
const teaserCache = new Map<string, { at: number; body: TeaserResponse }>();

/**
 * Today's post id; the first visit of the day creates the post if the scheduler missed it.
 * Never throws: a failed create is retried by the next visit or the hourly scheduler run.
 */
async function todayPostId(todayKey: string): Promise<string | null> {
  const id = await r.get(KEYS.post(todayKey));
  if (id) return id;
  try {
    return (await ensureDailyPost(r, todayKey)).id || null;
  } catch (e) {
    console.error('daily post self-heal failed', errText(e, 'unknown'));
    return null;
  }
}

app.get('/api/teaser', async (c) => {
  try {
    void todayPostId(getUtcDayKey());
    const dayKey = postDayKey(getUtcDayKey());
    const hit = teaserCache.get(dayKey);
    let body = hit && Date.now() - hit.at < TEASER_TTL_MS ? hit.body : null;
    if (!body) {
      const [questions, playersRaw] = await Promise.all([
        ensureQuestionsForDay(r, dayKey),
        r.get(KEYS.players(dayKey)),
      ]);
      body = {
        dayKey,
        prompt: questions[0]?.prompt ?? '',
        questionCount: questions.length,
        players: Number(playersRaw ?? 0) || 0,
        myScore: null,
        maxScore: questions.length * 100,
      };
      teaserCache.set(dayKey, { at: Date.now(), body });
    }
    // The shared part is cached; the viewer's own score is looked up per request, never cached.
    const userId = context.userId;
    const mine = userId ? await getUserSubmission(r, dayKey, userId) : null;
    if (mine) {
      const questions = await ensureQuestionsForDay(r, dayKey);
      body = { ...body, myScore: (await buildDayResults(r, dayKey, questions, mine)).totalScore };
    }
    c.header('Cache-Control', 'private, max-age=30');
    return c.json<TeaserResponse>(body);
  } catch (e) {
    return fail(c, 500, errText(e, 'Failed to load the teaser.'));
  }
});

app.get('/api/today', async (c) => {
  try {
    const me = await player();
    if (!me) return fail(c, 401, 'Sign in to Reddit to play.', 'AUTH');
    const todayKey = getUtcDayKey();
    const dayKey = postDayKey(todayKey);
    const questions = await ensureQuestionsForDay(r, dayKey);
    const [submission, streak, progress, scoreAtSubmit, todayId] = await Promise.all([
      getUserSubmission(r, dayKey, me.userId),
      getUserStreak(r, me.userId, dayKey),
      getUserProgress(r, dayKey, me.userId, questions),
      getScoreAtSubmit(r, dayKey, me.userId),
      todayPostId(todayKey),
    ]);
    const subredditName = context.subredditName ?? 'reddit';
    const payload: TodayResponse = {
      dayKey,
      isToday: dayKey === todayKey,
      subredditName,
      username: me.username,
      questions,
      hasPlayed: Boolean(submission),
      streak,
      submission,
      results: submission ? await buildDayResults(r, dayKey, questions, submission) : null,
      progress: submission || dayKey !== todayKey ? null : progress,
      scoreAtSubmit,
      todayPostUrl: dayKey !== todayKey && todayId ? postPermalink(subredditName, todayId) : null,
    };
    return c.json(payload);
  } catch (e) {
    return fail(c, 500, errText(e, 'Failed to load today’s game.'));
  }
});

app.post('/api/submit', async (c) => {
  try {
    const me = await player();
    if (!me) return fail(c, 401, 'Sign in to Reddit to play.', 'AUTH');
    const body = (await c.req.json().catch(() => ({}))) as Partial<SubmitRequest>;
    const todayKey = getUtcDayKey();
    const out = await recordUserSubmission(r, {
      dayKey: body.dayKey ?? todayKey,
      todayKey,
      userId: me.userId,
      username: me.username,
      answers: body.answers ?? [],
    });
    await applyStreakFlair(me.username, out.streak.current);
    return c.json<SubmitResponse>({ ok: true, ...out });
  } catch (e) {
    if (e instanceof DayRolloverError) return fail(c, 409, e.message, 'DAY_ROLLOVER');
    if (e instanceof AlreadyPlayedError) return fail(c, 409, e.message, 'ALREADY_PLAYED');
    if (e instanceof ValidationError) return fail(c, 400, e.message, 'VALIDATION_ERROR');
    return fail(c, 500, errText(e, 'Failed to submit answers.'));
  }
});

app.post('/api/progress', async (c) => {
  try {
    const me = await player();
    if (!me) return fail(c, 401, 'Sign in to Reddit to play.', 'AUTH');
    const body = (await c.req.json().catch(() => ({}))) as Partial<ProgressRequest>;
    const todayKey = getUtcDayKey();
    const progress = await saveUserProgress(r, {
      dayKey: body.dayKey ?? todayKey,
      todayKey,
      userId: me.userId,
      progress: body.progress,
    });
    return c.json({ ok: true, progress });
  } catch (e) {
    if (e instanceof DayRolloverError) return fail(c, 409, e.message, 'DAY_ROLLOVER');
    if (e instanceof AlreadyPlayedError) return fail(c, 409, e.message, 'ALREADY_PLAYED');
    return fail(c, 500, errText(e, 'Failed to save progress.'));
  }
});

app.get('/api/results', async (c) => {
  try {
    const me = await player();
    if (!me) return fail(c, 401, 'Sign in to Reddit to play.', 'AUTH');
    const q = c.req.query('day');
    const dayKey = q && /^\d{4}-\d{2}-\d{2}$/.test(q) ? q : getUtcDayKey();
    const submission = await getUserSubmission(r, dayKey, me.userId);
    if (!submission) return fail(c, 403, 'Play first to see the crowd.', 'NOT_PLAYED');
    const questions = await ensureQuestionsForDay(r, dayKey);
    return c.json<ResultsResponse>({
      dayKey,
      results: await buildDayResults(r, dayKey, questions, submission),
    });
  } catch (e) {
    return fail(c, 500, errText(e, 'Failed to load results.'));
  }
});

/** Mod setting "streakFlair" (default off): show the player's streak as their user flair. */
async function applyStreakFlair(username: string, streakDays: number): Promise<void> {
  const subredditName = context.subredditName;
  const text = streakFlairText(streakDays);
  if (!subredditName || !text) return;
  try {
    if ((await settings.get<boolean>('streakFlair')) !== true) return;
    await reddit.setUserFlair({ subredditName, username, text });
  } catch (e) {
    // Flair is a bonus; a missing mod permission must never block the game.
    console.warn('streak flair skipped', errText(e, 'unknown'));
  }
}

/** Server-side share text, so the preview and the posted comment use the same numbers. */
async function shareText(dayKey: string, userId: string): Promise<string | null> {
  const submission = await getUserSubmission(r, dayKey, userId);
  if (!submission) return null;
  const questions = await ensureQuestionsForDay(r, dayKey);
  const [results, streak] = await Promise.all([
    buildDayResults(r, dayKey, questions, submission),
    getUserStreak(r, userId, getUtcDayKey()),
  ]);
  return buildShareComment(results, streak.current);
}

// Share is user-initiated only: GET returns the preview, POST posts it as the user after they confirm.
app.get('/api/share', async (c) => {
  try {
    const me = await player();
    if (!me) return fail(c, 401, 'Sign in to Reddit to play.', 'AUTH');
    const dayKey = postDayKey(getUtcDayKey());
    const text = await shareText(dayKey, me.userId);
    if (!text) return fail(c, 403, 'Play first to share a score.', 'NOT_PLAYED');
    const alreadyShared = Boolean(await r.hGet(KEYS.shared(dayKey), me.userId));
    return c.json<ShareResponse>({ text, alreadyShared });
  } catch (e) {
    return fail(c, 500, errText(e, 'Failed to build the share text.'));
  }
});

app.post('/api/share', async (c) => {
  const me = await player();
  if (!me) return fail(c, 401, 'Sign in to Reddit to play.', 'AUTH');
  const postId = context.postId;
  if (!postId) return fail(c, 400, 'Open the MEDIAN post to share.', 'NO_POST');
  const dayKey = postDayKey(getUtcDayKey());
  const body = (await c.req.json().catch(() => ({}))) as { text?: string };
  let claimed = false;
  try {
    const text = await shareText(dayKey, me.userId);
    if (!text) return fail(c, 403, 'Play first to share a score.', 'NOT_PLAYED');
    // The crowd may have moved since the preview; never post words the player did not see.
    if (body.text !== text) {
      return c.json<ShareResponse & { error: string; code: string }>(
        { text, alreadyShared: false, error: 'Your score moved. Check the new text.', code: 'STALE_PREVIEW' },
        409
      );
    }
    // The name goes on after the preview comparison, so STALE_PREVIEW never sees it.
    const named = withPlayerName(
      toRedditComment(text),
      await reddit.getCurrentUsername().catch(() => undefined)
    );
    claimed = (await r.hSetNX(KEYS.shared(dayKey), me.userId, 'pending')) === 1;
    if (!claimed) return fail(c, 409, 'You already shared today’s score.', 'ALREADY_SHARED');
    // Scores go as replies under the post's one pinned app comment, never top-level.
    // A thread a mod deleted is re-made once (replyUnderThreadWith).
    const comment = await replyUnderThreadWith(
      r,
      postId,
      () => ensureScoreThread(r, postId),
      (threadId) =>
        reddit.submitComment({
          id: threadId as `t1_${string}`,
          text: named,
          runAs: 'USER',
        }),
      (threadId) => reddit.getCommentById(threadId as `t1_${string}`)
    );
    await r.hSet(KEYS.shared(dayKey), { [me.userId]: comment.id });
    await r.expire(KEYS.shared(dayKey), PLAYER_DAY_TTL_S);
    return c.json<ShareResponse>({ text, alreadyShared: true, commentUrl: comment.permalink });
  } catch (e) {
    if (claimed) await r.hDel(KEYS.shared(dayKey), [me.userId]).catch(() => 0);
    console.error('share failed', errText(e, 'unknown'));
    return fail(c, 500, 'Reddit did not take the comment. Please try again in a moment.');
  }
});

// ---- internal: triggers, scheduler, mod menu ----

app.post('/internal/on-app-install', async (c) => {
  try {
    const post = await ensureDailyPost(r);
    return c.json({ status: 'success', message: `Daily post ${post.id}` });
  } catch (e) {
    return c.json({ status: 'error', message: errText(e, 'install failed') }, 400);
  }
});

app.post('/internal/scheduler/daily-post', async (c) => {
  try {
    const day = getUtcDayKey();
    await ensureQuestionsForDay(r, day);
    const post = await ensureDailyPost(r, day);
    return c.json({ status: 'success', message: `post ${post.id} created=${post.created}` });
  } catch (e) {
    return c.json({ status: 'error', message: errText(e, 'daily post failed') }, 500);
  }
});

app.post('/internal/scheduler/pick-tomorrow', async (c) => {
  try {
    const today = getUtcDayKey();
    const postId = await r.get(KEYS.post(today));
    let pending = 0;
    if (postId?.startsWith('t3_')) {
      const comments = await reddit
        .getComments({ postId: postId as `t3_${string}`, depth: 1, sort: 'top', limit: 500, pageSize: 100 })
        .all();
      const topLevel = comments
        .filter((cm) => cm.parentId === postId)
        .map((cm) => ({ id: cm.id, body: cm.body, score: cm.score, authorName: cm.authorName }));
      pending = (await storePending(r, topLevel)).length;
    }
    return c.json({ status: 'success', message: `pending=${pending} tomorrow=${addUtcDays(today, 1)}` });
  } catch (e) {
    return c.json({ status: 'error', message: errText(e, 'pick failed') }, 500);
  }
});

app.post('/internal/menu/post-create', async (c) => {
  try {
    const post = await ensureDailyPost(r);
    const res: UiResponse = post.created
      ? { navigateTo: post.url }
      : { showToast: 'Today’s MEDIAN post already exists.' };
    return c.json(res);
  } catch (e) {
    return c.json<UiResponse>({ showToast: errText(e, 'Could not create the post.') });
  }
});

app.post('/internal/menu/approve-suggestion', async (c) => {
  try {
    const { targetId } = (await c.req.json()) as MenuItemRequest;
    const cm = await reddit.getCommentById(targetId as `t1_${string}`);
    const out = await approveSuggestion(r, {
      id: cm.id,
      body: cm.body,
      score: cm.score,
      authorName: cm.authorName,
    });
    return c.json<UiResponse>({
      showToast: out.ok
        ? { text: `Approved for an upcoming day: “${out.question.prompt}”`, appearance: 'success' }
        : out.reason,
    });
  } catch (e) {
    return c.json<UiResponse>({ showToast: errText(e, 'Approve failed.') });
  }
});

app.post('/internal/menu/review-suggestions', async (c) => {
  try {
    const [pending, approved] = await Promise.all([r.hGetAll(KEYS.pending), r.zRange(KEYS.approved, 0, -1)]);
    return c.json<UiResponse>({
      showToast: `${Object.keys(pending).length} top suggestions waiting, ${approved.length} approved. Approve one from its comment menu.`,
    });
  } catch (e) {
    return c.json<UiResponse>({ showToast: errText(e, 'Could not read suggestions.') });
  }
});

serve({ fetch: app.fetch, createServer, port: getServerPort() });

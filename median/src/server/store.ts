import { QUESTIONS, pickQuestionIdsForDay, resolveQuestions } from '../shared/questions.js';
import {
  addUtcDays,
  buildHistogram,
  computeMedianFromCounts,
  scoreGuess,
  snapToQuestionStep,
} from '../shared/stats.js';
import type {
  AnswerPair,
  DayResultsPayload,
  Question,
  QuestionResult,
  StreakInfo,
  UserSubmission,
} from '../shared/types.js';
import { priorsFor, MIN_REAL_FOR_PURE_MEDIAN } from './priors.js';
import { sanitizeProgress } from '../shared/progress.js';
import type { PlayProgress } from '../shared/progress.js';

/** The subset of the Devvit redis client this game uses; injected so tests can run on a fake. */
export interface RedisLike {
  get(key: string): Promise<string | undefined>;
  set(key: string, value: string, options?: { nx?: boolean; expiration?: Date }): Promise<unknown>;
  incrBy(key: string, value: number): Promise<number>;
  hSetNX(key: string, field: string, value: string): Promise<number>;
  hGet(key: string, field: string): Promise<string | undefined>;
  hSet(key: string, fieldValues: Record<string, string>): Promise<number>;
  hDel(key: string, fields: string[]): Promise<number>;
  hGetAll(key: string): Promise<Record<string, string>>;
  hIncrBy(key: string, field: string, value: number): Promise<number>;
  zAdd(key: string, ...members: { member: string; score: number }[]): Promise<number>;
  zRange(key: string, start: number, stop: number): Promise<{ member: string; score: number }[]>;
  zRem(key: string, members: string[]): Promise<number>;
  expire(key: string, seconds: number): Promise<void>;
  del(...keys: string[]): Promise<void>;
}

export const KEYS = {
  scoreThread: (postId: string) => `median:score_thread:${postId}`,
  scoreThreadLock: 'median:score_thread_lock',
  schedule: (day: string) => `median:schedule:${day}`,
  recentIds: 'median:recent_question_ids',
  played: (day: string) => `median:played:${day}`,
  progress: (day: string) => `median:progress:${day}`,
  counts: (day: string, qid: string) => `median:counts:${day}:${qid}`,
  players: (day: string) => `median:players:${day}`,
  streak: (userId: string) => `median:streak:${userId}`,
  shared: (day: string) => `median:shared:${day}`,
  post: (day: string) => `median:post:${day}`,
  scoreAtSubmit: (day: string) => `median:score_at_submit:${day}`,
  pending: 'median:suggestions:pending',
  approved: 'median:suggestions:approved',
};

export const QUESTIONS_PER_DAY = 5;
export const MAX_COMMUNITY_PER_DAY = 2;
/** A question comes back only after every other seed question has had a turn. */
export const MAX_RECENT_HISTORY = Math.max(0, QUESTIONS.length - QUESTIONS_PER_DAY);
/** The schedule owner key only picks one builder; it expires so Redis does not keep one per day forever. */
export const SCHEDULE_OWNER_TTL_S = 7 * 86400;
/** Per-player keys expire so the install's Redis quota never fills; shared counts stay for old posts. */
export const PLAYER_DAY_TTL_S = 120 * 86400;
export const STREAK_TTL_S = 60 * 86400;

export class AlreadyPlayedError extends Error {
  constructor() {
    super('You have already played today’s MEDIAN.');
    this.name = 'AlreadyPlayedError';
  }
}

export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ValidationError';
  }
}

export class DayRolloverError extends Error {
  constructor(public readonly currentDay: string) {
    super('A new MEDIAN day started. Reload for today’s questions.');
    this.name = 'DayRolloverError';
  }
}

function parseJson<T>(raw: string | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

async function buildSchedule(r: RedisLike, dayKey: string): Promise<Question[]> {
  // Approved community questions first (highest votes), the seed bank fills the rest.
  const approved = await r.zRange(KEYS.approved, 0, -1);
  const community = approved
    .slice()
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_COMMUNITY_PER_DAY)
    .map((m) => ({ member: m.member, q: parseJson<Question | null>(m.member, null) }))
    .filter((x): x is { member: string; q: Question } => x.q !== null);

  const recent = parseJson<string[]>(await r.get(KEYS.recentIds), []);
  const seedIds = pickQuestionIdsForDay(dayKey, recent, QUESTIONS_PER_DAY - community.length);
  const seeds = resolveQuestions(seedIds).map((q) => ({ ...q, source: 'seed' as const }));
  const questions = [...community.map((c) => c.q), ...seeds];

  // First writer wins, so two concurrent builders agree on one schedule.
  // The schedule is deterministic, so two builders write equal JSON; a random owner token
  // picks exactly one of them to run the side effects below.
  const token = `${Date.now()}-${Math.random()}`;
  await r.set(`${KEYS.schedule(dayKey)}:owner`, token, {
    nx: true,
    expiration: new Date(Date.now() + SCHEDULE_OWNER_TTL_S * 1000),
  });
  await r.set(KEYS.schedule(dayKey), JSON.stringify(questions), { nx: true });
  const stored = parseJson<Question[]>(await r.get(KEYS.schedule(dayKey)), questions);
  if ((await r.get(`${KEYS.schedule(dayKey)}:owner`)) === token) {
    if (community.length) await r.zRem(KEYS.approved, community.map((c) => c.member));
    await r.set(KEYS.recentIds, JSON.stringify([...recent, ...seedIds].slice(-MAX_RECENT_HISTORY)));
  }
  return stored;
}

export async function ensureQuestionsForDay(r: RedisLike, dayKey: string): Promise<Question[]> {
  const existing = parseJson<unknown>(await r.get(KEYS.schedule(dayKey)), null);
  if (Array.isArray(existing) && existing.length === QUESTIONS_PER_DAY) {
    return existing.every((x) => typeof x === 'string')
      ? resolveQuestions(existing as string[])
      : (existing as Question[]);
  }
  return buildSchedule(r, dayKey);
}

export async function getUserSubmission(
  r: RedisLike,
  dayKey: string,
  userId: string
): Promise<UserSubmission | null> {
  return parseJson<UserSubmission | null>(await r.hGet(KEYS.played(dayKey), userId), null);
}

/** Half-played state; always sanitized against the day's questions, so a stale save cannot break play. */
export async function getUserProgress(
  r: RedisLike,
  dayKey: string,
  userId: string,
  questions: Question[]
): Promise<PlayProgress> {
  return sanitizeProgress(questions, parseJson<unknown>(await r.hGet(KEYS.progress(dayKey), userId), null));
}

export async function saveUserProgress(
  r: RedisLike,
  params: { dayKey: string; todayKey: string; userId: string; progress: unknown }
): Promise<PlayProgress> {
  const { dayKey, todayKey, userId } = params;
  if (dayKey !== todayKey) throw new DayRolloverError(todayKey);
  if (await r.hGet(KEYS.played(dayKey), userId)) throw new AlreadyPlayedError();
  const questions = await ensureQuestionsForDay(r, dayKey);
  const progress = sanitizeProgress(questions, params.progress);
  await r.hSet(KEYS.progress(dayKey), { [userId]: JSON.stringify(progress) });
  await r.expire(KEYS.progress(dayKey), PLAYER_DAY_TTL_S);
  return progress;
}

const EMPTY_STREAK: StreakInfo = { current: 0, best: 0, lastPlayedDay: null };

/** A streak survives while the last play was today or yesterday (UTC). */
export function activeStreak(stored: StreakInfo, todayKey: string): StreakInfo {
  const alive =
    stored.lastPlayedDay === todayKey || stored.lastPlayedDay === addUtcDays(todayKey, -1);
  return { ...stored, current: alive ? stored.current : 0 };
}

export function nextStreak(prev: StreakInfo, dayKey: string): StreakInfo {
  if (prev.lastPlayedDay === dayKey) return prev;
  const current = prev.lastPlayedDay === addUtcDays(dayKey, -1) ? prev.current + 1 : 1;
  return { current, best: Math.max(prev.best, current), lastPlayedDay: dayKey };
}

export async function getUserStreak(r: RedisLike, userId: string, todayKey: string) {
  return activeStreak(parseJson(await r.get(KEYS.streak(userId)), EMPTY_STREAK), todayKey);
}

export async function buildDayResults(
  r: RedisLike,
  dayKey: string,
  questions: Question[],
  submission: UserSubmission
): Promise<DayResultsPayload> {
  const answerMap = new Map(submission.answers.map((a) => [a.questionId, a]));
  const [playersRaw, ...hashes] = await Promise.all([
    r.get(KEYS.players(dayKey)),
    ...questions.map((q) => r.hGetAll(KEYS.counts(dayKey, q.id))),
  ]);

  const results: QuestionResult[] = questions.map((question, i) => {
    const counts: Record<string, number> = {};
    for (const [k, v] of Object.entries((hashes[i] ?? {}) as Record<string, string>)) {
      counts[k] = Number(v);
    }
    const answer = answerMap.get(question.id) ?? {
      questionId: question.id,
      guess: question.defaultValue,
      own: question.defaultValue,
    };
    const real = computeMedianFromCounts(counts);
    const priorValues = priorsFor(question);
    const priorIncluded = real.total < MIN_REAL_FOR_PURE_MEDIAN;
    let median = real.median ?? question.defaultValue;
    if (priorIncluded) {
      const mixed = { ...counts };
      // While the crowd is tiny the player's own answer would pull their own target;
      // leave it out (the histogram still shows it).
      const ownKey = String(answer.own);
      const ownCount = mixed[ownKey] ?? 0;
      if (answerMap.has(question.id) && ownCount > 0) mixed[ownKey] = ownCount - 1;
      for (const v of priorValues) mixed[String(v)] = (mixed[String(v)] ?? 0) + 1;
      median = computeMedianFromCounts(mixed).median ?? median;
    }
    return {
      questionId: question.id,
      totalResponses: real.total,
      median,
      bins: buildHistogram(question, counts, 10),
      playerGuess: answer.guess,
      playerOwn: answer.own,
      score: scoreGuess(question, answer.guess, median),
      diffFromMedian: Number((answer.guess - median).toFixed(2)),
      priorValues,
      priorIncluded,
    };
  });

  return {
    dayKey,
    totalPlayers: Math.max(Number(playersRaw ?? 0), results[0]?.totalResponses ?? 0),
    totalScore: results.reduce((sum, x) => sum + x.score, 0),
    maxScore: questions.length * 100,
    results,
    computedAt: new Date().toISOString(),
  };
}

export function normalizeAnswers(questions: Question[], answers: unknown): AnswerPair[] {
  if (!Array.isArray(answers) || answers.length !== questions.length) {
    throw new ValidationError(`Expected exactly ${questions.length} answers.`);
  }
  return questions.map((question) => {
    const found = (answers as AnswerPair[]).find((a) => a && a.questionId === question.id);
    if (!found) throw new ValidationError(`Missing answer for question ${question.id}.`);
    if (!Number.isFinite(found.guess) || !Number.isFinite(found.own)) {
      throw new ValidationError(`Invalid numeric value for question ${question.id}.`);
    }
    return {
      questionId: question.id,
      guess: snapToQuestionStep(question, found.guess),
      own: snapToQuestionStep(question, found.own),
    };
  });
}

export async function recordUserSubmission(
  r: RedisLike,
  params: { dayKey: string; todayKey: string; userId: string; username: string; answers: unknown }
): Promise<{ submission: UserSubmission; streak: StreakInfo; results: DayResultsPayload }> {
  const { dayKey, todayKey, userId, username } = params;
  // A player who opened yesterday's questions cannot vote into today's tallies.
  if (dayKey !== todayKey) throw new DayRolloverError(todayKey);

  const questions = await ensureQuestionsForDay(r, dayKey);
  const submission: UserSubmission = {
    dayKey,
    userId,
    username,
    submittedAt: new Date().toISOString(),
    answers: normalizeAnswers(questions, params.answers),
  };

  // HSETNX is the single atomic gate: only the first submit per user per day gets 1,
  // so counts are incremented exactly once even if the client double-fires.
  const won = await r.hSetNX(KEYS.played(dayKey), userId, JSON.stringify(submission));
  if (won !== 1) throw new AlreadyPlayedError();

  await Promise.all([
    r.expire(KEYS.played(dayKey), PLAYER_DAY_TTL_S),
    r.incrBy(KEYS.players(dayKey), 1),
    ...submission.answers.map((a) => r.hIncrBy(KEYS.counts(dayKey, a.questionId), String(a.own), 1)),
  ]);

  await r.hDel(KEYS.progress(dayKey), [userId]);

  const streak = nextStreak(parseJson(await r.get(KEYS.streak(userId)), EMPTY_STREAK), dayKey);
  await r.set(KEYS.streak(userId), JSON.stringify(streak), {
    expiration: new Date(Date.now() + STREAK_TTL_S * 1000),
  });
  const results = await buildDayResults(r, dayKey, questions, submission);
  // Remember the score shown at submit so a later visit can say it moved.
  await r.hSet(KEYS.scoreAtSubmit(dayKey), { [userId]: String(results.totalScore) });
  await r.expire(KEYS.scoreAtSubmit(dayKey), PLAYER_DAY_TTL_S);
  return { submission, streak, results };
}

export async function getScoreAtSubmit(r: RedisLike, dayKey: string, userId: string): Promise<number | null> {
  const raw = await r.hGet(KEYS.scoreAtSubmit(dayKey), userId);
  const n = raw == null ? NaN : Number(raw);
  return Number.isFinite(n) ? n : null;
}

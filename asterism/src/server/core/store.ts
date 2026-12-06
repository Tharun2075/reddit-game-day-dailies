// Redis data layer. Keys:
//   seeded                      SETNX gate for the install seeding
//   puzzle:<D>                  JSON Puzzle played on day D (drawn on an earlier sky)
//   atlas                       hash id -> AtlasItem JSON
//   entries:<D> / entry_by:<D>  hash id -> Entry JSON / hash user -> id (one entry per user per day)
//   votes:<D>                   zset entry id -> votes;  vote:<D>:<user> the user's single vote
//   gates                       hash of SETNX gates: seeded, day:<D>:promoted (rollover), post:<D> (daily post)
//   solve:<D>:<user>            JSON SolveState;         streak:<user> JSON {streak,lastPlayed}
//   entry_names:<D>             hash lowercased name -> entry id (atomic name claim)
//   shared:<D>                  hash user -> comment id (one Share comment per user per day)
//   scoreThread:<postId>        pinned app comment that every Share replies under (see shared/scorethread.ts)
import { redis, reddit, context } from '@devvit/web/server';
import { addUtcDays, atlasItemFrom, HOUSE_AUTHOR, buildSeeds, formatUtcDate, prettyDate, type AtlasItem, type Puzzle } from '../../shared/sky.ts';
import { ATLAS_KEY, GATES_KEY, entriesKey, promotedKey, puzzleKey, runRollover, type Entry, type RolloverStore } from '../../shared/rollover.ts';
import { postGateKey, postOnce } from '../../shared/daily.ts';
import { castVote, userVoteKey, votesKey, type VoteStore } from '../../shared/votes.ts';
import { newSolveState, type SolveState } from '../../shared/rules.ts';
import type { PublicEntry } from '../../shared/protocol.ts';
import { ensureThread, replyUnderThread, type Submit, type ThreadStore } from '../../shared/scorethread.ts';
import { DELETED, approveReview, onEntryRemoved, reviewKey, votingClosed, type LifeStore } from '../../shared/lifecycle.ts';

const life = redis as unknown as LifeStore;

export const todayUtc = (): string => formatUtcDate(new Date());


const parse = <T>(s: string | undefined | null): T | null => (s ? (JSON.parse(s) as T) : null);

export const rolloverStore: RolloverStore = {
  // SETNX gates live in one hash: hSetNX returns 1 when this caller won, 0 otherwise.
  async claim(key) { return (await redis.hSetNX(GATES_KEY, key, String(Date.now()))) === 1; },
  async release(key) { await redis.hDel(GATES_KEY, [key]); },
  async entries(day) { return listEntries(day); },
  async votes(day) { return voteMap(day); },
  async atlas() { return getAtlas(); },
  async savePuzzle(date, p) { await redis.set(puzzleKey(date), JSON.stringify(p)); },
  async addAtlas(item) { await redis.hSet(ATLAS_KEY, { [item.id]: JSON.stringify(item) }); },
};

export const voteStore: VoteStore = {
  watch: (...keys) => redis.watch(...keys),
  get: (key) => redis.get(key),
  zScore: (key, member) => redis.zScore(key, member),
  closed: (date) => votingClosed(life, date),
};

export async function getAtlas(): Promise<AtlasItem[]> {
  const all = await redis.hGetAll(ATLAS_KEY);
  return Object.values(all ?? {}).map((s) => JSON.parse(s) as AtlasItem).sort((a, b) => a.dateStr.localeCompare(b.dateStr));
}

export async function listEntries(day: string): Promise<Entry[]> {
  const all = await redis.hGetAll(entriesKey(day));
  return Object.values(all ?? {}).map((s) => JSON.parse(s) as Entry).sort((a, b) => a.submittedAt - b.submittedAt);
}

export async function voteMap(day: string): Promise<Record<string, number>> {
  const rows = await redis.zRange(votesKey(day), 0, -1);
  return Object.fromEntries(rows.map((r) => [r.member, r.score]));
}

/** First touch on a fresh install seeds 21 constellations; later days roll yesterday over if the scheduler has not. */
export async function ensureDay(today: string): Promise<Puzzle> {
  const existing = parse<Puzzle>(await redis.get(puzzleKey(today)));
  if (existing) return existing;
  if (await rolloverStore.claim('seeded')) {
    try {
      const seeds = buildSeeds(today);
      const yesterday = addUtcDays(today, -1);
      await redis.hSet(ATLAS_KEY, Object.fromEntries(seeds.atlas.map((a) => [a.id, JSON.stringify(a)])));
      const dayOne = atlasItemFrom(seeds.puzzle, `atlas_${yesterday}`, seeds.atlas);
      await redis.hSet(ATLAS_KEY, { [dayOne.id]: JSON.stringify(dayOne) });
      await redis.hSet(GATES_KEY, { [promotedKey(yesterday)]: 'seed' });
      await redis.set(puzzleKey(today), JSON.stringify(seeds.puzzle));
      return seeds.puzzle;
    } catch (e) {
      // A half-done seed must not lock every later visitor out: free the gate so the next request retries.
      await rolloverStore.release('seeded');
      throw e;
    }
  }
  await runRollover(rolloverStore, addUtcDays(today, -1));
  // Another request may hold the seed or rollover gate right now; give it a moment before giving up.
  for (let i = 0; i < 6; i++) {
    const after = parse<Puzzle>(await redis.get(puzzleKey(today)));
    if (after) return after;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('puzzle not ready, try again in a moment');
}

/** The puzzle a given day's post shows; null when that day was never played on this install. */
export async function getPuzzle(day: string): Promise<Puzzle | null> {
  return parse<Puzzle>(await redis.get(puzzleKey(day)));
}

export async function publicEntries(day: string, user: string | null): Promise<PublicEntry[]> {
  const [entries, votes] = await Promise.all([listEntries(day), voteMap(day)]);
  return entries.map((e) => ({ id: e.id, name: e.name, author: e.author, motif: e.motif, edges: e.edges, votes: votes[e.id] ?? 0, mine: e.author === user }));
}

export async function getSolve(day: string, user: string): Promise<SolveState> {
  return parse<SolveState>(await redis.get(`solve:${day}:${user}`)) ?? newSolveState();
}
export async function putSolve(day: string, user: string, s: SolveState): Promise<void> {
  await redis.set(`solve:${day}:${user}`, JSON.stringify(s), { expiration: new Date(Date.now() + 40 * 86400_000) });
}

export type StreakRec = { streak: number; lastPlayed: string | null };
export async function getStreak(user: string): Promise<StreakRec> {
  return parse<StreakRec>(await redis.get(`streak:${user}`)) ?? { streak: 0, lastPlayed: null };
}
export async function putStreak(user: string, s: StreakRec): Promise<void> {
  await redis.set(`streak:${user}`, JSON.stringify(s));
}
/** Streak shown today: it lapses when the last finished puzzle is older than yesterday. */
export function liveStreak(s: StreakRec, today: string): number {
  return s.lastPlayed === today || s.lastPlayed === addUtcDays(today, -1) ? s.streak : 0;
}

export async function myVote(day: string, user: string | null): Promise<string | null> {
  return user ? ((await redis.get(userVoteKey(day, user))) ?? null) : null;
}

export async function vote(day: string, user: string, entryId: string): Promise<string | null> {
  const r = await castVote(voteStore, day, user, entryId);
  if (r.closed) throw new Error('Voting has closed for this night');
  return r.votedEntryId;
}

/** One entry per user and one owner per name, both claimed with hSetNX so two quick submits cannot slip through. */
export async function addEntry(day: string, user: string, e: Entry): Promise<'ok' | 'mine' | 'name'> {
  if (!(await redis.hSetNX(`entry_by:${day}`, user, e.id))) return 'mine';
  if (!(await redis.hSetNX(`entry_names:${day}`, e.name.toLowerCase(), e.id))) {
    await redis.hDel(`entry_by:${day}`, [user]);
    return 'name';
  }
  await redis.hSet(entriesKey(day), { [e.id]: JSON.stringify(e) });
  return 'ok';
}

export async function myEntryId(day: string, user: string | null): Promise<string | null> {
  return user ? ((await redis.hGet(`entry_by:${day}`, user)) ?? null) : null;
}

/** Mod tool: drop an entry and its votes (a voter whose pick was removed may vote again). */
export async function removeEntry(day: string, entryId: string): Promise<boolean> {
  const raw = await redis.hGet(entriesKey(day), entryId);
  if (!raw) return false;
  const e = JSON.parse(raw) as Entry;
  await redis.hDel(entriesKey(day), [entryId]);
  await redis.zRem(votesKey(day), [entryId]);
  await redis.hDel(`entry_by:${day}`, [e.author]);
  await redis.hDel(`entry_names:${day}`, [e.name.toLowerCase()]);
  await onEntryRemoved(life, day, entryId); // a removed winner: tomorrow is withheld until a mod approves the next one
  return true;
}

/** Days whose winner is waiting for a mod's approval (yesterday's and today's). */
export async function pendingReviews(today: string): Promise<{ day: string; entry: Entry }[]> {
  const out: { day: string; entry: Entry }[] = [];
  for (const day of [addUtcDays(today, -1), today]) {
    const id = await redis.get(reviewKey(day));
    const raw = id ? await redis.hGet(entriesKey(day), id) : null;
    if (raw) out.push({ day, entry: JSON.parse(raw) as Entry });
  }
  return out;
}

export async function approvePending(day: string): Promise<Puzzle | null> {
  return approveReview(life, day);
}

/** One app post per UTC day, made by the scheduler (or the install trigger / mod menu). */
export async function createDailyPost(today: string, force = false): Promise<{ id: string } | null> {
  return postOnce(rolloverStore, today, async () => {
    const p = await getPuzzle(today);
    const post = await reddit.submitCustomPost({
      title: p ? `Asterism — ${prettyDate(today)}: ${p.name}` : `Asterism — ${prettyDate(today)}`,
      entry: 'default',
      postData: p ? { date: today, name: p.name, author: p.author, lines: p.edges.length } : { date: today },
    });
    await scoreThread(post.id, today);
    return { id: post.id };
  }, force);
}

/** Cheap catch-up for the first visit of a day: one gate read; posts only when no run has posted yet. Never throws. */
export async function ensureDailyPost(today: string): Promise<void> {
  try {
    if (await redis.hGet(GATES_KEY, postGateKey(today))) return;
    await ensureDay(today);
    await createDailyPost(today);
  } catch (e) {
    console.error('catch-up post', e);
  }
}

export const threadStore: ThreadStore = {
  get: (key) => redis.get(key).then((v) => v ?? null),
  async set(key, value) { await redis.set(key, value); },
  async claim(key) { return (await redis.hSetNX(GATES_KEY, key, String(Date.now()))) === 1; },
  async release(key) { await redis.hDel(GATES_KEY, [key]); },
  async claimedAt(key) {
    const v = await redis.hGet(GATES_KEY, key);
    return v ? Number(v) || 0 : null;
  },
  async clear(key) { await redis.del(key); },
  async alive(id) {
    // Only a clear "not found" counts as gone; any other lookup error keeps the thread (never risk a second pin).
    const c = await reddit.getCommentById(id as `t1_${string}`).catch((e) => (/not ?found|404/i.test(String(e)) ? null : undefined));
    if (c === undefined) return true;
    return !!c && !c.isRemoved() && c.authorName !== '[deleted]' && c.body !== '[deleted]' && c.body !== '[removed]';
  },
  async findPinned(postId) {
    const me = (await reddit.getAppUser())?.username;
    const top = await reddit.getComments({ postId: postId as `t3_${string}`, depth: 1, limit: 25 }).all();
    const c = top.find((x) => x.isStickied() && !!me && x.authorName === me);
    return c ? { id: c.id, text: c.body } : null;
  },
  async edit(id, text) {
    const c = await reddit.getCommentById(id as `t1_${string}`);
    await c.edit({ text });
  },
  async pin(postId, text) {
    const c = await reddit.submitComment({ id: postId as `t3_${string}`, text, runAs: 'APP' });
    // A pin failure must not lose the id: the comment exists, and dropping it would post a second one on the next share.
    try { await c.distinguish(true); } catch (e) { console.error('pin failed', e); }
    return c.id;
  },
  wait: (ms) => new Promise((r) => setTimeout(r, ms)),
};

/** The one pinned app comment on the daily post: credits tonight's drawer (if a player) and asks for score replies under it. */
async function threadCredit(day: string): Promise<string | null> {
  const p = await getPuzzle(day);
  return !p || p.author === HOUSE_AUTHOR || p.author === DELETED
    ? null
    : `Tonight's sky, **${p.name}**, was drawn by u/${p.author} and won yesterday's vote. Draw your own in the post and it could be tomorrow's puzzle.`;
}

async function scoreThread(postId: `t3_${string}`, today: string): Promise<void> {
  try {
    await ensureThread(threadStore, postId, await threadCredit(today));
  } catch (e) {
    console.error('score thread', e);
  }
}

/** Share a finished result as a reply under the post's pinned thread comment. Tries the player's own account first, then the app with a u/ prefix. */
export async function shareComment(day: string, user: string, postId: `t3_${string}`, text: string): Promise<{ asUser: boolean } | null> {
  const key = `shared:${day}`;
  if (!(await redis.hSetNX(key, user, 'pending'))) return null;
  try {
    const submit: Submit = async (parentId, body, runAs) =>
      (await reddit.submitComment({ id: parentId as `t1_${string}`, text: body, runAs })).id;
    // Same credit line as the 00:05 thread, so a thread made lazily here keeps "drawn by u/...".
    const credit = await threadCredit(day).catch(() => null);
    const c = await replyUnderThread(threadStore, submit, postId, user, text, credit);
    await redis.hSet(key, { [user]: c.id });
    return { asUser: c.asUser };
  } catch (e) {
    await redis.hDel(key, [user]);
    throw e;
  }
}

export async function hasShared(day: string, user: string | null): Promise<boolean> {
  return user ? !!(await redis.hGet(`shared:${day}`, user)) : false;
}

/** The day this post belongs to: its postData date (never in the future), else today. */
export function postDay(today: string): string {
  const d = (context.postData as { date?: unknown } | undefined)?.date;
  return typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) && d <= today ? d : today;
}

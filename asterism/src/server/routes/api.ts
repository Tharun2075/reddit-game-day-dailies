import { Hono, type Context } from 'hono';
import { context, reddit } from '@devvit/web/server';
import type { Puzzle } from '../../shared/sky.ts';
import { advanceHint, applyTry, checkLines, checkName, hintLevelOf, MAX_TRIES, shareText, updateStreak, type SolveState } from '../../shared/rules.ts';
import { HINT_MAX, knownCorrect, pickDemoPair, starLineCount } from '../../shared/hints.ts';
import { generateSky } from '../../shared/sky.ts';
import type {
  AtlasResponse, CreateRequest, CreateResponse, ErrorResponse, HintResponse, InitResponse, PublicSolve,
  ShareResponse, SolveRequest, SolveResponse, VoteRequest, VoteResponse,
} from '../../shared/protocol.ts';
import {
  ensureDailyPost,
  addEntry, ensureDay, getAtlas, getPuzzle, getSolve, getStreak, hasShared, liveStreak, listEntries, myEntryId, myVote,
  postDay, publicEntries, putSolve, putStreak, shareComment, todayUtc, vote,
} from '../core/store.ts';

export const api = new Hono();

const fail = (c: Context, error: string, status: 400 | 401 | 409 | 500 = 400) => c.json<ErrorResponse>({ error }, status);

/** The answer is only revealed once the player has finished; the line count after the 2nd miss. */
function publicSolve(s: SolveState, p: Puzzle): PublicSolve {
  const done = s.status !== 'playing';
  return {
    status: s.status, bestScore: s.bestScore, hintStarId: s.hintStarId, hintRemaining: s.hintRemaining,
    tries: s.edgesTried.length,
    answer: done ? p.edges : null,
    total: p.edges.length,
    hint: done ? { level: 0, starId: null, edge: null, outline: null } : {
      level: hintLevelOf(s),
      starId: s.hintStarId,
      starLines: starLineCount(s.hintStarId, p.edges),
      edge: s.hintEdge ?? null,
      outline: hintLevelOf(s) >= HINT_MAX ? p.edges : null,
    },
    known: knownCorrect(s.edgesTried, p.edges),
  };
}

const user = async (): Promise<string | null> => (await reddit.getCurrentUsername()) ?? null;

const OLD_NIGHT = "This is an older night — open today's post to draw and vote";

/** Today's puzzle, or the stored one for an older post (falls back to today if that day was never played here). */
async function dayAndPuzzle(): Promise<{ today: string; day: string; puzzle: Puzzle }> {
  const today = todayUtc();
  const day = postDay(today);
  if (day !== today) {
    const old = await getPuzzle(day);
    if (old) return { today, day, puzzle: old };
  }
  return { today, day: today, puzzle: await ensureDay(today) };
}

// The score belongs to the night being played; p.dateStr is the night the figure was drawn (one earlier).
const shareFor = (day: string, s: SolveState, p: Puzzle, streak: number): string | null =>
  s.status === 'playing' ? null : shareText(day, s.bestScore, p.edges.length, s.edgesTried.length, s.status === 'won', streak);

api.get('/init', async (c) => {
  const { today, day, puzzle } = await dayAndPuzzle();
  const username = await user();
  const [solve, streak, entries, vote, mine, atlas, shared] = await Promise.all([
    username ? getSolve(day, username) : null,
    username ? getStreak(username) : null,
    publicEntries(day, username),
    myVote(day, username),
    myEntryId(day, username),
    getAtlas(),
    hasShared(day, username),
    ensureDailyPost(today), // a day the scheduler missed gets its post on the first visit
  ]);
  const s = solve ?? { edgesTried: [], status: 'playing' as const, bestScore: 0, hintStarId: null, hintRemaining: null };
  const live = streak ? liveStreak(streak, today) : 0;
  return c.json<InitResponse>({
    today, day, isToday: day === today, username,
    puzzle: { name: puzzle.name, author: puzzle.author, motif: puzzle.motif, dateStr: puzzle.dateStr },
    solve: publicSolve(s, puzzle),
    streak: live,
    share: shareFor(day, s, puzzle, live), shared,
    entries, myVote: vote, myEntryId: mine, atlasCount: atlas.length,
    demo: s.status === 'playing' ? pickDemoPair(generateSky(puzzle.dateStr), puzzle.edges) : null,
  });
});

api.post('/solve', async (c) => {
  const username = await user();
  if (!username) return fail(c, 'Log in to play', 401);
  const body = await c.req.json<SolveRequest>().catch(() => null);
  const edges = Array.isArray(body?.edges) ? body.edges.map(String) : null;
  if (!edges) return fail(c, 'bad request');
  const bad = checkLines(edges);
  if (bad) return fail(c, bad);
  const { today, day, puzzle } = await dayAndPuzzle();
  const prev = await getSolve(day, username);
  if (prev.status !== 'playing' || prev.edgesTried.length >= MAX_TRIES) return fail(c, 'Already finished this night', 409);
  const { state, attempt } = applyTry(prev, edges, puzzle.edges);
  await putSolve(day, username, state);
  let streak = liveStreak(await getStreak(username), today);
  // Replaying an older night is for fun; only today's puzzle moves the streak.
  if (state.status !== 'playing' && day === today) {
    const rec = updateStreak(await getStreak(username), today);
    await putStreak(username, rec);
    streak = rec.streak;
  }
  return c.json<SolveResponse>({ solve: publicSolve(state, puzzle), attempt, streak, share: shareFor(day, state, puzzle, streak) });
});

/** Next step of the hint ladder, on request (H3 is only reachable here). */
api.post('/hint', async (c) => {
  const username = await user();
  if (!username) return fail(c, 'Log in to play', 401);
  const { day, puzzle } = await dayAndPuzzle();
  const prev = await getSolve(day, username);
  if (prev.status !== 'playing') return fail(c, 'Already finished this night', 409);
  const level = hintLevelOf(prev);
  if (level >= HINT_MAX) return c.json<HintResponse>({ solve: publicSolve(prev, puzzle) });
  const next = advanceHint(prev, puzzle.edges, level + 1);
  await putSolve(day, username, next);
  return c.json<HintResponse>({ solve: publicSolve(next, puzzle) });
});

api.post('/share-comment', async (c) => {
  const username = await user();
  if (!username) return fail(c, 'Log in to share', 401);
  const postId = context.postId;
  if (!postId) return fail(c, 'Open the game from its post to share');
  const { today, day, puzzle } = await dayAndPuzzle();
  const s = await getSolve(day, username);
  // The comment text is rebuilt here from the saved round, never taken from the client.
  const text = shareFor(day, s, puzzle, liveStreak(await getStreak(username), today));
  if (!text) return fail(c, 'Finish the puzzle first', 409);
  const res = await shareComment(day, username, postId, text);
  if (!res) return fail(c, 'You already shared this night', 409);
  return c.json<ShareResponse>({ ok: true, asUser: res.asUser });
});

api.post('/create', async (c) => {
  const username = await user();
  if (!username) return fail(c, 'Log in to create', 401);
  const body = await c.req.json<CreateRequest>().catch(() => null);
  const name = typeof body?.name === 'string' ? body.name.trim().replace(/\s+/g, ' ') : '';
  const edges = Array.isArray(body?.edges) ? body.edges.map(String) : [];
  const err = checkName(name) ?? checkLines(edges);
  if (err) return fail(c, err);
  const today = todayUtc();
  if (postDay(today) !== today) return fail(c, OLD_NIGHT, 409);
  await ensureDay(today);
  const entry = { id: `e_${Date.now().toString(36)}_${Math.floor(Math.random() * 1e6).toString(36)}`, name, author: username, motif: 'custom', dateStr: today, edges, submittedAt: Date.now() };
  const added = await addEntry(today, username, entry);
  if (added === 'mine') return fail(c, 'You already drew one tonight', 409);
  if (added === 'name') return fail(c, 'That name is taken today', 409);
  return c.json<CreateResponse>({ entry: { id: entry.id, name, author: username, motif: 'custom', edges, votes: 0, mine: true } });
});

api.post('/vote', async (c) => {
  const username = await user();
  if (!username) return fail(c, 'Log in to vote', 401);
  const body = await c.req.json<VoteRequest>().catch(() => null);
  const entryId = typeof body?.entryId === 'string' ? body.entryId : '';
  const today = todayUtc();
  if (postDay(today) !== today) return fail(c, OLD_NIGHT, 409);
  const entries = await listEntries(today);
  const target = entries.find((e) => e.id === entryId);
  if (!target) return fail(c, 'No such constellation');
  if (target.author === username) return fail(c, "You can't vote for your own");
  try {
    const voted = await vote(today, username, entryId);
    return c.json<VoteResponse>({ myVote: voted, entries: await publicEntries(today, username) });
  } catch (e) {
    return fail(c, e instanceof Error ? e.message : 'vote failed', 409);
  }
});

api.get('/atlas', async (c) => c.json<AtlasResponse>({ items: await getAtlas() }));

// Any thrown error becomes a JSON error the client can show, instead of an HTML 500 page.
api.onError((e, c) => {
  console.error('api', c.req.path, e);
  const msg = e instanceof Error ? e.message : '';
  // Platform limits (Redis quota, rate limits) and raw internals get one calm line; our own messages pass through.
  const friendly = /quota|exceed|rate.?limit|too many|throttl|ECONN|timeout|deadline|grpc|UNAVAILABLE|internal/i.test(msg) || !msg
    ? 'The sky is busy right now. Try again in a moment.'
    : msg;
  return fail(c, friendly, 500);
});

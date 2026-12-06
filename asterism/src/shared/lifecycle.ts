// Edge cases around a day's entries: rename during voting, a removed winner, a deleted account.
// Written against the small slice of Devvit redis it needs, so tests run it on a fake.
import { checkName } from './rules.ts';
import { ATLAS_KEY, GATES_KEY, chooseNextPuzzle, entriesKey, promotedKey, puzzleKey, type Entry } from './rollover.ts';
import { addUtcDays, atlasItemFrom, fallbackPuzzle, type AtlasItem, type Puzzle } from './sky.ts';
import { userVoteKey, votesKey } from './votes.ts';

export interface LifeStore {
  get(key: string): Promise<string | null | undefined>;
  set(key: string, value: string): Promise<unknown>;
  del(...keys: string[]): Promise<unknown>;
  hGet(key: string, field: string): Promise<string | null | undefined>;
  hGetAll(key: string): Promise<Record<string, string> | null | undefined>;
  hSet(key: string, values: Record<string, string>): Promise<unknown>;
  hSetNX(key: string, field: string, value: string): Promise<number>;
  hDel(key: string, fields: string[]): Promise<unknown>;
  zScore(key: string, member: string): Promise<number | null | undefined>;
}

export const DELETED = '[deleted]';
export const reviewKey = (day: string): string => `review:${day}`;
const namesKey = (day: string) => `entry_names:${day}`;
const parse = <T>(s: string | null | undefined): T | null => (s ? (JSON.parse(s) as T) : null);

export async function votingClosed(s: LifeStore, day: string): Promise<boolean> {
  return !!(await s.hGet(GATES_KEY, promotedKey(day)));
}

/** Rename touches only the entry JSON and the name claim; the vote count lives in votes:<D> and is never written here. */
export async function renameEntry(s: LifeStore, day: string, id: string, newName: string): Promise<'ok' | 'missing' | 'name' | 'bad'> {
  if (checkName(newName)) return 'bad';
  const e = parse<Entry>(await s.hGet(entriesKey(day), id));
  if (!e) return 'missing';
  const next = newName.toLowerCase();
  if (next !== e.name.toLowerCase()) {
    if (!(await s.hSetNX(namesKey(day), next, id))) return 'name';
    await s.hDel(namesKey(day), [e.name.toLowerCase()]);
  }
  await s.hSet(entriesKey(day), { [id]: JSON.stringify({ ...e, name: newName }) });
  return 'ok';
}

async function atlasList(s: LifeStore): Promise<AtlasItem[]> {
  return Object.values((await s.hGetAll(ATLAS_KEY)) ?? {}).map((v) => JSON.parse(v) as AtlasItem);
}

/** Next-ranked live entry of day D (removed entries are already gone from entries:<D>). */
async function rankedWinner(s: LifeStore, day: string, atlas: AtlasItem[]): Promise<Entry | null> {
  const entries = Object.values((await s.hGetAll(entriesKey(day))) ?? {}).map((v) => JSON.parse(v) as Entry);
  const votes: Record<string, number> = {};
  for (const e of entries) votes[e.id] = (await s.zScore(votesKey(day), e.id)) ?? 0;
  return chooseNextPuzzle(day, entries, votes, atlas).winner;
}

/**
 * Call after a mod removed entry `id` of day D. When it was already promoted into puzzle D+1, it is never
 * silently swapped: D+1 becomes a house puzzle marked withheld and the next-ranked entry waits in review:<D>.
 */
export async function onEntryRemoved(s: LifeStore, day: string, id: string): Promise<{ withheld: boolean; review: string | null }> {
  const next = addUtcDays(day, 1);
  const p = parse<Puzzle>(await s.get(puzzleKey(next)));
  if (!p || p.entryId !== id) return { withheld: false, review: null };
  await s.hDel(ATLAS_KEY, [`atlas_${day}`]);
  const atlas = await atlasList(s);
  await s.set(puzzleKey(next), JSON.stringify({ ...fallbackPuzzle(next, atlas), withheld: true }));
  const runner = await rankedWinner(s, day, atlas);
  if (runner) await s.set(reviewKey(day), runner.id);
  else await s.del(reviewKey(day));
  return { withheld: true, review: runner?.id ?? null };
}

/** The mod's click: promote the queued entry of day D into puzzle D+1 and the atlas. */
export async function approveReview(s: LifeStore, day: string): Promise<Puzzle | null> {
  const id = await s.get(reviewKey(day));
  const e = id ? parse<Entry>(await s.hGet(entriesKey(day), id)) : null;
  await s.del(reviewKey(day));
  if (!e) return null;
  const { name, author, motif, dateStr, edges } = e;
  const puzzle: Puzzle = { name, author, motif, dateStr, edges, entryId: e.id };
  await s.set(puzzleKey(addUtcDays(day, 1)), JSON.stringify(puzzle));
  await s.hSet(ATLAS_KEY, { [`atlas_${day}`]: JSON.stringify(atlasItemFrom(puzzle, `atlas_${day}`, await atlasList(s))) });
  return puzzle;
}

/** Account deleted: keep every shape, credit it to [deleted], drop the per-user keys of the last `days` days. */
export async function forgetUser(s: LifeStore, user: string, today: string, days = 40): Promise<void> {
  for (const a of await atlasList(s)) if (a.author === user) await s.hSet(ATLAS_KEY, { [a.id]: JSON.stringify({ ...a, author: DELETED }) });
  await s.del(`streak:${user}`);
  for (let i = -days; i <= 1; i++) {
    const d = addUtcDays(today, i);
    const p = parse<Puzzle>(await s.get(puzzleKey(d)));
    if (p?.author === user) await s.set(puzzleKey(d), JSON.stringify({ ...p, author: DELETED }));
    for (const v of Object.values((await s.hGetAll(entriesKey(d))) ?? {})) {
      const e = JSON.parse(v) as Entry;
      if (e.author === user) await s.hSet(entriesKey(d), { [e.id]: JSON.stringify({ ...e, author: DELETED }) });
    }
    await s.del(`solve:${d}:${user}`, userVoteKey(d, user));
    await s.hDel(`entry_by:${d}`, [user]);
    await s.hDel(`shared:${d}`, [user]);
  }
}

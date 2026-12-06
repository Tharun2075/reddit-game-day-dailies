// Daily rollover: the top entry of day D becomes the puzzle for D+1 and joins the Sky Atlas.
// Exactly-once through SETNX on day:<D>:promoted; pure choice logic lives in rules.ts.
import { pickWinner } from './rules.ts';
import { addUtcDays, atlasItemFrom, fallbackPuzzle, HOUSE_AUTHOR, type AtlasItem, type Puzzle } from './sky.ts';

export type Entry = { id: string; name: string; author: string; motif: string; dateStr: string; edges: string[]; submittedAt: number };

export const promotedKey = (date: string): string => `day:${date}:promoted`;
export const puzzleKey = (date: string): string => `puzzle:${date}`;
export const entriesKey = (date: string): string => `entries:${date}`;
export const ATLAS_KEY = 'atlas';
export const GATES_KEY = 'gates';

/** A player whose drawing won within this many days is passed over while anyone else entered. */
export const REPEAT_WIN_DAYS = 3;

/** Authors of player puzzles promoted from days D-REPEAT_WIN_DAYS .. D-1 (atlas ids are atlas_<day>). */
export function recentWinners(day: string, atlas: AtlasItem[]): Set<string> {
  const from = addUtcDays(day, -REPEAT_WIN_DAYS);
  return new Set(
    atlas.filter((a) => a.id.startsWith('atlas_') && a.id.slice(6) >= from && a.id.slice(6) < day && a.author !== HOUSE_AUTHOR).map((a) => a.author),
  );
}

/** Choose what day D promotes. Entries removed by a mod are already gone from the list. */
export function chooseNextPuzzle(day: string, entries: Entry[], votes: Record<string, number>, atlas: AtlasItem[]): { puzzle: Puzzle; winner: Entry | null } {
  // Recent winners step aside when anyone else drew; a lone recent winner still beats a house figure.
  const recent = recentWinners(day, atlas);
  const fresh = entries.filter((e) => !recent.has(e.author));
  const pool = fresh.length ? fresh : entries;
  const winner = pickWinner(pool.map((e) => ({ ...e, votes: votes[e.id] ?? 0 })));
  if (!winner) return { puzzle: fallbackPuzzle(day, atlas), winner: null };
  const { id: entryId, name, author, motif, dateStr, edges } = winner;
  return { puzzle: { name, author, motif, dateStr, edges, entryId }, winner };
}

export interface RolloverStore {
  /** SET key value NX; true when this caller won the claim. */
  claim(key: string): Promise<boolean>;
  release(key: string): Promise<void>;
  entries(day: string): Promise<Entry[]>;
  votes(day: string): Promise<Record<string, number>>;
  atlas(): Promise<AtlasItem[]>;
  savePuzzle(date: string, p: Puzzle): Promise<void>;
  addAtlas(item: AtlasItem): Promise<void>;
}

/** Promote day D's winner into puzzle D+1. Returns null when another run already did it. */
export async function runRollover(store: RolloverStore, day: string): Promise<{ next: string; puzzle: Puzzle; atlasId: string } | null> {
  const key = promotedKey(day);
  if (!(await store.claim(key))) return null;
  try {
    const [entries, votes, atlas] = await Promise.all([store.entries(day), store.votes(day), store.atlas()]);
    const { puzzle } = chooseNextPuzzle(day, entries, votes, atlas);
    const next = addUtcDays(day, 1);
    const atlasId = `atlas_${day}`;
    await store.savePuzzle(next, puzzle);
    await store.addAtlas(atlasItemFrom(puzzle, atlasId, atlas));
    return { next, puzzle, atlasId };
  } catch (err) {
    await store.release(key); // let the next run retry
    throw err;
  }
}

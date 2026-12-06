// Request/response shapes shared by the server routes and the client api module.
import type { AtlasItem } from './sky.ts';
import type { SolveState, Attempt } from './rules.ts';
import type { HintInfo } from './hints.ts';

export type PublicPuzzle = { name: string; author: string; motif: string; dateStr: string };
export type PublicEntry = { id: string; name: string; author: string; motif: string; edges: string[]; votes: number; mine: boolean };
/** hint: what the hint ladder shows now; known: every line the player drew that is in the shape (stays marked after a miss). */
export type PublicSolve = Omit<SolveState, 'edgesTried'> & { tries: number; answer: string[] | null; total: number; hint: HintInfo; known: string[] };

export type InitResponse = {
  today: string;
  /** The day this post belongs to (its postData date); older posts replay their own night. */
  day: string;
  isToday: boolean;
  /** Share text once the round is finished, and whether this player already posted it as a comment. */
  share: string | null;
  shared: boolean;
  username: string | null;
  puzzle: PublicPuzzle;
  solve: PublicSolve;
  streak: number;
  entries: PublicEntry[];
  myVote: string | null;
  myEntryId: string | null;
  atlasCount: number;
  /** First-play demo: two tappable stars that are NOT a line of the answer (picked server-side). */
  demo: [number, number] | null;
};
export type SolveRequest = { edges: string[] };
export type SolveResponse = { solve: PublicSolve; attempt: Attempt; streak: number; share: string | null };
export type CreateRequest = { name: string; edges: string[] };
export type CreateResponse = { entry: PublicEntry };
export type VoteRequest = { entryId: string };
export type VoteResponse = { myVote: string | null; entries: PublicEntry[] };
export type HintResponse = { solve: PublicSolve };
export type ShareResponse = { ok: true; asUser: boolean };
export type AtlasResponse = { items: AtlasItem[] };
export type ErrorResponse = { error: string };

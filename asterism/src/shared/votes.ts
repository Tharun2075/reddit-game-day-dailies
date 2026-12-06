// Atomic one-vote-per-user-per-day on a Redis sorted set (optimistic WATCH/MULTI/EXEC).
// Written against a tiny Redis-like interface so the same code runs on Devvit redis and in tests.

export interface VoteTx {
  multi(): Promise<unknown>;
  zIncrBy(key: string, member: string, value: number): Promise<unknown>;
  set(key: string, value: string): Promise<unknown>;
  del(...keys: string[]): Promise<unknown>;
  exec(): Promise<unknown[] | null>;
  unwatch(): Promise<unknown>;
}

export interface VoteStore {
  watch(...keys: string[]): Promise<VoteTx>;
  get(key: string): Promise<string | null | undefined>;
  /** Current score of a member, undefined/null when it is not in the set (e.g. a mod removed the entry). */
  zScore(key: string, member: string): Promise<number | null | undefined>;
  /** True once day D's rollover has started: a late vote must not land on a closed day. */
  closed?(date: string): Promise<boolean>;
}

export const votesKey = (date: string): string => `votes:${date}`;
export const userVoteKey = (date: string, user: string): string => `vote:${date}:${user}`;

export type VoteResult = { votedEntryId: string | null; closed?: true };

/**
 * Cast (or move, or withdraw) a user's single vote for the day.
 * Same entry again = withdraw. Another entry = move the vote. Retries when a concurrent write wins.
 */
export async function castVote(store: VoteStore, date: string, user: string, entryId: string, maxRetries = 8): Promise<VoteResult> {
  const uKey = userVoteKey(date, user);
  const zKey = votesKey(date);
  if (store.closed && (await store.closed(date))) return { votedEntryId: null, closed: true };
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    const tx = await store.watch(uKey);
    const prev = (await store.get(uKey)) ?? null;
    await tx.multi();
    let result: string | null;
    // A vote whose entry was removed by a mod no longer counts: never decrement it into a ghost -1.
    const prevAlive = prev !== null && (await store.zScore(zKey, prev)) != null;
    if (prev === entryId && prevAlive) {
      await tx.zIncrBy(zKey, entryId, -1);
      await tx.del(uKey);
      result = null;
    } else {
      if (prev && prevAlive) await tx.zIncrBy(zKey, prev, -1);
      await tx.zIncrBy(zKey, entryId, 1);
      await tx.set(uKey, entryId);
      result = entryId;
    }
    try {
      const out = await tx.exec();
      if (out !== null) return { votedEntryId: result };
    } catch {
      // EXEC aborted because the watched key changed: retry.
    }
  }
  throw new Error('vote conflict, try again');
}

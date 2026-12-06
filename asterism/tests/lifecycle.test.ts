// T12 harness cases d, e, f, h: late vote, removed winner, deleted account, rename during voting.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { castVote, userVoteKey, votesKey, type VoteStore, type VoteTx } from '../src/shared/votes.ts';
import { ATLAS_KEY, GATES_KEY, entriesKey, puzzleKey, runRollover, type Entry, type RolloverStore } from '../src/shared/rollover.ts';
import { DELETED, approveReview, forgetUser, onEntryRemoved, renameEntry, reviewKey, votingClosed, type LifeStore } from '../src/shared/lifecycle.ts';
import { addUtcDays, edgeKey, type AtlasItem, type Puzzle } from '../src/shared/sky.ts';

const tick = () => new Promise<void>((r) => setImmediate(r));

/** In-memory redis slice: strings, hashes, sorted sets, WATCH/MULTI/EXEC with per-key versions. */
class Fake implements LifeStore, VoteStore {
  kv = new Map<string, string>();
  h = new Map<string, Map<string, string>>();
  z = new Map<string, Map<string, number>>();
  ver = new Map<string, number>();
  private bump(k: string) { this.ver.set(k, (this.ver.get(k) ?? 0) + 1); }
  private hash(k: string) { let m = this.h.get(k); if (!m) this.h.set(k, (m = new Map())); return m; }
  async get(k: string) { await tick(); return this.kv.get(k) ?? null; }
  async set(k: string, v: string) { await tick(); this.kv.set(k, v); this.bump(k); }
  async del(...ks: string[]) { await tick(); for (const k of ks) { this.kv.delete(k); this.h.delete(k); this.bump(k); } }
  async hGet(k: string, f: string) { await tick(); return this.h.get(k)?.get(f) ?? null; }
  async hGetAll(k: string) { await tick(); return Object.fromEntries(this.h.get(k) ?? []); }
  async hSet(k: string, vals: Record<string, string>) { await tick(); for (const [f, v] of Object.entries(vals)) this.hash(k).set(f, v); this.bump(k); }
  async hSetNX(k: string, f: string, v: string) { await tick(); if (this.hash(k).has(f)) return 0; this.hash(k).set(f, v); this.bump(k); return 1; }
  async hDel(k: string, fs: string[]) { await tick(); for (const f of fs) this.h.get(k)?.delete(f); this.bump(k); }
  async zScore(k: string, m: string) { await tick(); return this.z.get(k)?.get(m) ?? null; }
  closed = (d: string) => votingClosed(this, d);
  async watch(...keys: string[]): Promise<VoteTx> {
    const seen = new Map(keys.map((k) => [k, this.ver.get(k) ?? 0]));
    const ops: (() => void)[] = [];
    const self = this;
    return {
      async multi() {},
      async zIncrBy(k, m, v) { ops.push(() => { const s = self.z.get(k) ?? new Map(); s.set(m, (s.get(m) ?? 0) + v); self.z.set(k, s); self.bump(k); }); },
      async set(k, v) { ops.push(() => { self.kv.set(k, v); self.bump(k); }); },
      async del(...ks) { ops.push(() => { for (const k of ks) { self.kv.delete(k); self.bump(k); } }); },
      async exec() { await tick(); for (const [k, v] of seen) if ((self.ver.get(k) ?? 0) !== v) return null; ops.forEach((o) => o()); return ops.map(() => 'OK'); },
      async unwatch() {},
    };
  }
  rollover(): RolloverStore {
    return {
      claim: async (key) => (await this.hSetNX(GATES_KEY, key, '1')) === 1,
      release: async (key) => this.hDel(GATES_KEY, [key]),
      entries: async (d) => Object.values(await this.hGetAll(entriesKey(d))).map((v) => JSON.parse(v) as Entry),
      votes: async (d) => Object.fromEntries(this.z.get(votesKey(d)) ?? []),
      atlas: async () => Object.values(await this.hGetAll(ATLAS_KEY)).map((v) => JSON.parse(v) as AtlasItem),
      savePuzzle: async (d, p) => this.set(puzzleKey(d), JSON.stringify(p)),
      addAtlas: async (a) => this.hSet(ATLAS_KEY, { [a.id]: JSON.stringify(a) }),
    };
  }
  puzzle(d: string) { return JSON.parse(this.kv.get(puzzleKey(d))!) as Puzzle; }
}

const D = '2026-11-21';
const D1 = addUtcDays(D, 1);
const mk = (id: string, author: string, at: number, day = D): Entry => ({ id, name: `Fig ${id}`, author, motif: 'custom', dateStr: day, edges: [edgeKey(0, 1), edgeKey(1, 2), edgeKey(2, 3)], submittedAt: at });
async function seedDay(r: Fake, entries: Entry[], votes: Record<string, number>, day = D) {
  for (const e of entries) {
    await r.hSet(entriesKey(day), { [e.id]: JSON.stringify(e) });
    await r.hSetNX(`entry_by:${day}`, e.author, e.id);
    await r.hSetNX(`entry_names:${day}`, e.name.toLowerCase(), e.id);
  }
  r.z.set(votesKey(day), new Map(Object.entries(votes)));
}

test('T12(d) late vote: a vote after rollover started is refused for day D and never rewrites the promoted puzzle', async () => {
  const r = new Fake();
  await seedDay(r, [mk('a', 'ann', 1), mk('b', 'bob', 2)], { a: 3, b: 2 });
  const [late1, late2, roll] = await Promise.all([castVote(r, D, 'v1', 'b'), castVote(r, D, 'v2', 'b'), runRollover(r.rollover(), D)]);
  assert.equal(roll?.puzzle.entryId, 'a');
  const after = await Promise.all(['v3', 'v4', 'v5'].map((u) => castVote(r, D, u, 'b')));
  assert.ok(after.every((x) => x.closed && x.votedEntryId === null), 'votes after the gate are closed');
  assert.equal(r.z.get(votesKey(D))?.get('b'), 2 + [late1, late2].filter((x) => !x.closed).length);
  assert.equal(r.puzzle(D1).entryId, 'a', 'promoted entry unchanged');
  assert.equal(await runRollover(r.rollover(), D), null, 'a rerun never re-promotes');
  await seedDay(r, [mk('c', 'cy', 3, D1)], {}, D1);
  assert.deepEqual(await castVote(r, D1, 'v3', 'c'), { votedEntryId: 'c' }, 'a post-midnight vote lands on the next day');
});

test('T12(e) removed winner: tomorrow is withheld, never swapped; the next-ranked entry waits for a mod click', async () => {
  const r = new Fake();
  await seedDay(r, [mk('a', 'ann', 1), mk('b', 'bob', 2), mk('c', 'cy', 3)], { a: 5, b: 3, c: 1 });
  await runRollover(r.rollover(), D);
  assert.equal(r.puzzle(D1).entryId, 'a');
  r.h.get(entriesKey(D))!.delete('a'); r.z.get(votesKey(D))!.delete('a'); // store.removeEntry
  assert.deepEqual(await onEntryRemoved(r, D, 'a'), { withheld: true, review: 'b' });
  const held = r.puzzle(D1);
  assert.equal(held.withheld, true);
  assert.equal(held.entryId, undefined, 'not silently swapped to b');
  assert.equal(r.h.get(ATLAS_KEY)?.has(`atlas_${D}`), false, 'removed winner is not restored to the atlas');
  assert.equal(r.kv.get(reviewKey(D)), 'b');
  assert.deepEqual(await onEntryRemoved(r, D, 'c'), { withheld: false, review: null }, 'removing a non-winner changes nothing');
  const p = await approveReview(r, D);
  assert.equal(p?.entryId, 'b');
  assert.equal(r.puzzle(D1).entryId, 'b');
  assert.equal(r.puzzle(D1).withheld, undefined);
  assert.equal(JSON.parse(r.h.get(ATLAS_KEY)!.get(`atlas_${D}`)!).author, 'bob');
  assert.equal(await approveReview(r, D), null, 'a second click does nothing');
});

test('T12(f) deleted account: atlas keeps the shape credited to [deleted], no crash, per-user keys removed', async () => {
  const r = new Fake();
  await seedDay(r, [mk('a', 'ann', 1), mk('b', 'bob', 2)], { a: 2, b: 1 });
  await runRollover(r.rollover(), D);
  await seedDay(r, [mk('n', 'ann', 1, D1)], {}, D1);
  await castVote(r, D1, 'ann', 'n');
  await r.set(`solve:${D1}:ann`, '{}'); await r.set(`streak:ann`, '{}'); await r.hSet(`shared:${D1}`, { ann: 'c1' });
  const shapeBefore = JSON.parse(r.h.get(ATLAS_KEY)!.get(`atlas_${D}`)!) as AtlasItem;
  await forgetUser(r, 'ann', D1);
  const shapeAfter = JSON.parse(r.h.get(ATLAS_KEY)!.get(`atlas_${D}`)!) as AtlasItem;
  assert.deepEqual({ ...shapeAfter, author: 'ann' }, shapeBefore, 'shape, stars and position unchanged');
  assert.equal(shapeAfter.author, DELETED);
  assert.equal(r.puzzle(D1).author, DELETED);
  assert.equal(JSON.parse(r.h.get(entriesKey(D1))!.get('n')!).author, DELETED);
  for (const k of [`solve:${D1}:ann`, 'streak:ann', userVoteKey(D1, 'ann')]) assert.equal(r.kv.has(k), false, k);
  assert.equal(r.h.get(`entry_by:${D1}`)?.has('ann'), false);
  assert.equal(r.h.get(`shared:${D1}`)?.has('ann'), false);
  assert.equal(JSON.parse(r.h.get(entriesKey(D))!.get('b')!).author, 'bob', 'other users untouched');
  await forgetUser(r, 'ghost', D1); // unknown user: no crash
});

test('T12(h) rename during voting: name and vote count are separate keys, neither overwrites the other', async () => {
  const r = new Fake();
  await seedDay(r, [mk('a', 'ann', 1), mk('b', 'bob', 2)], {});
  const voters = Array.from({ length: 30 }, (_, i) => castVote(r, D, `u${i}`, 'a'));
  const [renamed] = await Promise.all([renameEntry(r, D, 'a', 'Lantern Fox'), ...voters]);
  assert.equal(renamed, 'ok');
  assert.equal(r.z.get(votesKey(D))?.get('a'), 30, 'all votes survive the rename');
  assert.equal(JSON.parse(r.h.get(entriesKey(D))!.get('a')!).name, 'Lantern Fox', 'name survives the votes');
  assert.equal(r.h.get(`entry_names:${D}`)?.get('lantern fox'), 'a');
  assert.equal(r.h.get(`entry_names:${D}`)?.has('fig a'), false, 'old name claim released');
  assert.equal(await renameEntry(r, D, 'b', 'Lantern Fox'), 'name', 'cannot take a claimed name');
  assert.equal(await renameEntry(r, D, 'b', 'www.spam.com'), 'bad');
  await runRollover(r.rollover(), D);
  assert.equal(r.puzzle(D1).name, 'Lantern Fox');
});

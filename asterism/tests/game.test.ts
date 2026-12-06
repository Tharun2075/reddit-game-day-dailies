import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addUtcDays, buildSeeds, edgeKey, generateSky, fallbackPuzzle, parseEdge } from '../src/shared/sky.ts';
import { applyTry, checkLines, checkName, containsRudeWord, newSolveState, pickWinner, scoreAttempt, shareText, updateStreak } from '../src/shared/rules.ts';
import { castVote, userVoteKey, votesKey, type VoteStore, type VoteTx } from '../src/shared/votes.ts';
import { runRollover, type Entry, type RolloverStore } from '../src/shared/rollover.ts';
import type { AtlasItem, Puzzle } from '../src/shared/sky.ts';

// ---------- seeding ----------
test('sky is the same for everyone on a date and differs between dates', () => {
  const a = generateSky('2026-11-21');
  const b = generateSky('2026-11-21');
  const c = generateSky('2026-11-22');
  assert.deepEqual(a.stars, b.stars);
  assert.notDeepEqual(a.stars.map((s) => s.x), c.stars.map((s) => s.x));
  assert.ok(a.stars.length >= 20);
});

test('seeds: 21 constellations (1 puzzle + 20 atlas), deterministic, unique names, valid edges', () => {
  const s1 = buildSeeds('2026-11-21');
  const s2 = buildSeeds('2026-11-21');
  assert.equal(s1.atlas.length + 1, 21);
  assert.deepEqual(s1, s2);
  assert.equal(s1.puzzle.dateStr, '2026-11-20');
  const names = [s1.puzzle.name, ...s1.atlas.map((a) => a.name)];
  assert.equal(new Set(names).size, 21);
  for (const item of [s1.puzzle, ...s1.atlas]) {
    assert.ok(item.edges.length >= 3, item.name);
    const n = generateSky(item.dateStr).stars.length;
    for (const k of item.edges) {
      const [x, y] = parseEdge(k);
      assert.ok(x < y && y < n, `${item.name} ${k}`);
    }
  }
  assert.ok(s1.atlas.every((a) => a.dateStr < '2026-11-20'));
});

// ---------- scoring ----------
test('score is the exact edge overlap', () => {
  const target = [edgeKey(1, 2), edgeKey(2, 3), edgeKey(3, 4)];
  assert.deepEqual(scoreAttempt([edgeKey(2, 1), edgeKey(3, 2), edgeKey(4, 3)], target), { matched: 3, extraWrong: 0, total: 3, exact: true });
  assert.deepEqual(scoreAttempt([edgeKey(1, 2), edgeKey(5, 6)], target), { matched: 1, extraWrong: 1, total: 3, exact: false });
  assert.equal(scoreAttempt([...target, edgeKey(7, 8)], target).exact, false);
});

test('3 tries with hints: a star in the shape, then one real line, then lost', () => {
  const target = [edgeKey(1, 2), edgeKey(2, 3), edgeKey(3, 4)];
  let st = newSolveState();
  st = applyTry(st, [edgeKey(1, 2)], target).state;
  assert.equal(st.hintLevel, 1);
  assert.equal(st.hintStarId, 3); // on a missing line, not touched by the line already found
  st = applyTry(st, [edgeKey(1, 2), edgeKey(2, 3)], target).state;
  assert.equal(st.hintLevel, 2);
  assert.equal(st.hintEdge, edgeKey(3, 4)); // a line not yet found, through the H1 star
  assert.equal(st.hintStarId, 3); // kept, not re-picked
  st = applyTry(st, [edgeKey(1, 2)], target).state;
  assert.equal(st.status, 'lost');
  assert.throws(() => applyTry(st, target, target));
  const won = applyTry(newSolveState(), target, target).state;
  assert.equal(won.status, 'won');
});

test('name and line filters', () => {
  assert.equal(checkName('The Sleepy Heron'), null);
  assert.ok(checkName('x'));
  assert.ok(checkName('Big Shit Bird'));
  assert.ok(containsRudeWord('s h i t'));
  assert.equal(containsRudeWord('Peacock'), false);
  assert.equal(containsRudeWord('Dickens Star'), false);
  assert.equal(containsRudeWord('Scunthorpe Lights'), false);
  assert.ok(containsRudeWord('shits and giggles'));
  assert.ok(containsRudeWord('f.u.c.k'));
  assert.ok(checkLines(Array.from({ length: 13 }, (_, i) => edgeKey(i, i + 1)))); // 13 lines is over the cap
  assert.equal(checkLines([edgeKey(1, 2), edgeKey(2, 3), edgeKey(3, 4)]), null);
  assert.ok(checkLines([edgeKey(1, 2), edgeKey(2, 3)]));
  assert.ok(checkLines(['5-5', '1-2', '2-3']));
});

test('winner: most votes, tie to the earlier submit', () => {
  const w = pickWinner([
    { id: 'b', votes: 3, submittedAt: 20 },
    { id: 'a', votes: 3, submittedAt: 10 },
    { id: 'c', votes: 2, submittedAt: 1 },
  ]);
  assert.equal(w?.id, 'a');
  assert.equal(pickWinner([]), null);
});

test('streak and share line', () => {
  assert.deepEqual(updateStreak({ streak: 4, lastPlayed: '2026-11-20' }, '2026-11-21'), { streak: 5, lastPlayed: '2026-11-21' });
  assert.equal(updateStreak({ streak: 4, lastPlayed: '2026-11-18' }, '2026-11-21').streak, 1);
  assert.equal(updateStreak({ streak: 4, lastPlayed: '2026-11-21' }, '2026-11-21').streak, 4);
  assert.equal(shareText('2026-11-21', 2, 3, 2, true, 5).includes('⭐⭐☆ 2/3 🔥5'), true);
});

// ---------- fake Redis with WATCH/MULTI/EXEC optimistic concurrency ----------
class FakeRedis implements VoteStore {
  kv = new Map<string, string>();
  z = new Map<string, Map<string, number>>();
  version = new Map<string, number>();
  private bump(k: string) { this.version.set(k, (this.version.get(k) ?? 0) + 1); }
  async get(k: string) { await tick(); return this.kv.get(k) ?? null; }
  async zScore(k: string, m: string) { await tick(); return this.z.get(k)?.get(m) ?? null; }
  async watch(...keys: string[]): Promise<VoteTx> {
    const seen = new Map(keys.map((k) => [k, this.version.get(k) ?? 0]));
    const ops: (() => void)[] = [];
    const self = this;
    return {
      async multi() {},
      async zIncrBy(key, member, value) { ops.push(() => { const m = self.z.get(key) ?? new Map(); m.set(member, (m.get(member) ?? 0) + value); self.z.set(key, m); self.bump(key); }); },
      async set(key, value) { ops.push(() => { self.kv.set(key, value); self.bump(key); }); },
      async del(...ks) { ops.push(() => { for (const k of ks) { self.kv.delete(k); self.bump(k); } }); },
      async exec() {
        await tick();
        for (const [k, v] of seen) if ((self.version.get(k) ?? 0) !== v) return null; // aborted
        ops.forEach((op) => op()); // applied atomically (no await in between)
        return ops.map(() => 'OK');
      },
      async unwatch() {},
    };
  }
  total(key: string) { return [...(this.z.get(key)?.values() ?? [])].reduce((a, b) => a + b, 0); }
}
const tick = () => new Promise<void>((r) => setImmediate(r));

test('vote: one per user per day even under 50 concurrent clicks', async () => {
  const r = new FakeRedis();
  const day = '2026-11-21';
  const ids = ['e1', 'e2', 'e3'];
  const results = await Promise.allSettled(Array.from({ length: 50 }, (_, i) => castVote(r, day, 'alice', ids[i % 3]!, 100)));
  assert.ok(results.some((x) => x.status === 'fulfilled'));
  const voted = r.kv.get(userVoteKey(day, 'alice'));
  const total = r.total(votesKey(day));
  // Invariant: the zset total equals the number of users holding a vote, and the vote sits on the recorded entry.
  assert.equal(total, voted ? 1 : 0);
  if (voted) assert.equal(r.z.get(votesKey(day))?.get(voted), 1);
});

test('vote: 50 users give 50 votes; a later vote moves, the same vote withdraws', async () => {
  const r = new FakeRedis();
  const day = '2026-11-21';
  await Promise.all(Array.from({ length: 50 }, (_, i) => castVote(r, day, `u${i}`, 'e1')));
  assert.equal(r.z.get(votesKey(day))?.get('e1'), 50);
  assert.deepEqual(await castVote(r, day, 'u0', 'e2'), { votedEntryId: 'e2' });
  assert.equal(r.z.get(votesKey(day))?.get('e1'), 49);
  assert.equal(r.z.get(votesKey(day))?.get('e2'), 1);
  assert.deepEqual(await castVote(r, day, 'u0', 'e2'), { votedEntryId: null });
  assert.equal(r.total(votesKey(day)), 49);
});

test('vote: moving away from an entry a mod removed leaves no ghost -1', async () => {
  const r = new FakeRedis();
  const day = '2026-11-21';
  await castVote(r, day, 'bob', 'e1');
  r.z.get(votesKey(day))?.delete('e1'); // removeEntry does zRem
  assert.deepEqual(await castVote(r, day, 'bob', 'e2'), { votedEntryId: 'e2' });
  assert.equal(r.z.get(votesKey(day))?.has('e1'), false);
  assert.equal(r.total(votesKey(day)), 1);
});

// ---------- rollover ----------
function fakeRolloverStore(entries: Entry[], votes: Record<string, number>) {
  const kv = new Map<string, string>();
  const puzzles = new Map<string, Puzzle>();
  const atlas: AtlasItem[] = [];
  const store: RolloverStore = {
    async claim(k) { await tick(); if (kv.has(k)) return false; kv.set(k, '1'); return true; },
    async release(k) { kv.delete(k); },
    async entries() { return entries; },
    async votes() { return votes; },
    async atlas() { return atlas.slice(); },
    async savePuzzle(d, p) { puzzles.set(d, p); },
    async addAtlas(item) { atlas.push(item); },
  };
  return { store, puzzles, atlas };
}

const sky = generateSky('2026-11-21');
const mkEntry = (id: string, at: number): Entry => ({ id, name: `Fig ${id}`, author: `u_${id}`, motif: 'custom', dateStr: '2026-11-21', edges: [edgeKey(0, 1), edgeKey(1, 2), edgeKey(2, 3)], submittedAt: at });

test('rollover: top entry wins, ties to earlier submit, runs exactly once', async () => {
  assert.ok(sky.stars.length > 3);
  const { store, puzzles, atlas } = fakeRolloverStore([mkEntry('late', 200), mkEntry('early', 100), mkEntry('low', 1)], { late: 4, early: 4, low: 2 });
  const runs = await Promise.all(Array.from({ length: 10 }, () => runRollover(store, '2026-11-21')));
  assert.equal(runs.filter(Boolean).length, 1);
  assert.equal(puzzles.get('2026-11-22')?.author, 'u_early');
  assert.equal(atlas.length, 1);
  assert.equal(atlas[0]?.dateStr, '2026-11-21');
});

test('rollover: no entries -> house fallback puzzle on that day sky', async () => {
  const { store, puzzles } = fakeRolloverStore([], {});
  const out = await runRollover(store, '2026-11-21');
  assert.equal(out?.next, addUtcDays('2026-11-21', 1));
  assert.deepEqual(puzzles.get('2026-11-22'), fallbackPuzzle('2026-11-21', []));
});

test('rollover: a failure releases the claim so the next run retries', async () => {
  const { store } = fakeRolloverStore([mkEntry('a', 1)], {});
  const bad: RolloverStore = { ...store, savePuzzle: async () => { throw new Error('boom'); } };
  await assert.rejects(runRollover(bad, '2026-11-21'));
  assert.ok(await runRollover(store, '2026-11-21'));
});

test('withRetry: retries network and 5xx failures, stops on 4xx', async () => {
  const { withRetry, ApiError } = await import('../src/client/api.ts');
  const noWait = async () => {};
  let n = 0;
  assert.equal(await withRetry(async () => { if (++n < 3) throw new TypeError('fetch failed'); return 'ok'; }, [1, 1, 1], noWait), 'ok');
  assert.equal(n, 3);
  n = 0;
  await assert.rejects(withRetry(async () => { n++; throw new ApiError('bad', 400); }, [1, 1, 1], noWait));
  assert.equal(n, 1);
  n = 0;
  await assert.rejects(withRetry(async () => { n++; throw new ApiError('busy', 503); }, [1, 1, 1], noWait));
  assert.equal(n, 4);
});

test('retryGateway: share retries once after 1500 ms on 502/503/504 only', async () => {
  const { retryGateway, ApiError } = await import('../src/client/api.ts');
  const waits: number[] = [];
  const w = async (ms: number) => { waits.push(ms); };
  for (const code of [502, 503, 504]) {
    let n = 0;
    assert.equal(await retryGateway(async () => { if (++n === 1) throw new ApiError('gw', code); return 'ok'; }, 1500, w), 'ok');
    assert.equal(n, 2);
  }
  assert.deepEqual(waits, [1500, 1500, 1500]);
  let n = 0;
  await assert.rejects(retryGateway(async () => { n++; throw new ApiError('busy', 503); }, 1500, w));
  assert.equal(n, 2);
  n = 0;
  await assert.rejects(retryGateway(async () => { n++; throw new ApiError('already', 409); }, 1500, w));
  await assert.rejects(retryGateway(async () => { n++; throw new ApiError('oops', 500); }, 1500, w));
  assert.equal(n, 2);
});

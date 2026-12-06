// Score replies: one pinned app comment per post, every share is a reply under it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { THREAD_PROMPT, ensureThread, replyUnderThread, threadKey, threadText, type Submit, type ThreadStore } from '../src/shared/scorethread.ts';

const tick = () => new Promise<void>((r) => setImmediate(r));
const POST = 't3_abc';

/** In-memory redis + Reddit slice. Every call yields so concurrent callers interleave. */
class Fake implements ThreadStore {
  kv = new Map<string, string>();
  gates = new Map<string, number>();
  dead = new Set<string>();
  clock = Date.now();
  pinned: { id: string; postId: string; text: string }[] = [];
  edits: { id: string; text: string }[] = [];
  old: { id: string; text: string } | null = null;
  failPin = false;
  async get(k: string) { await tick(); return this.kv.get(k) ?? null; }
  async set(k: string, v: string) { await tick(); this.kv.set(k, v); }
  async claim(k: string) { await tick(); if (this.gates.has(k)) return false; this.gates.set(k, this.clock); return true; }
  async release(k: string) { await tick(); this.gates.delete(k); }
  async claimedAt(k: string) { await tick(); return this.gates.get(k) ?? null; }
  async clear(k: string) { await tick(); this.kv.delete(k); }
  async alive(id: string) { await tick(); return !this.dead.has(id); }
  async findPinned() { await tick(); return this.old; }
  async edit(id: string, text: string) { await tick(); this.edits.push({ id, text }); }
  async pin(postId: string, text: string) {
    for (let i = 0; i < 5; i++) await tick(); // slow, like a real API call
    if (this.failPin) throw new Error('api down');
    const id = `t1_pin${this.pinned.length + 1}`;
    this.pinned.push({ id, postId, text });
    return id;
  }
  async wait() { for (let i = 0; i < 3; i++) await tick(); }
}

const recorder = (failUser = false, dead: Set<string> = new Set()) => {
  const calls: { parentId: string; text: string; runAs: string }[] = [];
  const submit: Submit = async (parentId, text, runAs) => {
    await tick();
    if (dead.has(parentId)) throw new Error('parent comment deleted');
    if (runAs === 'USER' && failUser) throw new Error('UserActions plugin is not enabled');
    calls.push({ parentId, text, runAs });
    return `t1_reply${calls.length}`;
  };
  return { calls, submit };
};

test('post create pins one thread comment and stores its id per post', async () => {
  const s = new Fake();
  const credit = "Tonight's sky, **Kite**, was drawn by u/ann and won yesterday's vote.";
  const id = await ensureThread(s, POST, credit);
  assert.equal(id, 't1_pin1');
  assert.equal(s.kv.get(threadKey(POST)), 't1_pin1');
  assert.equal(s.kv.get(`scoreThread:${POST}`), 't1_pin1');
  assert.equal(s.pinned.length, 1);
  assert.equal(s.pinned[0]!.postId, POST);
  assert.equal(s.pinned[0]!.text, `${credit}\n\n${THREAD_PROMPT}`);
  assert.equal(threadText(null), THREAD_PROMPT);
  // A second run (scheduler catch-up, install) reuses it.
  assert.equal(await ensureThread(s, POST, credit), 't1_pin1');
  assert.equal(s.pinned.length, 1);
});

test('a share replies to the stored thread id with the u/name prefix, never top-level', async () => {
  const s = new Fake();
  s.kv.set(threadKey(POST), 't1_thread');
  const r = recorder();
  const res = await replyUnderThread(s, r.submit, POST, 'bob', 'Asterism Nov 22 ✦ solved');
  assert.deepEqual(res, { id: 't1_reply1', asUser: true });
  assert.deepEqual(r.calls, [{ parentId: 't1_thread', text: 'u/bob: Asterism Nov 22 ✦ solved', runAs: 'USER' }]);
  assert.equal(s.pinned.length, 0);
});

test('when runAs USER fails, the app fallback is still a reply under the thread', async () => {
  const s = new Fake();
  s.kv.set(threadKey(POST), 't1_thread');
  const r = recorder(true);
  const res = await replyUnderThread(s, r.submit, POST, 'bob', 'score');
  assert.equal(res.asUser, false);
  assert.deepEqual(r.calls, [{ parentId: 't1_thread', text: 'u/bob: score', runAs: 'APP' }]);
});

test('an older post with no thread gets one made lazily on the first share', async () => {
  const s = new Fake();
  const r = recorder();
  await replyUnderThread(s, r.submit, POST, 'bob', 'score');
  assert.equal(s.pinned.length, 1);
  assert.equal(s.pinned[0]!.text, THREAD_PROMPT);
  assert.equal(r.calls[0]!.parentId, 't1_pin1');
  assert.equal(s.kv.get(threadKey(POST)), 't1_pin1');
});

test('an older post that already pins the app credit comment adopts it instead of pinning a second', async () => {
  const s = new Fake();
  s.old = { id: 't1_credit', text: 'Tonight\'s sky was drawn by u/ann.' };
  const r = recorder();
  await replyUnderThread(s, r.submit, POST, 'bob', 'score');
  assert.equal(s.pinned.length, 0);
  assert.deepEqual(s.edits, [{ id: 't1_credit', text: `Tonight's sky was drawn by u/ann.\n\n${THREAD_PROMPT}` }]);
  assert.equal(r.calls[0]!.parentId, 't1_credit');
  assert.equal(s.kv.get(threadKey(POST)), 't1_credit');
});

test('two concurrent shares on a thread-less post pin exactly one comment and both reply under it', async () => {
  for (let round = 0; round < 20; round++) {
    const s = new Fake();
    const r = recorder();
    const users = ['a', 'b', 'c', 'd', 'e'].slice(0, 2 + (round % 4));
    await Promise.all(users.map((u) => replyUnderThread(s, r.submit, POST, u, `score ${u}`)));
    assert.equal(s.pinned.length, 1, `round ${round}`);
    assert.equal(r.calls.length, users.length);
    for (const c of r.calls) assert.equal(c.parentId, 't1_pin1');
  }
});

test('a failed pin frees the lock so the next share can make the thread; a lost lock never posts top-level', async () => {
  const s = new Fake();
  s.failPin = true;
  const r = recorder();
  await assert.rejects(replyUnderThread(s, r.submit, POST, 'bob', 'score'));
  assert.equal(r.calls.length, 0);
  s.failPin = false;
  await replyUnderThread(s, r.submit, POST, 'bob', 'score');
  assert.equal(r.calls[0]!.parentId, 't1_pin1');
  // Lock held by a stuck caller, no id ever stored: the share fails rather than posting on the post itself.
  const stuck = new Fake();
  stuck.gates.set(`thread:${POST}`, stuck.clock);
  await assert.rejects(replyUnderThread(stuck, r.submit, POST, 'cy', 'score'), /not ready/);
  assert.equal(r.calls.length, 1);
});

test('a stale lock (61 s old, holder killed mid-create) is taken over and the thread gets made', async () => {
  const s = new Fake();
  s.gates.set(`thread:${POST}`, s.clock - 61_000);
  const id = await ensureThread(s, POST, null, 10, () => s.clock);
  assert.equal(id, 't1_pin1');
  assert.equal(s.pinned.length, 1);
  assert.equal(s.kv.get(threadKey(POST)), 't1_pin1');
  // A fresh lock (30 s) is still respected: no second pin, caller told to retry.
  const f = new Fake();
  f.gates.set(`thread:${POST}`, f.clock - 30_000);
  assert.equal(await ensureThread(f, POST, null, 10, () => f.clock), null);
  assert.equal(f.pinned.length, 0);
});

test('a lazily made thread on share keeps the credit line', async () => {
  const s = new Fake();
  const r = recorder();
  const credit = "Tonight's sky, **Kite**, was drawn by u/ann and won yesterday's vote.";
  await replyUnderThread(s, r.submit, POST, 'bob', 'score', credit);
  assert.equal(s.pinned[0]!.text, `${credit}\n\n${THREAD_PROMPT}`);
});

test('a thread comment deleted by a mod is forgotten, remade once, and the reply retried once', async () => {
  const s = new Fake();
  const dead = new Set(['t1_gone']);
  s.kv.set(threadKey(POST), 't1_gone');
  s.gates.set(`thread:${POST}`, s.clock);
  s.dead = dead;
  const r = recorder(false, dead);
  const res = await replyUnderThread(s, r.submit, POST, 'bob', 'score');
  assert.equal(s.pinned.length, 1);
  assert.equal(s.kv.get(threadKey(POST)), 't1_pin1');
  assert.deepEqual(res, { id: 't1_reply1', asUser: true });
  assert.equal(r.calls[0]!.parentId, 't1_pin1');
  // A reply that fails while the thread is still alive is not "repaired" with a second pin.
  const live = new Fake();
  live.kv.set(threadKey(POST), 't1_thread');
  const bad: Submit = async () => { throw new Error('rate limited'); };
  await assert.rejects(replyUnderThread(live, bad, POST, 'bob', 'score'), /rate limited/);
  assert.equal(live.pinned.length, 0);
});

test('server pin: a throwing distinguish still returns the id, so two shares submit one comment', async () => {
  const src = readFileSync(new URL('../src/server/core/store.ts', import.meta.url), 'utf8');
  const raw = src.slice(src.indexOf('pin(postId, text)'), src.indexOf('wait: (ms)'));
  const body = raw.slice(0, raw.lastIndexOf('}') + 1);
  // Mirror of threadStore.pin with Reddit faked: submitComment counts, distinguish throws.
  let submits = 0;
  const reddit = { submitComment: async () => { submits++; return { id: `t1_c${submits}`, distinguish: async () => { throw new Error('pin denied'); } }; } };
  const fn = new Function('reddit', 'console', `return async function ${body.replace(/ as `t3_\$\{string\}`/g, '')}`)(reddit, { error() {} });
  const s = new Fake();
  s.pin = (postId: string, text: string) => fn(postId, text);
  const r = recorder();
  await replyUnderThread(s, r.submit, POST, 'a', 'score a');
  await replyUnderThread(s, r.submit, POST, 'b', 'score b');
  assert.equal(submits, 1);
  assert.equal(r.calls.length, 2);
  assert.ok(r.calls.every((c) => c.parentId === 't1_c1'));
});

test('server wiring: daily post makes the thread; share replies only via the thread', () => {
  const src = readFileSync(new URL('../src/server/core/store.ts', import.meta.url), 'utf8');
  const create = src.slice(src.indexOf('export async function createDailyPost'), src.indexOf('export async function ensureDailyPost'));
  assert.match(create, /await scoreThread\(post\.id, today\)/);
  const share = src.slice(src.indexOf('export async function shareComment'), src.indexOf('export async function hasShared'));
  assert.match(share, /replyUnderThread\(threadStore, submit, postId, user, text, credit\)/);
  assert.match(share, /threadCredit\(day\)/);
  assert.doesNotMatch(share, /id: postId/);
  // Exactly one place pins a comment.
  assert.equal(src.match(/distinguish\(true\)/g)?.length, 1);
  const cfg = JSON.parse(readFileSync(new URL('../devvit.json', import.meta.url), 'utf8'));
  assert.deepEqual(cfg.permissions.reddit.asUser, ['SUBMIT_COMMENT']);
});

test('the u/name prefix appears exactly once on each path, and a missing name leaves the text unchanged', async () => {
  const s = new Fake();
  s.kv.set(threadKey(POST), 't1_thread');
  const a = recorder();
  await replyUnderThread(s, a.submit, POST, 'ann', 'score');
  assert.equal(a.calls[0]!.text, 'u/ann: score');
  const b = recorder(true);
  await replyUnderThread(s, b.submit, POST, 'ann', 'score');
  assert.equal(b.calls.at(-1)!.text, 'u/ann: score');
  assert.equal(b.calls.at(-1)!.text.split('u/ann').length - 1, 1);
  const c = recorder();
  await replyUnderThread(s, c.submit, POST, '', 'score');
  assert.equal(c.calls[0]!.text, 'score');
});

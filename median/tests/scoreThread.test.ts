import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createDailyPostWith } from '../src/server/core/dailyPost';
import {
  createPinnedWith,
  ensureScoreThreadWith,
  replyUnderThreadWith,
  SCORE_THREAD_TEXT,
} from '../src/server/core/scoreThread';
import { withPlayerName } from '../src/shared/polish';
import { KEYS } from '../src/server/store';
import { fakeRedis } from './fakeRedis';

const DAY = '2026-12-06';
const fastWait = () => new Promise<void>((res) => setTimeout(res, 1));

/** Fake Reddit: records every pinned comment it is asked to create. */
function fakePinner() {
  const made: string[] = [];
  const create = async (postId: string) => {
    await new Promise<void>((res) => setTimeout(res, 5));
    made.push(postId);
    return `t1_pin${made.length}`;
  };
  return { made, create };
}

describe('score-replies: one pinned thread per post', () => {
  it('thread is created when the daily post is created', async () => {
    const r = fakeRedis();
    const pin = fakePinner();
    const post = await createDailyPostWith(
      r,
      DAY,
      async () => ({ id: 't3_day', url: 'u' }),
      (postId) => ensureScoreThreadWith(r, postId, pin.create, fastWait)
    );
    expect(post.created).toBe(true);
    expect(pin.made).toEqual(['t3_day']);
    expect(await r.get(KEYS.scoreThread('t3_day'))).toBe('t1_pin1');
    // A second create call the same day neither posts again nor pins again.
    await createDailyPostWith(r, DAY, async () => ({ id: 't3_other', url: 'u' }), (id) =>
      ensureScoreThreadWith(r, id, pin.create, fastWait)
    );
    expect(pin.made).toEqual(['t3_day']);
  });

  it('a thread failure never blocks the post', async () => {
    const r = fakeRedis();
    const post = await createDailyPostWith(r, DAY, async () => ({ id: 't3_day', url: 'u' }), async () => {
      throw new Error('reddit down');
    });
    expect(post.created).toBe(true);
    expect(await r.get(KEYS.post(DAY))).toBe('t3_day');
  });

  it('the share reply goes to the stored thread id', async () => {
    const r = fakeRedis();
    await r.set(KEYS.scoreThread('t3_day'), 't1_stored');
    const pin = fakePinner();
    expect(await ensureScoreThreadWith(r, 't3_day', pin.create, fastWait)).toBe('t1_stored');
    expect(pin.made).toEqual([]);
    const src = readFileSync('src/server/index.ts', 'utf8');
    const share = src.slice(src.indexOf("app.post('/api/share'"), src.indexOf('// ---- internal'));
    expect(share).toContain('() => ensureScoreThread(r, postId)');
    expect(share).toMatch(/submitComment\(\{\s*id: threadId/);
    expect(share).not.toMatch(/submitComment\(\{\s*id: postId/);
    expect(share).toContain("runAs: 'USER'");
  });

  it('lazy create when no id is stored (older posts)', async () => {
    const r = fakeRedis();
    const pin = fakePinner();
    expect(await ensureScoreThreadWith(r, 't3_old', pin.create, fastWait)).toBe('t1_pin1');
    expect(pin.made).toEqual(['t3_old']);
    expect(await r.get(KEYS.scoreThread('t3_old'))).toBe('t1_pin1');
    expect(await r.hGet(KEYS.scoreThreadLock, 't3_old')).toBeUndefined();
  });

  it('two concurrent shares create only one pinned comment', async () => {
    const r = fakeRedis();
    const pin = fakePinner();
    const ids = await Promise.all(
      Array.from({ length: 5 }, () => ensureScoreThreadWith(r, 't3_old', pin.create, fastWait))
    );
    expect(pin.made).toEqual(['t3_old']);
    expect(new Set(ids)).toEqual(new Set(['t1_pin1']));
  });

  it('a failed create frees the lock so the next share retries', async () => {
    const r = fakeRedis();
    await expect(
      ensureScoreThreadWith(r, 't3_x', async () => { throw new Error('nope'); }, fastWait)
    ).rejects.toThrow('nope');
    const pin = fakePinner();
    expect(await ensureScoreThreadWith(r, 't3_x', pin.create, fastWait)).toBe('t1_pin1');
  });

  it('pinned comment text and app identity are fixed', () => {
    expect(SCORE_THREAD_TEXT).toBe('Share your result here 👇 (replies only, please)');
    const src = readFileSync('src/server/core/post.ts', 'utf8');
    expect(src).toContain("runAs: 'APP'");
    expect(src).toContain('createPinnedWith(');
    expect(readFileSync('src/server/core/scoreThread.ts', 'utf8')).toContain('distinguish(true)');
  });
});

describe('score-replies-fix: pin failure and deleted thread', () => {
  it('a pin that throws still stores the id: one submit across two calls', async () => {
    const r = fakeRedis();
    const submits: string[] = [];
    const submit = async (postId: string) => {
      submits.push(postId);
      return { id: `t1_c${submits.length}`, distinguish: async () => { throw new Error('pin denied'); } };
    };
    const create = (postId: string) => createPinnedWith(submit, postId);
    expect(await ensureScoreThreadWith(r, 't3_p', create, fastWait)).toBe('t1_c1');
    expect(await ensureScoreThreadWith(r, 't3_p', create, fastWait)).toBe('t1_c1');
    expect(submits).toEqual(['t3_p']);
  });

  it('reply to a deleted thread: clears the key, re-makes the thread once, retries once', async () => {
    const r = fakeRedis();
    await r.set(KEYS.scoreThread('t3_d'), 't1_dead');
    const pin = fakePinner();
    const replies: string[] = [];
    const reply = async (threadId: string) => {
      replies.push(threadId);
      if (threadId === 't1_dead') throw new Error('THREAD_LOCKED');
      return { id: 't1_reply' };
    };
    const lookups: string[] = [];
    const out = await replyUnderThreadWith(
      r,
      't3_d',
      () => ensureScoreThreadWith(r, 't3_d', pin.create, fastWait),
      reply,
      async (id) => { lookups.push(id); return { removed: true, body: '[removed]' }; }
    );
    expect(out).toEqual({ id: 't1_reply' });
    expect(replies).toEqual(['t1_dead', 't1_pin1']);
    expect(lookups).toEqual(['t1_dead']);
    expect(pin.made).toEqual(['t3_d']);
    expect(await r.get(KEYS.scoreThread('t3_d'))).toBe('t1_pin1');
  });

  it('a missing thread (lookup throws) is also re-made', async () => {
    const r = fakeRedis();
    await r.set(KEYS.scoreThread('t3_m'), 't1_gone');
    const pin = fakePinner();
    const replies: string[] = [];
    await replyUnderThreadWith(
      r,
      't3_m',
      () => ensureScoreThreadWith(r, 't3_m', pin.create, fastWait),
      async (id) => { replies.push(id); if (id === 't1_gone') throw new Error('not found'); return id; },
      async () => { throw new Error('404'); }
    );
    expect(replies).toEqual(['t1_gone', 't1_pin1']);
  });

  it('a live thread: the error passes through, nothing is re-made', async () => {
    const r = fakeRedis();
    await r.set(KEYS.scoreThread('t3_l'), 't1_live');
    const pin = fakePinner();
    let calls = 0;
    await expect(
      replyUnderThreadWith(
        r,
        't3_l',
        () => ensureScoreThreadWith(r, 't3_l', pin.create, fastWait),
        async () => { calls++; throw new Error('rate limited'); },
        async () => ({ removed: false, body: 'Share your result here' })
      )
    ).rejects.toThrow('rate limited');
    expect(calls).toBe(1);
    expect(pin.made).toEqual([]);
    expect(await r.get(KEYS.scoreThread('t3_l'))).toBe('t1_live');
  });
});

describe('uname: the shared reply names the player', () => {
  it('prefixes u/name once, on the one submit used by USER and APP posting', () => {
    expect(withPlayerName('MEDIAN 4/5', 'Agrigroup')).toBe('u/Agrigroup: MEDIAN 4/5');
    expect(withPlayerName('MEDIAN 4/5', 'u/Agrigroup')).toBe('u/Agrigroup: MEDIAN 4/5');
    const src = readFileSync('src/server/index.ts', 'utf8');
    const share = src.slice(src.indexOf("app.post('/api/share'"), src.indexOf('// ---- internal'));
    expect(share.match(/withPlayerName\(/g)).toHaveLength(1);
    expect(share).toMatch(/text: named,/);
    expect(share.indexOf('STALE_PREVIEW')).toBeLessThan(share.indexOf('withPlayerName('));
  });
  it('no username: text unchanged', () => {
    expect(withPlayerName('MEDIAN 4/5', undefined)).toBe('MEDIAN 4/5');
    expect(withPlayerName('MEDIAN 4/5', '')).toBe('MEDIAN 4/5');
  });
});

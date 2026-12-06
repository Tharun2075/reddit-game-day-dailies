import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {test} from 'node:test'
import {
  ensureScoreThread,
  replyToThread,
  type ScoreThreadDeps,
  type ShareDeps,
  type SubmitComment,
  shareToThread,
} from './thread.ts'

/** Fake Redis + Reddit: set-nx lock, async gaps so two calls interleave. */
function fakeThread() {
  const stored = new Map<string, string>()
  const locks = new Set<string>()
  const made: string[] = []
  const pinned: string[] = []
  const tick = () => new Promise(r => setImmediate(r))
  const deps: ScoreThreadDeps = {
    get: async p => {
      await tick()
      return stored.get(p)
    },
    claim: async p => {
      await tick()
      if (locks.has(p)) return false
      locks.add(p)
      return true
    },
    release: async p => locks.delete(p),
    submit: async p => {
      await tick()
      const t1 = `t1_c${made.length + 1}`
      made.push(`${p}>${t1}`)
      return t1
    },
    store: async (p, t1) => {
      await tick()
      stored.set(p, t1)
    },
    pin: async t1 => pinned.push(t1),
    wait: tick,
  }
  return {deps, stored, made, pinned, locks}
}

test('score thread: made and pinned once when the post is created', async () => {
  const f = fakeThread()
  const t1 = await ensureScoreThread('t3_a', f.deps)
  assert.equal(t1, 't1_c1')
  assert.deepEqual(f.made, ['t3_a>t1_c1'])
  assert.deepEqual(f.pinned, ['t1_c1'])
  assert.equal(f.stored.get('t3_a'), 't1_c1')
  // Every later cron run / share reuses it.
  assert.equal(await ensureScoreThread('t3_a', f.deps), 't1_c1')
  assert.equal(f.made.length, 1)
  assert.equal(f.pinned.length, 1)
})

test('score thread: lazy create on an older post with no stored id', async () => {
  const f = fakeThread()
  f.stored.set('t3_old', 't1_x')
  assert.equal(await ensureScoreThread('t3_new', f.deps), 't1_c1')
  assert.equal(await ensureScoreThread('t3_old', f.deps), 't1_x')
  assert.deepEqual(f.made, ['t3_new>t1_c1'])
})

test('score thread: two concurrent shares make one pinned comment', async () => {
  const f = fakeThread()
  const all = await Promise.all([
    ensureScoreThread('t3_a', f.deps),
    ensureScoreThread('t3_a', f.deps),
    ensureScoreThread('t3_a', f.deps),
  ])
  assert.deepEqual(all, ['t1_c1', 't1_c1', 't1_c1'])
  assert.equal(f.made.length, 1)
  assert.equal(f.pinned.length, 1)
})

test('score thread: a failed submit frees the lock; a failed pin never re-posts', async () => {
  const f = fakeThread()
  const submit = f.deps.submit
  f.deps.submit = async () => {
    throw new Error('reddit 500')
  }
  await assert.rejects(ensureScoreThread('t3_a', f.deps))
  assert.equal(f.locks.size, 0)
  f.deps.submit = submit
  f.deps.pin = async () => {
    throw new Error('no mod rights')
  }
  assert.equal(await ensureScoreThread('t3_a', f.deps), 't1_c1')
  assert.equal(await ensureScoreThread('t3_a', f.deps), 't1_c1')
  assert.equal(f.made.length, 1)
})

test('score thread: a lock holder that never stores gives undefined, not a second comment', async () => {
  const f = fakeThread()
  f.locks.add('t3_a')
  assert.equal(await ensureScoreThread('t3_a', f.deps), undefined)
  assert.equal(f.made.length, 0)
})

function fakeSubmit(failUser: boolean) {
  const calls: {id: string; text: string; runAs?: 'USER'}[] = []
  const submit: SubmitComment = async o => {
    calls.push(o)
    if (failUser && o.runAs === 'USER')
      throw new Error('UserActions plugin is not enabled')
  }
  return {calls, submit}
}

test('share: reply goes to the stored thread id as the player, with u/name first', async () => {
  const s = fakeSubmit(false)
  const text = 'Crease · Nov 23 · solved in 2/3'
  assert.equal(await replyToThread('t1_c1', text, 'ann', s.submit), 'user')
  assert.deepEqual(s.calls, [
    {id: 't1_c1', text: `u/ann: ${text}`, runAs: 'USER'},
  ])
})

test('share: without user actions the app replies under the thread, naming the player', async () => {
  const s = fakeSubmit(true)
  const text = 'Crease · Nov 23 · solved in 2/3'
  assert.equal(await replyToThread('t1_c1', text, 'ann', s.submit), 'app')
  assert.equal(s.calls.length, 2)
  assert.deepEqual(s.calls[1], {id: 't1_c1', text: `u/ann: ${text}`})
  assert.ok(s.calls.every(c => c.id === 't1_c1'))
  assert.equal((s.calls[1]?.text.match(/u\/ann/g) ?? []).length, 1)
})

test('share: no username -> text unchanged on both paths', async () => {
  for (const failUser of [false, true]) {
    const s = fakeSubmit(failUser)
    await replyToThread('t1_c1', 'hi', undefined, s.submit)
    assert.ok(s.calls.every(c => c.text === 'hi'))
  }
})

test('server: daily post makes the thread; share never comments on the post itself', () => {
  const src = readFileSync(
    new URL('../server/server.ts', import.meta.url),
    'utf8',
  )
  const create = src.slice(src.indexOf('async function createDailyPost'))
  assert.match(create.slice(0, 400), /scoreThread\(r\.postId\)/)
  const share = src.slice(
    src.indexOf('async function routeShare'),
    src.indexOf('function scoreThread'),
  )
  assert.match(share, /shareToThread\(t3,/)
  assert.doesNotMatch(share, /submitComment\(\{\s*id: t3/)
  // The only comment ever made on a t3 is the thread itself.
  assert.equal(src.match(/submitComment\(/g)?.length, 2)
})

test('score thread: a stale lock from 61 s ago is taken over and the thread made', async () => {
  const f = fakeThread()
  f.locks.add('t3_a')
  f.deps.lockAge = async p => (f.locks.has(p) ? 61_000 : undefined)
  assert.equal(await ensureScoreThread('t3_a', f.deps), 't1_c1')
  assert.equal(f.made.length, 1)
  assert.equal(f.pinned.length, 1)
})

test('score thread: a fresh lock (10 s) is never taken over', async () => {
  const f = fakeThread()
  f.locks.add('t3_a')
  f.deps.lockAge = async () => 10_000
  assert.equal(await ensureScoreThread('t3_a', f.deps), undefined)
  assert.equal(f.made.length, 0)
})

function fakeShare(gone: Set<string>) {
  const f = fakeThread()
  const replies: {id: string; text: string}[] = []
  const d: ShareDeps = {
    ensure: p => ensureScoreThread(p, f.deps),
    alive: async t1 => !gone.has(t1),
    clear: async p => f.stored.delete(p),
    submit: async o => {
      if (gone.has(o.id)) throw new Error('comment deleted')
      replies.push(o)
    },
  }
  return {f, d, replies}
}

test('share: a mod-deleted thread is cleared, re-made once, and the reply lands under the new one', async () => {
  const s = fakeShare(new Set(['t1_old']))
  s.f.stored.set('t3_a', 't1_old')
  assert.equal(await shareToThread('t3_a', 'hi', 'ann', s.d), 'user')
  assert.equal(s.f.stored.get('t3_a'), 't1_c1')
  assert.equal(s.f.made.length, 1)
  assert.deepEqual(s.replies, [{id: 't1_c1', text: 'u/ann: hi', runAs: 'USER'}])
})

test('share: a reply error on a live thread is not hidden and makes no new thread', async () => {
  const s = fakeShare(new Set())
  s.f.stored.set('t3_a', 't1_live')
  s.d.submit = async () => {
    throw new Error('reddit 500')
  }
  await assert.rejects(shareToThread('t3_a', 'hi', 'ann', s.d), /reddit 500/)
  assert.equal(s.f.stored.get('t3_a'), 't1_live')
  assert.equal(s.f.made.length, 0)
})

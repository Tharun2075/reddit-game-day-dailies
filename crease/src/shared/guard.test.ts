import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {test} from 'node:test'
import type {PuzzleStats} from './api.ts'
import {
  appendAttempts,
  type DailyPostDeps,
  ensureDailyPost,
  loginNote,
  newerStats,
  type RawAttempt,
  takeSlot,
} from './guard.ts'

function fakeDaily(failSubmits = 0) {
  const posted = new Map<string, string>()
  const locks = new Set<string>()
  let n = 0
  let fails = failSubmits
  const deps: DailyPostDeps = {
    existing: async d => posted.get(d),
    claim: async d => {
      if (locks.has(d)) return false
      locks.add(d)
      return true
    },
    release: async d => locks.delete(d),
    submit: async () => {
      if (fails-- > 0) throw new Error('reddit 500')
      n++
      return {id: `t3_p${n}`, url: `u/p${n}`}
    },
    record: async (d, t3) => {
      posted.set(d, t3)
      locks.delete(d)
    },
    urlFor: t3 => `u/${t3}`,
  }
  return {deps, posts: () => n, locks}
}

test('mod menu double click makes one daily post', async () => {
  const f = fakeDaily()
  const [a, b] = await Promise.all([
    ensureDailyPost('2026-11-22', f.deps),
    ensureDailyPost('2026-11-22', f.deps),
  ])
  assert.equal(f.posts(), 1)
  assert.deepEqual([a.status, b.status].sort(), ['busy', 'created'])
  const c = await ensureDailyPost('2026-11-22', f.deps)
  assert.equal(c.status, 'exists')
  assert.equal(f.posts(), 1)
})

test('scheduler failure is retried by the next cron run', async () => {
  const f = fakeDaily(1)
  await assert.rejects(ensureDailyPost('2026-11-22', f.deps))
  assert.equal(f.locks.size, 0, 'claim released after a failed submit')
  const r = await ensureDailyPost('2026-11-22', f.deps)
  assert.equal(r.status, 'created')
  const cfg = JSON.parse(
    readFileSync(new URL('../../devvit.json', import.meta.url), 'utf8'),
  )
  const cron: string = cfg.scheduler.tasks['daily-post'].cron
  const [min, hour] = cron.split(' ')
  const runsPerDay =
    (min ?? '').split(',').length *
    (hour === '*' ? 24 : (hour ?? '').split(',').length)
  assert.ok(runsPerDay >= 2, `cron "${cron}" must retry within the day`)
})

const at = (x: number, ...folds: string[]): RawAttempt => ({
  folds,
  punch: {x, y: 1},
})

test('cheating on tries: stored misses are never dropped', () => {
  const stored = [at(1, 'H'), at(2, 'V')]
  // Client hides both misses and reports only the winning fold.
  const out = appendAttempts(stored, [at(3, 'H', 'V')], 3)
  assert.deepEqual(out, [...stored, at(3, 'H', 'V')])
  // An honest client that sends the full list adds only the new tail.
  assert.deepEqual(appendAttempts(stored, [...stored, at(5, 'D')], 3), [
    ...stored,
    at(5, 'D'),
  ])
  // Never more than the max tries.
  assert.equal(appendAttempts(out, [at(9, 'V')], 3).length, 3)
})

test('maker post spam: per-user daily slots run out', async () => {
  const m = new Map<string, number>()
  const ttl: number[] = []
  const c = {
    incrBy: async (k: string, n: number) => {
      m.set(k, (m.get(k) ?? 0) + n)
      return m.get(k) ?? 0
    },
    expire: async (_k: string, s: number) => ttl.push(s),
  }
  const got = []
  for (let i = 0; i < 5; i++) got.push(await takeSlot(c, 'maker:t2_a:d', 3))
  assert.deepEqual(got, [true, true, true, false, false])
  assert.equal(ttl.length, 1, 'TTL set once on the first post')
  assert.equal(await takeSlot(c, 'maker:t2_b:d', 3), true)
})

test('logged-out viewer sees the login note before play', () => {
  assert.match(loginNote(null) ?? '', /log in/i)
  assert.equal(loginNote('alice'), null)
})

test("late visitor's stats: the fresher copy wins", () => {
  const s = (played: number): PuzzleStats => ({
    played,
    solved: played,
    tries1: 0,
    tries2: 0,
    tries3: played,
    lost: 0,
  })
  assert.equal(newerStats(s(1), s(4))?.played, 4)
  assert.equal(newerStats(s(4), s(1))?.played, 4)
  assert.equal(newerStats(null, s(2))?.played, 2)
  assert.equal(newerStats(s(2), null)?.played, 2)
})

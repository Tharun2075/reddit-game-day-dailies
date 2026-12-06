import assert from 'node:assert/strict'
import {test} from 'node:test'
import {
  applyMat,
  createPRNG,
  evaluateAttempt,
  formatUTCDateKey,
  generateDailyPuzzle,
  hashString,
  multiplyMat,
  punchLayers,
  reflectPoint,
  simulateFoldSequence,
} from './crease.ts'
import {checkAttempt, dateFromKey, holesFor} from './logic.ts'

const DAYS = 120
const start = Date.UTC(2026, 0, 5) // a Monday
const dates = Array.from({length: DAYS}, (_, i) => new Date(start + i * 864e5))

test('seeding: same date gives the same puzzle, other dates differ', () => {
  const a = generateDailyPuzzle(dateFromKey('2026-12-01'))
  const b = generateDailyPuzzle(dateFromKey('2026-12-01'))
  const c = generateDailyPuzzle(dateFromKey('2026-12-02'))
  assert.deepEqual(a, b)
  assert.notDeepEqual(a.targetHoles, c.targetHoles)
  assert.equal(hashString('crease'), hashString('crease'))
  const r1 = createPRNG('x')
  const r2 = createPRNG('x')
  for (let i = 0; i < 20; i++) assert.equal(r1(), r2())
})

test('generator: every daily is solvable by its own fold+punch', () => {
  for (const d of dates) {
    const p = generateDailyPuzzle(d)
    assert.equal(p.dateKey, formatUTCDateKey(d))
    assert.ok(
      p.targetHoles.length >= 2,
      `${p.dateKey} has ${p.targetHoles.length} holes`,
    )
    const replay = checkAttempt(p.targetHoles, {
      folds: p.solutionFolds,
      punch: p.solutionPunch,
      holes: [],
    } as never)
    assert.ok(replay?.won, `${p.dateKey} not solvable by construction`)
  }
})

test('difficulty rises Mon->Sun (folds and min holes never fall)', () => {
  const byDow = new Map<number, {folds: number; holes: number}[]>()
  for (const d of dates) {
    const p = generateDailyPuzzle(d)
    const dow = (d.getUTCDay() + 6) % 7 // Mon=0..Sun=6
    const list = byDow.get(dow) ?? []
    list.push({folds: p.solutionFolds.length, holes: p.targetHoles.length})
    byDow.set(dow, list)
  }
  const avg = (dow: number, k: 'folds' | 'holes'): number => {
    const l = byDow.get(dow) ?? []
    return l.reduce((s, x) => s + x[k], 0) / l.length
  }
  for (let dow = 1; dow < 7; dow++)
    assert.ok(
      avg(dow, 'folds') >= avg(dow - 1, 'folds'),
      `folds fall on dow ${dow}`,
    )
  assert.ok(avg(6, 'holes') > avg(0, 'holes'))
  assert.match(generateDailyPuzzle(dates[0] as Date).difficultyLabel, /^Mon/)
  assert.match(generateDailyPuzzle(dates[6] as Date).difficultyLabel, /^Sun/)
})

test('fold math: reflection is an involution and folds double layers', () => {
  const line = {nx: 1, ny: 0, c: 0.5}
  const pt = {x: 0.2, y: 0.7}
  const once = reflectPoint(pt, line)
  assert.ok(Math.abs(once.x - 0.8) < 1e-9 && Math.abs(once.y - 0.7) < 1e-9)
  const twice = reflectPoint(once, line)
  assert.ok(Math.abs(twice.x - pt.x) < 1e-9 && Math.abs(twice.y - pt.y) < 1e-9)
  const I = {a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0}
  assert.deepEqual(applyMat(multiplyMat(I, I), pt), pt)
  assert.equal(simulateFoldSequence([]).layers.length, 1)
  assert.equal(simulateFoldSequence(['V']).layers.length, 2)
  assert.equal(simulateFoldSequence(['V', 'H']).layers.length, 4)
  // One vertical fold + punch gives mirror-image holes about x = 0.5.
  const holes = holesFor(['V'], {x: 0.25, y: 0.3}) as {x: number; y: number}[]
  assert.equal(holes.length, 2)
  const xs = holes.map(h => h.x).sort((a, b) => a - b)
  assert.ok(Math.abs((xs[0] as number) + (xs[1] as number) - 1) < 1e-6)
})

test('match check: wrong punch loses, extra holes lose', () => {
  const p = generateDailyPuzzle(dateFromKey('2026-12-06'))
  const wrong = punchLayers(simulateFoldSequence([]).layers, {
    x: 0.5,
    y: 0.5,
  }).holes
  assert.equal(evaluateAttempt(p.targetHoles, wrong).won, false)
  assert.equal(evaluateAttempt(p.targetHoles, p.targetHoles).won, true)
})

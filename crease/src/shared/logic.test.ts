import assert from 'node:assert/strict'
import {test} from 'node:test'
import {FOLD_ORDER, simulateFoldSequence} from './crease.ts'
import {
  checkAttempt,
  foldBounds,
  hintFor,
  isDateKey,
  liveStreak,
  playControls,
  rollStreak,
  splashState,
  validFolds,
  validPt,
} from './logic.ts'

const empty = {count: 0, best: 0, lastDate: null}

test('streak: consecutive days count up, a gap resets to 1', () => {
  let s = rollStreak(empty, '2026-12-01')
  assert.deepEqual(s, {count: 1, best: 1, lastDate: '2026-12-01'})
  s = rollStreak(s, '2026-12-02')
  s = rollStreak(s, '2026-12-03')
  assert.equal(s.count, 3)
  assert.equal(rollStreak(s, '2026-12-03'), s, 'same day twice is a no-op')
  s = rollStreak(s, '2026-12-05')
  assert.deepEqual(s, {count: 1, best: 3, lastDate: '2026-12-05'})
})

test('streak: rolls over month and year ends', () => {
  let s = rollStreak(empty, '2026-11-30')
  s = rollStreak(s, '2026-12-01')
  assert.equal(s.count, 2)
  s = rollStreak(rollStreak(empty, '2026-12-31'), '2027-01-01')
  assert.equal(s.count, 2)
  s = rollStreak(rollStreak(empty, '2028-02-28'), '2028-02-29')
  assert.equal(s.count, 2)
})

test('live streak: kept through yesterday, broken after', () => {
  const s = {count: 4, best: 4, lastDate: '2026-12-01'}
  assert.equal(liveStreak(s, '2026-12-01').count, 4)
  assert.equal(liveStreak(s, '2026-12-02').count, 4)
  assert.deepEqual(liveStreak(s, '2026-12-03'), {
    count: 0,
    best: 4,
    lastDate: '2026-12-01',
  })
})

test('input checks reject bad folds, points and dates', () => {
  assert.ok(validFolds(['V', 'D1']))
  assert.ok(!validFolds(['X']))
  assert.ok(!validFolds(['V', 'V', 'V', 'V', 'V', 'V', 'V']))
  assert.ok(validPt({x: 0.2, y: 1}))
  assert.ok(!validPt({x: 2, y: 0}))
  assert.ok(!validPt({x: Number.NaN, y: 0}))
  assert.ok(isDateKey('2026-12-09'))
  assert.ok(!isDateKey('12/09/2026'))
  assert.equal(
    checkAttempt([], {folds: ['Z'], punch: {x: 0, y: 0}, holes: []} as never),
    null,
  )
})

test('every 2-fold combo: bounds hold all layers and an overhang punch is accepted', () => {
  let overhangs = 0
  for (const a of FOLD_ORDER)
    for (const b of FOLD_ORDER) {
      const folds = [a, b]
      const box = foldBounds(folds)
      const layers = simulateFoldSequence(folds).layers
      for (const l of layers)
        for (const p of l.poly) {
          assert.ok(
            p.x >= box.x0 && p.x <= box.x1 && p.y >= box.y0 && p.y <= box.y1,
            `${a}+${b}`,
          )
          assert.ok(validPt(p, folds), `${a}+${b} vertex accepted`)
        }
      // The punch at the centre of every layer replays on the server.
      for (const l of layers) {
        const c = l.poly.reduce(
          (s, p) => ({
            x: s.x + p.x / l.poly.length,
            y: s.y + p.y / l.poly.length,
          }),
          {x: 0, y: 0},
        )
        const r = checkAttempt([], {
          folds,
          punch: c,
          holes: [],
          matchedCount: 0,
          totalTarget: 0,
          won: false,
        })
        assert.ok(
          r,
          `${a}+${b} punch at ${c.x.toFixed(2)},${c.y.toFixed(2)} replayed`,
        )
        assert.ok(r.holes.length >= 1, `${a}+${b} punch makes a hole`)
        for (const h of r.holes)
          assert.ok(
            h.x >= -1e-9 && h.x <= 1 + 1e-9 && h.y >= -1e-9 && h.y <= 1 + 1e-9,
          )
        if (c.x < 0 || c.x > 1 || c.y < 0 || c.y > 1) overhangs++
      }
      assert.equal(
        validPt({x: box.x1 + 0.1, y: 0.5}, folds),
        false,
        'outside the paper is refused',
      )
    }
  assert.ok(overhangs > 0, 'some combo overhangs the sheet (V+D1, D1+D1, ...)')
})

test('fix-1 bug 1: a missed try always offers a reachable "Try again (N left)"', () => {
  const c = playControls('retry', 2, 1, true)
  assert.equal(c.retryLabel, 'Try again (2 left)')
  assert.equal(c.primary, 'Try again (2 left)')
  assert.equal(c.primaryDisabled, false)
  // Fold buttons stay live: picking a fold starts the next try.
  assert.equal(c.foldsDisabled, false)
  assert.equal(
    playControls('retry', 1, 2, true).retryLabel,
    'Try again (1 left)',
  )
  assert.equal(playControls('playing', 1, 1, true).retryLabel, null)
  assert.equal(playControls('lost', 1, 3, true).retryLabel, null)
})

test('fix-1 bug 4: a hint shows after try 1 and never gives the whole answer', () => {
  const folds = ['V', 'H', 'D1']
  assert.equal(hintFor(folds, 0, 'playing'), null)
  assert.match(
    hintFor(folds, 1, 'retry') ?? '',
    /3 folds — start with Vertical/,
  )
  const two = hintFor(folds, 2, 'playing') ?? ''
  assert.match(two, /Vertical \|, then Horizontal/)
  assert.doesNotMatch(hintFor(folds, 5, 'retry') ?? '', /Diagonal/)
  assert.equal(hintFor(folds, 1, 'won'), null)
  assert.equal(hintFor(folds, 3, 'lost'), null)
})

test('fix-1 bug 6: the splash says tries used or the solve after a reload', () => {
  const miss = {
    folds: ['V'],
    punch: {x: 0.2, y: 0.2},
    holes: [],
    matchedCount: 0,
    totalTarget: 2,
    won: false,
  }
  assert.deepEqual(splashState(null), {line: null, button: 'Play'})
  assert.deepEqual(splashState({status: 'playing', attempts: [miss]}), {
    line: '1 of 3 tries used',
    button: 'Continue',
  })
  assert.deepEqual(
    splashState({status: 'won', attempts: [miss, {...miss, won: true}]}),
    {line: 'Solved in 2 tries', button: 'See result'},
  )
  assert.equal(
    splashState({status: 'lost', attempts: [miss, miss, miss]}).button,
    'See result',
  )
})

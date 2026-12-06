// Typed rules shared by server and tests: streak rollover and attempt checks.
import type {Attempt, DailyState, FoldId, Pt, Streak} from './api.ts'
import {
  evaluateAttempt,
  FOLD_META,
  FOLD_ORDER,
  MAX_FOLDS,
  MAX_TRIES,
  prevUTCDateKey,
  punchLayers,
  simulateFoldSequence,
} from './crease.ts'

const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/

/** Streak after winning the daily for dateKey; an older day never rewinds it. */
export function rollStreak(prev: Streak, dateKey: string): Streak {
  if (prev.lastDate !== null && dateKey <= prev.lastDate) return prev
  const count =
    prev.lastDate !== null && prev.lastDate === prevUTCDateKey(dateKey)
      ? prev.count + 1
      : 1
  return {count, best: Math.max(prev.best, count), lastDate: dateKey}
}

/**
 * Streak after finishing dateKey on day todayKey. Only today's daily (or
 * yesterday's, for players near UTC midnight) counts: a win rolls it, a loss
 * resets it to 0; old dailies and future keys leave it untouched.
 */
export function finishStreak(
  prev: Streak,
  dateKey: string,
  todayKey: string,
  won: boolean,
): Streak {
  if (dateKey !== todayKey && dateKey !== prevUTCDateKey(todayKey)) return prev
  if (prev.lastDate !== null && dateKey <= prev.lastDate) return prev
  if (won) return rollStreak(prev, dateKey)
  return {...prev, count: 0, lastDate: dateKey}
}

/** Streak as shown today: broken if the last finish is older than yesterday. */
export function liveStreak(s: Streak, todayKey: string): Streak {
  if (!s.lastDate) return s
  if (s.lastDate === todayKey || s.lastDate === prevUTCDateKey(todayKey))
    return s
  return {...s, count: 0}
}

export function isDateKey(s: unknown): s is string {
  return typeof s === 'string' && DATE_KEY.test(s)
}

export function validFolds(folds: unknown): folds is FoldId[] {
  return (
    Array.isArray(folds) &&
    folds.length <= MAX_FOLDS &&
    folds.every(f => (FOLD_ORDER as string[]).includes(f))
  )
}

/** Box around the sheet and every folded layer; compound folds overhang [0,1]. */
export function foldBounds(folds: FoldId[]): {
  x0: number
  y0: number
  x1: number
  y1: number
} {
  const b = {x0: 0, y0: 0, x1: 1, y1: 1}
  for (const l of simulateFoldSequence(folds).layers)
    for (const p of l.poly as Pt[]) {
      b.x0 = Math.min(b.x0, p.x)
      b.y0 = Math.min(b.y0, p.y)
      b.x1 = Math.max(b.x1, p.x)
      b.y1 = Math.max(b.y1, p.y)
    }
  return b
}

/** A punch point inside the folded paper's box (sheet box when no folds given). */
export function validPt(p: unknown, folds: FoldId[] = []): p is Pt {
  const q = p as Pt
  if (!q || !Number.isFinite(q.x) || !Number.isFinite(q.y)) return false
  const b = foldBounds(folds)
  const e = 1e-6
  return (
    q.x >= b.x0 - e && q.x <= b.x1 + e && q.y >= b.y0 - e && q.y <= b.y1 + e
  )
}

/** Holes a fold sequence + punch makes on the unfolded sheet. */
export function holesFor(folds: FoldId[], punch: Pt): Pt[] {
  return punchLayers(simulateFoldSequence(folds).layers, punch).holes
}

/** Re-plays an attempt on the server; the client's holes are never trusted. */
export function checkAttempt(target: Pt[], a: Attempt): Attempt | null {
  if (!validFolds(a.folds) || !validPt(a.punch, a.folds)) return null
  const holes = holesFor(a.folds, a.punch)
  const ev = evaluateAttempt(target, holes)
  return {
    folds: a.folds,
    punch: a.punch,
    holes,
    matchedCount: ev.matchedCount,
    totalTarget: ev.totalTarget,
    won: ev.won,
  }
}

export function dateFromKey(dateKey: string): Date {
  const [y, m, d] = dateKey.split('-').map(Number) as [number, number, number]
  return new Date(Date.UTC(y, m - 1, d))
}

export type PlayStatus = 'playing' | 'retry' | 'won' | 'lost'
export type PlayControls = {
  primary: string
  primaryDisabled: boolean
  foldsDisabled: boolean
  editDisabled: boolean
  /** Big in-board button label; null hides it. */
  retryLabel: string | null
}

/**
 * Control state for the play board. After a missed try the fold buttons stay
 * live (a fold starts the next try) and a big "Try again" shows on the board,
 * so the player is never stuck when the dock is below the fold.
 */
export function playControls(
  status: PlayStatus,
  foldCount: number,
  triesUsed: number,
  isDaily: boolean,
): PlayControls {
  const finished = status === 'won' || status === 'lost'
  if (status === 'retry') {
    const left = Math.max(0, MAX_TRIES - triesUsed)
    const label = `Try again (${left} left)`
    return {
      primary: label,
      primaryDisabled: false,
      foldsDisabled: false,
      editDisabled: true,
      retryLabel: label,
    }
  }
  if (finished)
    return {
      primary: isDaily ? 'View result' : 'Replay',
      primaryDisabled: false,
      foldsDisabled: true,
      editDisabled: true,
      retryLabel: null,
    }
  return {
    primary: 'Punch',
    primaryDisabled: foldCount === 0,
    foldsDisabled: foldCount >= MAX_FOLDS,
    editDisabled: foldCount === 0,
    retryLabel: null,
  }
}

/**
 * Hint after a missed try: reveals one more solution fold per miss, never the
 * whole sequence. Null before the first try and once the puzzle is over.
 */
export function hintFor(
  solutionFolds: FoldId[],
  triesUsed: number,
  status: PlayStatus,
): string | null {
  const over = status === 'won' || status === 'lost'
  if (over || triesUsed < 1 || solutionFolds.length === 0) return null
  const n = Math.min(triesUsed, Math.max(1, solutionFolds.length - 1))
  const shown = solutionFolds
    .slice(0, n)
    .map(f => FOLD_META[f as keyof typeof FOLD_META]?.short ?? f)
    .join(', then ')
  const total = solutionFolds.length
  return `Hint: ${total} ${total === 1 ? 'fold' : 'folds'} — start with ${shown}.`
}

/** Splash line + button for a daily post, so a reload shows where you are. */
export function splashState(daily: DailyState | null | undefined): {
  line: string | null
  button: string
} {
  const used = daily?.attempts.length ?? 0
  if (daily?.status === 'won')
    return {
      line: `Solved in ${used} ${used === 1 ? 'try' : 'tries'}`,
      button: 'See result',
    }
  if (daily?.status === 'lost')
    return {
      line: `Out of tries (${used} of ${MAX_TRIES})`,
      button: 'See result',
    }
  if (used > 0)
    return {line: `${used} of ${MAX_TRIES} tries used`, button: 'Continue'}
  return {line: null, button: 'Play'}
}

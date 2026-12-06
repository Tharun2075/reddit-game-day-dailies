// Pure UX rules shared by the client and the tests (no DOM, no Devvit).
import type {CommunityPuzzle} from './api.ts'

/** Said under the fold buttons (play and maker): only the 4 buttons choose, nothing drags. */
export const FOLD_HELP =
  '4 fixed folds, each exactly in half. The fold line cannot be moved.'

/** First status line a new player reads: the whole loop and the goal in one line. */
export const START_HINT =
  'Fold 1–3 times, punch once, then unfold to match the TARGET holes. Tap a fold button to start.'

/** Maker Save button for a viewer who may or may not be logged in. */
export function makerSaveUi(
  username: string | null | undefined,
  hasDraft: boolean,
): {label: string; disabled: boolean} {
  if (!username) return {label: 'Log in to save', disabled: true}
  return {label: 'Save', disabled: !hasDraft}
}

/** Shown in the maker view BEFORE building, same wording style as loginNote. */
export function makerLoginNote(
  username: string | null | undefined,
): string | null {
  return username ? null : 'Log in to Reddit to save your puzzle.'
}

/** Built-in starter puzzles (also those stored before the flag existed). */
export function isStarterPuzzle(
  p: Pick<CommunityPuzzle, 'id' | 'author'> & {starter?: boolean},
): boolean {
  return p.starter === true || p.id.startsWith('starter-')
}

/** Starters are "by Crease"; real player puzzles keep their author. */
export function puzzleByline(
  p: Pick<CommunityPuzzle, 'id' | 'author'> & {starter?: boolean},
): string {
  if (isStarterPuzzle(p)) return 'by Crease'
  return p.author ? `by u/${p.author}` : 'by Crease'
}

/** What a finished round needs to describe itself in a share comment. */
export type ShareInput = {
  isDaily: boolean
  /** Daily: "Nov 23". */
  shortDate?: string
  /** Community: puzzle name, author and starter flag (as on the card). */
  name?: string
  id?: string
  author?: string | null | undefined
  starter?: boolean
  tries: number
  won: boolean
  maxTries: number
  streak: number
}

/** Characters that Reddit Markdown or the server's share check would trip on. */
const SHARE_UNSAFE = /[<>()[\]\r\n*_~`#|\\^]+/g

/**
 * One plain line, readable pasted anywhere and as a Reddit comment (no Markdown):
 * daily     "Crease · Nov 23 · solved in 2/3 · 3-day streak 🔥"
 * community "Crease · Paper Lantern by u/x · solved in 1/3"
 * The streak only shows from 2 days, like MEDIAN.
 */
export function buildShareText(s: ShareInput): string {
  const tries = Math.max(1, Math.min(s.maxTries, Math.floor(s.tries)))
  const outcome = s.won
    ? `solved in ${tries}/${s.maxTries}`
    : `not solved in ${s.maxTries} tries`
  if (s.isDaily) {
    const parts = ['Crease', String(s.shortDate ?? ''), outcome]
    if (s.streak >= 2) parts.push(`${Math.floor(s.streak)}-day streak 🔥`)
    return parts.join(' · ')
  }
  const name =
    String(s.name ?? '')
      .replace(SHARE_UNSAFE, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 40) || 'a community puzzle'
  const by = puzzleByline({
    id: s.id ?? '',
    author: s.author ?? '',
    ...(s.starter ? {starter: true} : {}),
  })
  return ['Crease', `${name} ${by}`, outcome].join(' · ')
}

/** Server-side check: only our own one-line share text gets posted. */
export const SHARE_MAX = 140
export function isShareText(text: string): boolean {
  return (
    text.length <= SHARE_MAX && /^Crease · [^\n<>[\]()*`#|\\]*$/u.test(text)
  )
}

import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {test} from 'node:test'
import {buildShareText, isShareText, type ShareInput} from './ux.ts'

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8')

const daily = (tries: number, won: boolean, streak: number): ShareInput => ({
  isDaily: true,
  shortDate: 'Nov 23',
  tries,
  won,
  maxTries: 3,
  streak,
})

test('ux-2 share daily: names the date, tries out of 3 and the streak in words', () => {
  assert.equal(
    buildShareText(daily(1, true, 1)),
    'Crease · Nov 23 · solved in 1/3',
  )
  assert.equal(
    buildShareText(daily(2, true, 3)),
    'Crease · Nov 23 · solved in 2/3 · 3-day streak 🔥',
  )
  assert.equal(
    buildShareText(daily(3, true, 12)),
    'Crease · Nov 23 · solved in 3/3 · 12-day streak 🔥',
  )
  assert.equal(
    buildShareText(daily(3, false, 1)),
    'Crease · Nov 23 · not solved in 3 tries',
  )
})

test('ux-2 share daily: a 1-day streak is left out, never a bare "🔥1"', () => {
  const t = buildShareText(daily(2, true, 1))
  assert.doesNotMatch(t, /🔥/)
  assert.doesNotMatch(t, /✅|📄|❌/)
})

test('ux-2 share community: names the puzzle and its maker', () => {
  const base = {isDaily: false, maxTries: 3, streak: 5, won: true}
  assert.equal(
    buildShareText({
      ...base,
      name: 'Paper Lantern',
      id: 'p1',
      author: 'x',
      tries: 1,
    }),
    'Crease · Paper Lantern by u/x · solved in 1/3',
  )
  assert.equal(
    buildShareText({
      ...base,
      name: 'Origami Kite',
      id: 'starter-kite',
      author: 'Crease',
      starter: true,
      tries: 2,
    }),
    'Crease · Origami Kite by Crease · solved in 2/3',
  )
  assert.equal(
    buildShareText({
      ...base,
      name: 'Folded Crown',
      id: 'p3',
      author: 'maker_9',
      tries: 3,
    }),
    'Crease · Folded Crown by u/maker_9 · solved in 3/3',
  )
  // a community result never carries the daily streak
  assert.doesNotMatch(
    buildShareText({...base, name: 'K', id: 'p', author: 'x', tries: 1}),
    /streak/,
  )
})

test('ux-2 share community: Markdown and odd characters in a name are cleaned', () => {
  const t = buildShareText({
    isDaily: false,
    name: '**Big** [link](x)\n#1',
    id: 'p',
    author: 'x',
    tries: 1,
    won: true,
    maxTries: 3,
    streak: 1,
  })
  assert.equal(t, 'Crease · Big link x 1 by u/x · solved in 1/3')
  assert.ok(isShareText(t))
})

test('ux-2 share: every text the client builds passes the server check', () => {
  for (const tries of [1, 2, 3])
    for (const streak of [0, 1, 2, 365])
      for (const won of [true, false]) {
        assert.ok(isShareText(buildShareText(daily(tries, won, streak))))
        assert.ok(
          isShareText(
            buildShareText({
              isDaily: false,
              name: 'A very long community puzzle name that goes on',
              id: 'p',
              author: 'a_really_long_user_name_20',
              tries,
              won,
              maxTries: 3,
              streak,
            }),
          ),
        )
      }
  assert.equal(isShareText('hello'), false)
  assert.equal(isShareText('Crease · [x](http://evil)'), false)
  assert.equal(isShareText('Crease · a\nb'), false)
})

test('ux-2 fold line: no dashed line on a fresh sheet, help card says the folds are fixed', () => {
  const game = read('../client/game.ts')
  assert.match(
    game,
    /this\.showPreview = false\n {6}this\.aimPt = null\n {6}this\.isPointerDown/,
  )
  assert.match(game, /selectPlayFold\(0, false, false\)/)
  const html = read('../../public/game.html')
  const help = html.slice(html.indexOf('id="helpModal"'))
  assert.match(
    help.replace(/\s+/g, ' '),
    /4 fixed folds.*exactly in half.*cannot be moved/,
  )
  const css = read('../../public/style.css')
  assert.match(css, /\.date-badge \{[^}]*white-space: nowrap/)
})

import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {test} from 'node:test'

const css = readFileSync(
  new URL('../../public/style.css', import.meta.url),
  'utf8',
)

function tokens(block: string): Set<string> {
  return new Set([...block.matchAll(/(--[a-z-]+)\s*:/g)].map(m => m[1] ?? ''))
}

test('fix-1 dark mode: every colour token has a dark value', () => {
  const light = css.slice(css.indexOf(':root {'), css.indexOf('}'))
  const start = css.indexOf('@media (prefers-color-scheme: dark)')
  assert.ok(start > 0, 'style.css needs a prefers-color-scheme: dark block')
  const dark = tokens(css.slice(start, css.indexOf('}', start)))
  // Fonts, radii and paper-only lines stay the same in both themes.
  const shared = /^--(font|radius|crease)/
  for (const t of tokens(light)) {
    if (!shared.test(t)) assert.ok(dark.has(t), `dark mode is missing ${t}`)
  }
})

test('fix-1 dark mode: no hard-coded light backgrounds outside the tokens', () => {
  const body = css.slice(css.indexOf('*,\n*::before'))
  assert.doesNotMatch(body, /background(-color)?:\s*(#fff\w*|white)\b/)
})

test('fix-1 dark mode: text on an ink background flips with the theme', () => {
  // --ink and --paper-front are both light in dark mode, so a pill with
  // background: var(--ink) needs a text colour that turns dark.
  for (const rule of css.split('}')) {
    if (/background:\s*var\(--ink\)/.test(rule))
      assert.doesNotMatch(rule, /\bcolor:\s*var\(--(paper-front|ink)\)/, rule)
  }
})

test('fix-2 layout: toast sits at the top, never at the bottom over the board', () => {
  const rule = css.slice(
    css.indexOf('.toast {'),
    css.indexOf('}', css.indexOf('.toast {')),
  )
  assert.match(rule, /\btop:/)
  assert.doesNotMatch(rule, /\bbottom:/)
})

test('fix-2 layout: stage leaves room so the bottom button clears the frame edge by 16px', () => {
  // 677 px frame: stage = 677 - 436 = 241 px; shell bottom padding >= 20 px.
  assert.match(css, /calc\(100dvh - 436px\)/)
  assert.match(
    css,
    /padding: max\(10px, env\(safe-area-inset-top\)\) 14px\s+max\(20px, env\(safe-area-inset-bottom\)\)/,
  )
})

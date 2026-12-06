import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {test} from 'node:test'
import {buildStarterCommunityPuzzles} from './crease.ts'
import {loginNote} from './guard.ts'
import {
  type AudioCtxLike,
  createSound,
  MAX_GAIN,
  PHRASES,
  SOUND_KEY,
} from './sound.ts'
import {
  FOLD_HELP,
  isStarterPuzzle,
  makerLoginNote,
  makerSaveUi,
  puzzleByline,
  START_HINT,
} from './ux.ts'

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8')

test('ux-1 starters: starter puzzles carry the starter flag and are by Crease', () => {
  const starters = buildStarterCommunityPuzzles() as Array<{
    id: string
    starter?: boolean
  }>
  assert.ok(starters.length >= 3)
  for (const p of starters) {
    assert.equal(p.starter, true)
    assert.equal(isStarterPuzzle(p), true)
    assert.equal(puzzleByline(p), 'by Crease')
  }
})

test('ux-1 starters: a starter stored before the flag existed is still a starter; players keep their author', () => {
  assert.equal(isStarterPuzzle({id: 'starter-kite'}), true)
  assert.equal(isStarterPuzzle({id: 'p-123', author: 'ann'}), false)
  assert.equal(puzzleByline({id: 'p-123', author: 'ann'}), 'by u/ann')
})

test('ux-1 maker: Save is disabled and says "Log in to save" when username is null', () => {
  for (const hasDraft of [false, true]) {
    const ui = makerSaveUi(null, hasDraft)
    assert.equal(ui.disabled, true)
    assert.equal(ui.label, 'Log in to save')
  }
  assert.equal(makerSaveUi('ann', false).disabled, true)
  assert.deepEqual(makerSaveUi('ann', true), {label: 'Save', disabled: false})
})

test('ux-1 maker: the login note shows before building, same style as loginNote', () => {
  assert.equal(makerLoginNote('ann'), null)
  const note = makerLoginNote(null)
  assert.match(note ?? '', /^Log in to Reddit to save your puzzle\.$/)
  assert.match(loginNote(null) ?? '', /^Log in to Reddit to save /)
  const html = read('../../public/game.html')
  assert.match(html, /id="makerLoginNote"/)
})

test('ux-1 fold guide: no pointer handlers, no drag cursor, fixed rule said next to the buttons', () => {
  const src = read('../client/game.ts')
  const start = src.indexOf('function drawFoldPreviewLine')
  const body = src.slice(start, src.indexOf('function drawCreaseShadow', start))
  assert.ok(body.length > 200)
  assert.doesNotMatch(
    body,
    /addEventListener|onpointer|onmouse|ontouch|setPointerCapture/,
  )
  assert.doesNotMatch(
    src,
    /cursor\s*=\s*['"](grab|grabbing|move|ew-resize|ns-resize)/,
  )
  const css = read('../../public/style.css')
  assert.doesNotMatch(css, /cursor:\s*(grab|grabbing|move|ew-resize|ns-resize)/)
  // the preview drawing is the only place the dashed guide is made
  assert.equal(
    FOLD_HELP,
    '4 fixed folds, each exactly in half. The fold line cannot be moved.',
  )
  const html = read('../../public/game.html').replace(/\s+/g, ' ')
  assert.equal(
    html.split(FOLD_HELP).length - 1,
    2,
    'play and maker both say it',
  )
})

function fakeCtx() {
  const log: string[] = []
  const gains: number[] = []
  const ctx: AudioCtxLike = {
    currentTime: 0,
    destination: {},
    createOscillator: () => ({
      type: '',
      frequency: {
        value: 0,
        setValueAtTime: () => 0,
        exponentialRampToValueAtTime: () => 0,
      },
      connect: () => 0,
      start: () => log.push('start'),
      stop: () => 0,
    }),
    createGain: () => ({
      gain: {
        value: 0,
        setValueAtTime: (v: number) => gains.push(v),
        exponentialRampToValueAtTime: () => 0,
      },
      connect: () => 0,
    }),
  }
  return {ctx, log, gains}
}
function memStore(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init))
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    m,
  }
}

test('ux-1 sound: off by default, no AudioContext and no sound call when off', () => {
  const f = fakeCtx()
  let made = 0
  const s = createSound({
    storage: memStore(),
    makeContext: () => {
      made++
      return f.ctx
    },
  })
  assert.equal(s.isOn(), false)
  for (const ev of ['fold', 'punch', 'finish'] as const)
    assert.equal(s.play(ev), false)
  assert.equal(made, 0)
  assert.equal(f.log.length, 0)
})

test('ux-1 sound: toggle on stores the choice, plays, stays quiet; off silences again', () => {
  const f = fakeCtx()
  const store = memStore()
  let made = 0
  const s = createSound({
    storage: store,
    makeContext: () => {
      made++
      return f.ctx
    },
  })
  s.toggle()
  assert.equal(store.m.get(SOUND_KEY), 'on')
  assert.equal(made, 1)
  assert.ok(f.log.length > 0)
  assert.ok(f.gains.every(g => g <= MAX_GAIN))
  const before = f.log.length
  assert.equal(s.play('finish'), true)
  assert.equal(f.log.length - before, 3, 'finish is a 3-note phrase')
  s.toggle()
  assert.equal(store.m.get(SOUND_KEY), 'off')
  assert.equal(s.play('punch'), false)
  assert.ok(
    Object.values(PHRASES)
      .flat()
      .every(n => n[3] <= MAX_GAIN && n[2] <= 0.3),
  )
})

test('ux-1 sound: a blocked storage never throws', () => {
  const bad = {
    getItem: () => {
      throw new Error('blocked')
    },
    setItem: () => {
      throw new Error('blocked')
    },
  }
  const f = fakeCtx()
  const s = createSound({storage: bad, makeContext: () => f.ctx})
  assert.equal(s.isOn(), false)
  s.setOn(true)
  assert.equal(s.isOn(), true)
})

test('r3 onboarding: the first status line names the loop and the goal', () => {
  for (const w of ['Fold', 'punch once', 'unfold', 'TARGET'])
    assert.ok(START_HINT.includes(w), w)
  const game = read('../client/game.ts')
  assert.ok(!game.includes("'Tap a fold button, then tap the folded paper"))
  assert.equal(game.match(/setStatus\(START_HINT\)/g)?.length, 2)
})

test('r3 after result: the result card offers the game own next actions', () => {
  const html = read('../../public/game.html')
  const actions = html.slice(html.indexOf('id="shareBtn"'))
  assert.ok(actions.includes('id="resultMakeBtn"'))
  assert.ok(actions.includes('id="resultCommunityBtn"'))
  const game = read('../client/game.ts')
  assert.match(
    game,
    /resultCommunityBtn\.addEventListener\('click', \(\) => \{\s*closeAllModals\(\)\s*switchMode\('community'\)/,
  )
})

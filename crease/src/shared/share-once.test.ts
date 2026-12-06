import assert from 'node:assert/strict'
import {test} from 'node:test'
import {shareOnce} from './thread.ts'

function gate() {
  const held = new Set<string>()
  return {
    held,
    claim: async () => {
      if (held.has('u')) return false
      held.add('u')
      return true
    },
    release: async () => held.delete('u'),
  }
}

test('second share by the same player is refused', async () => {
  const g = gate()
  let posts = 0
  const run = async () => {
    posts++
    return 'user' as const
  }
  assert.equal(await shareOnce(g, run), 'user')
  assert.equal(await shareOnce(g, run), 'already')
  assert.equal(posts, 1)
})

test('two concurrent shares post once', async () => {
  const g = gate()
  let posts = 0
  const run = async () => {
    posts++
    return 'app' as const
  }
  const r = await Promise.all([shareOnce(g, run), shareOnce(g, run)])
  assert.equal(r.filter(x => x === 'already').length, 1)
  assert.equal(r.filter(x => x === 'app').length, 1)
  assert.equal(posts, 1)
})

test('an empty result gives the slot back so a retry works', async () => {
  const g = gate()
  assert.equal(await shareOnce(g, async () => undefined), undefined)
  assert.equal(await shareOnce(g, async () => 'user' as const), 'user')
})

test('a thrown error gives the slot back', async () => {
  const g = gate()
  await assert.rejects(
    shareOnce(g, async () => {
      throw new Error('boom')
    }),
  )
  assert.equal(await shareOnce(g, async () => 'user' as const), 'user')
})

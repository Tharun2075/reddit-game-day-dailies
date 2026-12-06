import assert from 'node:assert/strict'
import {test} from 'node:test'
import {cleanMakerName} from './names.ts'

test('offensive maker name is refused by the word filter', () => {
  assert.equal(cleanMakerName('fuck this'), null)
  assert.equal(cleanMakerName('sh1t fold'), null)
  assert.equal(cleanMakerName('see www.spam.com'), null)
  assert.equal(cleanMakerName('ask u/someone'), null)
  assert.equal(cleanMakerName('Bird <b>wing</b>\nfold'), 'Bird bwing/b fold')
  assert.equal(cleanMakerName(''), 'Untitled fold')
  assert.equal(cleanMakerName('Scunthorpe corner'), 'Scunthorpe corner')
})

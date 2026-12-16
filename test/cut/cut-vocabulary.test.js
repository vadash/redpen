import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULTS, redpen } from '../../src/cut/cut.js'
import { scorer } from '../scorer.js'

const carrier = 'She waits outside.'
const ledger = 'He opens the ledger.'

function cut(sentence, user, priors = [], customWords = '', protectSceneProps = true) {
  return redpen(
    `${carrier} ${sentence}`,
    scorer([]),
    { ...DEFAULTS, useDefaultWords: true, protectSceneProps, ticExclusions: [user], customWords },
    priors,
  )
}

test('legal and clerical nouns are not shielded by default even when the user mentions them', async () => {
  assert.equal((await cut(ledger, 'I hand him the ledger.', [], '', false)).text, carrier)
  assert.equal(
    (
      await cut(
        'The courts cleared the backlog that afternoon.',
        'I walk to the court.',
        ['We met at the court.'],
        '',
        false,
      )
    ).text,
    carrier,
  )
})

test('a ledger from the user survives both the article phrase and nested word hits when protectSceneProps is enabled', async () => {
  const result = await cut(ledger, 'I hand him the ledger.')
  assert.equal(result.text, `${carrier} ${ledger}`)
})

test('a user noun protects its plural even when an earlier reply opens the repeat gate', async () => {
  const sentence = 'The courts cleared the backlog that afternoon.'
  const prior = ['We met at the court.']
  assert.equal((await cut(sentence, 'We court disaster.', prior)).text, carrier)
  assert.equal((await cut(sentence, 'I walk to the court.', prior)).text, `${carrier} ${sentence}`)
})

test('opaque user content and figurative mentions do not introduce a prop', async () => {
  for (const user of ['<div>I hand him the ledger.</div>', 'I keep a mental ledger.']) {
    assert.equal((await cut(ledger, user)).text, carrier, user)
  }
})

test('a second action survives even when the user did not introduce the ledger', async () => {
  const actions = 'He opens the ledger and checks the last entry.'
  const user = '<div>I hand him the ledger.</div>'
  assert.equal((await cut(actions, user)).text, `${carrier} ${actions}`)
  assert.equal((await cut(actions, user, [], 'ledger')).text, carrier)
})

test('a custom hit still cuts a user prop', async () => {
  assert.equal((await cut(ledger, 'I hand him the ledger.', [], 'ledger')).text, carrier)
})

test('a literal prop survives beside rhetorical bookkeeping in the same reply', async () => {
  for (const rhetoric of [
    'He mentally adds that to the ledger of things he cannot explain.',
    'He checks his mental ledger.',
    'He mentally adds that to the ledger.',
    'For the record.',
  ]) {
    const result = await cut(`${ledger} ${rhetoric}`, 'I give him the ledger and the record.')
    assert.equal(result.text, `${carrier} ${ledger}`, rhetoric)
  }
})

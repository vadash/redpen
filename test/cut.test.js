import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULTS, fingerprintOf } from '../src/cut.js'
import { DEFAULT_WORDS, splitList } from '../src/lists.js'

test('defaults carry the settled settings', () => {
  assert.equal(DEFAULTS.threshold, 0.95)
  assert.equal(DEFAULTS.maxCutFraction, 0.3)
  assert.equal(DEFAULTS.cutSentences, true)
  assert.equal(DEFAULTS.cutTails, true)
  assert.equal(DEFAULTS.scorchFallback, 0.35)
  assert.equal(DEFAULTS.useDefaultWords, true)
  assert.equal(DEFAULTS.customWords, '')
  assert.ok(splitList(DEFAULT_WORDS).includes('legal'))
  assert.equal(DEFAULTS.scorchOpaque, true)
  assert.equal(DEFAULTS.packQuotes, true)
  assert.equal(DEFAULTS.packBody, true)
  assert.equal(DEFAULTS.packErotica, false)
  assert.equal(DEFAULTS.packAggressive, false)
  assert.ok(splitList(DEFAULTS.opaqueTags).includes('sola_hud'))
})

test('settings fingerprint covers every default and normalizes list spellings', () => {
  const expected =
    '[0.95,0.3,true,true,0.35,true,["legal"],["style","script"],true,true,true,false,false]'
  assert.equal(
    fingerprintOf({ ...DEFAULTS, customWords: 'legal', opaqueTags: 'style|script' }),
    expected,
  )
  assert.equal(
    fingerprintOf({ ...DEFAULTS, customWords: ['legal'], opaqueTags: ['style', 'script'] }),
    expected,
  )
  assert.notEqual(fingerprintOf({ ...DEFAULTS, threshold: 0.9 }), expected)
})

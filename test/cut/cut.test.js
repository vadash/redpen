import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULTS, fingerprintOf } from '../../src/cut/cut.js'
import { modelRun } from '../scorer.js'

test('settings fingerprint covers every default and normalizes list spellings', () => {
  const expected =
    '[0.95,0.3,true,true,0.35,true,["legal"],[],true,[],false,true,true,true,true,true,true,true,["script","style"]]'
  assert.equal(
    fingerprintOf({ ...DEFAULTS, customWords: 'legal', opaqueTags: 'style|script' }),
    expected,
  )
  assert.equal(
    fingerprintOf({ ...DEFAULTS, customWords: ['legal'], opaqueTags: ['style', 'script'] }),
    expected,
  )
  assert.notEqual(fingerprintOf({ ...DEFAULTS, threshold: 0.9 }), expected)
  assert.equal(
    fingerprintOf({ ...DEFAULTS, ignoredKeys: ['word:b', 'word:a'] }),
    fingerprintOf({ ...DEFAULTS, ignoredKeys: ['word:a', 'word:b'] }),
  )
})

test('cut trailing narration leaves no orphaned comma inside the closing quote', async () => {
  const text = `"I'm fine," her breath hitched in her chest.`
  const result = await modelRun(text, ['her breath hitched in her chest'])
  assert.equal(result.text, `"I'm fine"`)
})

test('orphaned comma before a kept capitalised sentence is dropped', async () => {
  const text = `"I'm fine," her breath hitched. She left the room.`
  const result = await modelRun(text, ['her breath hitched'])
  assert.equal(result.text, `"I'm fine" She left the room.`)
})

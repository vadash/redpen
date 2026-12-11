import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULTS, fingerprintOf } from '../../src/cut/cut.js'

test('settings fingerprint covers every default and normalizes list spellings', () => {
  const expected =
    '[0.95,0.3,true,true,0.35,true,["legal"],[],true,[],false,true,true,true,true,true,true,true,["style","script"]]'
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

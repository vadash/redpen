import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULTS, redpen } from '../../src/cut/cut.js'
import { scorer } from '../scorer.js'
import { packCases, readCaseRows } from './harness.js'

const CLERICAL_ONLY = {
  ...DEFAULTS,
  useDefaultWords: true,
  packClerical: true,
  packLegal: false,
  packCounting: false,
  packQuips: false,
  packMelodrama: false,
  packBody: false,
  packErotica: false,
  customWords: '',
}

const rows = readCaseRows('clerical', { patterns: 3, 'trap-exact': 2, extra: 3 })

packCases('clerical', rows)

test('clerical restores log it, archive it, and just math while sparing literal math class', async () => {
  for (const line of ['"Log it."', '"Archive it."', '"Just math."', '"It\'s just math."']) {
    const text = `She waits by the door. ${line} He nods.`
    assert.equal(
      (await redpen(text, scorer([]), CLERICAL_ONLY, [])).text,
      'She waits by the door. He nods.',
      line,
    )
  }
  const literal = 'She waits by the door. "I have just math class today." He nods.'
  assert.equal((await redpen(literal, scorer([]), CLERICAL_ONLY, [])).text, literal)
})

test('clerical repeat-gates transitive archive, itinerary, portfolio, and write it down', async () => {
  for (const line of [
    'She archived every detail.',
    'The itinerary shifted twice.',
    'He updated his portfolio.',
    '"Write it down."',
  ]) {
    const text = `She waits by the door. ${line} He nods.`
    assert.equal((await redpen(text, scorer([]), CLERICAL_ONLY, [])).text, text, line)
    assert.equal(
      (await redpen(text, scorer([]), CLERICAL_ONLY, [line])).text,
      'She waits by the door. He nods.',
      line,
    )
  }
})

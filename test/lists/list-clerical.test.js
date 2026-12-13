// With a cold scorer the model lane cuts nothing, so the scorch lane
// driven by the word lists is the only lane that can remove text. The
// anchor span is the pattern fixed head plus its first slot filler, so
// it must sit inside the regex hit whenever the pattern fires.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULTS, redpen } from '../../src/cut/cut.js'
import { CLERICAL_PATTERNS } from '../../src/lists/list-clerical.js'
import { scorer } from '../scorer.js'
import { exactCases, patternCases, plainCases, readCaseRows, unchangedCases } from './harness.js'

const CARRIER = 'He nods slowly.'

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

const runClerical = (text) => redpen(text, scorer([]), CLERICAL_ONLY)

const rows = readCaseRows('clerical', {
  patterns: 3,
  plain: 2,
  'trap-exact': 2,
  traps: 1,
  extra: 3,
  unchanged: 1,
})

// A clean carrier sentence is needed because a reply whose only
// sentence falls is left untouched.
const runSentence = async (sentence) => {
  const text = `${CARRIER} ${sentence}`
  return { text, result: await runClerical(text) }
}

test('pattern cases cover every clerical pattern entry', () => {
  assert.equal(rows.patterns.length, CLERICAL_PATTERNS.length)
})

patternCases('clerical', CARRIER, rows.patterns, runSentence)
patternCases('clerical', CARRIER, rows.extra, runSentence, 'extra cuts')

plainCases('clerical', rows.plain, runSentence)

exactCases('clerical', rows['trap-exact'], runSentence)

unchangedCases(
  'clerical',
  rows.traps,
  runSentence,
  'trap base and inflection do not cut because traps never lemmatize',
)
unchangedCases('clerical', rows.unchanged, runSentence, 'spares ordinary English')

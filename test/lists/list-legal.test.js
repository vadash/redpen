// With a cold scorer the model lane cuts nothing, so the scorch lane
// driven by the word lists is the only lane that can remove text. The
// anchor span is the pattern fixed head plus its first slot filler, so
// it must sit inside the regex hit whenever the pattern fires.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULTS, redpen } from '../../src/cut/cut.js'
import { LEGAL_PATTERNS, LEGAL_REPEAT_PLAIN_WORDS } from '../../src/lists/list-legal.js'
import { scorer } from '../scorer.js'
import { exactCases, patternCases, plainCases, readCaseRows, unchangedCases } from './harness.js'

const CARRIER = 'He nods slowly.'

const LEGAL_ONLY = {
  ...DEFAULTS,
  useDefaultWords: true,
  packLegal: true,
  packClerical: false,
  packCounting: false,
  packQuips: false,
  packMelodrama: false,
  packBody: false,
  packErotica: false,
  customWords: '',
}

const runLegal = (text) => redpen(text, scorer([]), LEGAL_ONLY)

const rows = readCaseRows('legal', {
  patterns: 3,
  plain: 2,
  extra: 3,
  'trap-exact': 2,
  traps: 1,
  repeat: 2,
  unchanged: 1,
})

// A clean carrier sentence is needed because a reply whose only
// sentence falls is left untouched.
const runSentence = async (sentence) => {
  const text = `${CARRIER} ${sentence}`
  return { text, result: await runLegal(text) }
}

test('pattern cases cover every legal pattern entry', () => {
  assert.equal(rows.patterns.length, LEGAL_PATTERNS.length)
  assert.equal(rows.patterns.length, 87)
})

patternCases('legal', CARRIER, rows.patterns, runSentence)
patternCases('legal', CARRIER, rows.extra, runSentence, 'extra cuts')
plainCases('legal', rows.plain, runSentence)

const runRepeatSentence = async (sentence) => {
  const text = `${CARRIER} ${sentence}`
  return { text, result: await redpen(text, scorer([]), LEGAL_ONLY, [text]) }
}

test('repeat cases cover every repeat-gated legal entry', () => {
  assert.equal(new Set(rows.repeat.map(([entry]) => entry)).size, LEGAL_REPEAT_PLAIN_WORDS.length)
})

plainCases('legal', rows.repeat, runRepeatSentence, 'repeat-gated cuts')

test('repeat-gated legal entries need a prior hit', async () => {
  for (const [entry, sentence] of rows.repeat) {
    const text = `${CARRIER} ${sentence}`
    assert.deepEqual(await runLegal(text), { text, cuts: [], spans: [], failed: false }, entry)
  }
})

unchangedCases('legal', rows.unchanged, runSentence, 'spares ordinary English')

exactCases('legal', rows['trap-exact'], runSentence)

unchangedCases(
  'legal',
  rows.traps,
  runSentence,
  'trap base and inflection do not cut because traps never lemmatize',
)

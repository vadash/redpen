import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULTS, redpen } from '../../src/cut/cut.js'
import { CLERICAL_PATTERNS } from '../../src/lists/list-clerical.js'
import { scorer } from '../scorer.js'
import { exactCases, patternCases, plainCases, readCaseRows, unchangedCases } from './harness.js'

// Q17 example tests for the clerical pack. The scorer is cold (every piece
// scores 0.01), so the model lane cuts nothing and only the scorch lane —
// driven by the word lists themselves — can remove text. A pattern case
// therefore proves the pattern matched, not just that some sentence fell:
// the anchor span must be gone from the result and a regex-sourced hit
// carrying that span must appear in a cut's why payload. Each slop sentence
// rides behind a clean carrier sentence, since a reply whose only sentence
// falls is left untouched.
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

// One case per CLERICAL_PATTERNS entry, in pack order: [label, adjudicated
// example sentence, distinctive span]. Adjudicated examples come from the
// KEEP-PATTERNS section of 01-clerical-part2.md; the five Slice A patterns
// that predate adjudication and the counted-item pattern carry hand-written
// faithful examples. The span is the pattern's fixed head plus its first
// slot filler, so it must sit inside the regex hit whenever the pattern fires.
const rows = readCaseRows('clerical', {
  patterns: 3,
  plain: 2,
  'trap-exact': 2,
  traps: 1,
  extra: 3,
})

const runSentence = async (sentence) => {
  const text = `${CARRIER} ${sentence}`
  return { text, result: await runClerical(text) }
}

test('pattern cases cover every clerical pattern entry', () => {
  assert.equal(rows.patterns.length, CLERICAL_PATTERNS.length)
})

patternCases('clerical', CARRIER, rows.patterns, runSentence)
patternCases('clerical', CARRIER, rows.extra, runSentence, 'extra cuts')

// Representative plain entries per adjudicated group, plus the pre-existing
// Slice A plain entries, as entry<TAB>sentence lines in cases/clerical.txt.
// The entry must leave the result and appear as an exact word-sourced hit.
plainCases('clerical', rows.plain, runSentence)

// Trap-form exactness: filed/logged are plain entries whose bases
// are traps in src/scorch/pos.js, so they match exactly and never lemmatize. The
// exact forms cut; inflections that are not themselves plain entries —
// file, log, balances, and the trimmed everyday `balance` — must not cut.
exactCases('clerical', rows['trap-exact'], runSentence)

unchangedCases('clerical', rows.traps, runSentence, 'trap inflection does not cut')

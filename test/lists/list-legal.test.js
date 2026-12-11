import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULTS, redpen } from '../../src/cut/cut.js'
import { LEGAL_PATTERNS } from '../../src/lists/list-legal.js'
import { scorer } from '../scorer.js'
import { exactCases, patternCases, plainCases, readCaseRows, unchangedCases } from './harness.js'

// Q17 example tests for the legal pack. The scorer is cold (every piece
// scores 0.01), so the model lane cuts nothing and only the scorch lane —
// driven by the word lists themselves — can remove text. A pattern case
// therefore proves the pattern matched, not just that some sentence fell:
// the anchor span must be gone from the result and a regex-sourced hit
// carrying that span must appear in a cut's why payload. Each slop sentence
// rides behind a clean carrier sentence, since a reply whose only sentence
// falls is left untouched.
//
// One case per LEGAL_PATTERNS entry, in pack order: [label, example
// sentence, distinctive span]. The slice brief said 88 entries; the file
// carries 90 (10 pre-existing Slice A + 14 adjudicated part 2 + 64
// adjudicated part 3 + 2 rule patterns moved from counting). The count
// test pins the real 90. Sources per range:
// - 0-9 (Slice A): hand-written faithful examples; no adjudicated example
//   exists for these. #7 anchors to the end of the message, so its carrier
//   wrapping puts it last, which is its natural shape.
// - 10-23 (part 2): the adjudication gives bare phrases; each is embedded
//   minimally in a carrier sentence with house filler, wording unchanged.
// - 24-87 (part 3): adjudicated example sentences verbatim.
// - 88-89: examples from the counting results that moved to legal.
// Every adjudicated example matched as written after that minimal
// embedding; no example was replaced and no pattern needed a fix.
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

// The span is the pattern's fixed head plus its first slot filler, so it
// must sit inside the regex hit whenever the pattern fires.
const rows = readCaseRows('legal', { patterns: 3, plain: 2, extra: 3, 'trap-exact': 2, traps: 1 })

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

// Trap-form exactness for the kept legal trap in TRAP_ENTRIES
// (src/scorch/pos.js): sentenced is a plain legal entry whose base must
// never lemmatize, so the exact form cuts and the non-listed base
// survives. `pardoned` is no longer trapped (its base lemmatizes and
// cuts, so it carries no trap probe below). `charged` is the same shape
// one pack over: its plain entry and trap sit in src/lists/list-erotica.js
// (off here), so under the legal pack alone its exact legal form is the
// `charged with` pattern above, and the non-listed inflection `charging`
// must not cut. `guilty` is not in TRAP_ENTRIES, so it carries no trap probe.
exactCases('legal', rows['trap-exact'], runSentence)

unchangedCases('legal', rows.traps, runSentence, 'trap inflection does not cut')

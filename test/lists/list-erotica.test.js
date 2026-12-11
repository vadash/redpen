import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULTS, redpen } from '../../src/cut/cut.js'
import { EROTICA_PATTERNS } from '../../src/lists/list-erotica.js'
import { scorer } from '../scorer.js'
import { patternCases, plainCases, readCaseRows, unchangedCases } from './harness.js'

// Q17 example tests for the erotica pack. Erotica isolated (every other
// family pack false) and the scorer is cold (every piece scores 0.01), so
// the model lane cuts nothing and only the scorch lane — driven by the
// erotica word lists themselves — can remove text. A pattern case proves
// the pattern matched, not just that some sentence fell: the anchor span
// must be gone and a regex-sourced hit carrying that span must appear in
// a cut's why payload. Each slop sentence rides behind a clean carrier
// sentence, since a reply whose only sentence falls is left untouched.
//
// One case per EROTICA_PATTERNS entry, in pack order (42 = 5 head
// patterns + 1 part-2 + 36 part-3; the bare Part-1 fire-verb patterns
// are anchored to erotic subjects and liquefy is dropped).
// examples (the adjudication lists regex forms only); part 2's example
// and most part-3 examples are the adjudicated 07-erotica examples.
// Part 3 has 37 adjudicated patterns but only 36 erotica entries: the
// <breath-word> <hitch-verb> pattern is not converted here — it is the
// body home (`breath hitches|hitched|hitching` in src/lists/list-body.js), so
// it is covered below as a single-home negative probe instead.
//
// Eight adjudicated part-3 examples missed their converted pattern
// (verified by probing redpen with a cold scorer): each inserts a word
// between slot elements that the restricted slot lexicon does not
// allow, so the example — not the pattern — was replaced with the slot
// template's own form, keeping the adjudicated core image:
// - core fluttered: "with desperate anticipation" -> "with anticipation"
// - eyes glazed: "with reckless need" -> "with need"
// - nerve sang: "beneath his worshipful touch" -> "beneath his touch"
// - mouth devoured: "devoured hers" (bare possessive pronoun, no body
//   part slot) -> "devoured her mouth"
// - swallowed moan: "her broken moans" -> "her moan"
// - aftershocks: "through her trembling thighs" -> "through her thighs"
// - pulse hammered: "hammered wildly against" -> "hammered against"
// - breath ghosted: "over the curve of her collarbone"
//   -> "over her collarbone"
// Broadening the patterns with a generic optional-adjective slot would
// defeat the part-3 restricted-lexicon instruction, so no src fix.
const CARRIER = 'He nods slowly.'

const EROTICA_ONLY = {
  ...DEFAULTS,
  useDefaultWords: true,
  packClerical: false,
  packLegal: false,
  packCounting: false,
  packQuips: false,
  packMelodrama: false,
  packBody: false,
  packErotica: true,
  customWords: '',
}

const runErotica = (text) => redpen(text, scorer([]), EROTICA_ONLY, [text])

// [label, example sentence, distinctive span]. The span is the pattern's
// fixed text, so it must sit inside the regex hit whenever it fires.
const rows = readCaseRows('erotica', { patterns: 3, plain: 2, traps: 1, negative: 1 })

const runSentence = async (sentence) => {
  const text = `${CARRIER} ${sentence}`
  return { text, result: await runErotica(text) }
}

test('pattern cases cover every erotica pattern entry', () => {
  assert.equal(rows.patterns.length, EROTICA_PATTERNS.length)
})

patternCases('erotica', CARRIER, rows.patterns, runSentence)

// Representative plain entries per adjudicated group, plus the
// pre-existing Slice A plain entries, as entry<TAB>sentence lines in
// cases/erotica.txt. The entry must leave the result and appear as an
// exact word-sourced hit.
plainCases('erotica', rows.plain, runSentence)

// Trimmed plain forms: `slick`, `charge` and `charged` were removed from
// the erotica pack as everyday words, so neither the exact forms nor
// their unlisted inflections cut. Kept-phrase forms (`burned like a
// brand`, `swallowed her moan`) still cover the slop contexts.
// The Slice 2 audit deleted the everyday bare-word families outright
// (cascade, drench, climax and the named scorecard words among them),
// so their listed and unlisted forms alike no longer cut.

unchangedCases('erotica', rows.traps, runSentence, 'trimmed form does not cut')

// Single-home / negative probes, all with the body pack off and erotica
// on. Bare slot nouns (hands, hips) fire nothing without their verb and
// feeling slots. The jaw tic and the two bare body patterns live in the
// body pack only: `jaw clenched` (body jaw pattern), `pupils blown wide`
// (body pupils pattern — the erotica pupils pattern additionally needs
// `with <desire|lust|need|hunger|want>`, absent here) and `breath
// hitched` (body breath pattern, not converted into erotica) must all
// survive an erotica-only pool.
unchangedCases('erotica', rows.negative, runSentence, 'only-erotica does not cut')

test('packErotica off spares an erotica pattern sentence', async () => {
  const text = `${CARRIER} His voice was thick with desire as he leaned closer.`
  const result = await redpen(text, scorer([]), { ...EROTICA_ONLY, packErotica: false })
  assert.deepEqual(result, { text, cuts: [], spans: [], failed: false })
})

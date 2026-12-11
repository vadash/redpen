import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULTS, redpen } from '../../src/cut/cut.js'
import { MELODRAMA_FIRST_PATTERNS, MELODRAMA_PATTERNS } from '../../src/lists/list-melodrama.js'
import { assertSpanInvariant, scorer } from '../scorer.js'
import { patternCases, plainCases, readCaseRows } from './harness.js'

// Q17 example tests for the melodrama pack. The scorer is cold (every piece
// scores 0.01), so the model lane cuts nothing and only the scorch lane —
// driven by the word lists themselves — can remove text. A pattern case
// therefore proves the pattern matched, not just that some sentence fell:
// the anchor span must be gone from the result and a regex-sourced hit
// carrying that span must appear in a cut's why payload. Each slop sentence
// rides behind a clean carrier sentence, since a reply whose only sentence
// falls is left untouched. All other family packs are off, so a cut here
// can only come from a melodrama entry. Fifteen general-English false
// positives were deleted in the frequency-gate calibration, and the five
// repeat-shape patterns moved to the first-hit exceptions. The count test
// pins patterns plus first-hit exceptions.
//
// Misses found on first run and resolved (each reported to Main):
// - Pattern fixes in src/lists/list-melodrama.js (conversion bugs, adjudicated
//   examples kept verbatim):
//   * punctuated repeat class `[.!]` -> `[.!?]`: the part 2 template
//     `<word>? <word>? <word>?` ("Why? Why? Why?") never matched.
//   * was/is torn|caught and was/is ready agreement widened to
//     was|is|were|am|are: adjudicated examples use "I am torn", "They were
//     caught", "You are caught", "you are ready", all missed the narrow
//     was/is verb.
//   * takes-everything: `(has|have)` plus optional `not`, so "It takes
//     everything I have not to walk out" matches.
//   * had/has-never-felt: optional adjective before `life`, so "in his
//     entire life" matches.
//   * reality-sank-in: optional adjective before `reality`, so "the harsh
//     reality of their exile sank in" matches.
//   * punctuated repeat alternation extended to the comma-group word
//     set (plus retained `duck`), so "Gone. Gone. Gone." matches.
//   * ellipsis-repeat pattern added for the part 2 template
//     `<word>... <word>... <word>` ("Never... never... never again"),
//     covering the same extended word set with `...` or `…` separators.
// - Example replacements (adjudicated example contradicts its own template
//   or uses a filler outside the pattern's closed person set):
//   * feels-a-mix: adjudicated "I feel a mix..." (template: feels) ->
//     "She feels a mix of pride and nausea right now."
//   * no-matter-what-does: adjudicated "No matter what I do..." (template:
//     does) -> "No matter what she does, he refuses to trust her."
//   * gripped: adjudicated "gripped the entire crowd" (template: <person>,
//     converted to the closed pronoun set) -> "gripped him."
//   * felt-a-mix: adjudicated "felt a mix of terror, awe, and bitter
//     regret" comma-lists three feelings (template: X and Y) ->
//     "She felt a mix of terror and bitter regret."
//   * was-caught: adjudicated "caught between two rival factions" has a
//     single-thing filler (template: <thing> and <thing>) ->
//     "They were caught between rival factions and a locked gate."
const CARRIER = 'He nods slowly.'

const MELODRAMA_ONLY = {
  ...DEFAULTS,
  useDefaultWords: true,
  packClerical: false,
  packLegal: false,
  packCounting: false,
  packQuips: false,
  packMelodrama: true,
  packBody: false,
  packErotica: false,
  customWords: '',
  opaqueTags: [],
  scorchFallback: 0.35,
}

const runMelodrama = (text) => redpen(text, scorer([]), MELODRAMA_ONLY, [text, text])

// One case per MELODRAMA_PATTERNS entry, in pack order: [label, adjudicated
// example sentence, distinctive span]. Adjudicated examples come from
// 05-melodrama-part1.md (repeat shapes) and 05-melodrama-part2.md
// (stock-formula templates); the final threatened-to-consume pattern is a
// pre-existing Slice A entry with a hand-written faithful example. The
// span is the pattern's fixed head plus its first slot filler, so it must
// sit inside the regex hit whenever the pattern fires.
const rows = readCaseRows('melodrama', { patterns: 3, extra: 3, plain: 2 })

const runSentence = async (sentence) => {
  const text = `${CARRIER} ${sentence}`
  return { text, result: await runMelodrama(text) }
}

test('pattern cases cover every melodrama pattern entry', () => {
  assert.equal(rows.patterns.length, MELODRAMA_PATTERNS.length + MELODRAMA_FIRST_PATTERNS.length)
})

patternCases('melodrama', CARRIER, rows.patterns, runSentence)

// Repeat shapes across each alternation word group: the compact triple
// group (okay|wait|stop|no|please|fine) in comma form, every word of the
// punctuated group in ! form plus . and ? samples, the em-dash group, and
// a sample of the double-phrase group, as lines in the extra section of
// cases/melodrama.txt so every group member is exercised at least once.
patternCases('melodrama', CARRIER, rows.extra, runSentence, 'repeat cuts')

test('melodrama repeat bare-space triple cuts', async () => {
  const text = `${CARRIER} Okay okay okay, listen to me.`
  const result = await runMelodrama(text)
  assert.notEqual(result.text, text)
  assert.ok(
    result.cuts.some((cut) =>
      (cut.why?.hits ?? []).some(
        (hit) => hit.source === 'regex' && hit.text.toLowerCase().includes('okay okay okay'),
      ),
    ),
    'no regex hit for bare-space triple',
  )
  assertSpanInvariant(text, result.cuts)
})

test('melodrama repeat spaced-dash triple cuts', async () => {
  const text = `${CARRIER} Okay - okay - okay, listen to me.`
  const result = await runMelodrama(text)
  assert.notEqual(result.text, text)
  assert.ok(
    result.cuts.some((cut) =>
      (cut.why?.hits ?? []).some(
        (hit) => hit.source === 'regex' && hit.text.toLowerCase().includes('okay - okay - okay'),
      ),
    ),
    'no regex hit for spaced-dash triple',
  )
  assertSpanInvariant(text, result.cuts)
})

// Representative plain entries per adjudicated group, as
// entry<TAB>sentence lines in cases/melodrama.txt. The entry must leave
// the result and appear as an exact word-sourced hit.
plainCases('melodrama', rows.plain, runSentence)

test('moth to a flame cuts on first hit without priors', async () => {
  const text = `${CARRIER} She was drawn to him like a moth to a flame.`
  const gated = await redpen(text, scorer([]), MELODRAMA_ONLY, [])
  assert.equal(gated.text.includes('moth to a flame'), false)
})

test('literal dam broke does not cut even with priors', async () => {
  const text = `${CARRIER} The dam broke and water flooded the valley today.`
  const result = await runMelodrama(text)
  assert.deepEqual(result, { text, cuts: [], spans: [], failed: false })
})

test('literal armor cracked does not cut even with priors', async () => {
  const text = `${CARRIER} His armor cracked under the hammer blow today.`
  const result = await runMelodrama(text)
  assert.deepEqual(result, { text, cuts: [], spans: [], failed: false })
})

test('melodrama pack off spares a melodrama sentence', async () => {
  const text = `${CARRIER} She was drawn to him like a moth to a flame.`
  const result = await redpen(text, scorer([]), { ...MELODRAMA_ONLY, packMelodrama: false })
  assert.deepEqual(result, { text, cuts: [], spans: [], failed: false })
})

// Fishing endings are excluded from the pack: the ending sentence must
// survive untouched with melodrama isolated.
test("fishing ending 'The choice is yours.' does not cut via melodrama", async () => {
  const text = `${CARRIER} The choice is yours.`
  const result = await runMelodrama(text)
  assert.deepEqual(result, { text, cuts: [], spans: [], failed: false })
})

test('double single-word repeat does not cut (triple only)', async () => {
  const text = `${CARRIER} Okay, okay, I hear you.`
  const result = await runMelodrama(text)
  assert.deepEqual(result, { text, cuts: [], spans: [], failed: false })
})

test('melodrama repeat mixed-punctuation triple cuts', async () => {
  const text = `${CARRIER} Okay. Okay, okay.`
  const result = await runMelodrama(text)
  assert.notEqual(result.text, text)
  assert.ok(result.text.startsWith(CARRIER), result.text)
  assert.ok(
    !result.text.toLowerCase().includes('okay. okay, okay'),
    'slop span survived: okay. okay, okay',
  )
  assertSpanInvariant(text, result.cuts)
})

test('melodrama repeat quadruple cuts', async () => {
  const text = `${CARRIER} Cool. Cool cool cool cool.`
  const result = await runMelodrama(text)
  assert.notEqual(result.text, text)
  assert.ok(result.text.startsWith(CARRIER), result.text)
  assert.ok(
    !result.text.toLowerCase().includes('cool. cool cool cool cool'),
    'slop span survived: cool. cool cool cool cool',
  )
  assertSpanInvariant(text, result.cuts)
})

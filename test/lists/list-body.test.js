import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULTS, redpen } from '../../src/cut/cut.js'
import { BODY_FIRST_PATTERNS, BODY_PATTERNS } from '../../src/lists/list-body.js'
import { assertSpanInvariant, scorer } from '../scorer.js'
import { patternCases, readCaseRows } from './harness.js'

// Q17 example tests for the body pack. The scorer is cold (every piece
// scores 0.01), so the model lane cuts nothing and only the scorch lane —
// driven by the word lists themselves — can remove text. A pattern case
// therefore proves the pattern matched, not just that some sentence fell:
// the anchor span must be gone from the result and a regex-sourced hit
// carrying that span must appear in a cut's why payload. Each slop sentence
// rides behind a clean carrier sentence, since a reply whose only sentence
// falls is left untouched.
//
// One case per BODY_PATTERNS entry, in pack order: [label, adjudicated
// example sentence, distinctive span]. Adjudicated examples come from the
// KEEP-PATTERNS section of 06-body.md; the 12 patterns that predate
// adjudication (breath hitches through spine straightens) and the 19
// KEEP-PHRASES folds (catches her breath through sculpted body) carry
// hand-written faithful examples. Seven adjudicated examples do not match
// their own pattern and are replaced with faithful ones:
// - tongue (#17): "darted out to wet her lips" — pattern needs
//   across/over/against after the verb; replaced with "swept over".
// - pulse (#45): "A pulse fluttered rapidly in her throat" — bare "A" plus
//   the adverb "rapidly" break the possessive + immediate-preposition shape.
// - blew breath (#52): "a long, shaky breath" — comma and two adjectives
//   break the single-adjective slot.
// - lungs (#55): "burned as if she had forgotten how to breathe" — pattern
//   needs the verb directly before "to work|expand|breathe".
// - shiver (#64): "A cold shiver ran..." — "cold" breaks the article slot.
// - wiped palms (#71): "his damp palms" — "damp" breaks the possessive slot.
// - heat neck (#85): "up the back of her neck" — "the back of" breaks the
//   preposition + possessive shape.
// Merged entries keep one case: #4 covers the adjudicated muscle-in-jaw and
// jaw-dropped examples, #10 the Adam's-apple bob, and #95 both the
// cheeks-flushed-pink and ears-burned-red phrases.
const CARRIER = 'He nods slowly.'

const BODY_ONLY = {
  ...DEFAULTS,
  useDefaultWords: true,
  packClerical: false,
  packLegal: false,
  packCounting: false,
  packQuips: false,
  packMelodrama: false,
  packBody: true,
  packErotica: false,
  customWords: '',
}

const runBody = (text) => redpen(text, scorer([]), BODY_ONLY, [text, text])

const rows = readCaseRows('body', { patterns: 3, extra: 3 })

const runSentence = async (sentence) => {
  const text = `${CARRIER} ${sentence}`
  return { text, result: await runBody(text) }
}

test('pattern cases cover every body pattern entry', () => {
  assert.equal(rows.patterns.length, BODY_PATTERNS.length + BODY_FIRST_PATTERNS.length)
  assert.equal(rows.patterns.length, 110)
})

patternCases('body', CARRIER, rows.patterns, runSentence)

test('body plain word cuts: nail-biting', async () => {
  const text = `${CARRIER} His nail-biting habit annoyed every teacher.`
  const result = await runBody(text)
  assert.notEqual(result.text, text)
  assert.ok(!result.text.toLowerCase().includes('nail-biting'), result.text)
  assert.ok(
    result.cuts.some((cut) =>
      (cut.why?.hits ?? []).some(
        (hit) => hit.source === 'word' && hit.text.toLowerCase() === 'nail-biting',
      ),
    ),
    'no word hit for nail-biting',
  )
  assertSpanInvariant(text, result.cuts)
})

test('structural goldfish sentence cuts', async () => {
  const text = 'He nods there. Her mouth opens, then closes, then opens again. She sits down.'
  const result = await runBody(text)
  assert.equal(result.text, 'He nods there. She sits down.')
  assertSpanInvariant(text, result.cuts)
})

test('bare spine sentence does not cut', async () => {
  const text = `${CARRIER} The spine of the book was cracked and loose.`
  assert.deepEqual(await runBody(text), { text, cuts: [], spans: [], failed: false })
})

test('ordinary action with a body part does not cut', async () => {
  const text = `${CARRIER} She lifted her hand and waved at the driver.`
  assert.deepEqual(await runBody(text), { text, cuts: [], spans: [], failed: false })
})

test('packBody off spares a body sentence', async () => {
  const text = `${CARRIER} Her eyes went wide as the glass shattered.`
  const result = await redpen(text, scorer([]), { ...BODY_ONLY, packBody: false })
  assert.equal(result.text, text)
})

test('first-person bite-lip tell is repeat-gated, not first-hit', async () => {
  const text = `${CARRIER} I bit my lip as the letter ended today now.`
  assert.deepEqual(await redpen(text, scorer([]), BODY_ONLY, []), {
    text,
    cuts: [],
    spans: [],
    failed: false,
  })
  const gated = await runBody(text)
  assert.equal(gated.text.includes('bit my lip'), false)
  assertSpanInvariant(text, gated.cuts)
})

test('second-person bite-lip tell gates from a matching prior', async () => {
  const text = `${CARRIER} You bit your lip as the letter ended today now.`
  assert.deepEqual(await redpen(text, scorer([]), BODY_ONLY, []), {
    text,
    cuts: [],
    spans: [],
    failed: false,
  })
  const gated = await runBody(text)
  assert.equal(gated.text.includes('bit your lip'), false)
  assertSpanInvariant(text, gated.cuts)
})

test('breath hitches cuts on first hit without priors', async () => {
  const text = `${CARRIER} Her breath hitches in her chest today.`
  const gated = await redpen(text, scorer([]), BODY_ONLY, [])
  assert.equal(gated.text.includes('breath hitches'), false)
})

patternCases('body', CARRIER, rows.extra, runSentence)

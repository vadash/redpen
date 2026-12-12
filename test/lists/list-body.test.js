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
// tongue (#17), pulse (#45), blew breath (#52), lungs (#55), shiver (#64),
// wiped palms (#71) and heat neck (#85) adjudicated examples originally
// missed their patterns; the patterns now admit those slots (to-wet
// tongue, article/adverb pulse, 0-2 breath adjectives, bare lungs verb,
// shiver adjectives, damp palms, back-of neck), so the original
// examples run as `extra` cases below.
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
  assert.equal(rows.patterns.length, 117)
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

test('bare sternum does not cut', async () => {
  const text = `${CARRIER} A dull ache pressed right behind his sternum.`
  assert.deepEqual(await runBody(text), { text, cuts: [], spans: [], failed: false })
})

test('body finger tics need a slop target', async () => {
  const text = `${CARRIER} Your fingers curl up inside her and find the swollen spot through the wall.`
  assert.deepEqual(await runBody(text), { text, cuts: [], spans: [], failed: false })
})

test('knuckles turned dead white cuts', async () => {
  const text = `${CARRIER} His knuckles turned dead white around the cup.`
  const result = await runBody(text)
  assert.notEqual(result.text, text)
  assert.ok(!result.text.toLowerCase().includes('knuckles turned dead white'), result.text)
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

test('a trailing lip-bite clause cuts only its comma clause', async () => {
  const text = `${CARRIER} Her back arches deeper, tits pressing into your squeezing palms, and she bites her lip with a practiced little giggle.`
  const result = await runBody(text)
  assert.equal(
    result.text,
    `${CARRIER} Her back arches deeper, tits pressing into your squeezing palms.`,
  )
  assertSpanInvariant(text, result.cuts)
})

test('first-person bite-lip tell cuts on first hit without priors', async () => {
  const text = `${CARRIER} I bit my lip as the letter ended today now.`
  const result = await redpen(text, scorer([]), BODY_ONLY, [])
  assert.equal(result.text.includes('bit my lip'), false)
  assertSpanInvariant(text, result.cuts)
})

test('second-person bite-lip tell cuts on first hit without priors', async () => {
  const text = `${CARRIER} You bit your lip as the letter ended today now.`
  const result = await redpen(text, scorer([]), BODY_ONLY, [])
  assert.equal(result.text.includes('bit your lip'), false)
  assertSpanInvariant(text, result.cuts)
})

test('breath hitches cuts on first hit without priors', async () => {
  const text = `${CARRIER} Her breath hitches in her chest today.`
  const gated = await redpen(text, scorer([]), BODY_ONLY, [])
  assert.equal(gated.text.includes('breath hitches'), false)
})

patternCases('body', CARRIER, rows.extra, runSentence)

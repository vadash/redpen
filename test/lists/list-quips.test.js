import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULTS, redpen } from '../../src/cut/cut.js'
import { QUIPS_FIRST_PATTERNS, QUIPS_PATTERNS } from '../../src/lists/list-quips.js'
import { scorer } from '../scorer.js'
import { plainCases, readCaseRows, wrappedCases } from './harness.js'

// Quips pack isolated: every other family pack off, stub scorer cold, so a
// cut here can only come from a QUIPS_PATTERNS entry. One test per entry,
// embedded between keeper sentences (a lone cut sentence would empty the
// reply and revert). Examples are the adjudicated 04-quips.md shapes with
// two replacements, both reported to Main:
// - #4: adjudicated "Most doctors wouldn't even..." — `doctors` is outside
//   the pattern's closed generic set (people|men|women|guys|girls|folks)
//   per the adjudication concretization convention. Replaced with `people`.
// - #42: adjudicated "He didn't look so much angry as disappointed." —
//   lacks the pattern's `not so much` anchor. Replaced with the faithful
//   "He was not so much angry as disappointed."
// Five general-English false positives (comparative `more <word> than`,
// `not one/a single`, bare `everyone else`, `nobody ever`, and the
// `doesn't work like/that way` frame) were deleted in the frequency-gate
// comparative in the Slice 2 audit. Count test pins patterns plus
// first-hit exceptions (49 + 12 = 61).

const settings = {
  ...DEFAULTS,
  useDefaultWords: true,
  customWords: '',
  opaqueTags: [],
  scorchFallback: 0.35,
  packClerical: false,
  packLegal: false,
  packCounting: false,
  packMelodrama: false,
  packBody: false,
  packErotica: false,
  packQuips: true,
}

const kept = 'He nods there. She sits down.'
const run = async (sentence) => {
  const text = `He nods there. ${sentence} She sits down.`
  // Quips entries are repeat-gated, so the same text as its own prior opens
  // the gate; first-hit entries fire regardless.
  return (await redpen(text, scorer([]), settings, [text])).text
}

const rows = readCaseRows('quips', { patterns: 1, extra: 1, plain: 2 })

test('one test case per quips pattern entry (both tiers)', () => {
  assert.equal(rows.patterns.length, QUIPS_PATTERNS.length + QUIPS_FIRST_PATTERNS.length)
  assert.equal(rows.patterns.length, 58)
})

wrappedCases('quips', rows.patterns, async (sentence) => {
  const text = `He nods there. ${sentence} She sits down.`
  // Quips entries are repeat-gated, so the same text as its own prior opens
  // the gate; first-hit entries fire regardless.
  const actual = await redpen(text, scorer([]), settings, [text])
  return { actual, expected: kept }
})

wrappedCases(
  'quips',
  rows.extra,
  async (sentence) => {
    const text = `He nods there. ${sentence} She sits down.`
    const actual = await redpen(text, scorer([]), settings, [text])
    return { actual, expected: kept }
  },
  'extra cuts',
)

const runPlainSentence = async (sentence) => {
  const text = `He nods there. ${sentence} She sits down.`
  return { text, result: await redpen(text, scorer([]), settings, [text]) }
}

plainCases('quips', rows.plain, runPlainSentence)

test('packQuips off spares a quip sentence', async () => {
  const text = 'He nods there. Most people would just accept that now. She sits down.'
  const result = await redpen(text, scorer([]), { ...settings, packQuips: false })
  assert.equal(result.text, text)
})

test('quote attribution spares natural dialogue', async () => {
  const sentence = '"Enough," she whispered, drawing her cloak tighter.'
  assert.equal(await run(sentence), `He nods there. ${sentence} She sits down.`)
})

test('tight contrast across sentences does not cut (not just)', async () => {
  const sentence = "It's not just fear. It's reverence."
  assert.equal(await run(sentence), `He nods there. ${sentence} She sits down.`)
})

test("tight contrast across sentences does not cut (isn't ... it's)", async () => {
  const sentence = "This isn't a rescue. It's a kidnapping."
  assert.equal(await run(sentence), `He nods there. ${sentence} She sits down.`)
})

test('loose not-just-but without copula anchor does not cut', async () => {
  const sentence = 'Not just fear, but reverence filled him.'
  assert.equal(await run(sentence), `He nods there. ${sentence} She sits down.`)
})

test('everyday resemblance comparative does not cut even with priors', async () => {
  const sentence = 'It was more like a threat than a warning today.'
  assert.equal(await run(sentence), `He nods there. ${sentence} She sits down.`)
})

test('literal predator and prey does not cut even with priors', async () => {
  const sentence = 'In the marsh, predator and prey kept their balance.'
  assert.equal(await run(sentence), `He nods there. ${sentence} She sits down.`)
})

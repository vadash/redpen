// Quips pack isolated with a cold scorer, so only a quips pattern can cut.
// Cases sit between keeper sentences, because a lone falling sentence
// would empty the reply and revert. Repeat-gated entries open when the
// same text is its own prior.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULTS, redpen } from '../../src/cut/cut.js'
import { scorer } from '../scorer.js'
import { packCases, readCaseRows } from './harness.js'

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
  return (await redpen(text, scorer([]), settings, [text])).text
}

const rows = readCaseRows('quips', { patterns: 1, extra: 1, plain: 2 })

test('packQuips off spares a quip sentence', async () => {
  const text = 'He nods there. Most people would just accept that now. She sits down.'
  const result = await redpen(text, scorer([]), { ...settings, packQuips: false })
  assert.equal(result.text, text)
})

test('you can’t just only cuts as a cutoff', async () => {
  assert.equal(await run("You can't just."), kept)
  const text = 'He nods there. "You can\'t just SAY that after making me wait." She sits down.'
  const prior = 'He nods there. "You can\'t just." She sits down.'
  assert.equal((await redpen(text, scorer([]), settings, [prior])).text, text)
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

packCases('quips', rows)

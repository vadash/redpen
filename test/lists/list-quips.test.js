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

test('you can’t just cuts on first hit as a cutoff or with a continuation', async () => {
  for (const line of [
    "You can't just.",
    '"You can\'t just SAY that after making me wait."',
    '"You couldn\'t simply walk away after that."',
  ]) {
    assert.equal(
      (await redpen(`He nods there. ${line} She sits down.`, scorer([]), settings)).text,
      kept,
      line,
    )
  }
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

test('canon punchlines cut on first sight and keep the preceding claim', async () => {
  const text = 'She gets the blue bicycle, that’s just canon forever now. He waves.'
  const expected = 'She gets the blue bicycle. He waves.'
  assert.equal((await redpen(text, scorer([]), settings)).text, expected)
  assert.equal((await redpen(text, scorer([]), settings, ['New canon.'])).text, expected)
  for (const line of [
    'New canon.',
    'It’s canon.',
    'That’s canon now.',
    '“It’s just canon forever now.”',
    'That’s episode canon.',
    'That’s hospital canon.',
    'Finders keepers is literally canon.',
    'That rule is simply canon.',
  ]) {
    assert.equal(
      (await redpen(`He nods there. ${line} She sits down.`, scorer([]), settings)).text,
      kept,
      line,
    )
  }
  const middle = `He nods there. I know, that's canon now, new bit. She sits down.`
  assert.equal(
    (await redpen(middle, scorer([]), settings)).text,
    'He nods there. I know, new bit. She sits down.',
  )
  const protectedText = 'He nods there. That’s canon now. She sits down.'
  assert.equal(
    (
      await redpen(protectedText, scorer([]), {
        ...settings,
        ticExclusions: ['Canon is important in this setting.'],
      })
    ).text,
    protectedText,
  )
  for (const literal of [
    'The new canon arrived.',
    'It’s canon law.',
    'That’s canon in the sequel.',
    'That’s not canon.',
    'That’s my canon.',
  ]) {
    assert.equal(await run(literal), `He nods there. ${literal} She sits down.`)
  }
})

test('parallel emotional labels cut without swallowing corrections and refusals', async () => {
  for (const line of [
    'Not fear. Reverence.',
    'It’s not anger, it’s grief.',
    'Not a threat. A promise.',
    '“That’s not a threat, that’s aftercare.”',
    '“It’s not a warning, that’s a lesson learned.”',
  ]) {
    assert.equal(
      (await redpen(`He nods there. ${line} She sits down.`, scorer([]), settings)).text,
      kept,
      line,
    )
  }
  for (const line of [
    'Not now. Please.',
    'Not Tuesday. Thursday.',
    'It’s not salt, it’s sugar.',
    'That’s not salt, it’s sugar.',
    'It isn’t salt, it’s sugar.',
    'Not fear. She grabs the rope.',
    '“Not fear.” “Reverence.”',
  ]) {
    assert.equal(await run(line), `He nods there. ${line} She sits down.`, line)
  }
})

test('a repeated canon tail keeps short dialogue and its action', async () => {
  const text = '“You win, that’s canon.” He bows.'
  assert.equal(
    (await redpen(text, scorer([]), settings, ['New canon.'])).text,
    '“You win.” He bows.',
  )
})

packCases('quips', rows)

// Keep repeat and sentence-boundary behavior integrated; fixtures check lexical matches.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULTS, redpen } from '../../src/cut/cut.js'
import { MELODRAMA_FIRST_PATTERNS } from '../../src/lists/list-melodrama.js'
import { regexOf } from '../../src/lists/lists.js'
import { assertSpanInvariant, scorer } from '../scorer.js'
import { packCases, readCaseRows } from './harness.js'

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

const rows = readCaseRows('melodrama', { patterns: 3, extra: 3, plain: 2 })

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

test('a same-word interjection triple reports one pattern hit', async () => {
  const text = `${CARRIER} Okay. Okay okay okay.`
  const result = await runMelodrama(text)
  const entries = new Set(
    result.cuts
      .flatMap((cut) => cut.why?.hits ?? [])
      .filter((hit) => hit.source === 'regex')
      .map((hit) => hit.entry),
  )
  assert.equal(entries.size, 1)
  assertSpanInvariant(text, result.cuts)
})

test('repeats before a comma stay within the final sentence', () => {
  const repeat = regexOf(MELODRAMA_FIRST_PATTERNS[0])
  assert.ok(repeat)
  assert.equal(repeat.exec('NO. No no no, I was there.')?.[0], 'No no no')
  assert.equal(repeat.exec('Okay. Okay okay, hear yourself.'), null)
  const affirmation = regexOf(MELODRAMA_FIRST_PATTERNS[3])
  assert.ok(affirmation)
  assert.equal(
    affirmation.exec('Okay. Fine good great, I was there.')?.[0],
    'Okay. Fine good great',
  )
})

test('a trailing comma tag never joins the next sentence into a triple', async () => {
  for (const sentence of [
    `"I'll talk, don't take the hand, okay. Okay okay."`,
    `“I'll talk, don't take the hand, okay. Okay okay.”`,
    `"I'll talk, don't take the hand, okay. Okay okay, hear yourself."`,
  ]) {
    const text = `${CARRIER} ${sentence}`
    const result = await redpen(text, scorer([]), MELODRAMA_ONLY)
    assert.equal(result.text, text)
    assert.deepEqual(result.cuts, [])
  }
})

test('affirmation trios require three distinct words, not an escalating double', async () => {
  for (const sentence of ['"Okay. Fine. FINE."', '"Okay. Fine. Okay."']) {
    const text = `${CARRIER} ${sentence}`
    const result = await redpen(text, scorer([]), MELODRAMA_ONLY)
    assert.equal(result.text, text)
    assert.deepEqual(result.cuts, [])
  }
  const text = `${CARRIER} "Ok wow alright."`
  assert.equal((await redpen(text, scorer([]), MELODRAMA_ONLY)).text, CARRIER)
})

test('melodrama repeat quadruple cuts', async () => {
  const text = `${CARRIER} Cool. Cool cool cool cool.`
  const result = await runMelodrama(text)
  assert.notEqual(result.text, text)
  assert.equal(result.text, CARRIER)
  assertSpanInvariant(text, result.cuts)
})

packCases('melodrama', rows)

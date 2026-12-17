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

test('voice comes out small and volume shifts cut repeat-gated', async () => {
  const small = `${CARRIER} Her real voice comes out small and cracked. She left.`
  const smallPrior = 'Her real voice comes out small and cracked.'
  assert.equal(
    (await redpen(small, scorer([]), MELODRAMA_ONLY, [smallPrior])).text,
    `${CARRIER} She left.`,
  )
  assert.equal((await redpen(small, scorer([]), MELODRAMA_ONLY, [])).text, small)

  const volume = `${CARRIER} The volume drops. She left.`
  const volumePrior = 'Her volume climbs with her speed, loud enough to fill the room.'
  assert.equal(
    (await redpen(volume, scorer([]), MELODRAMA_ONLY, [volumePrior])).text,
    `${CARRIER} She left.`,
  )
  assert.equal((await redpen(volume, scorer([]), MELODRAMA_ONLY, [])).text, volume)

  const fills = `${CARRIER} The volume that fills every room she enters. She left.`
  assert.equal(
    (
      await redpen(fills, scorer([]), MELODRAMA_ONLY, [
        'The volume that fills every room she enters.',
      ])
    ).text,
    `${CARRIER} She left.`,
  )
})

test('interjection repeats cut across spaces, dashes, mixed punctuation, and longer runs', async () => {
  for (const repeat of [
    'Okay okay okay, listen to me.',
    'Okay - okay - okay, listen to me.',
    'Okay. Okay, okay.',
    'Cool. Cool cool cool cool.',
  ]) {
    const text = `${CARRIER} ${repeat}`
    const result = await runMelodrama(text)
    assert.equal(result.text, CARRIER, repeat)
    assertSpanInvariant(text, result.cuts)
  }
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

packCases('melodrama', rows)

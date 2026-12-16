import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULTS, redpen } from '../../src/cut/cut.js'
import { assertSpanInvariant, run, scorer } from '../scorer.js'

const MODEL_ONLY = { ...DEFAULTS, useDefaultWords: false, maxCutFraction: 1 }

test('coordinated additive reaction beat tails are trimmed while concrete actions stay', async () => {
  /** @type {Array<[string, string[], string]>} */
  const cases = [
    [
      'His fingers slide the cotton aside, and her breath stutters.',
      ['and her breath stutters'],
      'His fingers slide the cotton aside.',
    ],
    [
      'Her stomach goes flat under the lamp, and a sound comes out of her that has no consonants in it at all.',
      ['and a sound comes out of her that has no consonants in it at all'],
      'Her stomach goes flat under the lamp.',
    ],
    [
      'She pulls at the wrist ropes, and her voice comes out small and cracked.',
      ['and her voice comes out small and cracked'],
      'She pulls at the wrist ropes.',
    ],
  ]
  for (const [text, hot, expected] of cases) {
    const result = await redpen(text, scorer(hot), MODEL_ONLY)
    assert.equal(result.text, expected)
    assertSpanInvariant(text, result.cuts)
  }

  /** @type {Array<[string, string[]]>} */
  const kept = [
    ['She picks up the mug, and she sets it on the counter.', ['and she sets it on the counter']],
    ['She opens the door, but her voice breaks.', ['but her voice breaks']],
    ['She opens the door, and the bell chimes.', ['and the bell chimes']],
  ]
  for (const [text, hot] of kept) {
    assert.equal(await run(text, hot), text)
  }
})

test('UD trailing subtrees trim hot comma-less similes, privative adjuncts, and relative clauses', async () => {
  /** @type {Array<[string, string[], string]>} */
  const cases = [
    [
      'She lays out the tools on the tray like a seasoned surgeon.',
      ['like a seasoned surgeon'],
      'She lays out the tools on the tray.',
    ],
    [
      'She stares at the wooden counter without seeing a single thing.',
      ['without seeing a single thing'],
      'She stares at the wooden counter.',
    ],
    [
      'She makes a sharp sound that has no words in it at all.',
      ['that has no words in it at all'],
      'She makes a sharp sound.',
    ],
  ]
  for (const [text, hot, expected] of cases) {
    const result = await redpen(text, scorer(hot), MODEL_ONLY)
    assert.equal(result.text, expected)
    assertSpanInvariant(text, result.cuts)
  }
})

test('pure short beat sentences cut at normal threshold while concrete short actions keep strict bar', async () => {
  for (const beat of ['She went still.', 'A giggle.', 'Goes very still.']) {
    const text = `He opens the box. ${beat} He reads the note.`
    const result = await redpen(text, scorer([beat], 0.97), MODEL_ONLY)
    assert.equal(result.text, 'He opens the box. He reads the note.')
    assertSpanInvariant(text, result.cuts)
  }

  for (const action of ['Your mouth lifts.', 'She waits for it.', 'He grabs the mug.']) {
    const text = `He opens the box. ${action} He reads the note.`
    const result = await redpen(text, scorer([action], 0.97), MODEL_ONLY)
    assert.equal(result.text, text)
  }
})

test('one-sentence model recheck cleans narration exposed by a scorch partial trim in one pass', async () => {
  const text =
    'Her voice comes out strangled, low, furious, and her knuckles go white on the sofa fabric. He opens the door.'
  const base = scorer(['Her voice comes out strangled, low, furious.'], 0.99)
  /** @type {string[]} */
  const scored = []
  const tracked = Object.assign(
    async (/** @type {string} */ candidate) => {
      scored.push(candidate)
      const pieces = await Promise.resolve(base(candidate))
      if (candidate.includes('knuckles')) {
        return pieces.map((piece) => ({ ...piece, prob: 0.01 }))
      }
      return pieces
    },
    { udParse: base.udParse },
  )
  const result = await redpen(text, tracked, { ...DEFAULTS, maxCutFraction: 1 })
  assert.equal(result.text, 'He opens the door.')
  assertSpanInvariant(text, result.cuts)
  assert.equal(
    scored.filter((candidate) => candidate.includes('opens the door')).length,
    1,
    'untouched sentences are not re-scored during the targeted recheck',
  )
})

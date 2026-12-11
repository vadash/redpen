import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULTS, redpen } from '../../src/cut/cut.js'
import { COUNTING_PATTERNS } from '../../src/lists/list-counting.js'
import { scorer } from '../scorer.js'
import { readCaseRows, wrappedCases } from './harness.js'

// Pack isolated: counting on, every other family off, cold scorer so only a
// counting hit can cut (via scorch), never the model lane.
const settings = {
  ...DEFAULTS,
  useDefaultWords: true,
  customWords: '',
  opaqueTags: [],
  scorchFallback: 0.35,
  maxCutFraction: 1,
  packCounting: true,
  packClerical: false,
  packLegal: false,
  packQuips: false,
  packMelodrama: false,
  packBody: false,
  packErotica: false,
}
const cold = scorer([])
const kept = 'He nods there. She sits down.'
const embed = (sentence) => `He nods there. ${sentence} She sits down.`

// One adjudicated example per COUNTING_PATTERNS entry, in pattern order
// (wordlist-input/adjudicated/03-counting.md; the redistributed entries at
// numbers: "twelve glances" and "to eleven" now parse via the widened
// eleven-to-twenty/dozen slots.
const rows = readCaseRows('counting', { patterns: 1, extra: 1 })

test('one adjudicated example per counting pattern', () => {
  assert.equal(rows.patterns.length, COUNTING_PATTERNS.length)
})

wrappedCases('counting', rows.patterns, async (sentence) => ({
  actual: await redpen(embed(sentence), cold, settings),
  expected: kept,
}))

wrappedCases(
  'counting',
  rows.extra,
  async (sentence) => ({
    actual: await redpen(embed(sentence), cold, settings),
    expected: kept,
  }),
  'extra cuts',
)

test('plural counting frames and full second clauses cut', async () => {
  for (const sentence of [
    'They were up to three by then now.',
    'They were keeping count of every penny today.',
    "We weren't counting, except for the seconds today.",
    'First: stay quiet today. Second: watch the door now.',
    "One: stay quiet today. Two: she's armed now.",
  ]) {
    const result = await redpen(embed(sentence), cold, settings)
    assert.equal(result.text, kept, sentence)
  }
})

// Bare ordinary counts are not scorekeeping: no cut. The first four are the
// exact spared-guard sentences from the counting tests in cut-scorch.test.js
// ('i counted only cuts...' and 'counted, rules variants...'), the next two
// are its tally-fragment guards, then plain-count forms and the Slice 2
// ordinary-prose counterexamples for narrowed/deleted patterns.
const spared = [
  'I counted forty seconds before the door opened.',
  'I counted on him today now, she said slowly.',
  'I counted to ten just now today, she said slowly.',
  'She did it four times today now, she said slowly.',
  'At that point one of the guards stepped forward.',
  'We count three horses in the field.',
  'She knocked three times.',
  'He counted to ten just now.',
  'The score was four to two at halftime today.',
  'One more for the road, she said, pouring another cup.',
  'Another notch on the belt and he would call it a day.',
  'Ninety percent of voters would notice the change.',
  'Fourth: add the flour and stir well today.',
  'Strike one of the match heads against the box today.',
  'Every penny counted toward the rent today.',
  'Every minute ticked by as they waited today now.',
]

test('bare ordinary counts are spared', async () => {
  const exact = 'He waits there. I counted forty seconds before the door opened. She left.'
  assert.equal((await redpen(exact, cold, settings)).text, exact)
  for (const sentence of spared) {
    const text = embed(sentence)
    const result = await redpen(text, cold, settings)
    assert.equal(result.text, text, sentence)
  }
})

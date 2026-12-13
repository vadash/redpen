import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pieces } from '../../src/core/text.js'
import { guardValuesFrom, partialVerdict } from '../../src/cut/cut-scorch-remnant.js'
import { scorch } from '../scorer.js'

test('unioned guards read counts from a contributor that raised the guard', async () => {
  const text =
    "He nods there. \"No no no, I'll talk, I'm TALKING, don't take the hand, okay. Okay okay.\" She waits there."
  const { cuts } = await scorch(text, {
    useDefaultWords: true,
    customWords: '',
    scorchFallback: 0.25,
  })
  assert.deepEqual(cuts[0]?.why?.guards, ['fraction', 'below'])
  assert.equal(cuts[0]?.why?.fraction, 1)
  assert.equal(cuts[0]?.why?.keptPieces, 0)
  assert.equal(cuts[0]?.why?.keptContent, 0)
})

test('guard values cover each unioned numeric guard from its own verdict scope', () => {
  const contributors = [
    {
      whole: false,
      ranges: [],
      matches: [],
      guards: ['fraction'],
      fraction: 0.33,
      keptPieces: 8,
      keptContent: 3,
    },
    {
      whole: true,
      ranges: [],
      matches: [],
      guards: ['below'],
      fraction: 0.1,
      keptPieces: 1,
      keptContent: 1,
    },
  ]
  assert.deepEqual(guardValuesFrom(contributors, ['fraction', 'below']), {
    fraction: 0.33,
    keptPieces: 1,
    keptContent: 1,
  })
  assert.deepEqual(guardValuesFrom([...contributors].reverse()), {
    fraction: 0.1,
    keptPieces: 1,
    keptContent: 1,
  })
})

test('removed and kept counts use the same word segments', () => {
  const masked = "You're here."
  const context = {
    masked,
    found: pieces(masked).filter((piece) => piece.word),
    labels: [],
    opaqueRanges: [],
    sentences: [{ start: 0, end: masked.length }],
    quotes: [],
    ud: [[]],
    fallback: 0.5,
  }
  const verdict = partialVerdict({ start: 0, end: masked.length }, context, [{ start: 0, end: 6 }])
  assert.equal(verdict.counts.removedPieces, 1)
  assert.equal(verdict.counts.keptPieces, 1)
  assert.equal(verdict.counts.fraction, 0.5)
})

test('a leading slop clause trims before a comma-and finite clause instead of taking the sentence', async () => {
  const text =
    'He nods there. Her chest rises and falls under you, freckles blazing down to her collarbone, and there are four pink ovals blooming on her throat where your fingertips held. She waits there.'
  const { text: out, cuts } = await scorch(text, { useDefaultWords: true, customWords: '' }, [
    'Her chest heaving against you.',
  ])
  assert.equal(
    out,
    'He nods there. There are four pink ovals blooming on her throat where your fingertips held. She waits there.',
  )
  assert.deepEqual(cuts[0]?.why?.guards, ['fraction', 'comma-trim'])
})

test('a comma-led clause takes a trailing degree result instead of stranding it on the kept verb', async () => {
  const text =
    'He nods there. You watch it form, watch her catch it behind her teeth, and she bites down on her own lip so hard it goes white, thrashing her blindfolded head from side to side. She waits there.'
  const { text: out } = await scorch(text, { useDefaultWords: true, customWords: '' })
  assert.equal(
    out,
    'He nods there. You watch it form, watch her catch it behind her teeth, thrashing her blindfolded head from side to side. She waits there.',
  )
})

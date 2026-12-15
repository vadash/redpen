import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULTS, redpen } from '../../src/cut/cut.js'
import { assertSpanInvariant, modelRun, run, scorer, stubUd } from '../scorer.js'

const BLEED_WORD = /^(?:and|the)$/iu

test('context bleed below the slop floor does not block a comma modifier', async () => {
  const text = 'He reaches over, a ghost of a smile playing on his lips, and turns off the radio.'
  const base = scorer(['a ghost of a smile playing on his lips'], 0.999)
  const score = Object.assign(
    (value) => {
      const bleeding = value.includes('ghost of a smile')
      return base(value).map((piece) =>
        bleeding && BLEED_WORD.test(piece.text) ? { ...piece, prob: 0.55 } : piece,
      )
    },
    { udParse: base.udParse },
  )
  const result = await redpen(text, score, {
    ...DEFAULTS,
    useDefaultWords: false,
    customWords: '',
    maxCutFraction: 1,
  })
  assert.equal(result.text, 'He reaches over and turns off the radio.')
})
test('a hot comma modifier leaves both surrounding actions in place', async () => {
  const text = 'He reaches over, a ghost of a smile playing on his lips, and turns off the radio.'
  const result = await modelRun(text, ['a ghost of a smile playing on his lips'])
  assert.equal(result.text, 'He reaches over and turns off the radio.')
  assert.deepEqual(
    result.cuts.map((cut) => [cut.kind, cut.removed]),
    [['middle', ', a ghost of a smile playing on his lips,']],
  )
  assertSpanInvariant(text, result.cuts)
})

for (const [aside, seam] of [
  [' (carefully, deliberately, almost reverently) ', ' '],
  [' — carefully, deliberately, almost reverently — ', ' '],
  ['—carefully, deliberately, almost reverently—', '—'],
]) {
  test(`a paired aside keeps the word boundary in ${aside}`, async () => {
    const text = `He sets the plate down${aside}beside her.`
    assert.equal(
      await run(text, ['carefully, deliberately, almost reverently']),
      `He sets the plate down${seam}beside her.`,
    )
  })
}

test('a hot action between two other actions survives without a coordinator', async () => {
  const text = 'She crosses the room, locks the door, and hides the key under the rug.'
  assert.equal(await run(text, ['locks the door']), text)
})

test('a parenthetical action with its own subject stays in the scene', async () => {
  const text = 'She crosses the room (he locks the door) and reaches for her coat.'
  assert.equal(await run(text, ['he locks the door']), text)
})

test('an unmatched dash makes the boundaries of an aside ambiguous', async () => {
  const text = 'He sets the plate — almost reverently — beside her — then stands back.'
  assert.equal(await run(text, ['almost reverently']), text)
})

test('a hot word cannot take a cold scene detail inside the same aside', async () => {
  const text = 'He looks down (almost reverently at the broken watch) and reaches for it.'
  assert.equal(await run(text, ['almost reverently']), text)
})

test('a modifier cannot take the subject of a surviving verb', async () => {
  const parse = stubUd({
    outside: ['advmod', 'ADV', 'waits'],
    the: ['det', 'DET', 'guard'],
    guard: ['nsubj', 'NOUN', 'waits'],
    waits: ['root', 'VERB', null],
    quietly: ['advmod', 'ADV', 'waits'],
  })
  const text = 'Outside, the guard, waits quietly.'
  const result = await redpen(text, scorer(['the guard'], 0.999, parse), {
    ...DEFAULTS,
    useDefaultWords: false,
  })
  assert.equal(result.text, text)
})

test('a clean middle remainder must still have a finite predicate', async () => {
  const text = 'The red door (almost reverently) beside the stairs.'
  assert.equal(await run(text, ['almost reverently']), text)
})

for (const guard of ['“Stay here”', '<hud>Keep this</hud>']) {
  test(`an aside cannot pair through ${guard}`, async () => {
    const text = `She crosses the long hall (slowly ${guard} deliberately) toward the open door at the far end of the room.`
    const result = await modelRun(text, ['slowly', 'deliberately'], { opaqueTags: ['hud'] })
    assert.equal(result.text, text)
  })
}

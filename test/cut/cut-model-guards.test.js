import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULTS, redpen } from '../../src/cut/cut.js'
import { assertSpanInvariant, batchedScorer, scorer } from '../scorer.js'

const settings = { ...DEFAULTS, useDefaultWords: false, maxCutFraction: 1, opaqueTags: ['hud'] }

for (const guard of ['"Wait,"', '“Wait,”', '<hud>Keep every byte.</hud>']) {
  test(`model cuts narration on both sides of ${guard} without crossing it`, async () => {
    /** @type {Array<[string, string[], string]>} */
    const cases = [
      [
        `He whispered, ${guard} jaw tight.`,
        ['jaw tight'],
        `He whispered, ${guard.replace(',', '.')}`,
      ],
      [`Jaw tightening, ${guard} she walked out.`, ['Jaw tightening'], `${guard} she walked out.`],
      [
        `He whispered, ${guard} jaw tight today.`,
        ['jaw tight'],
        `He whispered, ${guard.replace(',', '.')}`,
      ],
      [
        `He sets the cup down, ${guard} she waits there, jaw tight.`,
        ['jaw tight'],
        `He sets the cup down, ${guard} she waits there.`,
      ],
      [
        `Heart hammering wildly, ${guard} jaw tight. She opens the door.`,
        ['Heart hammering wildly', 'jaw tight'],
        `${guard.replace(',', '.')} She opens the door.`,
      ],
    ]
    for (const [text, hot, expected] of cases) {
      const lone = await redpen(text, scorer(hot), settings)
      const batched = await redpen(text, batchedScorer(hot), settings)
      assert.equal(lone.text, expected)
      assert.deepEqual(batched, lone)
      for (const cut of lone.cuts) assert.equal(cut.removed.includes(guard), false)
      assertSpanInvariant(text, lone.cuts)
    }
  })
}

test('a hot head after a mid-sentence quote still leaves a finite clean clause', async () => {
  const text = 'He said, "Wait," jaw tightening, she walked across the hall today.'
  const result = await redpen(text, scorer(['jaw tightening']), settings)
  assert.equal(result.text, 'He said, "Wait," she walked across the hall today.')
  assertSpanInvariant(text, result.cuts)
})

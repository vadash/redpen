import assert from 'node:assert/strict'
import { test } from 'node:test'
import { assertSpanInvariant, scorch } from '../scorer.js'

const settings = { useDefaultWords: true }

test('Legal cuts an emphatic accusation with two comma-led locations', async () => {
  const text = 'He waits. “You did that, in my kitchen, at three in the morning?” She turns.'
  const result = await scorch(text, settings)
  assert.equal(result.text, 'He waits. She turns.')
  assertSpanInvariant(text, result.cuts)
})

for (const accusation of [
  'You. In my kitchen. At three in the morning.',
  '“You walked into my house. At midnight. Wearing my shirt. And you expect me to be normal about that?”',
  '“You said that. To my face. With witnesses.”',
]) {
  test(`Legal cuts a single reconstruction in ${accusation}`, async () => {
    const text = `He waits. ${accusation} She turns.`
    const result = await scorch(text, settings)
    assert.equal(result.text, 'He waits. She turns.')
    assertSpanInvariant(text, result.cuts)
    const hits = result.cuts.flatMap((cut) => cut.why?.hits ?? [])
    assert.ok(hits.some((hit) => hit.entry === 'trope:indictment' && hit.pack === 'legal'))
  })
}

test('an indictment cannot borrow from another speaker, a guard or an unrelated sentence', async () => {
  for (const line of [
    '“You.” “In my kitchen. At dawn.”',
    'You said that. “To my face. With witnesses.”',
    'You. <b>In my kitchen.</b> At dawn.',
    'You did that, <i>in my kitchen</i>, at dawn?',
    'You.\n[Morning]\nIn my kitchen. At dawn.',
    'You. In my kitchen. We waited. At dawn.',
    'You. In my kitchen. At last.',
    'You did well. In my kitchen. At dawn.',
    'You left the key, on the counter, at noon?',
    'You left the key, in my kitchen, at noon.',
    'You did that, in fact, at noon?',
    'You did that, in my kitchen, at dawn, and I went home?',
  ]) {
    const text = `He waits. ${line} She turns.`
    assert.equal((await scorch(text, settings)).text, text, line)
  }
})

test('the Legal switch and the indictment ignore apply to both forms', async () => {
  for (const line of ['You. In my kitchen. At dawn.', 'You did that, in my kitchen, at dawn?']) {
    const text = `He waits. ${line} She turns.`
    for (const override of [{ packLegal: false }, { ignoredKeys: ['trope:indictment'] }]) {
      assert.equal((await scorch(text, { ...settings, ...override })).text, text)
    }
  }
})

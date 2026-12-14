import assert from 'node:assert/strict'
import { test } from 'node:test'
import { assertSpanInvariant, scorch } from '../scorer.js'

const builtin = { useDefaultWords: true, customWords: '' }

test('a short repeated request keeps its anchor beside an independent custom cut', async () => {
  const original = 'She waits. “No no no, really!” he says.'
  const result = await scorch(original, { ...builtin, customWords: 'really' })
  assert.equal(result.text, 'She waits. “No!” he says.')
  assert.deepEqual(
    result.cuts.map((cut) => cut.why?.verdict),
    ['partial', 'partial'],
  )
  assertSpanInvariant(original, result.cuts)
})

test('a repeated reaction cannot consume a separate action with its own subject', async () => {
  const original =
    'He clicks the lock, and her breath stops when she opens the door. He waits outside.'
  const result = await scorch(original, builtin, ['His breath caught.'])
  assert.equal(result.text, original)
})

test('a builtin that cannot detach leaves an independent coordinated action intact', async () => {
  const original = 'She puts the evidence in a bag and closes the door. He waits outside.'
  assert.equal((await scorch(original, builtin)).text, original)
  assert.equal((await scorch(original, { customWords: 'evidence' })).text, 'He waits outside.')
})

test('a builtin simile takes its comparison marker and keeps the action', async () => {
  const original = 'She picks it up with two fingers like evidence. He waits outside.'
  const result = await scorch(original, builtin)
  assert.equal(result.text, 'She picks it up with two fingers. He waits outside.')
  assert.equal(result.cuts[0].why?.verdict, 'partial')
  assertSpanInvariant(original, result.cuts)
})

for (const [action, reaction, prior] of [
  ['A cold stripe of gel lands on her hand', ' and her breath stops', 'His breath caught.'],
  [
    'He turns the dial',
    ', and the small voice cracks in half, climbing into something wordless for a moment',
    'His voice cracked.',
  ],
]) {
  test(`a repeated reaction detaches from the action “${action}”`, async () => {
    const original = `${action}${reaction}. He waits outside.`
    assert.equal((await scorch(original, builtin)).text, original)
    const result = await scorch(original, { ...builtin, scorchFallback: 0.25 }, [prior])
    assert.equal(result.text, `${action}. He waits outside.`)
    assert.equal(result.cuts[0].why?.hits[0].repeatFrom, 0)
    assertSpanInvariant(original, result.cuts)
  })
}

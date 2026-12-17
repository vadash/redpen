import assert from 'node:assert/strict'
import { test } from 'node:test'
import { assertSpanInvariant, scorch } from '../scorer.js'

const settings = { useDefaultWords: true, packMelodrama: true }
const verdict = 'That’s the scary part.'
const prior = ['The tide turns.', 'He stayed, and that’s the actual problem.']

test('an isolated abstract verdict needs another commentary beat in narration', async () => {
  const input = `She hands him the key. ${verdict}`
  assert.equal((await scorch(input, settings)).text, input)
  const result = await scorch(input, settings, prior)
  assert.equal(result.text, 'She hands him the key.')
  assert.equal(result.cuts[0].why?.hits[0].pack, 'melodrama')
  assert.equal(result.cuts[0].why?.hits[0].repeatFrom, 1)
  assertSpanInvariant(input, result.cuts)
})

test('spaced commentary keeps the first verdict and cuts the later admission', async () => {
  const lead = `The door swings open. ${verdict} I turn the key.`
  const input = `${lead} That’s the part I can’t say out loud.`
  const result = await scorch(input, settings)
  assert.equal(result.text, lead)
  assert.equal(result.cuts[0].why?.hits[0].repeatInReply, true)
})

test('adjacent empty formulas corroborate each other without sacrificing nearby actions', async () => {
  for (const pair of [
    'Which is a problem. A big one.',
    'The realization hits her all at once. And somehow, that makes it worse.',
    'Something about that feels important. He knows exactly what that means.',
    'What she means is... That’s the part she won’t admit.',
  ]) {
    const input = `She turns the key. ${pair} The gate opens.`
    const result = await scorch(input, settings)
    assert.equal(result.text, 'She turns the key. The gate opens.')
    assertSpanInvariant(input, result.cuts)
  }
})

test('specific revelations, literal comparisons and continuing clauses survive even on repeat', async () => {
  for (const input of [
    'What she means is that Mara took the key.',
    'The realization hits her all at once: the ferry has gone.',
    'That’s the part I can’t say out loud in court.',
    'The repair costs her more than she should pay.',
    'He locks the box, and she knows it contains the key.',
    'She remembers the route, and he knows it too well to need a map.',
    'She asks whether he knows it.',
    'The gate sticks. A big one.',
  ])
    assert.equal((await scorch(input, settings, [...prior, input])).text, input)
})

test('strong commentary formulas and tail comparisons trim on first use', async () => {
  assert.equal(
    (await scorch('She waits. The truth keeps arriving ahead of her.', settings)).text,
    'She waits.',
  )
  assert.equal(
    (await scorch('Her voice thins, which is somehow louder than all the screaming.', settings))
      .text,
    'Her voice thins.',
  )
})
test('copular commentary catches modal and negated clauses', async () => {
  for (const line of ['That wasn’t worse.', 'That would be worse.']) {
    const input = `She turns the key. ${line} The gate opens.`
    assert.equal(
      (await scorch(input, settings, prior)).text,
      'She turns the key. The gate opens.',
      line,
    )
  }
})
test('recurring endings strip question, emphasis and underscore marks before matching', async () => {
  const earlier = ['He laughs, and he hated that.']
  assert.equal(
    (await scorch('She smiles, and she hates that? The gate opens.', settings, earlier)).text,
    'She smiles? The gate opens.',
  )
  assert.equal(
    (await scorch('She smiles, and she hates that!_ The gate opens.', settings, earlier)).text,
    'She smiles! The gate opens.',
  )
})
test('repeated endings share predicate families across pronouns and keep terminal punctuation', async () => {
  const lead = 'She has the key, and she knows it.'
  const input = `${lead} He lied, and he knows it too!`
  const result = await scorch(input, settings)
  assert.equal(result.text, `${lead} He lied!`)
  assert.equal(result.cuts[0].why?.hits[0].repeatInReply, true)
  assertSpanInvariant(input, result.cuts)
})

test('only the recurring tail comes off, including endings shared with the word pack', async () => {
  for (const [suffix, earlier] of [
    [', and she means it', 'and he meant it'],
    [', and she hates that', 'and he hated that'],
    [', and she doesn’t care', 'and he didn’t care'],
    [', and that’s the problem', 'and that’s the actual problem'],
    [', and that’s somehow worse', 'and that was somehow worse'],
    [', and it’s not even close', 'and it was not even close'],
    [' like it costs her something', 'like it cost him something'],
    [' more than she should', 'more than he should'],
    [', whether she likes it or not', 'whether he liked it or not'],
    [' before she can stop herself', 'before he could stop himself'],
  ]) {
    const input = `She smiles${suffix}. The gate opens.`
    const result = await scorch(input, settings, [`He laughs, ${earlier}.`])
    assert.equal(result.text, 'She smiles. The gate opens.', suffix)
    assert.equal(result.cuts[0].why?.hits.length, 1)
    assertSpanInvariant(input, result.cuts)
  }
})

test('the listed whether ending still trims on first use without taking a short action', async () => {
  const input = 'She goes, whether she likes it or not. He stays.'
  assert.equal((await scorch(input, settings)).text, 'She goes. He stays.')
})

test('a different predicate cannot open the gate for a detachable ending', async () => {
  const input = 'She laughs, and she means it. He leaves, and he knows it.'
  assert.equal((await scorch(input, settings, prior)).text, input)
})

test('dialogue, chat, tags and hidden text neither supply nor lose commentary', async () => {
  const options = { ...settings, opaqueTags: ['hud'], scorchOpaque: true }
  const chat = `@fox: ${verdict}\n@bee: ${verdict}\n@fox: I agree.`
  const passages = [
    `“${verdict} ${verdict}”`,
    `<hud>${verdict} ${verdict}</hud>`,
    `\`${verdict}\``,
    'That’s the <em>scary</em> part.',
    chat,
  ]
  for (const text of passages) {
    const input = `${text}\nShe closes the gate.`
    assert.equal((await scorch(input, options, prior)).text, input)
  }
  const input = `She closes the gate. ${verdict}`
  assert.equal((await scorch(input, options, passages)).text, input)
})

test('pack switches and typed ignores protect the repeated ending', async () => {
  const input = 'He leaves, and he knows it too.'
  for (const overrides of [
    { packMelodrama: false },
    { useDefaultWords: false },
    { ignoredKeys: ['word:knows'] },
    { ignoredKeys: ['lemma:V:know'] },
    { ignoredKeys: ['pattern:/knows it/iu'] },
  ])
    assert.equal((await scorch(input, { ...settings, ...overrides }, [input])).text, input)
})

test('a repeated verdict that is the entire reply stays intact', async () => {
  assert.equal((await scorch(verdict, settings, prior)).text, verdict)
})

test('custom phrases retain sole ownership of overlapping commentary', async () => {
  const options = { ...settings, customWords: ['the scary part'] }
  const result = await scorch(`She leaves. ${verdict}`, options, prior)
  assert.deepEqual(
    result.cuts[0].why?.hits.map((hit) => hit.pack),
    ['custom'],
  )
})

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { assertSpanInvariant, modelRun, run } from '../scorer.js'

for (const event of [
  'He leaves.',
  'She arrives.',
  'He hangs up.',
  'The doorbell sticks halfway and clunks instead of chiming.',
  'Her phone vibrates on the workbench.',
  'The light above the stage goes out.',
  'The rain starts again.',
  'She handed the brass key to the guard at the eastern gate.',
  'The waiter sets two menus down.',
  'She gives him the envelope.',
  'He carries the plates back to the counter.',
  'The cashier slides the receipt under the glass.',
  'She locks the door and hides the key.',
  'Then you kiss her and she goes still under it.',
]) {
  test(`maximum confidence keeps the event in ${event}`, async () => {
    const text = `${event} He waits outside.`
    const result = await modelRun(text, [event], {}, 1)
    assert.equal(result.failed, false)
    assert.equal(result.text, text)
  })
}

test('atmospheric hang is not a scene transition', async () => {
  for (const text of ['A chill hangs in the air.', 'Smoke hangs over the bar.'])
    assert.equal(
      (await modelRun(`${text} He waits outside.`, [text], {}, 1)).text,
      'He waits outside.',
    )
})

test('a beat with a body subject stays cuttable inside a scene exit', async () => {
  const text = 'Her voice comes out strangled. She waits.'
  assert.equal((await modelRun(text, ['Her voice comes out strangled'], {}, 1)).text, 'She waits.')
})
test('adjacent hot sentences keep both sides of a reference and still trim filler', async () => {
  const first = 'The word starts with a P.'
  const next = 'It gets halfway out before the bell rings.'
  const pause = 'A pause.'
  const text = `${first} ${next} ${pause} He waits outside.`
  assert.equal(await run(text, [first, next, pause]), `${first} ${next} He waits outside.`)
})

test('a reference protects its antecedent even across a deleted beat', async () => {
  const first = 'A red mark covers the page.'
  const pause = 'Her breath hitches.'
  const next = 'It matches the stamp on the envelope.'
  assert.equal(await run(`${first} ${pause} ${next}`, [first, pause]), `${first} ${next}`)
})

test('adjacent cuts keep the exchange but remove stock reactions', async () => {
  const first = 'The waiter sets the menus down.'
  const next = 'He collects them and calls back to the kitchen.'
  const reaction = 'Her breath catches and her heart races.'
  const text = `${first} ${next} ${reaction} She sits.`
  assert.equal(await run(text, [first, next, reaction]), `${first} ${next} She sits.`)
})

for (const [text, hot] of [
  [
    'She moves forward in tiny pushes, not daring to proceed without his word, the headboard rattling.',
    'not daring to proceed without his word',
  ],
  ['She waits by the gate, until he gives permission.', 'until he gives permission'],
  ['Unless she agrees, he stays outside.', 'Unless she agrees'],
  ['She refuses to continue.', 'She refuses to continue'],
]) {
  test(`a cut preserves the condition in ${text}`, async () => {
    const original = `${text} He waits there.`
    assert.equal(await run(original, [hot]), original)
  })
}

test('a removable aside keeps the comma before an absolute phrase', async () => {
  const text = 'She moves forward in tiny pushes, almost reverently, the headboard rattling.'
  const result = await modelRun(text, ['almost reverently'])
  assert.equal(result.text, 'She moves forward in tiny pushes, the headboard rattling.')
  assertSpanInvariant(text, result.cuts)
})

test('an object reference in the next sentence protects a new fact', async () => {
  const fact = 'A blue stamp covers the seal.'
  const text = `${fact} She examines it through the glass.`
  assert.equal(await run(text, [fact]), text)
})

test('a transferred object can keep a clean remainder when commentary scores hot throughout', async () => {
  const event = 'She hands him the key'
  const text = `${event}, as if the entire room is holding its breath. He turns away.`
  assert.equal(await run(text, [text.split('. ')[0]]), `${event}. He turns away.`)
})

test('a stock comparison with an impersonal subject is still filler', async () => {
  const filler = 'It was as if time had stopped.'
  assert.equal(await run(`${filler} He waits.`, [filler]), 'He waits.')
})

test('a one-word instruction survives even beside a deleted beat', async () => {
  const text = 'He waits. Her breath hitches. Stop.'
  for (const hot of [['Her breath hitches'], ['Her breath hitches', 'Stop']]) {
    assert.equal(await run(text, hot), 'He waits. Stop.')
  }
})

test('an event survives a commentary trim inside markup', async () => {
  const text = '<scene>Her phone lights up, which is somehow louder than answering.</scene>'
  assert.equal(
    await run(text, ['which is somehow louder than answering']),
    '<scene>Her phone lights up.</scene>',
  )
})

test('UD transitivity protects concrete non-body object verbs outside fixed action lists', async () => {
  for (const event of [
    'She folds the map.',
    'He pours the tea.',
    'She unzips the jacket.',
    'She carried a loaded gun.',
    'She sets the textbook down.',
  ]) {
    const text = `${event} He waits outside.`
    const result = await modelRun(text, [event], {}, 1)
    assert.equal(result.text, text, event)
  }
})

test('dropsEvent lets abstract metaphor/bookkeeping objects and simile objects cut', async () => {
  for (const line of [
    'She treated the silence like a loaded gun.',
    'She built a whole career out of deflecting.',
    'He updated his itinerary.',
    'She organized the portfolio.',
  ]) {
    const text = `${line} He waits outside.`
    const result = await modelRun(text, [line], {}, 1)
    assert.equal(result.text, 'He waits outside.', line)
  }
})

test('antecedent guard protects partial cuts that delete a referenced noun', async () => {
  const first = 'She stepped inside, watching a brass lantern.'
  const next = 'It flickered in the draft.'
  assert.equal(await run(`${first} ${next}`, ['watching a brass lantern']), `${first} ${next}`)
  assert.equal(
    await run(`${first} He waited quietly.`, ['watching a brass lantern']),
    'She stepped inside. He waited quietly.',
  )
})

test('antecedent guard protects a referencing partial cut while still allowing unrelated tail trims', async () => {
  const fact = 'A red mark covers the page.'
  const refTail = 'She stepped back, staring at it carefully.'
  assert.equal(
    await run(`${fact} ${refTail}`, [fact, 'staring at it carefully']),
    `${fact} ${refTail}`,
  )
  const unrelatedTail = 'It matches the stamp on the envelope, jaw tight.'
  assert.equal(
    await run(`${fact} ${unrelatedTail}`, [fact, 'jaw tight']),
    `${fact} It matches the stamp on the envelope.`,
  )
})

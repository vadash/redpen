import assert from 'node:assert/strict'
import { test } from 'node:test'
import { redpen } from '../../src/cut/cut.js'
import { assertSpanInvariant, scorer } from '../scorer.js'

async function dialogue(line, settings = {}, priors = []) {
  const text = `She paused. ${line}`
  const result = await redpen(text, scorer([]), settings, priors)
  assertSpanInvariant(text, result.cuts)
  return result.text
}

test('quoted objections lose only the repeats even when the remainder is short', async () => {
  assert.equal(await dialogue('"No no no, put it back!"'), 'She paused. "No, put it back!"')
})

for (const [line, kept] of [
  ['“STOP! Stop! stop!”', '“STOP!”'],
  ['"Wait—wait—wait, come here."', '"Wait, come here."'],
  ['"Don’t, don’t, DON’T!"', '"Don’t!"'],
  [`"Don't. Don't. DON'T!"`, `"Don't!"`],
  ['"Please… please… please…"', '"Please…"'],
  ['"Enough. Enough. ENOUGH."', '"Enough."'],
  ['"Hold on, hold on, hold on!"', '"Hold on!"'],
  ['"Slow down slow down slow down!"', '"Slow down!"'],
  ['"Let go. Let go. Let go!"', '"Let go!"'],
  ['"Wait… just… wait!"', '"Wait!"'],
  ['"Listen to me, listen to me!"', '"Listen to me!"'],
]) {
  test(`preserve the first request in ${line}`, async () => {
    assert.equal(await dialogue(line, {}, [line]), `She paused. ${kept}`)
  })
}

for (const line of [
  '"Drop noted."',
  '"Fingerprint, passcode, the works, non-negotiable."',
  '"Rules recap. It films. Nobody else ever sees it."',
  '"One more rule. If I actually beg, that part gets cut out."',
  '"Rule one: do not record me."',
  '"Rule two: ask for permission first."',
  '"Rule three: if I say no, stop."',
  '"Rule four: keep the footage private."',
  '"Rule one: stop when I tell you to."',
  '"Rule one: ask me before you share the video."',
  '"Rule one: nobody sees it but us."',
  '"Rule one: don’t touch me."',
  '"No <b>no</b> no, put it back!"',
]) {
  test(`preserve instructions even with prior evidence in ${line}`, async () => {
    assert.equal(await dialogue(line, {}, [line, line]), `She paused. ${line}`)
  })
}

test('a mock rule attached to a real payment term loses only the joke', async () => {
  const line = `"Tips don't count, that's a rule I just invented, it's binding."`
  assert.equal(await dialogue(line), `She paused. "Tips don't count."`)
})

test('explicit custom cuts win over built-in protections', async () => {
  assert.equal(await dialogue('"Drop noted."', { customWords: 'noted' }), 'She paused.')
})

test('the dialogue guard keeps unrelated legal jokes cuttable', async () => {
  assert.equal(await dialogue('"Rules are rules, kid."'), 'She paused.')
  assert.equal(
    await dialogue('"Those cookies are legally binding and non-negotiable."'),
    'She paused.',
  )
  assert.equal(
    await dialogue('"Rules are rules. Nobody else sees the video."'),
    'She paused. "Nobody else sees the video."',
  )
})

test('cutting opening filler leaves no space inside the quote', async () => {
  for (const [open, close] of [
    ['"', '"'],
    ['“', '”'],
    ['«', '»'],
  ]) {
    const rest = 'I need you to bring the towels.'
    assert.equal(
      await dialogue(`${open}Okay. Okay. Okay. ${rest}${close}`),
      `She paused. ${open}${rest}${close}`,
    )
  }
})

test('protected dialogue trims attached joke tails but keeps requirements and literal modifiers', async () => {
  assert.equal(
    await dialogue('"I won\'t film this, that\'s canon now."'),
    `She paused. "I won't film this."`,
  )
  const literal = '"Ask me first, I literally ran."'
  assert.equal(
    await dialogue(literal, {}, [literal, literal, literal, literal]),
    `She paused. ${literal}`,
  )
})

test('you can’t just cuts on first hit in dialogue instead of being protected as an interruption', async () => {
  assert.equal(await dialogue('“You can’t just…”'), 'She paused.')
  assert.equal(await dialogue('"You can\'t just say that and turn around."'), 'She paused.')
})

test('privacy, consent, permission and refusal do not veto legal, clerical or counting hits', async () => {
  assert.equal(
    await dialogue(
      '"For privacy reasons, I refuse to yield the floor, and that precedent is now law."',
    ),
    'She paused.',
  )
  assert.equal(
    await dialogue('"I gave permission. The court will hear the verdict."'),
    'She paused. "I gave permission."',
  )
  assert.equal(
    await dialogue(
      '"Keep the cameras off for privacy, sure, I already filed that under suspicious."',
    ),
    'She paused.',
  )
  assert.equal(
    await dialogue('"You do not have my permission; my verdict stands without appeal."'),
    'She paused.',
  )
  assert.equal(
    await dialogue('"For privacy reasons, I refuse to yield the floor."'),
    'She paused. "For privacy reasons, I refuse to yield the floor."',
  )
})

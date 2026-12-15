import assert from 'node:assert/strict'
import { test } from 'node:test'
import { redpen } from '../../src/cut/cut.js'
import { assertSpanInvariant, scorer } from '../scorer.js'

async function dialogue(input, priors = [], settings = {}) {
  const result = await redpen(input, scorer([]), settings, priors)
  assertSpanInvariant(input, result.cuts)
  return result
}

const habit = '"I literally missed it. I literally lost my keys."'
const reply = `"You're literally a machine." She waved. "That's literally why you're my favorite. I'm literally amazed."`

test('one prior reply gets one vote even with repeated dialogue', async () => {
  const prose = 'He literally ran home.'
  assert.equal((await dialogue(reply, [habit, prose, prose, prose, prose, habit])).text, reply)
})

test('two prior replies allow two uses across quotes, then trim only the modifier', async () => {
  const result = await dialogue(reply, ['It rained.', habit, habit])
  assert.equal(result.text, reply.replace('literally amazed', 'amazed'))
  const { why } = result.cuts[0]
  assert.ok(why)
  assert.equal(why.verdict, 'partial')
  assert.equal(why.hits[0].text, 'literally')
  assert.equal(why.hits[0].pack, 'quips')
  assert.equal(why.hits[0].repeatFrom, 1)
})

test('three prior replies leave one use without changing either quote', async () => {
  const result = await dialogue(reply, [habit, habit, habit])
  assert.equal(
    result.text,
    `"You're literally a machine." She waved. "That's why you're my favorite. I'm amazed."`,
  )
})

for (const [fragment, continuation] of [
  ["That's the.", "That's the big one."],
  ['I was.', 'I was going to tell you.'],
  ["You can't.", "You can't just leave."],
  ['While the.', "While the camera's running."],
  ["It's.", "It's actually happening."],
]) {
  test(`the completed line survives ${fragment}`, async () => {
    const result = await dialogue(`“${fragment} ${continuation}”`)
    assert.equal(result.text, `“${continuation}”`)
    assert.equal(result.cuts[0].why?.hits[0].pack, 'melodrama')
  })
}

for (const line of [
  `"I was. Now I'm not."`,
  `"You can't. I won't let you."`,
  `"No. No, that's different."`,
  '"I was." "I was going to tell you."',
  '"I was. <b>I was</b> going to tell you."',
  '"I ran. I ran through the park."',
  'I was. I was going to tell you.',
]) {
  test(`keep distinct statements in ${line}`, async () => {
    assert.equal((await dialogue(line)).text, line)
  })
}

test('contrast, questions and literal meanings survive an exhausted allowance', async () => {
  const line =
    '"I literally ran. I mean literally, not figuratively. I actually ran. Did that actually happen? Actually, I changed my mind. I actually ran, but you walked."'
  assert.equal((await dialogue(line, [line, line, line])).text, line)
})

test('each named speaker has an independent allowance across quotes', async () => {
  const line =
    'Mia said, "I literally ran." Leo said, "I literally left." Mia said, "You are literally a machine."'
  const prior = 'Mia said, "I literally ran."'
  const result = await dialogue(line, [prior, prior, prior])
  assert.equal(result.text, line.replace('literally a machine', 'a machine'))
})

test('a trailing attribution identifies the speaker in either order', async () => {
  const line =
    '"I literally ran," said Mia. "You are literally a star," said Leo. "You are literally a machine," Mia said.'
  const result = await dialogue(line, [line, line, line])
  assert.equal(result.text, line.replace('literally a machine', 'a machine'))
})

test('each modifier has its own allowance', async () => {
  const line =
    '"I literally ran. You are actually a star. You are literally a machine. You are actually a genius."'
  const result = await dialogue(line, [line, line, line])
  assert.equal(
    result.text,
    '"I literally ran. You are actually a star. You are a machine. You are a genius."',
  )
})

test('chat speaker names survive masking and repeated lines share one allowance', async () => {
  const line =
    '@mia: I literally ran.\n@leo: You are literally a machine.\n@mia: You are literally a star.'
  const result = await dialogue(line, [line, line, line])
  assert.equal(result.text, line.replace('literally a star', 'a star'))
})

test('independent pack switches and ignores protect exact trims', async () => {
  const line = '"I was. I was going home. I literally ran. You are literally a machine."'
  const priors = [habit, habit, habit]
  assert.equal(
    (await dialogue(line, priors, { packQuips: false })).text,
    line.replace('I was. ', ''),
  )
  assert.equal(
    (await dialogue(line, priors, { packMelodrama: false })).text,
    line.replace('literally a machine', 'a machine'),
  )
  const ignoredKeys = ['word:i was', 'word:literally']
  assert.equal((await dialogue(line, priors, { ignoredKeys })).text, line)
})

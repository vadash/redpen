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
  const tenWithOne = [habit, ...Array(9).fill(prose), habit]
  assert.equal((await dialogue(reply, tenWithOne)).text, reply)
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

test('four prior replies cut the first remaining use unless the user uses the word', async () => {
  const line = '"I literally ran."'
  assert.equal((await dialogue(line, [line, line, line, line])).text, '"I ran."')
  assert.equal(
    (await dialogue(line, [line, line, line, line], { ticExclusions: ['I literally ran.'] })).text,
    line,
  )
})

test('four of five prior replies exhaust the allowance', async () => {
  const line = '"I literally ran. I literally missed it."'
  const result = await dialogue(line, ['It rained.', habit, habit, habit, habit])
  assert.equal(result.text, '"I ran. I missed it."')
})

test('modals, copula adverbs, prepositions and numbers remain disposable', async () => {
  const line =
    "\"I can literally hear you. I'm literally already doing it. It's literally on my desk. It's literally one rule.\""
  const result = await dialogue(line, [line, line, line, line])
  assert.equal(
    result.text,
    "\"I can hear you. I'm already doing it. It's on my desk. It's one rule.\"",
  )
})

test('contrast is local to the modifier clause', async () => {
  const line =
    "\"I can't, okay, I'm literally ASKING. And if you EVER, that's literally a whole arc. I literally ran, but you walked.\""
  const result = await dialogue(line, [line, line, line, line])
  assert.equal(
    result.text,
    "\"I can't, okay, I'm ASKING. And if you EVER, that's a whole arc. I literally ran, but you walked.\"",
  )
})

test('one named speaker and an untagged quote share one allowance and labels do not split it', async () => {
  const line = '"I literally ran," Mia said. "You are literally a machine."'
  const prior = '"I literally ran," Mia said.'
  assert.equal(
    (await dialogue(line, [prior, prior, prior])).text,
    '"I literally ran," Mia said. "You are a machine."',
  )
  const labelled = 'Diagnosis: "I literally ran." "You are literally a machine."'
  const labels = [
    'Diagnosis: "I literally ran."',
    'Diagnosis: "I literally ran."',
    'Diagnosis: "I literally ran."',
  ]
  assert.equal(
    (await dialogue(labelled, labels)).text,
    'Diagnosis: "I literally ran." "You are a machine."',
  )
})

for (const [fragment, complete, expected] of [
  ["I know, that's the.", "That's the big one.", '"I know. That\'s the big one."'],
  ['You can.', 'You can come.', '"You can come."'],
  ["That's a whole.", "That's a whole thing.", '"That\'s a whole thing."'],
  ["That's my.", "That's my point.", '"That\'s my point."'],
]) {
  test(`restart after a comma or space survives only the complete phrase: ${fragment}`, async () => {
    const result = await dialogue(`"${fragment} ${complete}"`)
    assert.equal(result.text, expected)
    assert.equal(result.cuts[0].why?.hits[0].pack, 'melodrama')
  })
}

for (const [fragment, continuation] of [
  ["That's the.", "That's the big one."],
  ['I was.', 'I was going to tell you.'],
  ["You can't.", "You can't just leave."],
  ['While the.', "While the camera's running."],
  ["It's.", "It's actually happening."],
  ["It's a whole.", 'A whole MASTERCLASS.'],
  ['I can literally hear my own.', 'I can hear my own pulse.'],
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

test('untagged prior replies count for a named speaker when two speakers share the reply', async () => {
  const line =
    'Mia said, "I literally ran." Leo said, "I literally left." Mia said, "You are literally a machine."'
  const prior = '"I literally ran."'
  const result = await dialogue(line, [prior, prior, prior])
  assert.equal(result.text, line.replace('literally a machine', 'a machine'))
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

test('POS stutter trimmer catches open constituents, vocal bridges, and dash restarts', async () => {
  assert.equal(
    (await dialogue('"Like some kind of. Like some kind of trap."')).text,
    '"Like some kind of trap."',
  )
  assert.equal(
    (await dialogue('"You\'re literally. Hhh. You\'re hitting the wrong key."')).text,
    '"Hhh. You\'re hitting the wrong key."',
  )
  assert.equal(
    (await dialogue('"I\'m. Hhh. I\'m almost there."')).text,
    '"Hhh. I\'m almost there."',
  )
  assert.equal(
    (await dialogue('"I can\'t bel— I can\'t believe you did that."')).text,
    '"I can\'t believe you did that."',
  )
  assert.equal((await dialogue('"Sir. SIR."')).text, '"Sir. SIR."')
  assert.equal((await dialogue('"Wait! Wait for me."')).text, '"Wait! Wait for me."')
  assert.equal(
    (await dialogue('"I need it. I actually need it, friend."')).text,
    '"I need it. I actually need it, friend."',
  )
  assert.equal(
    (await dialogue('"You\'re the only— nnh— the ONLY witness."')).text,
    '"You\'re the only— nnh— the ONLY witness."',
  )
})

test('rolling 10-reply window exhausts modifier allowance despite 2-reply gaps', async () => {
  const clean = '"It rained outside."'
  const line = '"I literally ran home."'
  const priors = [habit, habit, clean, habit, clean, habit, clean, clean, habit]
  assert.equal((await dialogue(line, priors)).text, '"I ran home."')
  const extendedResult = await dialogue(line, priors.slice(-5), { extendedPriors: priors })
  assert.equal(extendedResult.text, '"I ran home."')
})

test('pre-nominal a whole intensifier trims when repeated while keeping literal quantities', async () => {
  const prior = '"That is a whole circus in there."'
  const priors = [prior, prior, prior, prior]
  assert.equal(
    (await dialogue('"We have a whole doctor waiting here."', priors)).text,
    '"We have a doctor waiting here."',
  )
  assert.equal(
    (await dialogue('"We waited a whole hour for a whole pizza."', priors)).text,
    '"We waited a whole hour for a whole pizza."',
  )
  assert.equal((await dialogue('"That is a whole arc."', priors)).text, '"That is a whole arc."')
})

test('parenthetical like hedges trim cleanly by left context while protecting similes', async () => {
  const prior = '"It is, like, totally fine."'
  const priors = [prior, prior, prior, prior]
  assert.equal(
    (await dialogue('"It is, like, completely broken."', priors)).text,
    '"It is completely broken."',
  )
  assert.equal(
    (await dialogue('"Something cooler, like, sandalwood, maybe."', priors)).text,
    '"Something cooler, sandalwood, maybe."',
  )
  assert.equal(
    (await dialogue('"It feels, like, wrong."', priors)).text,
    '"It feels, like, wrong."',
  )
})

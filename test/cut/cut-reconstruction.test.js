import assert from 'node:assert/strict'
import { test } from 'node:test'
import { redpen } from '../../src/cut/cut.js'
import { assertSpanInvariant, scorer } from '../scorer.js'

const coffee = 'I put your coffee on the kitchen counter.'
const closer = 'Who even ARE you?'
const recap =
  'You bought me coffee. You actually went out, bought me coffee, and put it on my kitchen counter.'
const actions = 'I open the door and carry the bags.'
const echoed = 'You opened the door. You actually carried the bags.'

async function cut(text, user, options = {}) {
  const result = await redpen(text, scorer([]), { ticExclusions: [user], ...options })
  assertSpanInvariant(text, result.cuts)
  return result
}

test('the doubled purchase and the user’s placement leave the incredulous question', async () => {
  const result = await cut(`"${recap} ${closer}"`, coffee)
  assert.equal(result.text, `"${closer}"`)
  assert.ok(
    result.cuts.some(({ why }) =>
      why?.hits.some((hit) => hit.pack === 'melodrama' && hit.source === 'structural'),
    ),
  )
})

for (const [text, user, expected] of [
  [`${echoed} The taxi drove away.`, actions, 'The taxi drove away.'],
  [`“You actually opened the door and carried the bags. ${closer}”`, actions, `“${closer}”`],
  [
    'You opened the door. You really opened the door. The dog ran out.',
    'I open the door.',
    'The dog ran out.',
  ],
  ['“You opened the door. You carried the bags. Who does that?”', actions, '“Who does that?”'],
  [
    `“${echoed} You also broke the lock. Where is the key?”`,
    actions,
    '“You also broke the lock. Where is the key?”',
  ],
]) {
  test(`reconstruction stops before the next fact or question in ${text}`, async () => {
    assert.equal((await cut(text, user)).text, expected)
  })
}

for (const [text, user] of [
  [`"You put the coffee on the counter? That's where I left the rent money."`, coffee],
  ['You opened the door. You carried the bags. Thanks.', actions],
  ['You actually opened the door. Where is the key?', actions],
  [`You opened the bags. You actually carried the door. ${closer}`, actions],
  [`You opened the door. You actually carried the bags and dropped the keys. ${closer}`, actions],
  [`You opened the door. You actually carried the bags? ${closer}`, actions],
  [`You opened the door. You actually carried the bags without permission. ${closer}`, actions],
  [`${echoed} ${closer}`, 'I did not open the door and carry the bags.'],
  [`${echoed} ${closer}`, 'I must open the door and carry the bags.'],
  [`${echoed} ${closer}`, 'She opened the door and carried the bags.'],
  [`${echoed} ${closer}`, `<div>${actions}</div>`],
  [`${recap} ${closer}`, 'I put your tea on the kitchen counter.'],
  [`${recap} ${closer}`, 'I put your coffee on the bedside table.'],
  ['“You opened the door.” “You actually carried the bags. Who does that?”', actions],
  ['You opened the door. <i>You actually carried the bags.</i> Who does that?', actions],
  ['alice: You opened the door.\nbob: You actually carried the bags. Who does that?', actions],
  ['You opened the door.\n[Morning]\nYou actually carried the bags. Who does that?', actions],
]) {
  test(`keep independent information in ${text} after ${user}`, async () => {
    assert.equal((await cut(text, user)).text, text)
  })
}

for (const options of [
  { useDefaultWords: false },
  { packMelodrama: false },
  { ticExclusions: [] },
  { ticExclusions: ['I wait outside.', actions] },
  { ignoredKeys: ['word:door'] },
  { ignoredKeys: ['lemma:V:carry'] },
]) {
  test(`respect user context and settings ${JSON.stringify(options)}`, async () => {
    const text = `“${echoed} ${closer}”`
    assert.equal((await cut(text, actions, options)).text, text)
  })
}

for (const [text, user] of [
  [`You actually carried the stolen bags. You opened the door. ${closer}`, actions],
  [`You opened the door. You actually carried the bags to Paris. ${closer}`, actions],
  [`You opened the door. You actually carried three bags. ${closer}`, actions],
  [`Pookie, you actually carried the bags. You opened the door. ${closer}`, actions],
  [
    `You're actually opening doors. You're actually carrying the doors. ${closer}`,
    'I open doors and carry doors.',
  ],
  [
    `You actually bought me something. You actually carried the bags. ${closer}`,
    'I bought you something and carried the bags.',
  ],
  [`Oh my god, you actually carried the bags. You opened the door. ${closer}`, actions],
  [
    `You actually put hot coffee on the counter. You actually carried the bags. ${closer}`,
    'I put coffee on the counter and carried the bags.',
  ],
]) {
  test(`reconstruction tolerates modifiers, contractions and vocatives in ${text}`, async () => {
    assert.equal((await cut(text, user)).text, closer)
  })
}

test('a changed destination keeps the recap intact', async () => {
  const input = `You actually put the cake on the floor. You actually opened the door. ${closer}`
  const user = 'I put the cake on the counter and opened the door.'
  assert.equal((await cut(input, user)).text, input)
})

test('a pronoun-only object cannot stand in for different content', async () => {
  const input = `You actually told me everything. You actually opened the door. ${closer}`
  const user = 'I told you that and opened the door.'
  assert.equal((await cut(input, user)).text, input)
})

test('Melodrama alone can remove narration', async () => {
  const result = await cut(`${echoed} The taxi drove away.`, actions, {
    packClerical: false,
    packLegal: false,
    packQuips: false,
    packCounting: false,
    packBody: false,
    packErotica: false,
  })
  assert.equal(result.text, 'The taxi drove away.')
})

test('a custom match keeps its own provenance', async () => {
  const result = await cut(`${echoed} The taxi drove away.`, actions, { customWords: 'door' })
  assert.ok(result.cuts.some(({ why }) => why?.hits.some((hit) => hit.pack === 'custom')))
})

test('the final recap cannot empty the reply', async () => {
  const result = await cut(echoed, actions)
  assert.ok(result.text.includes('door') || result.text.includes('bags'))
})

test('content-lemma overlap catches rephrased and ALL-CAPS recaps with generalized closers', async () => {
  const user = 'I brought warm coffee, opened the front door, and left it on the kitchen counter.'
  const rephrased = '"You literally brought coffee and left it on my counter. Seriously?!"'
  assert.equal((await cut(rephrased, user)).text, '"Seriously?!"')
  const caps = '"You BROUGHT coffee. You opened the door. Are you for real?"'
  assert.equal((await cut(caps, user)).text, '"Are you for real?"')
})

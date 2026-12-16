import assert from 'node:assert/strict'
import { test } from 'node:test'
import { redpen } from '../../src/cut/cut.js'
import { assertSpanInvariant, scorer } from '../scorer.js'

async function dialogue(line, settings = {}) {
  const text = `She paused. “${line}”`
  const result = await redpen(text, scorer([]), settings)
  assertSpanInvariant(text, result.cuts)
  return result.text
}

for (const [line, kept] of [
  [
    "Outfit bit. Your shirt. It's canon, I made it up just now, it's locked in all fifty states.",
    'Outfit bit. Your shirt.',
  ],
  [
    'Hold STILL. If you wiggle, the application is void, I literally do not make the rules. I do make the rules. Whatever.',
    'Hold STILL. If you wiggle, the application is void. Whatever.',
  ],
  [
    "Every time you ask early, it moves further away. That's a new rule. I just made it. It's live.",
    'Every time you ask early, it moves further away.',
  ],
  [
    "You're opening doors tonight, that's the rule now, I just decided!",
    "You're opening doors tonight!",
  ],
  ["That's canon forever now, I don't make the rules, I just witness them.", ''],
  ["That's the rule, I just made it a rule, so...", ''],
  ["Which means the late fee is legally void, I don't make the rules.", ''],
  ["Go home, that's the rule, I just decided, but call me first.", 'Go home, but call me first.'],
]) {
  test(`legal chain stops at independent dialogue in “${line}”`, async () => {
    assert.equal(await dialogue(line), kept ? `She paused. “${kept}”` : 'She paused.')
  })
}

const countingOnly = {
  packBody: false,
  packClerical: false,
  packMelodrama: false,
  packLegal: false,
  packQuips: false,
  packErotica: false,
  packCounting: true,
}

for (const [line, kept] of [
  ['But you said please. Twice. I counted.', 'But you said please.'],
  ['Two stops in. TWO. That is the program working. Get off here.', 'Get off here.'],
  ['Three days in. THREE! Bring the map.', 'Bring the map.'],
  ['Two stops in. THREE. Get off here.', 'Two stops in. THREE. Get off here.'],
  ['I knocked twice. Two cars passed.', 'I knocked twice. Two cars passed.'],
  ['Twice. I counted on you.', 'Twice. I counted on you.'],
]) {
  test(`counting requires a connected echo in “${line}”`, async () => {
    assert.equal(await dialogue(line, countingOnly), `She paused. “${kept}”`)
  })
}

for (const [line, settings] of [
  ["That's the rule now, I just decided.", { packLegal: false }],
  ['Two stops in. TWO.', { packCounting: false }],
  ["It's official. I said so.", { ignoredKeys: ['word:official'] }],
  ["It's official. <i>I said so.</i>", {}],
  ["Ask me first, that's the rule now, I just decided.", {}],
  ["It's official. I said so.", { useDefaultWords: false }],
]) {
  test(`preserve dialogue boundaries and settings in “${line}” ${JSON.stringify(settings)}`, async () => {
    assert.equal(await dialogue(line, settings), `She paused. “${line}”`)
  })
}

for (const text of [
  'She paused. “It’s official.” “I said so.”',
  'She paused. It’s official. I said so.',
  'alex: Hey! It’s official.\nsam: I said so.',
  '“It’s official, I said so.”',
]) {
  test(`preserve separate speakers, narration and the last words in ${text}`, async () => {
    assert.equal((await redpen(text, scorer([]), {})).text, text)
  })
}

test('a multi-sentence joke never empties a reply', async () => {
  const result = await redpen('“It’s official. I said so.”', scorer([]), {})
  assert.equal(result.text, '“I said so.”')
})

for (const [line, expected] of [
  [
    "That's canon now, I just decided, and you still have to call your mother first.",
    'She paused.',
  ],
  ["That's hospital canon, I just decided.", 'She paused.'],
  ["I don't make the format, I just enforce it.", 'She paused.'],
  ["It's official–I said so.", 'She paused.'],
  ["First line.\n\nThat's canon now, I just decided.", 'She paused. “First line.”'],
  [
    "Ask me first, that's a new rule I just invented, it's legally binding.",
    'She paused. “Ask me first.”',
  ],
  ["That's the format, locked.", 'She paused.'],
  ["That's the policy now. I wrote the rules. No exceptions.", 'She paused.'],
  ["I don't make the laws, I just report them.", 'She paused.'],
]) {
  test(`legal rhetoric handles ${JSON.stringify(line)}`, async () => {
    const result = await redpen(`She paused. “${line}”`, scorer([]), {})
    assert.equal(result.text, expected)
  })
}

test('conditional rules and standalone authority clauses stay intact', async () => {
  const conditional = 'She paused. “If you wiggle, the application is void.”'
  assert.equal((await redpen(conditional, scorer([]), {})).text, conditional)
  const standalone = 'She paused. “That’s the format now.”'
  assert.equal((await redpen(standalone, scorer([]), {})).text, standalone)
})

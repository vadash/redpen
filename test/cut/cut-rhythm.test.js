import assert from 'node:assert/strict'
import { test } from 'node:test'
import { assertSpanInvariant, scorch } from '../scorer.js'

const settings = { useDefaultWords: true, packMelodrama: true }

test('a run of Then openers keeps the first and all actions, without borrowing dialogue', async () => {
  const lead = 'Then he opens the gate. Then she lifts the latch.'
  assert.equal((await scorch(lead, settings)).text, lead)
  const input = `${lead} Then the dog escapes. "Then you leave."`
  assert.equal(
    (await scorch(input, settings)).text,
    'Then he opens the gate. She lifts the latch. The dog escapes. "Then you leave."',
  )
  assert.equal((await scorch(input, { ...settings, ignoredKeys: ['word:then'] })).text, input)
  const mixed = `${lead} "Then you leave." Then and only then does he call.`
  assert.equal((await scorch(mixed, settings)).text, mixed)
})

test('Scorch keeps the anchor and removes only its emphatic echo across paragraph breaks', async () => {
  const text = 'He laughs.\n\nActually laughs.\n\nShe hands him the key.'
  const result = await scorch(text, settings)
  assert.equal(result.text, 'He laughs.\n\nShe hands him the key.')
  assertSpanInvariant(text, result.cuts)
  const hit = result.cuts[0].why?.hits[0]
  assert.equal(hit?.pack, 'melodrama')
  assert.equal(hit?.text, 'Actually laughs')
  assert.equal(hit?.repeatInReply, true)
})

test('three isolated manner adverbs keep the first beat and the following action', async () => {
  const text = 'Slowly. Carefully. Deliberately. She turns the key.'
  assert.equal((await scorch(text, settings)).text, 'Slowly. She turns the key.')
})

test('escalating modifiers preserve the initial judgement', async () => {
  const text = 'Bad. Very bad. Catastrophically bad. She checks the lock.'
  assert.equal((await scorch(text, settings)).text, 'Bad. She checks the lock.')
})

test('a negated reaction triplet can mix apostrophes, modals, and add emphasis', async () => {
  const text = "He doesn't move. Doesn’t breathe. Doesn't even blink. The gate swings open."
  assert.equal((await scorch(text, settings)).text, "He doesn't move. The gate swings open.")
  for (const [sample, expected] of [
    [
      "He couldn't move. Couldn't breathe. Could not even flinch. She left.",
      "He couldn't move. She left.",
    ],
    [
      "She wouldn't blink. Wouldn't answer. Would not stir. He waited.",
      "She wouldn't blink. He waited.",
    ],
    ["He won't stir. Won't respond. Will not say a word. She left.", "He won't stir. She left."],
    ["She can't move. Can't breathe. Cannot even speak. He waited.", "She can't move. He waited."],
  ]) {
    assert.equal((await scorch(sample, settings)).text, expected, sample)
  }
})

const history = [
  'The sun sets.',
  'She doesn’t speak. Doesn’t move.',
  'I did not blink. Did not breathe.',
]
const pair = 'He didn’t move. Didn’t even flinch. The rails shook.'

test('two different earlier replies establish a shorter negative rhythm across wording and tense', async () => {
  const result = await scorch(pair, settings, history)
  assert.equal(result.text, 'He didn’t move. The rails shook.')
  assert.equal(result.cuts[0].why?.hits[0]?.repeatFrom, 1)
})

test('one reply, unrelated rhythms and protected passages cannot establish a habit', async () => {
  const [, prior] = history
  const priors = [`${prior} ${prior}`, `“${prior}”`, `<hud>${prior}</hud>`, 'Slowly. Gently.']
  assert.equal((await scorch(pair, { ...settings, opaqueTags: ['hud'] }, priors)).text, pair)
})

test('a recurring pair of manner fragments must match its own rhythm', async () => {
  const text = 'Softly. Carefully. He closes the gate.'
  const priors = ['Slowly. Deliberately.', 'Silently. Gently.']
  assert.equal((await scorch(text, settings, priors)).text, 'Softly. He closes the gate.')
  assert.equal((await scorch(text, settings, history)).text, text)
})

test('short actions, negated scene details and unrelated echoes survive a repeated cadence', async () => {
  for (const text of [
    'He laughs. Actually cries. She leaves.',
    'He laughs. Actually laughs at the painting.',
    'He didn’t move. Didn’t open the lock. Didn’t drop the key.',
    'He didn’t move. Didn’t jump. Didn’t run.',
    'She jumps. He ducks. They run.',
    'Slowly. She locks the door.',
    'Family. Italy. July.',
  ])
    assert.equal((await scorch(text, settings, [...history, text, text])).text, text)
})

test('markup, dialogue and status boundaries break a rhythm even when Scorch can read it', async () => {
  const beat = 'He stops. Just stops.'
  for (const text of [
    `“${beat}”`,
    `<hud>${beat}</hud>`,
    `\`${beat}\``,
    'He stops.\n[Inventory]\nJust stops.',
    'He stops. <hud>Inventory</hud> Just stops.',
    'He stops. “Hello.” Just stops.',
    'He stops. Just stops: The door creaks.',
  ]) {
    const result = await scorch(text, { ...settings, opaqueTags: ['hud'], scorchOpaque: true })
    assert.equal(result.text, text)
  }
})

test('switches and typed ignores protect the echo', async () => {
  const text = 'He laughs. Actually laughs. She turns away.'
  for (const overrides of [
    { packMelodrama: false },
    { useDefaultWords: false },
    { ignoredKeys: ['word:actually'] },
    { ignoredKeys: ['lemma:V:laugh'] },
    { ignoredKeys: ['pattern:/actually laughs/iu'] },
  ])
    assert.equal((await scorch(text, { ...settings, ...overrides })).text, text)
})

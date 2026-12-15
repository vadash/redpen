import assert from 'node:assert/strict'
import { test } from 'node:test'
import { scorch } from '../scorer.js'

const settings = { useDefaultWords: true, packBody: true }
const priors = [
  'The train arrived.',
  'His thumb traces idle circles.',
  'Her thumb traced slow circles.',
  'His thumb tracing absent circles.',
]
const text = 'The train stopped. Her thumb traced small circles. The doors opened.'
const kept = 'The train stopped. The doors opened.'

test('three earlier replies establish a temporary body tic across inflections and modifiers', async () => {
  const result = await scorch(text, settings, priors)
  assert.equal(result.text, kept)
  const hit = result.cuts[0].why?.hits[0]
  assert.equal(hit?.pack, 'body')
  assert.equal(hit?.repeatFrom, 1)
  assert.equal((await scorch(text, settings, priors.slice(2))).text, text)
})

test('the same circular motion counts with the verb before the body part', async () => {
  const variant = text.replace(
    'Her thumb traced small circles',
    'He runs his thumb in small circles',
  )
  assert.equal((await scorch(variant, settings, priors)).text, kept)
})

test('a contact point can vary without turning a scene object into evidence', async () => {
  const history = [
    'Her thumb traced idle circles on his palm.',
    'His thumb traces small circles against her wrist.',
    'Her thumb traced circles along his skin.',
  ]
  const current = text.replace('small circles', 'slow circles on his wrist')
  assert.equal((await scorch(current, settings, history)).text, kept)
  history[0] = 'Her thumb traced idle circles on the map.'
  assert.equal((await scorch(current, settings, history)).text, current)
})

test('a repeated drumming gesture qualifies independently of the thumb habit', async () => {
  const current = text.replace(
    'Her thumb traced small circles',
    'His fingers drummed a soft rhythm',
  )
  const history = [
    'Her fingers drum a slow rhythm.',
    'His fingers drummed a nervous rhythm.',
    'My fingers drummed a quiet rhythm.',
  ]
  assert.equal((await scorch(current, settings, history)).text, kept)
  assert.equal((await scorch(current, settings, priors)).text, current)
})

test('clause-level slow circles trim only the gesture clause', async () => {
  const history = Array(3).fill('Her thumb rubs slow circles into your crown.')
  const input =
    'Her thumb rubs slow circles into your crown, and the only thing that reaches you is deep pressure, a heaviness in your root.'
  const result = await scorch(input, settings, history)
  assert.equal(
    result.text,
    'And the only thing that reaches you is deep pressure, a heaviness in your root.',
  )
  assert.equal(result.cuts[0].why?.hits[0].pack, 'body')
})
test('a contact gesture followed by a coordinator stays intact', async () => {
  const history = Array(3).fill('Her thumb rubs slow circles into your crown.')
  const input = 'Her thumb rubs slow circles into your crown and keeps going.'
  assert.equal((await scorch(input, settings, history)).text, input)
})

test('clause-level gestures trim after commas and across intervening action', async () => {
  const fingers = Array(3).fill('Her fingers scratch slow circles into her scalp.')
  assert.equal(
    (
      await scorch(
        'She soaps your hair next, fingers scratching slow circles into your scalp.',
        settings,
        fingers,
      )
    ).text,
    'She soaps your hair next.',
  )
  const thumb = Array(3).fill('Your thumb presses slow circles.')
  assert.equal(
    (
      await scorch(
        'Your thumb finds her clit and presses slow circles, and the small voice cracks in half.',
        settings,
        thumb,
      )
    ).text,
    'And the small voice cracks in half.',
  )
})
test('many mentions in one reply, dialogue and opaque passages supply no extra votes', async () => {
  const history = [
    `${priors[1]} `.repeat(4),
    priors[2],
    `“${priors[3]}”`,
    `<hud>${priors[3]}</hud>`,
  ]
  assert.equal((await scorch(text, { ...settings, opaqueTags: ['hud'] }, history)).text, text)
})

test('dialogue, names, objects and ordinary action remain even across repeated replies', async () => {
  for (const beat of [
    '“Her thumb traced small circles.”',
    'Mira’s thumb traced slow circles.',
    'Her thumb traced small circles on the map.',
    'She opened the gate.',
    'Her fingers tapped the screen.',
    '<hud>Her thumb traced small circles.</hud>',
  ]) {
    const current = `The train stopped. ${beat} The doors opened.`
    const history = [...priors.slice(1), beat, beat, beat]
    const result = await scorch(current, { ...settings, opaqueTags: ['hud'] }, history)
    assert.equal(result.text, current)
  }
})

test('user-led gestures stay exempt even inside a longer request or quotation', async () => {
  for (const user of ['I watch his thumb trace idle circles.', '“My thumb traced slow circles.”']) {
    const result = await scorch(text, { ...settings, ticExclusions: [user] }, priors)
    assert.equal(result.text, text)
  }
})

test('default and body switches and typed ignores protect a matching gesture', async () => {
  for (const overrides of [
    { useDefaultWords: false },
    { packBody: false },
    { ignoredKeys: ['word:thumb'] },
    { ignoredKeys: ['word:small circles'] },
    { ignoredKeys: ['lemma:V:trace'] },
    { ignoredKeys: ['pattern:/small circles/iu'] },
  ]) {
    assert.equal((await scorch(text, { ...settings, ...overrides }, priors)).text, text)
  }
})

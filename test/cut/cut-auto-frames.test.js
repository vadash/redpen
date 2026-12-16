import assert from 'node:assert/strict'
import { test } from 'node:test'
import { assertSpanInvariant, scorch } from '../scorer.js'

const settings = { useDefaultWords: true, packBody: true }

test('recurring pre-nominal amod modifiers trim only the adjective across replies', async () => {
  const priors = [
    'Her whole body shivers in the draft.',
    'His whole body tenses at the knock.',
    'Her whole body freezes by the sink.',
  ]
  const text = 'She steps inside. Her whole body stiffens near the counter.'
  const result = await scorch(text, settings, priors)
  assert.equal(result.text, 'She steps inside. Her body stiffens near the counter.')
  assertSpanInvariant(text, result.cuts)
  assert.equal(result.cuts[0].why?.hits[0]?.pack, 'body')
  assert.equal(result.cuts[0].why?.hits[0]?.repeatFrom, 0)
  assert.equal((await scorch(text, settings, priors.slice(1))).text, text)
})

test('amod auto-tics spare deictic adjectives, user-introduced phrases, and dialogue', async () => {
  const deicticPriors = [
    'Her left hand lifts the latch.',
    'His left hand holds the cup.',
    'Her left hand pulls the cord.',
  ]
  const deictic = 'Her left hand opens the drawer.'
  assert.equal((await scorch(deictic, settings, deicticPriors)).text, deictic)

  const priors = [
    'Her free hand grabs the mug.',
    'His free hand finds the latch.',
    'Her free hand taps the counter.',
  ]
  const userProtected = 'Her free hand reaches for the keys.'
  assert.equal(
    (
      await scorch(
        userProtected,
        { ...settings, ticExclusions: ['I grab her free hand gently.'] },
        priors,
      )
    ).text,
    userProtected,
  )
  const quoted = '"Her free hand grabs the mug."'
  assert.equal((await scorch(quoted, settings, priors)).text, quoted)
})

test('recurring possessive intransitive beats cut standalone sentences and clause tails while sparing objects', async () => {
  const priors = [
    'She grips the edge, and her thighs shake.',
    'Her thighs shake against the rail.',
    'She leans back, and her thighs shake.',
  ]
  const standalone = 'She grabs the rail. Her thighs shake. She catches the bottle.'
  const res1 = await scorch(standalone, settings, priors)
  assert.equal(res1.text, 'She grabs the rail. She catches the bottle.')
  assertSpanInvariant(standalone, res1.cuts)

  const clauseTail = 'She reaches for the rail, and her thighs shake.'
  const res2 = await scorch(clauseTail, settings, priors)
  assert.equal(res2.text, 'She reaches for the rail.')
  assertSpanInvariant(clauseTail, res2.cuts)

  const objectPriors = [
    'Her hand grabs the handle.',
    'Her hand grabs the mug.',
    'Her hand grabs the phone.',
  ]
  const transitive = 'She steps back. Her hand grabs the key.'
  assert.equal((await scorch(transitive, settings, objectPriors)).text, transitive)
})

test('recurring state-change verb complements cut standalone beats and protect directional actions', async () => {
  const priors = [
    'She stares at the floor. She goes still.',
    'He reads the note. He went still.',
    'She stops talking. She goes still.',
  ]
  const text = 'She sets the mug down. She goes still. He locks the shed.'
  const result = await scorch(text, settings, priors)
  assert.equal(result.text, 'She sets the mug down. He locks the shed.')
  assertSpanInvariant(text, result.cuts)

  const directionalPriors = [
    'She goes outside to check the car.',
    'He goes outside with the box.',
    'She goes outside in the rain.',
  ]
  const directional = 'She grabs her coat. She goes outside to check the latch.'
  assert.equal((await scorch(directional, settings, directionalPriors)).text, directional)
})

test('ignores and packBody=false protect auto-frame hits', async () => {
  const priors = [
    'Her free hand grabs the mug.',
    'His free hand finds the latch.',
    'Her free hand taps the counter.',
  ]
  const text = 'Her free hand reaches for the keys.'
  assert.equal((await scorch(text, { ...settings, packBody: false }, priors)).text, text)
  assert.equal((await scorch(text, { ...settings, ignoredKeys: ['word:free'] }, priors)).text, text)
  assert.equal(
    (await scorch(text, { ...settings, ignoredKeys: ['lemma:N:hand'] }, priors)).text,
    text,
  )
})

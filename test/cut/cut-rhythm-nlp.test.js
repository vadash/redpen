import assert from 'node:assert/strict'
import { test } from 'node:test'
import { assertSpanInvariant, scorch } from '../scorer.js'

const settings = { useDefaultWords: true, packMelodrama: true }

test('cross-reply Then and Meanwhile openers trim when recurring across recent replies', async () => {
  const threePriors = [
    'Then he shuts the gate.',
    'Then she locks the door.',
    'Then he grabs the lantern.',
  ]
  const pair = 'Then he opens the latch. Then she picks up the bag.'
  const trimmedPair = await scorch(pair, settings, threePriors)
  assert.equal(trimmedPair.text, 'Then he opens the latch. She picks up the bag.')
  assertSpanInvariant(pair, trimmedPair.cuts)
  assert.equal(trimmedPair.cuts[0].why?.hits[0]?.repeatFrom, 0)

  const fourPriors = [...threePriors, 'Then she checks the mirror.']
  const single = 'She checks the lock. Then he opens the drawer.'
  const trimmedSingle = await scorch(single, settings, fourPriors)
  assert.equal(trimmedSingle.text, 'She checks the lock. He opens the drawer.')
  assertSpanInvariant(single, trimmedSingle.cuts)

  const fragment = 'She shuts the door. Then the bathroom.'
  assert.equal((await scorch(fragment, settings, fourPriors)).text, fragment)

  const conditional = 'If he calls, answer. Then he opens the drawer.'
  assert.equal((await scorch(conditional, settings, fourPriors)).text, conditional)

  const meanwhilePriors = [
    'Meanwhile, he sweeps the porch.',
    'Meanwhile, she sorts the mail.',
    'Meanwhile, he boils the kettle.',
    'Meanwhile, she folds the map.',
  ]
  const meanwhile = 'She locks the car. Meanwhile, he checks the fuses.'
  assert.equal(
    (await scorch(meanwhile, settings, meanwhilePriors)).text,
    'She locks the car. He checks the fuses.',
  )

  const eventuallyPriors = [
    'Eventually, he locks the gate.',
    'Eventually, she folds the towel.',
    'Eventually, he clears the sink.',
    'Eventually, she checks the stove.',
  ]
  const eventually = 'She pours the tea. Eventually, he opens the door.'
  assert.equal(
    (await scorch(eventually, settings, eventuallyPriors)).text,
    'She pours the tea. He opens the door.',
  )
})

test('paragraph-final zero-overlap ambient scenery cuts on recurrence and spares connected or user-mentioned nouns', async () => {
  const priors = [
    'She sets the cup down.\n\nHe checks the latch. Outside, the sprinkler clicks.',
    'She folds the towel. Down the hall, a dryer hums.',
    'He reads the note. Somewhere, a lawnmower drones.',
  ]
  const text = 'She locks the pantry door. Outside, the sprinkler ticks.'
  const result = await scorch(text, settings, priors)
  assert.equal(result.text, 'She locks the pantry door.')
  assertSpanInvariant(text, result.cuts)

  const singlePara = 'Outside, the sprinkler ticks.'
  assert.equal((await scorch(singlePara, settings, priors)).text, singlePara)

  const connected = 'She checks the sprinkler valve. Outside, the sprinkler ticks.'
  assert.equal((await scorch(connected, settings, priors)).text, connected)

  const nextConnected =
    'She locks the pantry door. Outside, the sprinkler ticks.\n\nHe shuts the sprinkler off.'
  assert.equal((await scorch(nextConnected, settings, priors)).text, nextConnected)

  const userMentioned = await scorch(
    text,
    { ...settings, ticExclusions: ['Did you turn off the sprinkler?'] },
    priors,
  )
  assert.equal(userMentioned.text, text)

  const singleSentencePara = 'She locks the pantry door.\n\nOutside, the sprinkler ticks.'
  const singleSentenceRes = await scorch(singleSentencePara, settings, priors)
  assert.equal(singleSentenceRes.text, 'She locks the pantry door.')

  const connectedPrevPara = 'She checks the sprinkler valve.\n\nOutside, the sprinkler ticks.'
  assert.equal((await scorch(connectedPrevPara, settings, priors)).text, connectedPrevPara)
})

test('UD structural contrast Not X. Y. trims the negated setup on recurrence and spares finite clauses', async () => {
  const priors = [
    'She stops by the door. Not anger. Relief.',
    'He lowers the cup. Not soft. Sharp.',
  ]
  const text = 'She turns the key. Not a smirk. A real grin.'
  const result = await scorch(text, settings, priors)
  assert.equal(result.text, 'She turns the key. A real grin.')
  assertSpanInvariant(text, result.cuts)
  assert.equal(result.cuts[0].why?.hits[0]?.repeatFrom, 0)

  const noPriors = await scorch(text, settings, [])
  assert.equal(noPriors.text, text)

  const localPair = 'She turns. Not a request. An order. He waits. Not soft. Sharp.'
  const localResult = await scorch(localPair, settings, [])
  assert.equal(localResult.text, 'She turns. An order. He waits. Sharp.')

  const finiteCorrection = 'She shakes her head. Not that he cared. He left the room.'
  assert.equal((await scorch(finiteCorrection, settings, priors)).text, finiteCorrection)

  const ignored = await scorch(text, { ...settings, ignoredKeys: ['word:smirk'] }, priors)
  assert.equal(ignored.text, text)
})

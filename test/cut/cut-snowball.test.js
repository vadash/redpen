import assert from 'node:assert/strict'
import { test } from 'node:test'
import { sentences } from '../../src/core/text.js'
import { analyzeSentences } from '../../src/scorch/pos.js'
import {
  clearSnowballCache,
  collectSnowballEvidence,
  narrationNeedingParse,
} from '../../src/scorch/snowball.js'
import { assertSpanInvariant, scorch } from '../scorer.js'

const settings = { useDefaultWords: true, packBody: true }

test('snowball radar catches recurring body gestures across inflections, modifiers, and proper names', async () => {
  clearSnowballCache()
  const priors = [
    'The train arrived.',
    "Mara's thumb traces idle circles.",
    "Elena's thumb traced slow circles.",
    'His thumb tracing absent circles.',
  ]
  const text = "The train stopped. Devon's thumb traced small circles. The doors opened."
  const result = await scorch(text, settings, priors)
  assert.equal(result.text, 'The train stopped. The doors opened.')
  assertSpanInvariant(text, result.cuts)
  const hit = result.cuts[0]?.why?.hits[0]
  assert.equal(hit?.pack, 'body')
  assert.equal(hit?.entry, 'trope:snowball')
  assert.equal(hit?.repeatFrom, 1)
})

test('inactive swipe consensus (>=2 swipes) cuts a snowballing tic on turn 1 with zero priors', async () => {
  clearSnowballCache()
  const text = 'She opens the shutter. His fingers drummed a soft rhythm. The kettle clicks.'
  const swipes = [
    'He pours the coffee. Her fingers drummed a slow rhythm on the counter.',
    'She folds the map. Mara’s fingers drummed a nervous rhythm.',
  ]
  assert.equal((await scorch(text, settings, [])).text, text)
  const result = await scorch(text, { ...settings, alternateSwipes: swipes }, [])
  assert.equal(result.text, 'She opens the shutter. The kettle clicks.')
  assertSpanInvariant(text, result.cuts)
  const hit = result.cuts[0]?.why?.hits[0]
  assert.equal(hit?.pack, 'body')
  assert.equal(hit?.repeatSwipes, 2)
})

test('recurring pre-nominal amod modifiers trim only the adjective and spare deictic adjectives', async () => {
  clearSnowballCache()
  const priors = [
    'Her whole body shivers in the draft.',
    'His whole body tenses at the knock.',
    'Mara’s whole body freezes by the sink.',
  ]
  const text = 'She steps inside. Her whole body stiffens near the counter.'
  const result = await scorch(text, settings, priors)
  assert.equal(result.text, 'She steps inside. Her body stiffens near the counter.')
  assertSpanInvariant(text, result.cuts)
  assert.equal(result.cuts[0]?.why?.hits[0]?.pack, 'body')
  assert.equal(result.cuts[0]?.why?.hits[0]?.repeatFrom, 0)
  assert.equal((await scorch(text, settings, priors.slice(1))).text, text)

  const deicticPriors = [
    'Her left hand lifts the latch.',
    'His left hand holds the cup.',
    'Her left hand pulls the cord.',
  ]
  const deictic = 'Her left hand opens the drawer.'
  assert.equal((await scorch(deictic, settings, deicticPriors)).text, deictic)
})

test('recurring intransitive beats and state-change complements cut clauses while sparing scene actions', async () => {
  clearSnowballCache()
  const thighPriors = [
    'She grips the edge, and her thighs shake.',
    'Her thighs shake against the rail.',
    'She leans back, and her thighs shake.',
  ]
  const standalone = 'She grabs the rail. Her thighs shake. She catches the bottle.'
  assert.equal(
    (await scorch(standalone, settings, thighPriors)).text,
    'She grabs the rail. She catches the bottle.',
  )
  const clauseTail = 'She reaches for the rail, and her thighs shake.'
  assert.equal((await scorch(clauseTail, settings, thighPriors)).text, 'She reaches for the rail.')

  const objectPriors = [
    'Her hand grabs the handle.',
    'Her hand grabs the mug.',
    'Her hand grabs the phone.',
  ]
  const transitive = 'She steps back. Her hand grabs the key.'
  assert.equal((await scorch(transitive, settings, objectPriors)).text, transitive)

  const stillPriors = [
    'She stares at the floor. She goes still.',
    'He reads the note. He went still.',
    'She stops talking. Mara goes still.',
  ]
  const stillText = 'She sets the mug down. She goes still. He locks the shed.'
  assert.equal(
    (await scorch(stillText, settings, stillPriors)).text,
    'She sets the mug down. He locks the shed.',
  )

  const directionalPriors = [
    'She goes outside to check the car.',
    'He goes outside with the box.',
    'She goes outside in the rain.',
  ]
  const directional = 'She grabs her coat. She goes outside to check the latch.'
  assert.equal((await scorch(directional, settings, directionalPriors)).text, directional)
})

test('clause-level gestures trim cleanly and keep shared-subject coordinators intact', async () => {
  clearSnowballCache()
  const history = Array(3).fill('Her thumb rubs slow circles into your crown.')
  const independent =
    'Her thumb rubs slow circles into your crown, and the only thing that reaches you is deep pressure.'
  assert.equal(
    (await scorch(independent, settings, history)).text,
    'And the only thing that reaches you is deep pressure.',
  )
  const shared = 'Her thumb rubs slow circles into your crown and keeps going.'
  assert.equal((await scorch(shared, settings, history)).text, shared)
})

test('snowball radar matches irregular nouns and verbs through lemma forms', async () => {
  clearSnowballCache()
  const teethPriors = ['Her teeth clench in the cold.', 'His teeth clench at the sound.']
  const teethText = 'The door closes. His teeth clench. The kettle clicks.'
  assert.equal(
    (await scorch(teethText, settings, teethPriors)).text,
    'The door closes. The kettle clicks.',
  )

  clearSnowballCache()
  const hangPriors = [
    'Silence hung over the room.',
    'Silence hung between them.',
    'Silence hung heavy.',
  ]
  const hangText = 'The door closes. Silence hung. The kettle clicks.'
  assert.equal(
    (await scorch(hangText, settings, hangPriors)).text,
    'The door closes. The kettle clicks.',
  )
})

test('narration prefilter requires two content tokens matched in the same prior or swipe', async () => {
  const text = 'The train stopped at the station.'
  const ranges = sentences(text)
  const { pieces } = await analyzeSentences(text, ranges, { structural: false })
  assert.deepEqual(
    narrationNeedingParse(
      [0],
      ranges,
      pieces,
      ['The train arrived.', 'The train advanced.', 'The kettle stopped.', 'The station glowed.'],
      [],
    ),
    [],
  )
  assert.deepEqual(
    narrationNeedingParse(
      [0],
      ranges,
      pieces,
      ['The train stopped early.', 'The train stopped late.'],
      [],
    ),
    [0],
  )

  const cognate = 'Her breath breathed shallow.'
  const cognateRanges = sentences(cognate)
  const cognateTagged = await analyzeSentences(cognate, cognateRanges, { structural: false })
  assert.deepEqual(
    narrationNeedingParse(
      [0],
      cognateRanges,
      cognateTagged.pieces,
      ['Her breath breathed.', 'His breath breathed.'],
      [],
    ),
    [0],
  )
})

test('snowball evidence warms only sentences matched by pairs with two votes', async () => {
  clearSnowballCache()
  /**
   * @param {string} head
   * @param {string} dep
   * @returns {import('../../src/scorch/snowball.js').SnowballTriple}
   */
  const triple = (head, dep) => ({
    key: `nsubj:${head}|${dep}`,
    kind: 'clause',
    head,
    deprel: 'nsubj',
    dep,
    weight: 1,
    anatomy: false,
    headIdx: 0,
    depIdx: 0,
    clauseRootIdx: 0,
    start: 0,
    end: 0,
    safeTrim: true,
  })
  const active = triple('thumb', 'circle')
  const inactive = triple('kettle', 'click')
  /** @type {string[][]} */
  const calls = []
  /**
   * @param {string[]} texts
   * @returns {Promise<import('../../src/core/types.js').UdToken[][]>}
   */
  const udParse = (texts) => {
    calls.push(texts)
    return Promise.resolve(texts.map(() => []))
  }
  await collectSnowballEvidence({
    currentTriples: [active, inactive],
    priors: ['Her thumb traces a circle.', 'His thumb draws a circle.', 'The kettle clicks.'],
    alternateSwipes: [],
    userExclusions: [],
    udParse,
  })
  assert.deepEqual(calls, [['Her thumb traces a circle.', 'His thumb draws a circle.']])

  clearSnowballCache()
  calls.length = 0
  await collectSnowballEvidence({
    currentTriples: [active],
    priors: ['Her thumb traces a circle.'],
    alternateSwipes: [],
    userExclusions: [],
    udParse,
  })
  assert.equal(calls.length, 0)

  clearSnowballCache()
  calls.length = 0
  await collectSnowballEvidence({
    currentTriples: [active],
    priors: [],
    alternateSwipes: ['Her thumb pressed a circle.', 'His thumb drew a circle.'],
    userExclusions: [],
    udParse,
  })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].length, 2)
})

test('dialogue, opaque tags, user exclusions, switches, and typed ignores protect snowball hits', async () => {
  clearSnowballCache()
  const priors = [
    'His thumb traces idle circles.',
    'Her thumb traced slow circles.',
    'His thumb tracing absent circles.',
  ]
  const text = 'The train stopped. Her thumb traced small circles. The doors opened.'
  for (const protectedBeat of [
    '“Her thumb traced small circles.”',
    '<hud>Her thumb traced small circles.</hud>',
  ]) {
    const wrapped = `The train stopped. ${protectedBeat} The doors opened.`
    assert.equal(
      (await scorch(wrapped, { ...settings, opaqueTags: ['hud'] }, priors)).text,
      wrapped,
    )
  }
  for (const user of ['I watch his thumb trace idle circles.', '“My thumb traced slow circles.”']) {
    assert.equal((await scorch(text, { ...settings, ticExclusions: [user] }, priors)).text, text)
  }
  for (const overrides of [
    { useDefaultWords: false },
    { packBody: false },
    { ignoredKeys: ['word:thumb'] },
    { ignoredKeys: ['lemma:V:trace'] },
    { ignoredKeys: ['pattern:/small circles/iu'] },
    { ignoredKeys: ['trope:snowball'] },
  ]) {
    assert.equal((await scorch(text, { ...settings, ...overrides }, priors)).text, text)
  }
})

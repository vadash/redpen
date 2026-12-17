import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULTS, redpen } from '../../src/cut/cut.js'
import { clearSnowballCache } from '../../src/scorch/snowball.js'
import { assertSpanInvariant, batchedScorer, scorer } from '../scorer.js'

const SETTINGS = { ...DEFAULTS, useDefaultWords: true, customWords: '' }

test('two-key gating spares clean dialogue even at 0.999 neural probability', async () => {
  /** @type {[string, string[]][]} */
  const cases = [
    [
      'She checked her watch. "Did you grab the cinnamon, or do we need to stop at the market?"',
      ['Did you grab the cinnamon, or do we need to stop at the market'],
    ],
    [
      'He leaned against the hood. "Let us fill up before the bridge, because the station on the other side charges double."',
      ['because the station on the other side charges double'],
    ],
    ['She crossed her arms. "I am not going to that party, and I mean it."', ['and I mean it']],
    [
      'He took the keys. "No, I am driving this time, because you have been awake since dawn."',
      ['because you have been awake since dawn'],
    ],
    [
      'She pulled the bag back. "Do not touch my bag without asking."',
      ['Do not touch my bag without asking'],
    ],
    [
      'He glanced at the clock. "Meet me at five with two tickets, I only have five minutes."',
      ['Meet me at five with two tickets, I only have five minutes'],
    ],
    [
      'She looked out at the rain. "Not today, maybe tomorrow if the storm clears."',
      ['Not today, maybe tomorrow if the storm clears'],
    ],
    ['She shook her head. "That doesn\'t count."', ["That doesn't count"]],
    [
      'She exhaled slowly. "If it did count, it would be because the other two let me go, and that one doesn\'t."',
      ["If it did count, it would be because the other two let me go, and that one doesn't"],
    ],
    [
      'She pointed at the closet. "Wear the good shirt or I\'m picking you a worse one."',
      ["Wear the good shirt or I'm picking you a worse one"],
    ],
    ['He glanced at the text. "im doing rounds in 45."', ['im doing rounds in 45']],
    [
      "She frowned at him. \"You're twenty-five, I'm eighteen, that's seven years.\"",
      ["You're twenty-five, I'm eighteen, that's seven years"],
    ],
    [
      'She whispered into his collar. "I wanted you to catch me. Once. Just once."',
      ['Once', 'Just once'],
    ],
  ]
  for (const [text, hot] of cases) {
    const res = await redpen(text, scorer(hot, 0.999), SETTINGS)
    assert.equal(res.text, text, text)
    assert.equal(res.cuts.length, 0, text)
  }
})

test('two-key gating spares dialogue with Key-2 prior when neural score sits below dialogueThreshold', async () => {
  const text = 'He set the kettle down. "You stare at me like a storm about to break."'
  const res = await redpen(text, scorer(['like a storm about to break'], 0.72), SETTINGS)
  assert.equal(res.text, text)
  assert.equal(res.cuts.length, 0)
})

test('two-key fusion cuts a detachable trailing legal/commentary clause inside a quote while preserving clean dialogue', async () => {
  const text =
    'He paused at the doorway. "You do not have my permission, and my ruling stands without appeal."'
  const res = await redpen(text, scorer(['and my ruling stands without appeal'], 0.94), SETTINGS)
  assert.equal(res.text, 'He paused at the doorway. "You do not have my permission."')
  assertSpanInvariant(text, res.cuts)
  assert.ok(res.cuts.some((cut) => cut.why?.hits.some((h) => h.entry === 'trope:dialogue-slop')))
})

test('two-key fusion handles markdown emphasis inside hot dialogue clauses without breaking offsets', async () => {
  const text =
    'He paused at the doorway. "You do not have my permission — and my *verdict* stands without appeal."'
  const res = await redpen(text, scorer(['and my  verdict  stands without appeal'], 0.95), SETTINGS)
  assert.equal(res.text, 'He paused at the doorway. "You do not have my permission."')
  assertSpanInvariant(text, res.cuts)
})

test('two-key fusion cuts a melodrama simile clause at the UD subtree boundary and keeps the clean lead', async () => {
  const text = 'He set the kettle down. "You look at me like a debt you are about to collect."'
  const res = await redpen(text, scorer(['like a debt you are about to collect'], 0.95), SETTINGS)
  assert.equal(res.text, 'He set the kettle down. "You look at me."')
  assertSpanInvariant(text, res.cuts)
})

test('two-key fusion cuts a whole slop sentence inside a multi-sentence quote while keeping the clean sentence', async () => {
  const text = 'She grabbed her keys. "Meet me by the east gate. Not a threat, a promise."'
  const res = await redpen(text, scorer(['Not a threat, a promise'], 0.97), SETTINGS)
  assert.equal(res.text, 'She grabbed her keys. "Meet me by the east gate."')
  assertSpanInvariant(text, res.cuts)
})

test('two-key fusion cuts a novel spoken snowball tic via inactive-swipe consensus (>= 2 swipes) on turn 1', async () => {
  clearSnowballCache()
  const text = 'She leaned on the doorframe. "Look at you, playing the wounded martyr."'
  const swipes = [
    'He laughed softly. "Look at you, playing the wounded martyr again."',
    'She tilted her head. "Stop playing the wounded martyr right now."',
  ]
  const res = await redpen(
    text,
    scorer(['playing the wounded martyr'], 0.92),
    { ...SETTINGS, alternateSwipes: swipes },
    [],
  )
  assert.equal(res.text, 'She leaned on the doorframe. "Look at you."')
  assertSpanInvariant(text, res.cuts)
  const hit = res.cuts[0]?.why?.hits.find((h) => h.entry === 'trope:dialogue-slop')
  assert.equal(hit?.repeatSwipes, 2)
})

test('two-key fusion cuts a repeated spoken tic across 2 prior replies and respects user exclusions', async () => {
  clearSnowballCache()
  const text = 'He leaned over the table. "You always stage a dramatic exit when cornered."'
  const priors = [
    'She muttered. "You always stage a dramatic exit."',
    'He sighed. "Please do not stage a dramatic exit tonight."',
  ]
  const cut = await redpen(
    text,
    scorer(['You always stage a dramatic exit when cornered'], 0.93),
    SETTINGS,
    priors,
  )
  assert.equal(cut.text, 'He leaned over the table.')
  assertSpanInvariant(text, cut.cuts)

  const protectedByUser = await redpen(
    text,
    scorer(['You always stage a dramatic exit when cornered'], 0.93),
    { ...SETTINGS, ticExclusions: ['Do not stage a dramatic exit on me.'] },
    priors,
  )
  assert.equal(protectedByUser.text, text)
})

test('two-key fusion respects pack toggles, ignoredKeys, threshold, and chatBodies', async () => {
  const text = 'He set the kettle down. "You stare at me like a storm about to break."'
  const hot = ['like a storm about to break']
  const cut = await redpen(text, scorer(hot, 0.95), SETTINGS)
  assert.equal(cut.text, 'He set the kettle down. "You stare at me."')

  const offPacks = await redpen(text, scorer(hot, 0.95), {
    ...SETTINGS,
    packMelodrama: false,
  })
  assert.equal(offPacks.text, text)

  const ignoredTrope = await redpen(text, scorer(hot, 0.95), {
    ...SETTINGS,
    ignoredKeys: ['trope:dialogue-slop'],
  })
  assert.equal(ignoredTrope.text, text)

  const ignoredWord = await redpen(text, scorer(hot, 0.95), {
    ...SETTINGS,
    ignoredKeys: ['word:storm'],
  })
  assert.equal(ignoredWord.text, text)

  const highThreshold = await redpen(text, scorer(hot, 0.88), {
    ...SETTINGS,
    threshold: 0.99,
  })
  assert.equal(highThreshold.text, text)

  const chat =
    'viewer_1: "You stare at me like a storm about to break."\nviewer_2: Keep moving.\nviewer_1: All good.\n\nHe turns away.'
  const chatRes = await redpen(chat, scorer(hot, 0.95), SETTINGS)
  assert.equal(chatRes.text, chat)
})

test('narration and quoted dialogue share one pass-1 ONNX batch call without extra lone calls', async () => {
  const text = 'He set the kettle down. "You look at me like a debt you are about to collect."'
  const score = batchedScorer(['like a debt you are about to collect'], 0.95)
  const res = await redpen(text, score, SETTINGS)
  assert.equal(res.text, 'He set the kettle down. "You look at me."')
  assert.equal(score.calls.batch.length, 1)
  assert.equal(score.calls.lone.length, 0)
  assert.ok(score.calls.batch[0].includes('He set the kettle down.'))
  assert.ok(score.calls.batch[0].includes('You look at me like a debt you are about to collect.'))
})

test('anti-empty invariant and tag safety hold when dialogue fusion targets a tagged sole quote', async () => {
  const sole = '<em>"You look at me like a debt you are about to collect."</em>'
  const soleRes = await redpen(
    sole,
    scorer(['You look at me like a debt you are about to collect'], 0.96),
    SETTINGS,
  )
  assert.equal(soleRes.text, '<em>"You look at me."</em>')
  assertSpanInvariant(sole, soleRes.cuts)

  const soleWhole = '<em>"Not a threat, a promise."</em>'
  const wholeRes = await redpen(soleWhole, scorer(['Not a threat, a promise'], 0.99), SETTINGS)
  assert.equal(wholeRes.text, soleWhole)
})

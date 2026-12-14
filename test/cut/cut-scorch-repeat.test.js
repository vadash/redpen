import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULTS, redpen } from '../../src/cut/cut.js'
import { patternKey } from '../../src/core/ignore-store.js'
import { BODY_PATTERNS } from '../../src/lists/list-body.js'
import { scorer } from '../scorer.js'

/** @type {import('../../src/core/types.js').Settings} */
const gateSettings = {
  ...DEFAULTS,
  useDefaultWords: true,
  customWords: '',
  opaqueTags: [],
  packClerical: false,
  packLegal: false,
  packCounting: false,
  packQuips: false,
  packMelodrama: false,
  packBody: true,
  packErotica: false,
}

const gatedRun = (text, priors, settings = gateSettings) =>
  redpen(text, scorer([]), settings, priors)

const metEyes = 'He nods there. She met his eyes across the room. She sits down.'

const metKept = 'He nods there. She sits down.'

test('repeat-gated body entry passes without priors and cuts with one prior hit', async () => {
  assert.equal((await gatedRun(metEyes, [])).text, metEyes)
  assert.equal((await gatedRun(metEyes, undefined)).text, metEyes)
  const prior = 'He held a steady gaze. She met his eyes across the room once before.'
  const result = await gatedRun(metEyes, [prior])
  assert.equal(result.text, metKept)
  const hit = result.cuts[0]?.why?.hits?.find((entry) => entry.text.includes('met his eyes'))
  assert.ok(hit, 'expected a met his eyes hit')
  assert.equal(hit.repeatFrom, 0)
})

test('a first-hit breath tic opens the gate for a different breath disruption', async () => {
  const herPrior = 'She met her eyes across the room once before.'
  const hisPrior = 'He met his eyes across the room once before.'
  assert.equal((await gatedRun(metEyes, [herPrior])).text, metKept)
  assert.equal((await gatedRun(metEyes, [herPrior, hisPrior])).text, metKept)
  const caught = 'He nods there. Her breath caught in her throat. She sits down.'
  const hitchedPrior = 'His breath hitched when the phone rang twice.'
  assert.equal((await gatedRun(caught, [])).text, caught)
  const result = await gatedRun(caught, ['He opened the door.', hitchedPrior])
  assert.equal(result.text, metKept)
  assert.equal(result.cuts[0].why?.hits[0].repeatFrom, 1)
  const caughtPrior = 'Her breath caught at the sound of the bell.'
  assert.equal((await gatedRun(caught, [caughtPrior])).text, metKept)
})

test('repeat gate opens across tense and frame variants of one entry', async () => {
  const melodrama = { ...gateSettings, packBody: false, packMelodrama: true }
  const little =
    'He nods there. Little does she know, the messenger had arrived today. She sits down.'
  assert.equal(
    (await gatedRun(little, ['Little did she know, the messenger had left earlier.'], melodrama))
      .text,
    'He nods there. She sits down.',
  )
  const whether = 'He nods there. She went whether she wanted it or not today. She sits down.'
  assert.equal(
    (await gatedRun(whether, ['She stayed whether she liked it or not back then.'], melodrama))
      .text,
    'He nods there. She sits down.',
  )
  const shake =
    "He nods there. She can't shake the feeling that something was wrong today. She sits down."
  assert.equal(
    (
      await gatedRun(
        shake,
        ["She couldn't shake the feeling that something was off then."],
        melodrama,
      )
    ).text,
    'He nods there. She sits down.',
  )
})

test('same-reply repeats keep the first beat and have no prior message index', async () => {
  const twice =
    'He nods there. She met his eyes across the room. He met his eyes back. She sits down.'
  const result = await gatedRun(twice, [])
  assert.equal(result.text, metEyes)
  const hit = result.cuts[0].why?.hits[0]
  assert.ok(hit)
  assert.equal(hit.repeatFrom, undefined)
  assert.equal(hit.repeatInReply, true)
  assert.equal(hit.text, 'He met his eyes')
  const fiveClean = [
    'He lifted the cup slowly.',
    'She folded the letter once.',
    'He opened the gate wide.',
    'She poured the tea quietly.',
    'He set the book down flat.',
  ]
  assert.equal((await gatedRun(metEyes, fiveClean)).text, metEyes)
})

for (const [prior, current] of [
  ['Her breathing stuttered.', 'He forgot how to breathe.'],
  ['A sharp inhale caught in his throat.', 'Her breath snagged.'],
  ['His jaw clenched.', 'She ground her teeth.'],
  ['A muscle jumped in his jaw.', 'Her teeth ground together.'],
  ['She met his gaze.', 'His gaze flicked up.'],
  ['She locked eyes with him.', 'Her eyes darted to the clock.'],
  ['His knuckles whitened.', 'Her grip tightened.'],
  ['Her fingers curled.', 'His fingers flexed.'],
  ['She opened her mouth.', 'His words died in his throat.'],
  ['She started to speak.', 'He thought better of it.'],
  ['She was lost for words.', 'He started to speak.'],
  ['Her voice dropped.', 'His voice went quiet.'],
  ['His voice came out rough.', 'Her voice lowered.'],
  ['She paused for a beat.', 'He paused for a long second.'],
  ['He paused briefly.', 'She waited for a moment.'],
  ['She smiled despite herself.', 'He moved against his will.'],
]) {
  test(`repeat family links ${prior} with ${current}`, async () => {
    const settings = { ...gateSettings, packMelodrama: true }
    const text = `He nods there. ${current} She sits down.`
    assert.equal((await gatedRun(text, [], settings)).text, text)
    assert.equal((await gatedRun(text, [prior], settings)).text, metKept)
  })
}

test('nested hits count once and later family members follow source order', async () => {
  const text = 'Her breath caught. He forgot how to breathe. His breath snagged. She sat down.'
  assert.equal((await gatedRun(text)).text, 'Her breath caught. She sat down.')
})

test('same-reply repeats across word and lemma forms keep the first surface', async () => {
  const settings = { ...gateSettings, packBody: false, packErotica: true }
  const text = 'Her ministration eased his pain. His ministrations eased her pain. She sat down.'
  assert.equal(
    (await gatedRun(text, [], settings)).text,
    'Her ministration eased his pain. She sat down.',
  )
})

test('ignored and opaque beats cannot open a gate in the same reply', async () => {
  const settings = {
    ...gateSettings,
    ignoredKeys: ['word:She met his gaze'],
    opaqueTags: ['hud'],
    scorchOpaque: false,
  }
  const text = 'She met his gaze. <hud>His gaze flicked up.</hud> Her eyes darted away.'
  assert.equal((await gatedRun(text, [], settings)).text, text)
})

test('clerical entries and custom words cut on first hit without priors', async () => {
  const clerical = {
    ...gateSettings,
    packBody: false,
    packClerical: true,
  }
  const ledger = 'He nods there. He kept the ledger at the counter today. She sits down.'
  assert.equal((await gatedRun(ledger, [], clerical)).text, 'He nods there. She sits down.')
  const custom = {
    ...gateSettings,
    useDefaultWords: false,
    packBody: false,
    customWords: 'met his eyes',
  }
  assert.equal((await gatedRun(metEyes, [], custom)).text, metKept)
})

test('an ignored repeat-gated entry does not cut; unignoring keeps textual priors counting', async () => {
  const entry = BODY_PATTERNS.find((candidate) => candidate.includes('meet|meets|met'))
  assert.ok(entry)
  const ignored = {
    ...gateSettings,
    ignoredKeys: [patternKey(entry)],
  }
  const priorText = 'She met her eyes across the room once before.'
  const prior = [priorText, priorText]
  assert.equal((await gatedRun(metEyes, prior, ignored)).text, metEyes)
  assert.equal((await gatedRun(metEyes, prior)).text, metKept)
})

test('a multi-word word ignore spares only the hit in its own sentence', async () => {
  const base = {
    ...gateSettings,
    useDefaultWords: false,
    packBody: false,
    customWords: 'court',
  }
  const ignored = { ...base, ignoredKeys: ['word:At a food court.'] }
  const text = 'He nods there. At a food court.'
  assert.equal((await redpen(text, scorer([]), ignored)).text, text)
  const mixed = 'At a food court. She waits at the court.'
  const result = await redpen(mixed, scorer([]), ignored)
  assert.equal(result.text.startsWith('At a food court.'), true)
  assert.equal(result.text.includes('She waits'), false)
})

test('a pattern ignore judges the containing sentence', async () => {
  const settings = {
    ...gateSettings,
    useDefaultWords: false,
    packBody: false,
    customWords: 'court',
    ignoredKeys: [patternKey(String.raw`/At a food court\./`)],
  }
  const text = 'He nods there. At a food court.'
  assert.equal((await redpen(text, scorer([]), settings)).text, text)
})

test('knuckles and goldfish tropes are first-hit; indictment is first-hit', async () => {
  const knuckles = 'He nods there. His knuckles turned white around the cup. She sits down.'
  assert.equal((await gatedRun(knuckles, [])).text, metKept)
  const goldfish = 'He nods there. Her mouth opens, then closes, then opens again. She sits down.'
  assert.equal((await gatedRun(goldfish, [])).text, metKept)
  const legal = { ...gateSettings, packBody: false, packLegal: true }
  const indictment =
    'He nods there. You left the key, on the counter, before noon, at dawn. She sits down.'
  assert.equal((await gatedRun(indictment, [], legal)).text, metKept)
})

test('repeat gate counts lemma variants across singular and plural surfaces', async () => {
  const erotica = {
    ...gateSettings,
    packBody: false,
    packErotica: true,
  }
  const singular = 'He nods there. Her ministration eased his pain today today. She sits down.'
  const plural = 'He nods there. His ministrations eased her pain today today. She sits down.'
  const singularPrior = 'Her ministration eased his pain back then today.'
  const pluralPrior = 'His ministrations eased her pain back then today.'
  assert.equal(
    (await gatedRun(singular, [pluralPrior], erotica)).text.includes('ministration'),
    false,
  )
  assert.equal(
    (await gatedRun(plural, [singularPrior], erotica)).text.includes('ministrations'),
    false,
  )
})

test('repeat gate boundary: noun ravishes produces no hit, so it cannot count as a prior because its noun lemma misses the verb entry', async () => {
  const erotica = {
    ...gateSettings,
    packBody: false,
    packErotica: true,
  }
  const current = 'He nods there. She felt ravished by the song today today. She sits down.'
  const nounPrior = 'The ravishes of the storm showed back then today.'
  assert.equal((await gatedRun(current, [nounPrior], erotica)).text, current)
  const exactPrior = 'She felt ravished by the hymn back then today.'
  assert.notEqual((await gatedRun(current, [exactPrior], erotica)).text, current)
})

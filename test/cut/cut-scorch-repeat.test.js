import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULTS, redpen } from '../../src/cut/cut.js'
import { patternKey } from '../../src/core/ignore-store.js'
import { BODY_PATTERNS } from '../../src/lists/list-body.js'
import { scorer } from '../scorer.js'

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

test('repeat gate groups variants inside one entry, not distinct entries', async () => {
  const herPrior = 'She met her eyes across the room once before.'
  const hisPrior = 'He met his eyes across the room once before.'
  assert.equal((await gatedRun(metEyes, [herPrior])).text, metKept)
  assert.equal((await gatedRun(metEyes, [herPrior, hisPrior])).text, metKept)
  const caught = 'He nods there. Her breath caught in her throat. She sits down.'
  const hitchedPrior = 'His breath hitched when the phone rang twice.'
  assert.equal((await gatedRun(caught, [hitchedPrior, hitchedPrior])).text, caught)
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

test('repeats inside the current reply alone never open the gate', async () => {
  const twice =
    'He nods there. She met his eyes across the room. He met his eyes back. She sits down.'
  assert.equal((await gatedRun(twice, [])).text, twice)
  const fiveClean = [
    'He lifted the cup slowly.',
    'She folded the letter once.',
    'He opened the gate wide.',
    'She poured the tea quietly.',
    'He set the book down flat.',
  ]
  assert.equal((await gatedRun(metEyes, fiveClean)).text, metEyes)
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

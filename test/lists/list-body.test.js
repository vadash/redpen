// Body integration tests retain repeat-gate and cut-boundary coverage.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULTS, redpen } from '../../src/cut/cut.js'
import { assertSpanInvariant, scorer } from '../scorer.js'
import { packCases, readCaseRows } from './harness.js'

const CARRIER = 'He nods slowly.'

const BODY_ONLY = {
  ...DEFAULTS,
  useDefaultWords: true,
  packClerical: false,
  packLegal: false,
  packCounting: false,
  packQuips: false,
  packMelodrama: false,
  packBody: true,
  packErotica: false,
  customWords: '',
}

const runBodyWithPriors = (text, priors) => redpen(text, scorer([]), BODY_ONLY, priors)
const runBody = (text) => runBodyWithPriors(text, [text, text])

const rows = readCaseRows('body', { patterns: 3, extra: 3 })

test('gaze blocking verbs do not share repeat gate with gaze tics', async () => {
  const text = `${CARRIER} Her eyes drop to the tent.`
  const prior = `${CARRIER} Her gaze flicks down to the door.`
  assert.equal((await runBodyWithPriors(text, [prior])).text, text)
})

test('ordinary chest movement does not share repeat gate with chest heaves', async () => {
  const prior = `${CARRIER} Her chest heaves under him.`
  for (const sentence of [
    'Her chest tightened at the sound.',
    'Her chest rises and falls under him.',
  ]) {
    const text = `${CARRIER} ${sentence}`
    assert.equal((await runBodyWithPriors(text, [prior])).text, text)
  }
})

test('body plain word cuts: nail-biting', async () => {
  const text = `${CARRIER} His nail-biting habit annoyed every teacher.`
  const result = await runBody(text)
  assert.notEqual(result.text, text)
  assert.ok(!result.text.toLowerCase().includes('nail-biting'), result.text)
  assert.ok(
    result.cuts.some((cut) =>
      (cut.why?.hits ?? []).some(
        (hit) => hit.source === 'word' && hit.text.toLowerCase() === 'nail-biting',
      ),
    ),
    'no word hit for nail-biting',
  )
  assertSpanInvariant(text, result.cuts)
})

test('bare sternum does not cut', async () => {
  const text = `${CARRIER} A dull ache pressed right behind his sternum.`
  assert.deepEqual(await runBody(text), { text, cuts: [], spans: [], failed: false })
})

test('body finger tics need a slop target', async () => {
  const text = `${CARRIER} Your fingers curl up inside her and find the swollen spot through the wall.`
  assert.deepEqual(await runBody(text), { text, cuts: [], spans: [], failed: false })
})

test('knuckles turned dead white cuts', async () => {
  const text = `${CARRIER} His knuckles turned dead white around the cup.`
  const result = await runBody(text)
  assert.notEqual(result.text, text)
  assert.ok(!result.text.toLowerCase().includes('knuckles turned dead white'), result.text)
})

test('structural goldfish sentence cuts', async () => {
  const text = 'He nods there. Her mouth opens, then closes, then opens again. She sits down.'
  const result = await runBody(text)
  assert.equal(result.text, 'He nods there. She sits down.')
  assertSpanInvariant(text, result.cuts)
})

test('bare spine sentence does not cut', async () => {
  const text = `${CARRIER} The spine of the book was cracked and loose.`
  assert.deepEqual(await runBody(text), { text, cuts: [], spans: [], failed: false })
})

test('ordinary action with a body part does not cut', async () => {
  const text = `${CARRIER} She lifted her hand and waved at the driver.`
  assert.deepEqual(await runBody(text), { text, cuts: [], spans: [], failed: false })
})

test('packBody off spares a body sentence', async () => {
  const text = `${CARRIER} Her eyes went wide as the glass shattered.`
  const result = await redpen(text, scorer([]), { ...BODY_ONLY, packBody: false })
  assert.equal(result.text, text)
})

test('a trailing lip-bite clause cuts only its comma clause', async () => {
  const text = `${CARRIER} Her back arches deeper, tits pressing into your squeezing palms, and she bites her lip with a practiced little giggle.`
  const result = await runBody(text)
  assert.equal(
    result.text,
    `${CARRIER} Her back arches deeper, tits pressing into your squeezing palms.`,
  )
  assertSpanInvariant(text, result.cuts)
})

test('an emphasis-led comma clause trims instead of taking the lead', async () => {
  const text = `${CARRIER} *palms*, and her knuckles turned white on the table today now.`
  const result = await runBody(text)
  assert.equal(result.text, `${CARRIER} *palms*.`)
  assertSpanInvariant(text, result.cuts)
})

test('an emphasis-led breath clause captures its comma', async () => {
  const text = `${CARRIER} *sigh*, and her breath hitches in her chest today now.`
  const result = await runBody(text)
  assert.equal(result.text, `${CARRIER} *sigh*.`)
  assert.equal(result.cuts[0]?.why?.hits?.[0]?.text, ', and her breath hitches')
  assertSpanInvariant(text, result.cuts)
})

test('a quoted comma clause with a coordinator keeps the quote', async () => {
  const text = `${CARRIER} "I told you the truth," and she bites her lip.`
  const result = await runBody(text)
  assert.equal(result.text, `${CARRIER} "I told you the truth".`)
  assertSpanInvariant(text, result.cuts)
})

test('first and second person lip bites cut unless the sentence carries another event', async () => {
  for (const lead of ['I bit my lip', 'You bit your lip']) {
    const text = `${CARRIER} ${lead}.`
    const result = await runBodyWithPriors(text, [])
    assert.equal(result.text, CARRIER)
    assertSpanInvariant(text, result.cuts)
    const mixed = `${CARRIER} ${lead} as the letter ended today now.`
    assert.equal((await runBodyWithPriors(mixed, [])).text, mixed)
  }
})

test('breath hitches cuts on first hit without priors', async () => {
  const text = `${CARRIER} Her breath hitches in her chest today.`
  const gated = await redpen(text, scorer([]), BODY_ONLY, [])
  assert.equal(gated.text.includes('breath hitches'), false)
})

test('empty reactions and pauses cut on first sight', async () => {
  for (const line of [
    'Her whole face changes.',
    'Her entire body does something complicated.',
    'His whole body did several things at once.',
    'His expression did something complicated.',
    'Her whole face rearranges.',
    'Her whole face doing several things at once.',
    'The phone on the box catches her whole face doing several things at once.',
    'Several things happen across her face at once.',
    'Something complicated crosses her face.',
    'Her face goes through three different emotions.',
    'A beat.',
  ]) {
    assert.equal(
      (await runBodyWithPriors(`${CARRIER} ${line} She left.`, [])).text,
      `${CARRIER} She left.`,
      line,
    )
  }
  for (const line of [
    'Her whole face changes color.',
    'He missed a beat.',
    'Her face rearranges into a grin.',
    'Her whole body blocked the door.',
  ]) {
    const text = `${CARRIER} ${line}`
    assert.equal((await runBody(text)).text, text, line)
  }
  const trailing =
    'Her whole face does something complicated, delight and panic fighting for the front spot, and she sets the food down so she can point at you properly.'
  assert.equal(
    (await runBodyWithPriors(`${CARRIER} ${trailing} She left.`, [])).text,
    `${CARRIER} She sets the food down so she can point at you properly. She left.`,
  )
})

test('a dangling chest modifier keeps even a short action', async () => {
  const text = 'She runs, chest heaving. He follows.'
  assert.equal((await runBodyWithPriors(text, [])).text, 'She runs. He follows.')
})

test('repeated whole-body intensifiers keep actions and precise reactions', async () => {
  const prior = 'His entire body stiffens.'
  const text = 'She checks the receipt and her whole face sours.'
  assert.equal((await runBodyWithPriors(text, [])).text, text)
  assert.equal(
    (await runBodyWithPriors(text, [prior])).text,
    'She checks the receipt and her face sours.',
  )
  const specific = 'Her whole face turns bright orange. His entire body blocks the exit.'
  assert.equal((await runBodyWithPriors(specific, [prior])).text, specific)
})

test('repeated once, twice cadence keeps the action and meaningful counts', async () => {
  const prior = 'She nods once, twice.'
  const text = 'He blinks once, twice. She waits.'
  assert.equal((await runBodyWithPriors(text, [])).text, text)
  assert.equal((await runBodyWithPriors(text, [prior])).text, 'He blinks. She waits.')
  for (const line of [
    'He knocks once, twice.',
    'She blinks once, twice, then three times.',
    'He taps once, twice to signal danger.',
  ]) {
    assert.equal((await runBodyWithPriors(line, [prior])).text, line)
  }
})

test('vocalization frames keep new events and their consequences', async () => {
  const text = 'The squeal that comes out of her could strip wallpaper. He waits.'
  assert.equal(
    (await runBodyWithPriors(text, [])).text,
    'The squeal could strip wallpaper. He waits.',
  )
  for (const line of [
    'The scream that comes out of her wakes the baby.',
    'The key that comes out of her pocket is brass.',
    'The noise she makes alerts the guard.',
  ]) {
    const novel = `${CARRIER} ${line}`
    assert.equal((await runBody(novel)).text, novel, line)
  }
})

test('precise trims respect body settings, ignores and protected ranges', async () => {
  const text = 'She runs, chest heaving. He follows.'
  const [hit] = (await runBodyWithPriors(text, [])).cuts[0].why?.hits ?? []
  assert.ok(hit?.entry)
  assert.equal(
    (await redpen(text, scorer([]), { ...BODY_ONLY, ignoredKeys: [hit.entry] })).text,
    text,
  )
  assert.equal((await redpen(text, scorer([]), { ...BODY_ONLY, packBody: false })).text, text)
  for (const line of [
    '<div>She runs, chest heaving.</div>',
    'Her whole <b>face</b> changes.',
    '“A” beat.',
    'The squeal that comes <i>out</i> of her could strip wallpaper.',
  ]) {
    const protectedText = `${CARRIER} ${line}`
    assert.equal((await runBody(protectedText)).text, protectedText, line)
  }
})

packCases('body', rows)

// Body pack isolated with a cold scorer, so only the scorch lane can cut.
// Each case rides behind a carrier sentence, because a lone falling
// sentence would leave the reply untouched. Anchors must vanish with a
// regex hit, which proves the pattern matched.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULTS, redpen } from '../../src/cut/cut.js'
import { BODY_FIRST_PATTERNS, BODY_PATTERNS } from '../../src/lists/list-body.js'
import { assertSpanInvariant, scorer } from '../scorer.js'
import { patternCases, readCaseRows } from './harness.js'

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

const runSentence = async (sentence) => {
  const text = `${CARRIER} ${sentence}`
  return { text, result: await runBody(text) }
}

test('pattern cases cover every body pattern entry', () => {
  assert.equal(rows.patterns.length, BODY_PATTERNS.length + BODY_FIRST_PATTERNS.length)
  assert.equal(rows.patterns.length, 119)
})

patternCases('body', CARRIER, rows.patterns, runSentence)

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

test('first-person bite-lip tell cuts on first hit without priors', async () => {
  const text = `${CARRIER} I bit my lip as the letter ended today now.`
  const result = await redpen(text, scorer([]), BODY_ONLY, [])
  assert.equal(result.text.includes('bit my lip'), false)
  assertSpanInvariant(text, result.cuts)
})

test('second-person bite-lip tell cuts on first hit without priors', async () => {
  const text = `${CARRIER} You bit your lip as the letter ended today now.`
  const result = await redpen(text, scorer([]), BODY_ONLY, [])
  assert.equal(result.text.includes('bit your lip'), false)
  assertSpanInvariant(text, result.cuts)
})

test('breath hitches cuts on first hit without priors', async () => {
  const text = `${CARRIER} Her breath hitches in her chest today.`
  const gated = await redpen(text, scorer([]), BODY_ONLY, [])
  assert.equal(gated.text.includes('breath hitches'), false)
})

patternCases('body', CARRIER, rows.extra, runSentence, 'extra cuts')

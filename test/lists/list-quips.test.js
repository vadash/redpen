import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULTS, redpen } from '../../src/cut/cut.js'
import { QUIPS_PATTERNS } from '../../src/lists/list-quips.js'
import { scorer } from '../scorer.js'

// Quips pack isolated: every other family pack off, stub scorer cold, so a
// cut here can only come from a QUIPS_PATTERNS entry. One test per entry,
// embedded between keeper sentences (a lone cut sentence would empty the
// reply and revert). Examples are the adjudicated 04-quips.md shapes with
// two replacements, both reported to Main:
// - #4: adjudicated "Most doctors wouldn't even..." — `doctors` is outside
//   the pattern's closed generic set (people|men|women|guys|girls|folks)
//   per the adjudication concretization convention. Replaced with `people`.
// - #42: adjudicated "He didn't look so much angry as disappointed." —
//   lacks the pattern's `not so much` anchor. Replaced with the faithful
//   "He was not so much angry as disappointed."
// Five general-English false positives (comparative `more <word> than`,
// `not one/a single`, bare `everyone else`, `nobody ever`, and the
// `doesn't work like/that way` frame) were deleted in the frequency-gate
// calibration, and the everyday `more like ... than` resemblance
// comparative in the Slice 2 audit. Count test pins the real 53.

const settings = {
  ...DEFAULTS,
  useDefaultWords: true,
  customWords: '',
  opaqueTags: [],
  scorchFallback: 0.35,
  packClerical: false,
  packLegal: false,
  packCounting: false,
  packMelodrama: false,
  packBody: false,
  packErotica: false,
  packQuips: true,
}

const kept = 'He nods there. She sits down.'
const run = async (sentence) => {
  const text = `He nods there. ${sentence} She sits down.`
  // Quips entries are repeat-gated, so the same text as its own prior opens
  // the gate; first-hit entries fire regardless.
  return (await redpen(text, scorer([]), settings, [text])).text
}

/** @type {Array<[string, string]>} */
const cases = [
  ['most people would', 'Most people would just accept that now.'],
  ['anyone else would', 'Anyone else would have called the guards by now.'],
  ["most people wouldn't even", "Most people wouldn't even touch a wound like that."],
  ['for most people, ... is', 'For most people, a warning is enough to make them fold.'],
  ['anybody else would', 'Anybody else would have called the guards by now.'],
  ['anyone in their right mind would', 'Anyone in their right mind would leave before dusk.'],
  ['any sane captain would', 'Any sane captain would turn the ship around.'],
  ['any other thief would', 'Any other thief would have taken the silver and run.'],
  ['not just anyone can', 'Not just anyone can walk past those wards.'],
  ['nobody else would', 'Nobody else would wait three hours in the rain.'],
  ['nobody else ... like you do', 'Nobody else lies like you do.'],
  ['nobody in their right mind', 'Nobody in their right mind drinks from that well.'],
  ['normal people', "Normal people don't keep a dagger under their pillow."],
  ['half the crew here would', 'Half the crew here would sell you out for coin.'],
  ['only you would', 'Only you would apologize to a man holding a gun on you.'],
  ['unlike most lords,', 'Unlike most lords, he rode at the front.'],
  ['people like us don’t', "People like us don't get second chances."],
  ['you have no right to', 'You have no right to read my mail.'],
  ['you have no business', 'You have no business sniffing around the docks.'],
  ["you're in no position to", "You're in no position to make demands."],
  ['who do you think you are to', 'Who do you think you are to tell me how to grieve?'],
  ['who gave you the right to', 'Who gave you the right to burn my books?'],
  ['what gives you the right to', 'What gives you the right to decide her fate?'],
  ['what makes you think', 'What makes you think you can outrun the crown?'],
  ['since when do you', 'Since when do you take orders from mercenaries?'],
  ['how dare you', 'How dare you set foot in this house.'],
  ["you aren't allowed to", "You aren't allowed to quit halfway through."],
  ["it's not your call", "It's not your call to make."],
  ["it's not just fear, it's reverence", "It's not just fear, it's reverence."],
  ["this isn't a rescue, it's a kidnapping", "This isn't a rescue, it's a kidnapping."],
  [
    'less about pride and more about survival',
    'The fight was less about pride and more about survival.',
  ],
  ['not so much angry as', 'He was not so much angry as disappointed.'],
  [
    'nothing like a scholar, everything like a killer',
    'He moved nothing like a scholar, everything like a killer.',
  ],
  [
    'never a request, always an ultimatum',
    'With her, it was never a request, always an ultimatum.',
  ],
  ["you don't get a say", "You don't get a say in this."],
  ['who put you in charge', 'Who put you in charge?'],
  ['nobody asked you', 'Nobody asked you.'],
  ["you wouldn't dare", "You wouldn't dare touch that seal."],
  ["it's not up to you", "It's not up to you."],
  ["you can't decide that", "You can't decide that for her."],
  ['beyond a shadow of a doubt that', 'He knew beyond a shadow of a doubt that she was lying.'],
  ['equal parts butter and rage', 'The sauce was equal parts butter and rage.'],
  ['half sister, half stranger', 'She was half sister, half stranger to him.'],
  ['part soldier, part poet', 'He was part soldier, part poet at heart.'],
  ['battle between duty and desire', 'It was a battle between duty and desire.'],
  ['war between duty and desire', 'A war between duty and desire raged on.'],
  ['tug-of-war between duty and desire', 'A tug-of-war between duty and desire pulled him apart.'],
  [
    'fine line between courage and recklessness',
    'There is a fine line between courage and recklessness.',
  ],
  ['thin line between love and hate', 'There is a thin line between love and hate here.'],
  ['you cant just', '"You can\'t just say that here today."'],
  ['you dont get to', '"You don\'t get to decide that today."'],
  ['heres the thing', '"Here\'s the thing about today now."'],
  ['i havent decided', '"I haven\'t decided on that yet today."'],
]

test('one test case per QUIPS_PATTERNS entry', () => {
  assert.equal(cases.length, QUIPS_PATTERNS.length)
  assert.equal(cases.length, 53)
})

for (const [index, [label, sentence]] of cases.entries()) {
  test(`quips #${index} ${label} cuts`, async () => {
    assert.equal(await run(sentence), kept)
  })
}

test('packQuips off spares a quip sentence', async () => {
  const text = 'He nods there. Most people would just accept that now. She sits down.'
  const result = await redpen(text, scorer([]), { ...settings, packQuips: false })
  assert.equal(result.text, text)
})

test('quote attribution spares natural dialogue', async () => {
  const sentence = '"Enough," she whispered, drawing her cloak tighter.'
  assert.equal(await run(sentence), `He nods there. ${sentence} She sits down.`)
})

test('tight contrast across sentences does not cut (not just)', async () => {
  const sentence = "It's not just fear. It's reverence."
  assert.equal(await run(sentence), `He nods there. ${sentence} She sits down.`)
})

test("tight contrast across sentences does not cut (isn't ... it's)", async () => {
  const sentence = "This isn't a rescue. It's a kidnapping."
  assert.equal(await run(sentence), `He nods there. ${sentence} She sits down.`)
})

test('loose not-just-but without copula anchor does not cut', async () => {
  const sentence = 'Not just fear, but reverence filled him.'
  assert.equal(await run(sentence), `He nods there. ${sentence} She sits down.`)
})

test('everyday resemblance comparative does not cut even with priors', async () => {
  const sentence = 'It was more like a threat than a warning today.'
  assert.equal(await run(sentence), `He nods there. ${sentence} She sits down.`)
})

test('literal predator and prey does not cut even with priors', async () => {
  const sentence = 'In the marsh, predator and prey kept their balance.'
  assert.equal(await run(sentence), `He nods there. ${sentence} She sits down.`)
})

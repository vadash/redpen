import assert from 'node:assert/strict'
import { test } from 'node:test'
import { redpen } from '../../src/cut/cut.js'
import { assertSpanInvariant, scorer } from '../scorer.js'

const enabled = { cleanTrackers: true }

function section(title, body) {
  return `<details><summary>${title}</summary><br>${body}<br></details>`
}

function tracker(body) {
  return `<internal_states><details><summary>INTERNAL STATES (Turn: 4)</summary>${body}</details></internal_states>`
}

function thoughts(line, name = 'Mia') {
  return tracker(section('INTERNAL THOUGHTS', `- <b>${name}</b> | Internal Thoughts: ${line}`))
}

test('thoughts use dialogue rules without model scoring or parsing, and keep the field layout', async () => {
  const text = thoughts("I was. I was going home. That's a new rule. I just made it. It's live.")
  const result = await redpen(text, () => assert.fail('tracker scored'), enabled)
  assertSpanInvariant(text, result.cuts)
  assert.equal(result.text, thoughts('I was going home.'))
})

const filler = 'Okay. Okay. Okay. I left the key upstairs.'
const editorial = "I want him to know. That's the scary part."

test('mid-sentence thought slop takes the sentence when it clears the fallback', async () => {
  const text = thoughts("He's keeping a mental ledger. I left the key upstairs.")
  const result = await redpen(text, scorer([]), enabled)
  assert.equal(result.text, thoughts('I left the key upstairs.'))
  assert.ok(result.cuts.length > 0)
})

test('numbers in prose do not turn thought rows into protected state', async () => {
  const text = thoughts('Okay. Okay. Okay. I left 3 keys upstairs.')
  const result = await redpen(text, scorer([]), enabled)
  assert.equal(result.text, thoughts('I left 3 keys upstairs.'))
})

test('prior thoughts containing quoted dialogue still contribute speaker evidence', async () => {
  const prior = thoughts('She said "nobody else gets this version" and I literally ran.')
  const text = thoughts('I literally ran. You are literally a machine.')
  const result = await redpen(text, scorer([]), enabled, [prior, prior, prior])
  assert.equal(result.text, thoughts('I literally ran. You are a machine.'))
})

test('only the latest snapshot is eligible when tracker cleaning is enabled', async () => {
  const text = `${thoughts(filler)}\n${thoughts(filler)}`
  assert.equal((await redpen(text, scorer([]))).text, text)
  assert.equal(
    (await redpen(text, scorer([]), enabled)).text,
    `${thoughts(filler)}\n${thoughts('I left the key upstairs.')}`,
  )
})

test('editorial endings require a prior thought from the same speaker and section', async () => {
  const text = thoughts(editorial)
  const priors = [
    editorial,
    thoughts(editorial, 'Leo'),
    tracker(section('BONDS', `- Mia | ${editorial}`)),
  ]
  assert.equal((await redpen(text, scorer([]), enabled, priors)).text, text)
  const result = await redpen(text, scorer([]), enabled, [...priors, thoughts(editorial, 'MIA')])
  assert.equal(result.text, thoughts('I want him to know.'))
  assert.equal(result.cuts[0].why?.hits[0].repeatFrom, 3)
})

test('thought modifier allowances use the same speaker across prior replies only', async () => {
  const line = 'I literally ran. You are literally a machine.'
  const text = thoughts(line)
  const prior = thoughts('I literally ran.')
  const other = thoughts('I literally ran.', 'Leo')
  assert.equal((await redpen(text, scorer([]), enabled, [prior, prior, other])).text, text)
  const result = await redpen(text, scorer([]), enabled, [prior, prior, prior])
  assert.equal(result.text, thoughts('I literally ran. You are a machine.'))
})

test('tracker matches never open prose gates, including broad opaque history', async () => {
  const current = 'He nods there. She met his eyes across the room. She sits down.'
  const block = thoughts('She met his eyes across the room.')
  const opts = { ...enabled, scorchOpaque: true, opaqueTags: [] }
  const text = `${block}\n${current}`
  assert.equal((await redpen(text, scorer([]), opts, [block])).text, text)
})

/** @type {[string, Partial<import('../../src/core/types.js').Settings>][]} */
const preserved = [
  ['Okay. Okay. Okay.', {}],
  ["That's a new rule. I just made it. It's live.", {}],
  ['I was. I was going home.', { packMelodrama: false }],
  ['I was. I was going home.', { ignoredKeys: ['word:i was'] }],
  ['Ask me first, that’s the rule now, I just decided.', {}],
  ['I was. <b>I was</b> going home.', {}],
  [editorial, { ignoredKeys: ['word:scary'] }],
  [editorial, { useDefaultWords: false }],
]
for (const [line, settings] of preserved) {
  test(`preserve thought content and user preferences in ${line} ${JSON.stringify(settings)}`, async () => {
    const text = thoughts(line)
    const result = await redpen(text, scorer([]), { ...enabled, ...settings }, [text])
    assert.equal(result.text, text)
  })
}

test('prose cleanup cannot capitalize the first word inside a protected tracker', async () => {
  const block = '<internal_states>locked  status ,, _</internal_states>'
  const text = `She waits. Ledger. ${block}`
  const result = await redpen(text, scorer([]), { ...enabled, scorchOpaque: true })
  assert.equal(result.text, `She waits. ${block}`)
})

test('prior dialogue and inactive prose swipes cannot trigger thought repeats', async () => {
  const line = 'Her breath caught. I left the key upstairs.'
  const text = thoughts(line)
  const opts = { ...enabled, alternateSwipes: [`“${line}”`, `He said, “${line}”`] }
  assert.equal((await redpen(text, scorer([]), opts, [`“${line}”`])).text, text)
  const repeated = await redpen(text, scorer([]), opts, [text])
  assert.equal(repeated.text, thoughts('I left the key upstairs.'))
})

const note = 'Audio recorded, now on file.'
const book = (row) => tracker(section("GM'S NOTEBOOK", row))

test('only approved redundant suffixes trim, leaving punctuation and state intact', async () => {
  const text = tracker(
    section("GM'S NOTEBOOK", `- [T] ${note}\n- [R] ${note}\n- [D] ${note}`) +
      section('QUESTS', '- <b>Side:</b> Active Private tape growing, confessions now on file') +
      section('NPC AGENDAS', `- Mia | Agenda: ${note} | Location: ${note}`),
  )
  const result = await redpen(text, scorer([]), enabled)
  assertSpanInvariant(text, result.cuts)
  assert.equal(
    result.text,
    text
      .replace('[T] Audio recorded, now on file.', '[T] Audio recorded.')
      .replace('confessions now on file', 'confessions')
      .replace('Agenda: Audio recorded, now on file.', 'Agenda: Audio recorded.'),
  )
})

test('clerical suffixes respect switches, ignores and literal state', async () => {
  const text = book(`- [T] ${note}`)
  for (const settings of [{ packClerical: false }, { ignoredKeys: ['word:on file'] }])
    assert.equal((await redpen(text, scorer([]), { ...enabled, ...settings })).text, text)
  const literal = book('- [T] Verdict still withheld. Consent now on file.')
  assert.equal((await redpen(literal, scorer([]), enabled)).text, literal)
})

test('broad opaque cuts still apply elsewhere and preserve unknown and protected tracker layout', async () => {
  const protectedBlock = tracker(
    section('BONDS', '- Mia | Status: open  ledger ,, _   \n- Leo | Locked') +
      section('UNKNOWN', '- Mia | Ledger. Status  confirmed.') +
      section("GM'S NOTEBOOK", `- [T] ${note}\n- [R] Ledger.  ${note}`),
  )
  const text = `She nods. <div>Ledger. We left the room.</div>\n${protectedBlock}`
  const result = await redpen(text, scorer([]), {
    ...enabled,
    scorchOpaque: true,
    customWords: 'ledger',
  })
  assert.ok(result.text.endsWith(protectedBlock.replace(`[T] ${note}`, '[T] Audio recorded.')))
  assert.ok(!result.text.includes('<div>Ledger'))
})

test('model cuts before a tracker leave original cut and span coordinates', async () => {
  const text = `Her breath hitched. She put down the bag.\n${thoughts(filler)}`
  const result = await redpen(text, scorer(['Her breath hitched']), {
    ...enabled,
    maxCutFraction: 1,
  })
  assertSpanInvariant(text, result.cuts)
  assert.equal(result.text, `She put down the bag.\n${thoughts('I left the key upstairs.')}`)
  assert.deepEqual(
    result.spans.map(([a, b]) => text.slice(a, b).trim()),
    ['Her breath hitched.', 'Okay. Okay. Okay.'],
  )
})

test('thoughts apply upgraded stutter, rhetoric and 10-reply speaker-isolated intensifier budgets', async () => {
  const prior = thoughts('He is a whole disaster.')
  const clean = thoughts('Nothing happened today.')
  const extended = [prior, prior, clean, prior, clean, prior, clean, clean, prior]
  const text = thoughts(
    "I'm. Hhh. I'm losing it. He is a whole disaster. That's the format, locked.",
  )
  const result = await redpen(
    text,
    scorer([]),
    { ...enabled, extendedPriors: extended },
    extended.slice(-5),
  )
  assertSpanInvariant(text, result.cuts)
  assert.equal(result.text, thoughts("Hhh. I'm losing it. He is a disaster."))
})

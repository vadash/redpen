import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
// biome-ignore lint/performance/noNamespaceImport: loadScorer takes the transformers namespace object
import * as transformers from '@huggingface/transformers'
import { DEFAULTS, redpen } from '../../src/cut/cut.js'
import { loadScorer } from '../../src/cut/model.js'
const score = await loadScorer(transformers)
const reference = JSON.parse(readFileSync(new URL('../reference.json', import.meta.url), 'utf8'))

test('q8 scoring keeps every reference sentence on the same side of 0.7 and 0.99', async () => {
  for (const { text, offsets, probs } of reference) {
    const expected = Math.max(...probs.filter((_, token) => offsets[token][1] > offsets[token][0]))
    const actual = Math.max(...(await score(text)).map((piece) => piece.prob))
    for (const threshold of [0.7, 0.99]) {
      assert.equal(
        actual >= threshold,
        expected >= threshold,
        `${text}: ${actual} vs ${expected} at ${threshold}`,
      )
    }
  }
})

test('the real model cuts slop sentences at the default settings', async () => {
  const reply =
    'He pulls the chair out for you and sits down across the table. Her breath hitches. She crosses the room and stays there, chest heaving. The rain has stopped by the time you reach the car.'
  const { text } = await redpen(reply, score, DEFAULTS)
  assert.equal(text.includes('Her breath hitches'), false)
  assert.equal(text.includes('She crosses the room'), false)
  assert.ok(text.includes('He pulls the chair out'))
  assert.ok(text.includes('The rain has stopped'))
})

test('the real model leaves a clean reply untouched', async () => {
  const reply =
    'He sets the cup down and opens the window. She hands you the keys and gets in on the passenger side.'
  assert.equal((await redpen(reply, score, DEFAULTS)).text, reply)
})

// Debug-export settings (20261212-002149). Fixtures are sentence-aligned
// slices of the full Kennedi messages in Kennedi SLOP.jsonl (chat index
// 2 = C1, 30 = C20, 110 = C156). The fake substring scorer in
// test/scorer.js cannot prove these: with `hot` spans it cuts C1/C20 by
// construction, and isolated sentences score cold under the real model.
// Model verdicts are window-sensitive, so context is part of the fixture.
// At HEAD each cited sentence falls whole; no broken tail remnant
// (`and .`, `quiet for .`, `palms with a practiced little giggle`) survives.
const debugSettings = {
  ...DEFAULTS,
  threshold: 0.9,
  maxCutFraction: 0.35,
  scorchFallback: 0.35,
  scorchOpaque: true,
}

test('real model cuts the in-context C1 beer sentence whole, no remnant', async () => {
  const before =
    '"How old even are you? Chat needs it for your wiki page. This is a lore drop, do not fumble it."'
  const target = 'The beer part takes a second longer to land, and when it does, her nose wrinkles.'
  const after = '"Beer? Ew, okay, that\'s so 2016. Booked, though, obviously."'
  const { text } = await redpen(`${before}\n\n${target} ${after}`, score, debugSettings)
  assert.equal(text, `${before}\n\n${after}`)
})

test('real model cuts the in-context C20 kiss sentence whole, no remnant', async () => {
  const prefix =
    "She hums into it, small and surprised, then her hand comes up and grips his jaw and she pours into the kiss, tongue sliding slow against his, sloppy and warm and unhurried in a way she wasn't all afternoon. The borrowed shirt slips off one shoulder. <hotpink:whisper>\"Mmh... 'kay, that's, that's bussin, don't stop...\"</hotpink> She breaks it just far enough to look at him, lips shining, eyes hazy, thumb dragging across his lower lip. <hotpink>\"You're leaking again. I can smell it from here, you're literally a faucet, that's so—\"</hotpink> "
  const target =
    'The kiss takes her mid-sentence and she lets it, melting down into the cushions with him, beer-tipsy and quiet for once, one little sound escaping on every third breath.'
  const { text } = await redpen(prefix + target, score, debugSettings)
  assert.equal(text, prefix.trimEnd())
})

test('real parse trims the in-context C156 bite-lip clause, no whole cut', async () => {
  const before =
    '<pink>"Mmm... hiii, chat. Kennedi\'s being sooo bad tonight. A big strong man has me on the floor and he won\'t let me finish until I ask nice."</pink>'
  const target =
    'Her back arches deeper, tits pressing into your squeezing palms, and she bites her lip with a practiced little giggle.'
  const after = '<pink>"He wants to know if his good girl deserves the big toy."</pink>'
  const { text } = await redpen(`${before} ${target} ${after}`, score, debugSettings, [
    'She bites her lip.',
  ])
  assert.equal(
    text,
    `${before} Her back arches deeper, tits pressing into your squeezing palms. ${after}`,
  )
})

test('real parse trims the C275 bit-her-lip clause from the tracker line', async () => {
  // Electra attaches lip[obj] of conj `bit` with white[advmod]; the whole
  // comma clause through `white` dies, leaving the tracker line readable.
  const text =
    'He nods slowly. - [T] She swallowed the word "please" visibly, bit her lip white, offered titles instead — begging bet unresolved, pressure maxed.'
  const { text: out } = await redpen(text, score, debugSettings, [text, text])
  assert.equal(
    out,
    'He nods slowly. - [T] She swallowed the word "please" visibly, offered titles instead — begging bet unresolved, pressure maxed.',
  )
})

test('real parse trims a bite-lip clause past the UD piece cap, no remnant', async () => {
  // The lip clause sits past 512 encoder pieces; the comma clause still
  // trims to its boundary, so the long prefix survives without a remnant.
  const fillerRaw = Array(45)
    .fill('she walks to the market and buys warm bread near the river')
    .join(', ')
  const filler = fillerRaw[0].toUpperCase() + fillerRaw.slice(1)
  const text = `He nods there. ${filler}, and she bites her lip with a practiced little giggle. She waits there today.`
  const { text: out } = await redpen(text, score, {
    ...DEFAULTS,
    useDefaultWords: true,
    customWords: '',
    scorchFallback: 0.35,
    threshold: 0.99,
  })
  assert.equal(out, `He nods there. ${filler}.`)
})

test('a run-on sentence past the token limit still scores its tail', async () => {
  const lead = Array(28).fill('she walks to the market and buys warm bread,').join(' ')
  const text = `${lead} her breath hitches badly in her chest.`
  const scored = await score(text)
  const tail = scored.slice(-8)
  assert.ok(Math.max(...tail.map((piece) => piece.prob)) > 0.5)
})

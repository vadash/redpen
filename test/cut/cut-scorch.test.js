import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULTS, redpen } from '../../src/cut/cut.js'
import { pieces } from '../../src/core/text.js'
import { trailingQuote } from '../../src/cut/cut-text.js'
import { guardValuesFrom } from '../../src/cut/cut-scorch-remnant.js'
import { patternKey } from '../../src/core/ignore-store.js'
import { BODY_FIRST_PATTERNS, BODY_PATTERNS } from '../../src/lists/list-body.js'
import { assertSpanInvariant, run, scorer, scorch, stubUd } from '../scorer.js'
const scorchPriors = (text, settings, priors) =>
  redpen(
    text,
    scorer([]),
    {
      ...DEFAULTS,
      useDefaultWords: false,
      customWords: [],
      opaqueTags: [],
      scorchFallback: 0.35,
      ...settings,
    },
    priors,
  )

test('the model lane runs before scorch', async () => {
  const text = 'He nods. That goes in my ledger.'
  const result = await redpen(text, scorer([]), DEFAULTS)
  assert.equal(result.text, 'He nods.')
  assert.deepEqual(
    result.cuts.map((c) => c.kind),
    ['scorch'],
  )
})

test('scorch cannot empty the message either', async () => {
  const text = 'That goes in my ledger.'
  const result = await redpen(text, scorer([]), DEFAULTS)
  assert.deepEqual(result, { text, cuts: [], spans: [], failed: false })
})

test('scorch why records a partial word hit with no guards', async () => {
  const original = 'like a legal gray area'
  const { text, cuts } = await scorch(original, { customWords: 'legal' })
  assert.equal(text, 'like a gray area')
  assert.equal(cuts.length, 1)
  assert.equal(cuts[0].kind, 'scorch')
  assert.equal(cuts[0].removed, 'legal')
  assert.deepEqual(cuts[0].why?.hits, [
    { text: 'legal', source: 'word', entry: 'word:legal', pack: 'custom' },
  ])
  assert.equal(cuts[0].why?.verdict, 'partial')
  assert.deepEqual(cuts[0].why?.guards, [])
  assertSpanInvariant(original, cuts)
})

test('a match trailing into a block tag edge does not record the tag', async () => {
  const original =
    'She lowers it slowly today now. She brings it to her own frame<details><summary>note</summary>inside text</details> after tail words stay.'
  const { text, cuts } = await scorch(original, {
    customWords: String.raw`/\bto\s+her\s+own\s+frame[^.!?\n]*/iu`,
  })
  assert.equal(cuts.length, 1)
  assert.equal(cuts[0].why?.hits[0]?.text, 'to her own frame')
  assert.equal(cuts[0].removed.includes('<details'), false)
  assert.equal(text.includes('<details><summary>'), true)
  assertSpanInvariant(original, cuts)
})

test('deleting a clause-initial subject before a preposition promotes whole', async () => {
  const original = 'She waits there today now. Her chest heaves in the bra today now friend.'
  const { text, cuts } = await scorch(original, { customWords: 'her chest heaves' })
  assert.equal(text, 'She waits there today now.')
  assert.equal(cuts[0].why?.verdict, 'whole')
  assertSpanInvariant(original, cuts)
})

test('deleting a clause-initial subject after a coordinator promotes whole', async () => {
  const original =
    'She waits there today now. And she tips her head to give you a better look today.'
  const { text, cuts } = await scorch(original, { customWords: 'she tips her head' })
  assert.equal(text, 'She waits there today now.')
  assert.equal(cuts[0].why?.verdict, 'whole')
  assertSpanInvariant(original, cuts)
})

test('a preposition stranded before an adverb promotes whole', async () => {
  const original =
    'She waits there today now. One of her hands curled loosely around his wrist today.'
  const { text, cuts } = await scorch(original, { customWords: 'her hands curled' })
  assert.equal(text, 'She waits there today now.')
  assert.equal(cuts[0].why?.verdict, 'whole')
  assert.ok(cuts[0].why?.guards.includes('dangling'))
  assertSpanInvariant(original, cuts)
})

test('scorch why records a promoted whole sentence with the fraction guard', async () => {
  const original = 'He nods. Her legal claim stands firm.'
  const { text, cuts } = await scorch(original, { customWords: 'legal claim' })
  assert.equal(text, 'He nods.')
  assert.equal(cuts.length, 1)
  assert.equal(cuts[0].why?.verdict, 'whole')
  assert.ok(cuts[0].why?.guards.includes('fraction'))
  assert.deepEqual(cuts[0].why?.hits, [
    { text: 'legal claim', source: 'word', entry: 'word:legal claim', pack: 'custom' },
  ])
  assertSpanInvariant(original, cuts)
})

test('scorch why records a fallen quote as a whole verdict', async () => {
  const original = 'He nods first. "That is illegal." she said slowly today now. She waits there.'
  const { text, cuts } = await scorch(original, { customWords: 'illegal' })
  assert.equal(text, 'He nods first. She said slowly today now. She waits there.')
  assert.equal(cuts.length, 1)
  assert.equal(cuts[0].why?.verdict, 'whole')
  assert.ok(cuts[0].why?.guards.includes('below'))
  assert.deepEqual(cuts[0].why?.hits, [
    { text: 'illegal', source: 'word', entry: 'word:illegal', pack: 'custom' },
  ])
  assertSpanInvariant(original, cuts)
})

test('a fallen quote keeps its triggering fraction in the whole fallback', async () => {
  const original = 'He nods first. "That is illegal, that is." '
  const { text, cuts } = await scorch(original, { customWords: 'illegal' })
  assert.equal(text, 'He nods first.')
  assert.equal(cuts.length, 1)
  assert.equal(cuts[0].why?.verdict, 'whole')
  assert.equal(cuts[0].why?.fraction, 0.2)
  assert.equal(cuts[0].why?.keptPieces, 4)
  assert.ok(cuts[0].why?.guards.includes('below'))
  assertSpanInvariant(original, cuts)
})

test('scorch why keeps fallen quote guards off a surviving outside match', async () => {
  const original =
    'He nods first. "That is illegal." she said the words slowly today now. She waits there.'
  const { text, cuts } = await scorch(original, { customWords: 'illegal|slowly' })
  assert.equal(text, 'He nods first. She said the words today now. She waits there.')
  assert.equal(cuts.length, 2)
  assert.equal(cuts[0].why?.verdict, 'whole')
  assert.ok(cuts[0].why?.guards.includes('below'))
  assert.deepEqual(cuts[0].why?.hits, [
    { text: 'illegal', source: 'word', entry: 'word:illegal', pack: 'custom' },
  ])
  assert.equal(cuts[1].why?.verdict, 'partial')
  assert.deepEqual(cuts[1].why?.hits, [
    { text: 'slowly', source: 'word', entry: 'word:slowly', pack: 'custom' },
  ])
  assertSpanInvariant(original, cuts)
})

test('scorch why records a lemma hit with its lemma', async () => {
  const original = 'He smelled of ozone today now. She waits there.'
  const { text, cuts } = await scorch(original, { customWords: 'smell' })
  assert.equal(text, 'She waits there.')
  assert.deepEqual(cuts[0].why?.hits, [
    { text: 'smelled', source: 'lemma', lemma: 'V:smell', entry: 'lemma:V:smell', pack: 'custom' },
  ])
  assert.equal(cuts[0].why?.verdict, 'whole')
  assertSpanInvariant(original, cuts)
})

test('scorch why records a regex hit', async () => {
  const original = 'He smelled of ozone today now. She waits there.'
  const { text, cuts } = await scorch(original, { customWords: '/smelled/' })
  assert.equal(text, 'She waits there.')
  assert.deepEqual(cuts[0].why?.hits, [
    { text: 'smelled', source: 'regex', entry: 'pattern:/smelled/', pack: 'custom' },
  ])
  assert.equal(cuts[0].why?.verdict, 'whole')
  assertSpanInvariant(original, cuts)
})

test('scorch why records a knuckles regex hit', async () => {
  const original = 'He nods there. His knuckles turned white around the cup. She sits down.'
  const { text, cuts } = await scorch(original, { useDefaultWords: true, customWords: '' })
  assert.equal(text, 'He nods there. She sits down.')
  assert.equal(cuts.length, 1)
  assert.deepEqual(cuts[0].why?.hits, [
    {
      text: 'His knuckles turned white',
      source: 'regex',
      entry: patternKey(
        BODY_FIRST_PATTERNS.find(
          (pattern) => pattern.includes('knuckles\\s+(?:that') && !pattern.startsWith('/,'),
        ) ?? '',
      ),
      pack: 'body',
    },
  ])
  assert.equal(cuts[0].why?.verdict, 'whole')
  assert.ok(cuts[0].why?.guards.includes('fraction'))
  assertSpanInvariant(original, cuts)
})

test('scorch why stores pack and guard values for a builtin hit', async () => {
  const original = 'He nods there. He kept the ledger at the counter today.'
  const { cuts } = await scorch(original, { useDefaultWords: true, customWords: '' })
  assert.equal(cuts.length, 1)
  assert.deepEqual(cuts[0].why?.hits, [
    { text: 'the ledger', source: 'word', entry: 'word:the ledger', pack: 'clerical' },
    {
      text: 'ledger',
      source: 'lemma',
      entry: 'lemma:N:ledger',
      lemma: 'N:ledger',
      pack: 'clerical',
    },
  ])
  assert.equal(cuts[0].why?.fraction, 0.25)
  assert.equal(cuts[0].why?.keptPieces, 6)
  assert.equal(cuts[0].why?.keptContent, 3)
})

test('scorch why stores pack and guard values for a custom hit', async () => {
  const { cuts } = await scorch('like a legal gray area', { customWords: 'legal' })
  assert.equal(cuts.length, 1)
  assert.equal(cuts[0].why?.hits[0]?.pack, 'custom')
  assert.equal(cuts[0].why?.fraction, 0.2)
  assert.equal(cuts[0].why?.keptPieces, 4)
  assert.equal(cuts[0].why?.keptContent, 3)
})

test('scorch why stores pack and guard values for structural hits', async () => {
  const knucklesText = 'He nods there. His knuckles turned white around the cup. She sits down.'
  const knuckles = await scorch(knucklesText, { useDefaultWords: true, customWords: '' })
  assert.equal(knuckles.cuts[0]?.why?.hits[0]?.pack, 'body')
  assert.equal(knuckles.cuts[0]?.why?.fraction, 4 / 7)
  assert.equal(knuckles.cuts[0]?.why?.keptPieces, 3)
  assert.equal(knuckles.cuts[0]?.why?.keptContent, 1)
  const indictmentText =
    'He nods there. You left the key, on the counter, before noon, at dawn. She sits down.'
  const indictment = await scorch(indictmentText, { useDefaultWords: true, customWords: '' })
  assert.equal(indictment.cuts[0]?.why?.hits[0]?.pack, 'legal')
  assert.equal(indictment.cuts[0]?.why?.fraction, 1)
  assert.equal(indictment.cuts[0]?.why?.keptPieces, 0)
  assert.equal(indictment.cuts[0]?.why?.keptContent, 0)
})

test('scorch lemma-matches verbs and nouns in both directions', async () => {
  const cases = [
    ['He smelled of ozone today now. She waits there.', 'smell', 'She waits there.'],
    ['The clause binds the parties. He nods there today.', 'clauses', 'He nods there today.'],
    ['The clauses bind the parties. He nods there today.', 'clause', 'He nods there today.'],
    ['The clauses bind the parties. He nods there today.', 'clauses', 'He nods there today.'],
    ['He has smelled the ozone today. She waits there.', 'smell', 'She waits there.'],
    ['He had to smell the ozone today now. She waits there.', 'smelled', 'She waits there.'],
    ['He read clauses today now. She waits there.', 'clause', 'She waits there.'],
    ['He read a clause today now. She waits there.', 'clauses', 'She waits there.'],
  ]
  const results = await Promise.all(
    cases.map(([text, words]) => scorch(text, { customWords: words })),
  )
  results.forEach((result, at) => {
    assert.equal(result.text, cases[at][2], cases[at][1])
  })
})

test('scorch promotes a deleted main verb, a complement gerund entry never matches', async () => {
  const cases = [
    ['He stopped smelling the ozone today now. She waits there.', 'stop', 'She waits there.'],
    [
      'He stopped smelling the ozone today now. She waits there.',
      'smell',
      'He stopped smelling the ozone today now. She waits there.',
    ],
    ['He gave up smoking today now. She waits there.', 'give', 'She waits there.'],
    [
      'He gave up smoking today now. She waits there.',
      'smoke',
      'He gave up smoking today now. She waits there.',
    ],
  ]
  const results = await Promise.all(
    cases.map(([text, words]) => scorch(text, { customWords: words })),
  )
  results.forEach((result, at) => {
    assert.equal(result.text, cases[at][2], cases[at][1])
  })
})

test('a punctuation-joined entry never lemma-matches its first part', async () => {
  const text = 'He smelled of ozone.'
  assert.equal((await scorch(text, { customWords: 'smell-test' })).text, text)
})

test('a phrase entry never lemma-matches its first word', async () => {
  const text = 'He smelled test of ozone.'
  assert.equal((await scorch(text, { customWords: 'smell test' })).text, text)
})

test('a regex entry stays exact and gains no lemma match', async () => {
  const text = 'He smelled of ozone today now.'
  assert.equal((await scorch(text, { customWords: '/smell/' })).text, text)
  assert.equal(
    (await scorch('He smelled of ozone today now. She waits there.', { customWords: '/smelled/' }))
      .text,
    'She waits there.',
  )
})

test('listed logged, noted, and fined never lemma-match log, note, or fine', async () => {
  const settings = { customWords: 'logged|noted|fined' }
  const texts = [
    'A fallen log lies there today now.',
    'That is a love note today now.',
    'He is doing fine today now.',
  ]
  const results = await Promise.all(texts.map((text) => scorch(text, settings)))
  results.forEach((result, at) => {
    assert.equal(result.text, texts[at])
  })
})

test('a trap form deletes by exact match and its base form lemmatizes the verb, so the whole sentence goes instead of stranding the subject', async () => {
  assert.equal(
    (await scorch('I logged the ozone today now. He sits there.', { customWords: 'logged' })).text,
    'He sits there.',
  )
  assert.equal(
    (await scorch('He logged the ozone today now. She sits there.', { customWords: 'log' })).text,
    'She sits there.',
  )
})

test('an adverb before a deleted verb does not hide the stranded subject', async () => {
  assert.equal(
    (
      await scorch('She calmly noted down the exact time and left today. He sits there.', {
        customWords: 'noted down',
      })
    ).text,
    'He sits there.',
  )
})

test('UD arcs promote a deleted verb whose kept object hangs from it', async () => {
  const { text, cuts } = await scorch(
    'He nods there. You have until the second stop sign to redeem yourself. She waits there.',
    { customWords: 'redeem' },
  )
  assert.equal(text, 'He nods there. She waits there.')
  assert.ok(cuts[0]?.why?.guards.includes('dangling'), JSON.stringify(cuts))
})

test('a deciding match with no udParse on the scorer throws instead of skipping arcs, while a non-match keeps the parser optional', async () => {
  const bare = async () => []
  await assert.rejects(
    redpen('like a legal gray area today now', bare, {
      ...DEFAULTS,
      useDefaultWords: false,
      customWords: 'legal',
    }),
    (error) => error instanceof Error && error.message.includes('udParse'),
  )
  assert.deepEqual(
    await redpen('like a gray area today now', bare, {
      ...DEFAULTS,
      useDefaultWords: false,
      customWords: 'legal',
    }),
    { text: 'like a gray area today now', cuts: [], spans: [], failed: false },
  )
})

test('a negation before a deleted verb does not hide the stranded subject', async () => {
  assert.equal(
    (
      await scorch("She didn't bill the customer for the coffee today. He sits there.", {
        customWords: 'bill',
      })
    ).text,
    'He sits there.',
  )
  assert.equal(
    (
      await scorch('She did not bill the customer for the coffee today. He sits there.', {
        customWords: 'bill',
      })
    ).text,
    'He sits there.',
  )
})

test('a verb entry never lemma-matches the same word as a plural noun', async () => {
  const text = 'The smells are strong today now.'
  assert.equal((await scorch(text, { customWords: 'smell' })).text, text)
})

test('curly apostrophes match straight list entries and the other way', async () => {
  const kept = 'He nods and stays there a while.'
  assert.equal(
    (
      await scorch('It’s arithmetic. He nods and stays there a while.', {
        customWords: "it's arithmetic",
      })
    ).text,
    kept,
  )
  assert.equal(
    (
      await scorch("It's arithmetic. He nods and stays there a while.", {
        customWords: 'it’s arithmetic',
      })
    ).text,
    kept,
  )
  assert.equal(
    (await scorch('His legal, claim stands firm today now.', { customWords: 'legal,' })).text,
    'His claim stands firm today now.',
  )
})

test('whole-sentence cuts keep unbalanced emphasis delimiters', async () => {
  const settings = { customWords: 'breath|hitches', cutSentences: false, cutTails: false }
  assert.equal(
    (await scorch('*Her breath hitches. He walked in and sat down.*', settings)).text,
    '*He walked in and sat down.*',
  )
  assert.equal(
    (await scorch('*He walked in. Her breath hitches.*', settings)).text,
    '*He walked in. *',
  )
  assert.equal(
    await run('*He walked in. Her breath hitches.*', ['Her breath hitches']),
    '*He walked in.*',
  )
  assert.equal(
    await run('She nods slowly. She *let out a breath.* He turns and walks away slowly now.', [
      'let out a breath',
    ]),
    'She nods slowly. He turns and walks away slowly now.',
  )
  assert.equal(
    await run('She nods slowly. *She let out a breath. He turns and walks away slowly now.', [
      'let out a breath',
    ]),
    'She nods slowly. He turns and walks away slowly now.',
  )
  assert.equal(
    await run('**Heart hammering,** she walked out. She waits there today now.', [
      'Heart hammering',
    ]),
    'She walked out. She waits there today now.',
  )
})

test('when every sentence is all slop, the last sentence survives and the rest are scorched', async () => {
  const { text, cuts } = await scorch('That goes in my ledger. I logged it.', {
    customWords: 'ledger|logged',
    scorchFallback: 0,
  })
  assert.equal(text, 'I logged it.')
  assert.deepEqual(
    cuts.map((cut) => cut.removed),
    ['That goes in my ledger.'],
  )
})

test('fallback removes the sentence once the removed fraction reaches the slider', async () => {
  assert.equal(
    (await scorch('He nods. Her legal claim stands firm.', { customWords: 'legal claim' })).text,
    'He nods.',
  )
  assert.equal(
    (
      await scorch('She filed her legal claim copies today now.', {
        customWords: 'legal claim',
        scorchFallback: 0.5,
      })
    ).text,
    'She filed her copies today now.',
  )
})

test('word deletion never leaves a sentence under three words', async () => {
  assert.equal((await scorch('He nods. She is legal.', { customWords: 'legal' })).text, 'He nods.')
})

test('a contraction remnant with no content words removes the whole sentence', async () => {
  assert.equal(
    (await scorch("He nods. That's a violation.", { customWords: 'violation' })).text,
    'He nods.',
  )
  assert.equal((await scorch("He nods. It's an honor.", { customWords: 'honor' })).text, 'He nods.')
  assert.equal(
    (await scorch("He nods. There's a problem.", { customWords: 'problem' })).text,
    'He nods.',
  )
  const contraction = await scorch("He nods there. That's literally rule one. She waits there.", {
    customWords: 'rule one',
  })
  assert.equal(contraction.text, 'He nods there. She waits there.')
  assert.equal(contraction.cuts[0]?.why?.keptPieces, 2)
  assert.equal(contraction.cuts[0]?.why?.keptContent, 1)
  assert.equal(contraction.cuts[0]?.why?.fraction, 0.5)
})

test('a verb right after a contraction still strands its subject', async () => {
  assert.equal(
    (
      await scorch("He nods there. And I'm billing you for that session. She waits.", {
        customWords: 'billing',
      })
    ).text,
    'He nods there. She waits.',
  )
  assert.equal(
    (
      await scorch("He nods there. He's billing the client twice today. She waits.", {
        customWords: 'billing',
      })
    ).text,
    'He nods there. She waits.',
  )
  assert.equal(
    (
      await scorch(
        "He nods there. I'm invoicing your dreams tonight now please today. She waits.",
        {
          customWords: 'invoicing',
        },
      )
    ).text,
    'He nods there. She waits.',
  )
  assert.equal(
    (
      await scorch("He nods there. I'm billing you tonight now please. She waits.", {
        customWords: 'billing',
      })
    ).text,
    'He nods there. She waits.',
  )
})

test('a remnant with one content word removes the whole sentence', async () => {
  assert.equal(
    (await scorch('He nods. She lost her balance.', { customWords: 'balance' })).text,
    'He nods.',
  )
})

test('a line-leading field label is never scorched', async () => {
  assert.equal(
    (await scorch('Evidence: legal claim stands.', { customWords: 'evidence|legal' })).text,
    'Evidence: legal claim stands.',
  )
})

test('a field label cannot prop up a partial remnant', async () => {
  assert.equal(
    (
      await scorch('He nods there.\nStatus: legal pending again.\nShe waits there.', {
        customWords: 'legal',
      })
    ).text,
    'He nods there.\nShe waits there.',
  )
})

test('a fallback that empties a labelled line removes the label too', async () => {
  assert.equal(
    (
      await scorch('He nods first.\nEvidence: filed as proof.\nShe waits there.', {
        customWords: 'evidence|filed|proof',
      })
    ).text,
    'He nods first.\nShe waits there.',
  )
})

test('a fallback inside an opaque block keeps its HUD label row', async () => {
  const { text } = await scorch('<bond>Traits: currency sharp</bond> He nods there today now.', {
    customWords: 'currency',
    opaqueTags: 'bond',
    scorchOpaque: true,
  })
  assert.ok(text.includes('Traits:') && text.includes('sharp') && !text.includes('currency'))
})

test('two condemned sentences cannot jointly empty an opaque element', async () => {
  const original =
    '<thought_engine>Ledger noted. Case closed.</thought_engine> She smiled at him warmly today.'
  const { text, cuts } = await redpen(original, scorer([]), {
    ...DEFAULTS,
    scorchOpaque: true,
  })
  assert.equal(
    text,
    '<thought_engine> Case closed.</thought_engine> She smiled at him warmly today.',
  )
  assert.deepEqual(
    cuts.map((cut) => cut.removed),
    ['Ledger noted.'],
  )
  assertSpanInvariant(original, cuts)
})

test('a fallen quote inside an opaque block keeps its HUD row when the remainder fails', async () => {
  const original =
    '<bond>\nNote: "Illegal." she said.\nMood: calm and steady today</bond> He nods first. She waits there.'
  const { text, cuts } = await scorch(original, {
    customWords: 'illegal',
    opaqueTags: 'bond',
    scorchOpaque: true,
  })
  assert.equal(
    text,
    '<bond>\nNote: She said.\nMood: calm and steady today</bond> He nods first. She waits there.',
  )
  assertSpanInvariant(original, cuts)
})

test('a pipe-delimited field label is never scorched', async () => {
  const text = '- Side: filed down | Progress: halted today\nHe nods there today.'
  assert.equal((await scorch(text, { customWords: 'progress' })).text, text)
})

test('a quoted HUD value with kept words caps to the matched word', async () => {
  const original =
    '<sola_hud>\nMood: "That\'s arithmetic."\nTrust: 42\n</sola_hud>\nShe nods and stays there a while.'
  const { text, cuts } = await scorch(original, {
    useDefaultWords: true,
    customWords: [],
    opaqueTags: ['sola_hud'],
    scorchOpaque: true,
  })
  assert.equal(
    text,
    '<sola_hud>\nMood: "That\'s."\nTrust: 42\n</sola_hud>\nShe nods and stays there a while.',
  )
  assertSpanInvariant(original, cuts)
  assert.ok(cuts[0]?.why?.guards.includes('hud-capped'), JSON.stringify(cuts))
})

test('a field label with a semicolon or apostrophe still caps an opaque fallback', async () => {
  const original =
    '<bond>- [T] Vaginal finale crit-locked; her new rule: every early ask pushes it further today\nHe nods there today.</bond> She waits there now.'
  const { text } = await scorch(original, {
    customWords: 'new rule',
    opaqueTags: 'bond',
    scorchOpaque: true,
  })
  assert.ok(text.includes('her new rule: every early ask pushes it further'), text)
  const labelled = "Kennedi's mood: filed down today\nHe nods there today."
  assert.equal((await scorch(labelled, { customWords: 'mood' })).text, labelled)
})

test('a quoted HUD value of only matched words caps instead of emptying the field', async () => {
  const original =
    '<sola_hud>\nMood: "Arithmetic."\nTrust: 42\n</sola_hud>\nShe nods and stays there a while.'
  const { text, cuts } = await scorch(original, {
    customWords: 'arithmetic',
    opaqueTags: ['sola_hud'],
    scorchOpaque: true,
  })
  assert.equal(
    text,
    '<sola_hud>\nMood: "."\nTrust: 42\n</sola_hud>\nShe nods and stays there a while.',
  )
  assertSpanInvariant(original, cuts)
})

test('regex entries cut structural templates plain words miss', async () => {
  const patterns =
    String.raw`/\byou\s+did\b[^.!?]{1,40},\s+in\b[^.!?]{1,40},\s+at\b[^.!?]*/iu` +
    '\n' +
    String.raw`/\bstrike one\b\.?/iu`
  assert.equal(
    (
      await scorch(
        'He nods there. You did the dishes, in the sink, at midnight sharp. Strike one. She sits down.',
        {
          customWords: patterns,
        },
      )
    ).text,
    'He nods there. She sits down.',
  )
})

test('built-in patterns spare ordinary English and still catch tally fragments', async () => {
  const defaults = { useDefaultWords: true, customWords: '' }
  const spared = [
    'At that point one of the guards stepped forward. He nods there quietly.',
    'We count three horses in the field. He nods there quietly.',
    'She paused to exhibit a little patience there. He nods there quietly.',
    'You did well, in fact, at least until dawn. He nods there quietly.',
  ]
  const sparedResults = await Promise.all(spared.map((text) => scorch(text, defaults)))
  sparedResults.forEach((result, at) => {
    assert.equal(result.text, spared[at])
  })
  const caught = [
    'He nods there. Strike one for the ledger tonight. She sits down.',
    'He nods there. Point one. She sits down.',
    'He nods there. Count: three for the ledger. She sits down.',
    'He nods there. Exhibit A: the ledger page. She sits down.',
    'He nods there. You did the dishes, in the sink, before midnight, at dawn sharp. She sits down.',
  ]
  const kept = 'He nods there. She sits down.'
  const caughtResults = await Promise.all(caught.map((text) => scorch(text, defaults)))
  caughtResults.forEach((result) => {
    assert.equal(result.text, kept)
  })
})

test('i counted only cuts the counting-off cadence, not ordinary counting', async () => {
  const defaults = { useDefaultWords: true, customWords: '' }
  const spared = 'He waits there. I counted forty seconds before the door opened. She left.'
  assert.equal((await scorch(spared, defaults)).text, spared)
  assert.equal(
    (await scorch('He waits there. I counted three before the door opened. She left.', defaults))
      .text,
    'He waits there. She left.',
  )
})

test('a listed phrase keeps its quote instead of eating the tail', async () => {
  const original =
    '"Chat, log it, that\'s canon, we have a whole DILF in the cul de sac, this neighborhood is healed."'
  const { text, cuts } = await scorch(original, { useDefaultWords: true, customWords: '' })
  assert.equal(
    text,
    '"Chat, that\'s canon, we have a whole DILF in the cul de sac, this neighborhood is healed."',
  )
  assert.equal(cuts[0]?.why?.hits[0]?.text, 'log it')
})

test('everyday balance and claim are spared by default, condition spared', async () => {
  const defaults = { useDefaultWords: true, customWords: '' }
  for (const text of [
    'She lost her balance on the railing with both arms out wide today.',
    'She made her claim for the credit on the work today now.',
    'Her medical condition kept her home today now.',
  ]) {
    assert.equal((await scorch(`He nods there. ${text}`, defaults)).text, `He nods there. ${text}`)
  }
})

test('broken remnants promote to whole instead of stranding function words', async () => {
  const defaults = { useDefaultWords: true, customWords: '' }
  for (const sentence of [
    'The ledger snaps shut on the desk today.',
    'A sterile accounting is documented here now.',
    'There is no invoice on that one tonight.',
    'The ledger applies to anything in this room tonight.',
  ]) {
    assert.equal((await scorch(`He nods there. ${sentence}`, defaults)).text, 'He nods there.')
  }
})

test('a whole cut before a closing tag keeps the tag out of the span', async () => {
  const original = '<div>Some intro text here. "Filed under legal protocol now</div> He nods there.'
  const { cuts } = await scorch(original, {
    useDefaultWords: true,
    customWords: '',
    opaqueTags: 'div',
    scorchOpaque: true,
  })
  assert.ok(cuts.length > 0)
  assertSpanInvariant(original, cuts)
  assert.ok(!cuts[0].removed.endsWith('<'))
})

test('scorch inside opaque tags can be turned off, and bulleted labels are protected', async () => {
  const hud = '<bond>Mask: filed protocol</bond> He nods there.'
  assert.equal(
    (
      await scorch(hud, {
        useDefaultWords: true,
        customWords: '',
        opaqueTags: 'bond',
        scorchOpaque: false,
      })
    ).text,
    hud,
  )
  const labelled = '- Side: filed down\nHe nods there today.'
  assert.equal((await scorch(labelled, { customWords: 'side' })).text, labelled)
})

test('a slop word before a prose colon is cut, a HUD label word is not', async () => {
  const udParse = stubUd({
    first: ['advmod', 'NOUN', 'waits'],
    filed: ['amod', 'VERB', 'rule'],
    rule: ['dep', 'NOUN', 'waits'],
    he: ['nsubj', 'PRON', 'waits'],
    waits: ['root', 'VERB', null],
    there: ['obj', 'PRON', 'waits'],
    now: ['advmod', 'ADV', 'waits'],
    today: ['advmod', 'NOUN', 'waits'],
  })
  assert.equal(
    (
      await scorch(
        'First filed rule: he waits there now today.',
        { customWords: 'filed' },
        [],
        udParse,
      )
    ).text,
    'First rule: he waits there now today.',
  )
  assert.equal(
    (await scorch('Filed: he waits there now today.', { customWords: 'filed' })).text,
    'Filed: he waits there now today.',
  )
})

test('scorch packs gate their entries independently', async () => {
  const defaults = { useDefaultWords: true, customWords: '' }
  const ledger = 'He nods there. He kept the ledger at the counter today.'
  assert.equal((await scorch(ledger, defaults)).text, 'He nods there.')
  assert.equal((await scorch(ledger, { ...defaults, packClerical: false })).text, ledger)
  const guttural = 'He nods there. She spoke in a guttural voice today now.'
  assert.equal(
    (await scorchPriors(guttural, defaults, [guttural])).text,
    'He nods there. She spoke in a voice today now.',
  )
  assert.equal((await scorch(guttural, { ...defaults, packErotica: false })).text, guttural)
  const breath = 'He nods there. Her breath hitches in her chest today.'
  assert.equal((await scorch(breath, { ...defaults, packBody: false })).text, breath)
  assert.equal((await scorchPriors(breath, defaults, [breath, breath])).text, 'He nods there.')
  const quip = 'He nods there. Most people would just accept that now.'
  assert.equal((await scorch(quip, { ...defaults, packQuips: false })).text, quip)
  assert.equal((await scorchPriors(quip, defaults, [quip])).text, 'He nods there.')
  const strike = 'He nods there. Strike one, he cried out tonight now. She sits down.'
  assert.equal((await scorch(strike, defaults)).text, 'He nods there. She sits down.')
  assert.equal((await scorch(strike, { ...defaults, packCounting: false })).text, strike)
  const repeat = 'He nods there. Wait, wait, wait! She sits down.'
  assert.equal((await scorch(repeat, defaults)).text, 'He nods there. She sits down.')
  assert.equal((await scorch(repeat, { ...defaults, packMelodrama: false })).text, repeat)
})

test('structural patterns cut goldfish-mouth and white-knuckles sentences', async () => {
  const defaults = { useDefaultWords: true, customWords: '' }
  const kept = 'He nods there. She sits down.'
  const tropes = [
    'Her mouth opens, then closes, then opens again.',
    'Her mouth opens and closes.',
    'His jaw opens and closes and opens again.',
    'His mouth slowly opened, closed, and opened again.',
    'His mouth that opens, closes and opens again.',
    'Her mouth fell open, closed, and opened again.',
    'His mouth open, closed, and opened again.',
    'His knuckles turned white around the cup.',
    'Her knuckles turned bone-white around the cup.',
    'His knuckles that turn white gripped the cup.',
    'His mouth opened in shock, closed, and opened again.',
    'His knuckles going white around the cup today.',
    'His knuckles had turned white around the cup.',
    'Her knuckles were white around the cup today.',
    'Her knuckles grows pale around the cup today.',
    'Her knuckles blanches white around the cup today.',
  ]
  const results = await Promise.all(
    tropes.map((trope) => scorch(`He nods there. ${trope} She sits down.`, defaults)),
  )
  results.forEach((result) => {
    assert.equal(result.text, kept)
  })
  const spared = [
    'He nods there. She opens her mouth to speak. She sits down.',
    'He nods there. His knuckles turned red around the cup. She sits down.',
    'He nods there. Her mouth opens, a sound close to a sob escaping now today. She sits down.',
    'He nods there. Her mouth opens as the door closes now today. She sits down.',
    'He nods there. Your mouth opens, and you close your eyes now today. She sits down.',
  ]
  const sparedResults = await Promise.all(spared.map((text) => scorch(text, defaults)))
  sparedResults.forEach((result, at) => {
    assert.equal(result.text, spared[at])
  })
})

test('structural tropes follow the legal and body pack gates', async () => {
  const defaults = { useDefaultWords: true, customWords: '' }
  const indictment =
    'He nods there. You left the key, on the counter, before noon, at dawn. She sits down.'
  assert.equal((await scorch(indictment, { ...defaults, packLegal: false })).text, indictment)
  assert.equal((await scorch(indictment, defaults)).text, 'He nods there. She sits down.')
  const knuckles = 'He nods there. His knuckles turned white around the cup. She sits down.'
  assert.equal((await scorch(knuckles, { ...defaults, packBody: false })).text, knuckles)
  assert.equal(
    (await scorchPriors(knuckles, defaults, [knuckles, knuckles])).text,
    'He nods there. She sits down.',
  )
})

test('structural indictment cuts every verb, spare praise and uncommaed prose', async () => {
  const defaults = { useDefaultWords: true, customWords: '' }
  const kept = 'He nods there. She sits down.'
  const tropes = [
    'You left the key, on the counter, before noon, at dawn.',
    'You stood there, in the doorway, before midnight, at dawn.',
    '"You left the key, on the counter, before noon, at dawn."',
    'And you left the key, on the counter, before noon, at dawn.',
    'No, you left the key, on the counter, before noon, at dawn.',
    'You left it, in the kitchen, on the table, at noon today.',
    'You did it, on Monday, in June, at dawn.',
    'You just stood there, in the doorway, before midnight, at dawn.',
    'You never even looked there, in the doorway, before midnight, at dawn.',
  ]
  const results = await Promise.all(
    tropes.map((trope) => scorch(`He nods there. ${trope} She sits down.`, defaults)),
  )
  results.forEach((result) => {
    assert.equal(result.text, kept)
  })
  const spared = [
    'He nods there. You left the key on the counter at noon today. She sits down.',
    'He nods there. You did well, in fact, at least until dawn. She sits down.',
    'He nods there. You sat down, in silence, at the table. She sits down.',
    'He nods there. You looked up, in surprise, at the noise. She sits down.',
    'He nods there. You sat down, in the chair, at the table. She sits down.',
    'He nods there. You left the key, on the counter, at noon. She sits down.',
    'He nods there. You just did well, in the kitchen, on the porch, at noon today. She sits down.',
    'He nods there. You fell asleep, in my arms, before midnight. She sits down.',
    'He nods there. You kissed her, on the mouth, on a dare. She sits down.',
    'He nods there. You waited, in the hallway, after class. She sits down.',
  ]
  const sparedResults = await Promise.all(spared.map((text) => scorch(text, defaults)))
  sparedResults.forEach((result, at) => {
    assert.equal(result.text, spared[at])
  })
})

test('an indictment ending in an ellipsis keeps its attribution', async () => {
  const defaults = { useDefaultWords: true, customWords: '' }
  assert.equal(
    (
      await scorch(
        'He nods first. "You left the cup, in the kitchen, before noon, at dawn…" she said slowly today now. She waits there.',
        defaults,
      )
    ).text,
    'He nods first. She said slowly today now. She waits there.',
  )
})

test('scorch whole cut extends over adjacent numeric fragment', async () => {
  const defaults = { useDefaultWords: true, customWords: '' }
  const kept = 'He nods there. She sits down.'
  for (const trope of [
    '"That\'s three times now. THREE. I counted."',
    '"Three seconds. I counted, that\'s a problem."',
  ]) {
    assert.equal((await scorch(`He nods there. ${trope} She sits down.`, defaults)).text, kept)
  }
  assert.equal(
    (await scorch('He nods there. "Logged." No. She sits down.', defaults)).text,
    'He nods there. No. She sits down.',
  )
})

test('a whole-reply quote cut keeps the last condemned sentence', async () => {
  const result = await scorch(`"That's three times now. THREE. I counted."`, {
    customWords: 'three times now|counted',
  })
  assert.equal(result.text, '" I counted."')
  assert.deepEqual(
    result.cuts.map((cut) => cut.removed),
    [`That's three times now. THREE.`],
  )
})

test('numeric fragments do not cross lines or steal from a kept neighbour', async () => {
  assert.equal(
    (
      await scorch(`"That's three times now.\nTHREE. Look." He nods there today.`, {
        customWords: 'three times now',
      })
    ).text,
    `"THREE. Look." He nods there today.`,
  )
  assert.equal(
    (await scorch('He knocked three times. Three. I counted.', { customWords: 'counted' })).text,
    'He knocked three times. Three.',
  )
})

test('a partial cut after a dangling function word takes the whole sentence, even when a dying oblique strands its case preposition', async () => {
  const kept = 'He nods there. She sits down.'
  const cases = [
    ['He nods there. She quietly lost her balance. She sits down.', 'balance'],
    ['He nods there. She quietly broke the vase. She sits down.', 'vase'],
    ['He nods there. She quietly lost her balance, then smiled there. She sits down.', 'balance'],
  ]
  const results = await Promise.all(
    cases.map(([text, words]) => scorch(text, { customWords: words })),
  )
  results.forEach((result) => {
    assert.equal(result.text, kept)
  })
  assert.equal(
    (
      await scorch('He nods there. She quietly relied on balance. She sits down.', {
        customWords: 'balance',
      })
    ).text,
    kept,
  )
})

test('built-in patterns stop at newlines, ellipses and closing quotes, and the lone ellipsis survives unsplit', async () => {
  const defaults = { useDefaultWords: true, customWords: '' }
  assert.equal(
    (await scorch('"Strike one"\n\nHe stared at her. She waits there.', defaults)).text,
    'He stared at her. She waits there.',
  )
  assert.equal(
    (await scorch('He nods there. Exhibit A... She backed away slowly.', defaults)).text,
    'He nods there. She backed away slowly.',
  )
  const udParse = stubUd({
    exhibit: ['dep', 'PROPN', 'backed'],
    a: ['advmod', 'DET', 'backed'],
    she: ['nsubj', 'PRON', 'backed'],
    backed: ['root', 'VERB', null],
    away: ['advmod', 'ADV', 'backed'],
    slowly: ['advmod', 'ADV', 'backed'],
  })
  assert.equal(
    (await scorch('He nods there. Exhibit A… She backed away slowly.', defaults, [], udParse)).text,
    'He nods there.… She backed away slowly.',
  )
  assert.equal(
    (await scorch('He nods there. Strike one\n\nShe sits down.', defaults)).text,
    'He nods there.\n\nShe sits down.',
  )
  assert.equal(
    (await scorch('Count: three for the ledger.\nShe sits down.', defaults)).text,
    'She sits down.',
  )
  assert.equal(
    (await scorch('Point one: the ledger page.\nShe sits down.', defaults)).text,
    'She sits down.',
  )
})

test('clause-opener tropes take their whole sentence, not a fragment', async () => {
  const defaults = { useDefaultWords: true, customWords: '' }
  const kept = 'He nods there. She sits down.'
  const tropes = [
    'There are rules about how you talk to people here.',
    'There are laws about how you talk to people here in this town.',
    'That goes in my ledger because she wrote every single detail down by hand.',
    "It's arithmetic that even a child could work out without help today.",
    'That’s illegal in every county around here and no one argues otherwise.',
  ]
  const results = await Promise.all(
    tropes.map((trope) => scorch(`He nods there. ${trope} She sits down.`, defaults)),
  )
  results.forEach((result) => {
    assert.equal(result.text, kept)
  })
})

test('a comma parenthetical opener still trims to the main clause', async () => {
  const result = await scorch(
    'For the record, I disagree with everything you said in that long speech today.',
    { useDefaultWords: true, customWords: '' },
  )
  assert.equal(result.text, 'I disagree with everything you said in that long speech today.')
})

test('a deletion at a quote start leaves no stray punctuation', async () => {
  assert.equal(
    (
      await scorch(
        'She waits. "For the record, I never agreed to stay here all night." He nods slowly there.',
        {
          customWords: 'for the record',
        },
      )
    ).text,
    'She waits. "I never agreed to stay here all night." He nods slowly there.',
  )
  assert.equal(
    (
      await scorch('She waits. "...well that legal claim stands firm." He nods slowly.', {
        customWords: 'legal',
      })
    ).text,
    'She waits. "...well that claim stands firm." He nods slowly.',
  )
})

test('a fallback inside a multi-sentence quote cuts only the condemned sentence', async () => {
  assert.equal(
    (
      await scorch(
        'He nods first. "That\'s a new rule. I just made it up tonight." She smiles at him there.',
        { customWords: 'new rule' },
      )
    ).text,
    'He nods first. "I just made it up tonight." She smiles at him there.',
  )
})

test('a fallback inside a multi-sentence quote takes the newline separator with the condemned sentence', async () => {
  const settings = { customWords: 'illegal', useDefaultWords: false }
  assert.equal(
    (
      await scorch(
        'He nods first today. "First is illegal stuff.\nSecond fine here now." She smiles at him there today.',
        settings,
      )
    ).text,
    'He nods first today. "Second fine here now." She smiles at him there today.',
  )
  assert.equal(
    (
      await scorch(
        'He nods first today. "First fine here now today.\nSecond is illegal." She smiles at him there today.',
        settings,
      )
    ).text,
    'He nods first today. "First fine here now today." She smiles at him there today.',
  )
})

test('a fallback crossing out of a multi-sentence quote spares the clean quote half', async () => {
  const original =
    'She watches. "Well then. Learn from ME—" The recording takes everything now, the mug set down careful like evidence. She waits there.'
  const { text, cuts } = await scorch(original, { customWords: 'evidence' })
  assert.equal(text, 'She watches. "Well then. Learn from ME—" She waits there.')
  assert.ok(cuts.some((cut) => cut.removed.includes('evidence')))
  assertSpanInvariant(original, cuts)
})

test('adjacent quotes stay separate sentences in the scorch lane', async () => {
  const original =
    'He leans in close now. "Hnnh, you\'d leave a ledger, don\'t think I don\'t " "Five stars." She pulls back slowly there today.'
  const { text, cuts } = await scorch(original, { useDefaultWords: true, customWords: '' })
  assert.equal(text, 'He leans in close now. "Five stars." She pulls back slowly there today.')
  assertSpanInvariant(original, cuts)
})

test('a triple repeat does not cross into a clause with real content', async () => {
  const original = 'He nods there. Okay. Okay okay, hear yourself now. She waits there today now.'
  const { text, cuts } = await scorch(original, { useDefaultWords: true, customWords: '' })
  assert.equal(text, original)
  assert.equal(cuts.length, 0)
})
test('packBody off keeps the indictment, default words off kills it', async () => {
  const defaults = { useDefaultWords: true, customWords: '' }
  const trope =
    'He nods there. You left the key, on the counter, before noon, at dawn. She sits down.'
  assert.equal(
    (await scorch(trope, { ...defaults, packBody: false })).text,
    'He nods there. She sits down.',
  )
  assert.equal((await scorch(trope, { ...defaults, useDefaultWords: false })).text, trope)
  const body = 'He nods there. Her knuckles turned white around the cup. She sits down.'
  assert.equal((await scorch(body, { ...defaults, packBody: false })).text, body)
})

test('a HUD-capped cut reports hud-capped, not promotion guards', async () => {
  const original =
    'He nods there. <sola_board>Chat | E5 | queen | white | Holding the leak as ledger, subs primed for the next drop. | from E5</sola_board> She waits there.'
  const { cuts } = await scorch(original, {
    customWords: 'leak',
    opaqueTags: 'sola_board',
    scorchOpaque: true,
  })
  const partialGuards = cuts
    .filter((cut) => cut.why?.verdict === 'partial')
    .flatMap((cut) => cut.why?.guards ?? [])
  assert.ok(!partialGuards.includes('dangling'), JSON.stringify(partialGuards))
  assert.ok(
    cuts.some((cut) => cut.why?.guards.includes('hud-capped')),
    JSON.stringify(cuts),
  )
})

test('a pipe row inside an opaque block caps the fallback to the matched word', async () => {
  const original =
    'He nods there. <sola_board>Chat | E5 | queen | white | Holding the leak as ledger, subs primed for the next drop. | from E5</sola_board> She waits there.'
  const { text } = await scorch(original, {
    useDefaultWords: true,
    customWords: '',
    opaqueTags: 'sola_board',
    scorchOpaque: true,
  })
  assert.ok(text.includes('Chat | E5 | queen | white |'), text)
  assert.ok(text.includes('subs primed for the next drop.'), text)
  assert.ok(!text.includes('ledger'), text)
})

test('internal_states counts as opaque by default', async () => {
  const { text } = await scorch('<internal_states>traits: legal</internal_states> He nods there.', {
    useDefaultWords: true,
    customWords: '',
    scorchOpaque: true,
  })
  assert.ok(text.includes('traits:'), text)
})

test('counted, rules variants, and standalone legal words match by default', async () => {
  const defaults = { useDefaultWords: true, customWords: '' }
  const cases = [
    ['I counted, that was like forty seconds today now, she said.', 'I counted'],
    ['That is illegal stuff today now, she said slowly.', 'illegal'],
    ['It is arithmetic today now, she said slowly.', 'arithmetic'],
    ['That part is non-negotiable today now, she said.', 'non-negotiable'],
    ["That's two times now, she said slowly.", 'two times'],
    ["That's four times now, she said slowly.", 'four times'],
    ['Take notes on this today now, she said slowly.', 'Take notes'],
    ['Taking notes quietly today now, she said slowly.', 'Taking notes'],
  ]
  const results = await Promise.all(
    cases.map(([sentence]) =>
      scorch(`He nods there. ${sentence} She waits there today.`, defaults),
    ),
  )
  results.forEach(({ cuts }, at) => {
    const [, hit] = cases[at]
    const hits = cuts.flatMap((cut) => cut.why?.hits.map((entry) => entry.text) ?? [])
    assert.ok(
      hits.some((text) => text.toLowerCase().includes(hit.toLowerCase())),
      `${hit}: ${hits.join(', ')}`,
    )
  })
  const sparedTexts = [
    'I counted on him today now, she said slowly.',
    'I counted to ten just now today, she said slowly.',
    'She did it four times today now, she said slowly.',
  ].map((spared) => `He nods there. ${spared} She waits there today.`)
  const sparedResults = await Promise.all(sparedTexts.map((text) => scorch(text, defaults)))
  sparedResults.forEach((result, at) => {
    assert.equal(result.text, sparedTexts[at])
  })
})

test('clenched jaw, jaw set and lock, and whitening knuckles match as body patterns', async () => {
  const defaults = { useDefaultWords: true, customWords: '' }
  const cases = [
    ['Her clenched jaw stayed tight today now.', 'clenched jaw'],
    ['Her jaw sets hard today now, she said.', 'jaw sets'],
    ['His jaw locks tight today now, he said.', 'jaw locks'],
    ['Her white-knuckled grip stayed tight today now.', 'white-knuckled'],
    ['Her knuckles whitened around the cup today.', 'knuckles whitened'],
  ]
  const results = await Promise.all(
    cases.map(([sentence]) =>
      scorchPriors(`He nods there. ${sentence} She waits there today.`, defaults, [
        `He nods there. ${sentence} She waits there today.`,
        `He nods there. ${sentence} She waits there today.`,
      ]),
    ),
  )
  results.forEach(({ cuts }, at) => {
    const [, hit] = cases[at]
    const hits = cuts.flatMap((cut) => cut.why?.hits.map((entry) => entry.text) ?? [])
    assert.ok(
      hits.some((text) => text.toLowerCase().includes(hit)),
      `${hit}: ${hits.join(', ')}`,
    )
  })
})

test('a cut quote capitalises its orphaned lowercase attribution', async () => {
  const cases = [
    [
      'He nods first. "That\'s illegal!" she snapped at him loudly. She waits there.',
      "that's illegal",
    ],
    [
      'He nods first. Her <em>legal breath hitches.</em> "That\'s illegal!" she snapped at him loudly. She waits there.',
      "legal|breath|hitches|that's illegal",
    ],
    [
      'He nods first. *"That\'s illegal!"* she snapped at him loudly. She waits there.',
      "that's illegal",
    ],
    [
      'He nods first. <em>"That\'s illegal!"</em> she snapped at him loudly. She waits there.',
      "that's illegal",
    ],
  ]
  const kept = 'He nods first. She snapped at him loudly. She waits there.'
  const results = await Promise.all(
    cases.map(([text, words]) => scorch(text, { customWords: words })),
  )
  results.forEach((result) => {
    assert.equal(result.text, kept)
  })
  assert.equal(
    (
      await scorch(
        'He nods first. *"Hello there. That\'s illegal!"* she snapped at him loudly. She waits there.',
        { customWords: "that's illegal" },
      )
    ).text,
    'He nods first. *"Hello there."* she snapped at him loudly. She waits there.',
  )
})

test('a cut quote leaves a lowercase chat handle uncapitalised', async () => {
  const result = await scorch(
    `He nods first. "That's illegal!" user98_ivan snapped at him loudly. She waits there.`,
    { customWords: "that's illegal" },
  )
  assert.equal(result.text, 'He nods first. user98_ivan snapped at him loudly. She waits there.')
  const emphasised = await scorch(
    `He nods first. "That's illegal!" _she_ snapped at him loudly. She waits there.`,
    { customWords: "that's illegal" },
  )
  assert.equal(emphasised.text, 'He nods first. _She_ snapped at him loudly. She waits there.')
})

test('a letter whose uppercase expands keeps its casing and offsets intact because splicing the expansion would shift later offsets', async () => {
  const original =
    'He nods first. "That\'s illegal!" ßela snapped at him loudly. She waits there today.'
  const result = await scorch(original, { customWords: "that's illegal" })
  assert.equal(result.text, 'He nods first. ßela snapped at him loudly. She waits there today.')
  assertSpanInvariant(original, result.cuts)
})

test('a scorch cut at a sentence opening capitalises the orphaned lowercase letter', async () => {
  assert.equal(
    (await scorch('No no no, you moved the cup today now please.', { customWords: 'No no no' }))
      .text,
    'You moved the cup today now please.',
  )
  assert.equal(
    (
      await scorch('For the record, she left the room today now.', {
        customWords: 'For the record',
      })
    ).text,
    'She left the room today now.',
  )
  assert.equal(
    (
      await scorch('She moved the cup, no no no, today now please.', {
        customWords: 'no no no',
      })
    ).text,
    'She moved the cup, today now please.',
  )
})

test('a sentence-opening cut strips a leftover dash and capitalises the kept word', async () => {
  const opts = { customWords: 'No no no' }
  assert.equal(
    (await scorch('No no no — you moved the cup today now please.', opts)).text,
    'You moved the cup today now please.',
  )
  assert.equal(
    (await scorch('"No no no – you moved the cup today now please."', opts)).text,
    '"You moved the cup today now please."',
  )
  assert.equal(
    (await scorch('She turned. No no no — you moved the cup today now please.', opts)).text,
    'She turned. You moved the cup today now please.',
  )
})

test('a fallen quote does not promote its outside remainder through excluded tokens when its root hangs from the deleted reporting verb', async () => {
  /** @type {Array<[number, string, string]>} */
  const heads = [
    [1, 'nsubj', 'PRON'],
    [5, 'conj', 'VERB'],
    [1, 'advmod', 'ADV'],
    [1, 'advmod', 'ADV'],
    [5, 'cc', 'CCONJ'],
    [-1, 'root', 'VERB'],
    [5, 'advmod', 'ADV'],
    [5, 'advmod', 'ADV'],
    [5, 'advmod', 'ADV'],
    [5, 'punct', ''],
    [13, 'punct', ''],
    [13, 'nsubj', 'PRON'],
    [13, 'cop', 'AUX'],
    [16, 'parataxis', 'ADJ'],
    [13, 'punct', ''],
    [13, 'punct', ''],
    [5, 'conj', 'VERB'],
    [16, 'advmod', 'ADV'],
    [16, 'advmod', 'ADV'],
    [16, 'advmod', 'ADV'],
    [16, 'advmod', 'ADV'],
    [16, 'punct', ''],
  ]
  const customUd = async (/** @type {string[]} */ texts) =>
    texts.map((slice) =>
      pieces(slice).map((piece, at) => ({
        text: piece.text,
        start: piece.start,
        end: piece.end,
        head: (heads[at]?.[0] ?? 5) < 0 ? 0 : (heads[at]?.[0] ?? 5) + 1,
        deprel: heads[at]?.[1] ?? 'dep',
        upos: heads[at]?.[2] ?? '',
      })),
    )
  const original =
    'He nods there. She smiled today now and left quietly today now, "That is illegal." noted slowly today now please. She sits down.'
  const { text } = await redpen(original, scorer([], 0.999, customUd), {
    ...DEFAULTS,
    useDefaultWords: false,
    customWords: 'illegal|She smiled today now and|noted slowly today now please',
    opaqueTags: [],
  })
  assert.equal(text.includes('illegal'), false, text)
  assert.ok(text.includes('quietly today now'), text)
  assert.ok(text.startsWith('He nods there.'), text)
  assert.ok(text.endsWith('She sits down.'), text)
})

test('fallen quotes take the condemned quote whole and spare viable remainders', async () => {
  const cases = [
    [
      'He nods first. "That is illegal." she said slowly today now. She waits there.',
      'illegal',
      'He nods first. She said slowly today now. She waits there.',
    ],
    [
      'He nods first. "Her legal claim stands firm." she said slowly today now. She waits there.',
      'legal claim',
      'He nods first. She said slowly today now. She waits there.',
    ],
    [
      'He nods first. "That illegal clause binds the parties today." she said slowly today now. She waits there.',
      'illegal',
      'He nods first. "That clause binds the parties today." she said slowly today now. She waits there.',
    ],
    [
      `He is 6'2" tall. That legal claim stands firm. She waits there.`,
      'legal claim',
      `He is 6'2" tall. She waits there.`,
    ],
    [
      `He nods there. "That's a rule," he said, "that's illegal." She sits down.`,
      'rule|illegal',
      'He nods there. She sits down.',
    ],
    [
      `He nods there. She is 6'2" tall today. "That's illegal," he said slowly today now. She sits down.`,
      'illegal',
      `He nods there. She is 6'2" tall today. He said slowly today now. She sits down.`,
    ],
  ]
  const results = await Promise.all(
    cases.map(([text, words]) => scorch(text, { customWords: words })),
  )
  results.forEach((result, at) => {
    assert.equal(result.text, cases[at][2], cases[at][1])
  })
})

test('a comma-led knuckles clause trims instead of taking the main clause', async () => {
  const defaults = { useDefaultWords: true, customWords: '' }
  assert.equal(
    (
      await scorchPriors(
        'He nods there. She set the mug down, her knuckles turning white. She sits down.',
        defaults,
        ['His knuckles turned white around the cup.', 'His knuckles turned white around the cup.'],
      )
    ).text,
    'He nods there. She set the mug down. She sits down.',
  )
  assert.equal(
    (
      await scorchPriors(
        'He nods there. She set the mug down, her knuckles turning white, and smiled at him today. She sits down.',
        defaults,
        ['His knuckles turned white around the cup.', 'His knuckles turned white around the cup.'],
      )
    ).text,
    'He nods there. She set the mug down, and smiled at him today. She sits down.',
  )
  assert.equal(
    (
      await scorchPriors(
        'Her voice comes out strangled, low, furious, and her knuckles go white on the sofa fabric.',
        defaults,
        ['His knuckles turned white around the cup.', 'His knuckles turned white around the cup.'],
      )
    ).text,
    'Her voice comes out strangled, low, furious.',
  )
})

test('a post-comma coordinator tail trims instead of promoting', async () => {
  const udParse = stubUd({
    he: ['nsubj', 'PRON', 'nods'],
    nods: ['root', 'VERB', null],
    she: ['nsubj', 'PRON', 'sets'],
    sets: ['root', 'VERB', null],
    the: ['det', 'DET', 'cup'],
    cup: ['obj', 'NOUN', 'sets'],
    down: ['advmod', 'ADV', 'sets'],
    and: ['cc', 'CCONJ', 'curl'],
    her: ['nmod:poss', 'PRON', 'fingers'],
    fingers: ['nsubj', 'NOUN', 'curl'],
    curl: ['conj', 'VERB', 'sets'],
    above: ['case', 'ADP', 'cords'],
    knotted: ['amod', 'ADJ', 'cords'],
    cords: ['obl', 'NOUN', 'curl'],
    nearby: ['advmod', 'ADV', 'curl'],
  })
  const { text, cuts } = await scorch(
    'He nods there. She sets the cup down, and her fingers curl above knotted cords nearby. She waits there.',
    { customWords: 'her fingers curl' },
    [],
    udParse,
  )
  assert.equal(text, 'He nods there. She sets the cup down. She waits there.')
  assert.equal(cuts[0]?.removed, ', and her fingers curl above knotted cords nearby')
})

test('a post-comma tail inside a quote stops at the quote punctuation, not its attribution', async () => {
  const { text, cuts } = await scorch(
    'He nods. "She works late, filed without looking up." he muttered.',
    { customWords: 'filed' },
  )
  assert.equal(text, 'He nods. "She works late." he muttered.')
  assert.deepEqual(
    cuts.map((cut) => cut.removed),
    [', filed without looking up'],
  )
})

test('a comma-led breath clause trims instead of taking the main clause', async () => {
  const defaults = { useDefaultWords: true, customWords: '' }
  assert.equal(
    (await scorch('She set the cup down, her breath hitched. She waits there today now.', defaults))
      .text,
    'She set the cup down. She waits there today now.',
  )
  assert.equal(
    (
      await scorch(
        'She set the cup down, and her breath hitched. She waits there today now.',
        defaults,
      )
    ).text,
    'She set the cup down. She waits there today now.',
  )
  assert.equal(
    (
      await scorch(
        'She set the heavy cup down on the wooden table and her breath hitched. She waits there today now.',
        defaults,
      )
    ).text,
    'She set the heavy cup down on the wooden table. She waits there today now.',
  )
})

test('a knuckles clause after a closing quote keeps the quote mark', async () => {
  const defaults = { useDefaultWords: true, customWords: '' }
  assert.equal(
    (
      await scorchPriors('"Set that down right now," her knuckles turned white.', defaults, [
        'His knuckles turned white around the cup.',
        'His knuckles turned white around the cup.',
      ])
    ).text,
    '"Set that down right now".',
  )
})

test('pinned comma-led trims never promote through UD arcs, with content words needed to pin the quoted trim above the floor', async () => {
  const defaults = { useDefaultWords: true, customWords: '' }
  const priors = [
    'His knuckles turned white around the cup.',
    'His knuckles turned white around the cup.',
  ]
  assert.equal(
    (await scorchPriors('She set the mug down, her knuckles turning white.', defaults, priors))
      .text,
    'She set the mug down.',
  )
  assert.equal(
    (await scorchPriors('"Set that down right now," her knuckles turning white.', defaults, priors))
      .text,
    '"Set that down right now".',
  )
  assert.equal(
    (
      await scorchPriors(
        'She set the mug down, her knuckles turning white, holding a legal gray area today now.',
        { useDefaultWords: true, customWords: 'legal' },
        priors,
      )
    ).text,
    'She set the mug down, holding a gray area today now.',
  )
})

test('a comma-led lip clause trailing a with-phrase that hangs from the deleted verb trims to the sentence end instead of promoting', async () => {
  assert.equal(
    (
      await scorchPriors(
        'He nods there. Her back arches deeper, tits pressing into your squeezing palms, and she bites her lip with a practiced little giggle. She waits there today.',
        { useDefaultWords: true, customWords: '' },
        [],
      )
    ).text,
    'He nods there. Her back arches deeper, tits pressing into your squeezing palms. She waits there today.',
  )
})

test('a comma-led lip clause whose trailing adjective modifies the deleted verb trims its clause instead of stranding it', async () => {
  /** @type {Array<[string, number, string, string]>} */
  const spec = [
    ['She', 2, 'nsubj', 'PRON'],
    ['swallowed', 0, 'root', 'VERB'],
    ['the', 4, 'det', 'DET'],
    ['word', 2, 'obj', 'NOUN'],
    ['"', 6, 'punct', 'PUNCT'],
    ['please', 4, 'appos', 'INTJ'],
    ['"', 6, 'punct', 'PUNCT'],
    ['visibly', 10, 'advmod', 'ADV'],
    [',', 10, 'punct', 'PUNCT'],
    ['bit', 2, 'conj', 'VERB'],
    ['her', 12, 'nmod:poss', 'PRON'],
    ['lip', 10, 'obj', 'NOUN'],
    ['white', 10, 'advmod', 'ADJ'],
    [',', 15, 'punct', 'PUNCT'],
    ['offered', 2, 'conj', 'VERB'],
    ['titles', 15, 'obj', 'NOUN'],
    ['instead', 15, 'advmod', 'ADV'],
    ['.', 2, 'punct', 'PUNCT'],
  ]
  const udParse = async (/** @type {string[]} */ texts) =>
    texts.map((text) => {
      if (!text.includes('bit her lip white')) return []
      let at = 0
      return spec.map(([word, head, deprel, upos]) => {
        const start = text.indexOf(word, at)
        at = start + word.length
        return { text: word, start, end: at, head, deprel, upos }
      })
    })
  const result = await redpen(
    'He nods there. She swallowed the word "please" visibly, bit her lip white, offered titles instead. She waits there today.',
    scorer([], 0.999, udParse),
    {
      ...DEFAULTS,
      useDefaultWords: true,
      customWords: '',
      opaqueTags: [],
      scorchFallback: 0.35,
    },
  )
  assert.equal(
    result.text,
    'He nods there. She swallowed the word "please" visibly, offered titles instead. She waits there today.',
  )
})

test('a determiner before an ambiguous plural noun leaves no fragment', async () => {
  assert.equal(
    (
      await scorch(
        'He nods there. Before the receipt finishes printing you grab her wrist and walk away quickly. She waits there.',
        { customWords: 'receipt' },
      )
    ).text,
    'He nods there. She waits there.',
  )
})

test('a copula predicate cut takes the whole sentence, a kept complement stays partial', async () => {
  const defaults = { useDefaultWords: true, customWords: '' }
  const kept = 'He nods there. She waits there.'
  const tropes = ["It's illegal.", 'The shirt is illegal, she said today now.']
  const results = await Promise.all(
    tropes.map((trope) => scorch(`He nods there. ${trope} She waits there.`, defaults)),
  )
  results.forEach((result, at) => {
    assert.equal(result.text, kept, tropes[at])
  })
  assert.equal(
    (
      await scorch("He nods there. You're wrecked today. She waits there.", {
        customWords: 'wrecked',
      })
    ).text,
    kept,
  )
  const partial = await scorch(
    'He nods there. Like a filed gray area today now. She waits.',
    defaults,
  )
  assert.ok(partial.text.includes('a gray area'), partial.text)
})

test('a predicate adjective between copula and deleted noun strands the copula', async () => {
  const kept = 'He nods there. She waits there.'
  for (const trope of [
    'That was sheer blatant treason.',
    'She felt pure treason in that moment.',
  ]) {
    const result = await scorch(`He nods there. ${trope} She waits there.`, {
      customWords: 'treason',
    })
    assert.equal(result.text, kept, trope)
  }
  const partial = await scorch(
    "It's pure treason law she carried with her every day. He nods there.",
    { customWords: 'treason' },
  )
  assert.equal(partial.text, "It's pure law she carried with her every day. He nods there.")
})

test('linking and transitive verbs strand a deleted predicate noun', async () => {
  const kept = 'He nods there. She waits there.'
  const cases = [
    ['It became pure cold treason today now.', 'treason'],
    ['She remained pure blatant treason today now.', 'treason'],
    ['It turned pure blatant treason today now.', 'treason'],
    ['He walked in today and became pure blatant treason.', 'treason'],
    ['They showed pure blatant compliance in court today now.', 'compliance'],
    ['He wanted pure justice in that room today now.', 'justice'],
  ]
  const results = await Promise.all(
    cases.map(([trope, words]) =>
      scorch(`He nods there. ${trope} She waits there.`, { customWords: words }),
    ),
  )
  results.forEach((result, at) => {
    assert.equal(result.text, kept, cases[at][0])
  })
})

test('a verbless interior clause with only modifiers kept takes the whole sentence', async () => {
  const text =
    'He nods there. He laughed, blatant treason plain to see, and left the room today. She waits there.'
  assert.equal(
    (await scorch(text, { customWords: 'treason' })).text,
    'He nods there. She waits there.',
  )
})

test('a deleted participle with no kept predicate takes the whole clause', async () => {
  const text =
    'He nods there. "Drop noted, whatever, just, deeper, pookie, plee—" the please slips out and she disowns it with a moan. She waits there.'
  assert.equal(
    (await scorch(text, { customWords: 'noted' })).text,
    'He nods there. She waits there.',
  )
})

test('a deleted verb before a kept adverb strands its subject', async () => {
  const kept = 'He nods there. She waits there.'
  for (const trope of [
    'She noted quickly before leaving today now.',
    'That was the one thing she noted, right then today now.',
  ]) {
    const result = await scorch(`He nods there. ${trope} She waits there.`, {
      customWords: 'noted',
    })
    assert.equal(result.text, kept, trope)
  }
})

test('a determiner before a pronoun continuation takes the whole sentence', async () => {
  const text = "He nods there. That's a ledger I just invented today now. She waits there."
  assert.equal(
    (
      await scorch(text, {
        customWords: String.raw`/ledger I just invented[^.!?\n]*/iu`,
      })
    ).text,
    'He nods there. She waits there.',
  )
})

test('a compound subject head cut takes the whole sentence', async () => {
  const kept = 'He nods there. She waits there.'
  const cases = [
    ['Fanum tax applies to everyone here today now.', 'tax'],
    ['The read receipt deployed there today now.', 'receipt'],
  ]
  const results = await Promise.all(
    cases.map(([trope, words]) =>
      scorch(`He nods there. ${trope} She waits there.`, { customWords: words }),
    ),
  )
  results.forEach((result, at) => {
    assert.equal(result.text, kept, cases[at][0])
  })
})

test('a verb-tagged noun adjunct strands its subject head', async () => {
  const kept = 'He nods there. She waits there.'
  const text = await scorch(
    'He nods there. Read receipt deployed itself onto the desk today now. She waits there.',
    { customWords: 'receipt' },
  )
  assert.equal(text.text, kept)
})

test('a lone contraction in a verbless clause fragment takes the whole sentence', async () => {
  for (const opening of ["I'd filed", "We've filed", "He'll filed"]) {
    const result = await scorch(
      `He nods there. ${opening}, then left immediately and drove away fast. She waits there.`,
      {
        customWords: 'filed',
      },
    )
    assert.equal(result.text, 'He nods there. She waits there.', opening)
  }
})

test('a deleted head in a verbless prepositional clause takes the whole sentence', async () => {
  const text = await scorch(
    'He nods there. She smiled today, velvet touch on her skin warm now. She waits there.',
    { customWords: 'touch' },
  )
  assert.equal(text.text, 'He nods there. She waits there.')
})

test('a one-word verbless interior clause fragment takes the whole sentence', async () => {
  const udParse = stubUd({
    he: ['nsubj', 'PRON', 'came'],
    came: ['root', 'VERB', null],
    in: ['case', 'ADP', 'came'],
    today: ['advmod', 'NOUN', 'came'],
    drop: ['nsubj', 'NOUN', 'noted'],
    noted: ['conj', 'VERB', 'came'],
    and: ['cc', 'CCONJ', 'left'],
    left: ['conj', 'VERB', 'came'],
    the: ['det', 'DET', 'room'],
    room: ['obj', 'NOUN', 'left'],
    now: ['advmod', 'ADV', 'came'],
  })
  const text = await scorch(
    'He nods there. He came in today, drop noted, and left the room now. She waits there.',
    { customWords: 'noted' },
    [],
    udParse,
  )
  assert.equal(text.text, 'He nods there. She waits there.')
})

test('a comma before the match blocks coordinator and complement stranding', async () => {
  const coordinator = await scorch('She stood powerful and, canon, she left the room today now.', {
    customWords: 'canon',
  })
  assert.ok(coordinator.text.includes('she left the room'), coordinator.text)
  const complement = await scorch('She counts, terms, on her fingers today now and then.', {
    customWords: 'terms',
  })
  assert.ok(complement.text.includes('on her fingers'), complement.text)
})

test('a triple repeat match includes its final punctuation', async () => {
  const { cuts } = await scorch('He nods there. "Okay. Okay. Okay." she said slowly today now.', {
    useDefaultWords: true,
    customWords: '',
  })
  assert.equal(cuts[0].why?.hits[0].text, 'Okay. Okay. Okay.')
})

test('a space-separated triple repeat matches without punctuation', async () => {
  const defaults = { useDefaultWords: true, customWords: '' }
  const cases = [
    ['He nods there. Okay okay okay then she said it again today. She waits.', 'Okay okay okay'],
    ['He nods there. Fine fine fine she said and turned away today. She waits.', 'Fine fine fine'],
  ]
  const results = await Promise.all(cases.map(([text]) => scorch(text, defaults)))
  results.forEach(({ cuts }, at) => {
    assert.equal(cuts[0].why?.hits[0].text, cases[at][1], cases[at][0])
  })
})

test('legal, ledger, sued and spine tropes match by default', async () => {
  const defaults = { useDefaultWords: true, customWords: '' }
  const cases = [
    ["Chat, log it, that's illegal, we have a guest in the driveway today.", 'illegal'],
    ['She will grade the whole ledger before she trusts your hands today.', 'ledger'],
    ["You're a doctor, sued, she said and slammed the door loudly today.", 'sued'],
    ['Then her spine straightens like a switch in the quiet room today.', 'spine straightens'],
  ]
  const results = await Promise.all(
    cases.map(([sentence]) =>
      scorchPriors(`He nods there. ${sentence} She waits there.`, defaults, [
        `He nods there. ${sentence} She waits there.`,
        `He nods there. ${sentence} She waits there.`,
      ]),
    ),
  )
  results.forEach(({ cuts }, at) => {
    const [, hit] = cases[at]
    const hits = cuts.flatMap((cut) => cut.why?.hits.map((entry) => entry.text) ?? [])
    assert.ok(
      hits.some((text) => text.toLowerCase().includes(hit)),
      `${hit}: ${hits.join(', ')}`,
    )
  })
})

test('a mid-sentence cut does not leave doubled commas', async () => {
  assert.equal(
    (await scorch('Vova standing, wrecked, two steps away today.', { customWords: 'wrecked' }))
      .text,
    'Vova standing, two steps away today.',
  )
})

test('body patterns cover past tense forms', async () => {
  const defaults = { useDefaultWords: true, customWords: '' }
  assert.equal(
    (
      await scorchPriors(
        'He nods there. His breath hitched in his chest today now. She waits there.',
        defaults,
        [
          'His breath hitched in his chest today now.',
          'His breath hitched in his chest today now.',
        ],
      )
    ).text,
    'He nods there. She waits there.',
  )
  assert.equal(
    (
      await scorchPriors(
        'He nods there. The muscle in his jaw twitched once there today. She waits there.',
        defaults,
        [
          'The muscle in his jaw twitched once there today.',
          'The muscle in his jaw twitched once there today.',
        ],
      )
    ).text,
    'He nods there. She waits there.',
  )
})

test('the built-in list and custom words apply independently', async () => {
  const text = 'Like a filed gray area here today.'
  assert.equal((await scorch(text, { customWords: 'gray' })).text, 'Like a filed area here today.')
  assert.equal(
    (await scorch(text, { useDefaultWords: true, customWords: 'gray' })).text,
    'Like a area here today.',
  )
})

test('scorch deletes inside quotation marks', async () => {
  assert.equal(
    (await scorch('"That legal claim stands," she says to him.', { customWords: 'legal' })).text,
    '"That claim stands," she says to him.',
  )
})

test('an emptied quote pair and its spare spaces are cleaned away', async () => {
  const udParse = stubUd({
    he: ['nsubj', 'PRON', 'said'],
    said: ['root', 'VERB', null],
    legal: ['advmod', 'ADJ', 'said'],
    loudly: ['advmod', 'ADV', 'said'],
    today: ['advmod', 'NOUN', 'said'],
  })
  assert.equal(
    (await scorch('He said "legal" loudly today.', { customWords: 'legal' }, [], udParse)).text,
    'He said loudly today.',
  )
})

test('a quote emptied to its period leaves no empty quote pair behind', async () => {
  const settings = { customWords: 'filed' }
  assert.equal(
    (
      await scorch(
        'He nods first. She slowly said those words, "Filed." She waits there.',
        settings,
      )
    ).text,
    'He nods first. She slowly said those words, She waits there.',
  )
  assert.equal(
    (
      await scorch(
        'He nods first. She slowly said those words, “Filed.” She waits there.',
        settings,
      )
    ).text,
    'He nods first. She slowly said those words, She waits there.',
  )
})

test('a trailing fallen quote goes whole and leaves no stranded comma', async () => {
  const { text, cuts } = await scorch(
    'She quietly stepped into the bright room and said, "Filed."',
    { customWords: 'filed' },
  )
  assert.equal(text, 'She quietly stepped into the bright room and said')
  assert.deepEqual(
    cuts.map((cut) => cut.removed),
    ['"Filed."'],
  )
})

test('opaque tag values are scorched while the tags themselves survive, and a cut that would empty the element is skipped whole', async () => {
  const text = '<sola_hud>Legal status stands calm today.</sola_hud> He nods.'
  assert.equal(
    (await scorch(text, { customWords: 'legal', opaqueTags: 'sola_hud', scorchOpaque: true })).text,
    '<sola_hud> status stands calm today.</sola_hud> He nods.',
  )
  assert.equal(
    (
      await scorch('<sola_hud>Legal.</sola_hud> He nods.', {
        customWords: 'legal',
        opaqueTags: 'sola_hud',
        scorchOpaque: true,
      })
    ).text,
    '<sola_hud>Legal.</sola_hud> He nods.',
  )
})

test('style, script, and comment contents are untouched', async () => {
  assert.equal(
    (await scorch('<style>.legal{}</style> He nods.', { customWords: 'legal' })).text,
    '<style>.legal{}</style> He nods.',
  )
  assert.equal(
    (await scorch('<script>legal()</script> He nods.', { customWords: 'legal' })).text,
    '<script>legal()</script> He nods.',
  )
  assert.equal(
    (await scorch('<!-- legal --> He nods.', { customWords: 'legal' })).text,
    '<!-- legal --> He nods.',
  )
})

test('tag attributes are untouched', async () => {
  assert.equal(
    (await scorch('<span title="legal">He nods.</span>', { customWords: 'legal' })).text,
    '<span title="legal">He nods.</span>',
  )
})

test('cleanup never rewrites empty or punctuated attributes', async () => {
  assert.equal(
    (await scorch('<span title="">Legal. He nods.</span>', { customWords: 'legal' })).text,
    '<span title=""> He nods.</span>',
  )
  const text = '<sola_hud title="a  ,  b">Legal status stands calm today.</sola_hud> He nods.'
  assert.equal(
    (await scorch(text, { customWords: 'legal', opaqueTags: 'sola_hud', scorchOpaque: true })).text,
    '<sola_hud title="a  ,  b"> status stands calm today.</sola_hud> He nods.',
  )
})

test('cleanup leaves nested markup, raw blocks, and indentation inside opaque untouched', async () => {
  const original =
    'Ledger noted. She smiled at him warmly.\n<details>\n  <summary>Notes</summary>\n    - <b>bold</b> item here\n<style>.x{content:"a  b"}</style>\n</details>'
  const { text } = await redpen(original, scorer([]), DEFAULTS)
  assert.equal(
    text,
    'She smiled at him warmly.\n<details>\n  <summary>Notes</summary>\n    - <b>bold</b> item here\n<style>.x{content:"a  b"}</style>\n</details>',
  )
})

test('an unrelated cut leaves empty tags and spacing inside an untouched opaque HUD alone', async () => {
  const hud =
    '<sola_hud><div class="hp-fill" style="width:72%"></div><i class="fa-solid fa-heart"></i>HP:  100  |  MP:  50</sola_hud>'
  const { text } = await scorch(`${hud} She noticed the ledger today now.`, {
    customWords: 'ledger',
    opaqueTags: 'sola_hud',
    scorchOpaque: false,
  })
  assert.equal(text, `${hud} She noticed the ledger today now.`)
})

test('cleanup prunes only tags emptied by the cut, not pre-existing empty tags', async () => {
  const { text } = await scorch(
    'She kept <i class="fa-solid fa-heart"></i> a <b>ledger</b> book warm today now.',
    { customWords: 'ledger' },
  )
  assert.equal(text, 'She kept <i class="fa-solid fa-heart"></i> a book warm today now.')
})

test('opaque spacing is scrubbed only when scorching inside opaque tags', async () => {
  const { text } = await scorch('<sola_hud>HP:  legal 100</sola_hud> She sits down today.', {
    customWords: 'legal',
    opaqueTags: 'sola_hud',
    scorchOpaque: true,
  })
  assert.equal(text, '<sola_hud>HP: 100</sola_hud> She sits down today.')
})

test('a quote inside a comment does not flip closing-quote spacing for the reply', async () => {
  const original = '<!-- a " comment --> She said "hello ." Ledger noted. He smiled warmly at her.'
  const { text } = await redpen(original, scorer([]), DEFAULTS)
  assert.equal(text, '<!-- a " comment --> She said "hello." He smiled warmly at her.')
})

test('an empty word list is a no-op', async () => {
  assert.deepEqual(await scorch('Legal stuff.', { customWords: '' }), {
    text: 'Legal stuff.',
    cuts: [],
    spans: [],
    failed: false,
  })
  assert.equal((await scorch('Legal stuff.', { customWords: [] })).text, 'Legal stuff.')
})

test('a status line is protected, bare, tag-wrapped, or inside a scorched quote', async () => {
  const cases = [
    ['[legal status]\nHe nods.', '[legal status]\nHe nods.'],
    ['<small>[legal status]</small>\nHe nods.', '<small>[legal status]</small>\nHe nods.'],
    ['<p>[legal status]</p>\nHe nods.', '<p>[legal status]</p>\nHe nods.'],
  ]
  const results = await Promise.all(cases.map(([input]) => scorch(input, { customWords: 'legal' })))
  results.forEach((result, at) => {
    assert.equal(result.text, cases[at][1])
  })
  const { text } = await scorch(
    '"That\'s a new rule.\n[🕰️ Morning]\nI just made it up tonight." She smiles at him there.',
    { customWords: 'new rule' },
  )
  assert.equal(text, '"[🕰️ Morning]\nI just made it up tonight." She smiles at him there.')
})

test('trailingQuote skips a tag whose quoted attribute holds a >', () => {
  const text = '"Done." <b title="a>b"> '
  assert.equal(trailingQuote(text, 0, text.length), 6)
})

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
// Priors are previous replies selected and windowed by the caller, so absent priors never fire a repeat-gated entry.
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

test('guard values prefer the promoting whole contributor over an earlier partial so counts match the guard scope', () => {
  const contributors = [
    {
      whole: false,
      ranges: [],
      matches: [],
      guards: [],
      fraction: 0.33,
      keptPieces: 11,
      keptContent: 3,
    },
    {
      whole: true,
      ranges: [],
      matches: [],
      guards: [],
      fraction: 0.9,
      keptPieces: 1,
      keptContent: 0,
    },
  ]
  assert.deepEqual(guardValuesFrom(contributors), {
    fraction: 0.9,
    keptPieces: 1,
    keptContent: 0,
  })
  assert.deepEqual(guardValuesFrom([...contributors].reverse()), {
    fraction: 0.9,
    keptPieces: 1,
    keptContent: 0,
  })
  const partials = contributors.map(({ whole: _whole, ...rest }) => ({ whole: false, ...rest }))
  assert.deepEqual(guardValuesFrom(partials), { fraction: 0.33, keptPieces: 11, keptContent: 3 })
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

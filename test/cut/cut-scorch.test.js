import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULTS, redpen } from '../../src/cut/cut.js'
import { patternKey } from '../../src/core/ignore-store.js'
import { BODY_FIRST_PATTERNS } from '../../src/lists/list-body.js'
import { assertSpanInvariant, run, scorer, scorch } from '../scorer.js'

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

test('scorch keeps phrase and regex entries exact and verb lemmas typed', async () => {
  {
    const text = 'He smelled of ozone.'
    assert.equal((await scorch(text, { customWords: 'smell-test' })).text, text)
  }
  {
    const text = 'He smelled test of ozone.'
    assert.equal((await scorch(text, { customWords: 'smell test' })).text, text)
  }
  {
    const text = 'He smelled of ozone today now.'
    assert.equal((await scorch(text, { customWords: '/smell/' })).text, text)
    assert.equal(
      (
        await scorch('He smelled of ozone today now. She waits there.', {
          customWords: '/smelled/',
        })
      ).text,
      'She waits there.',
    )
  }
  {
    const text = 'The smells are strong today now.'
    assert.equal((await scorch(text, { customWords: 'smell' })).text, text)
  }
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

test('semicolons and apostrophes do not turn field labels into cuttable text', async () => {
  const original =
    '<bond>- [T] State ready; current rule: keep the door closed today\nHe waits there.</bond> She leaves now.'
  const result = await scorch(original, {
    customWords: 'current rule',
    opaqueTags: 'bond',
    scorchOpaque: true,
  })
  assert.equal(result.text, original)
  const labelled = "Worker's mood: calm today\nHe waits there."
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

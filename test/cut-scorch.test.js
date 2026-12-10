import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULTS, redpen } from '../src/cut.js'
import { DEFAULT_WORDS, splitList } from '../src/lists.js'
import { analyzeSentences, entryLemmas } from '../src/pos.js'
import { pieces } from '../src/text.js'
import { assertSpanInvariant, run, scorch } from './scorer.js'

const SINGLE_WORD = /^[\p{L}\p{N}]+$/u

test('the model lane runs before scorch', async () => {
  const text = 'He nods. That goes in my ledger.'
  const cold = async (value) => pieces(value).map((p) => ({ ...p, prob: 0.01 }))
  const result = await redpen(text, cold, DEFAULTS)
  assert.equal(result.text, 'He nods.')
  assert.deepEqual(
    result.cuts.map((c) => c.kind),
    ['scorch'],
  )
})

test('scorch cannot empty the message either', async () => {
  const text = 'That goes in my ledger.'
  const cold = async (value) => pieces(value).map((p) => ({ ...p, prob: 0.01 }))
  const result = await redpen(text, cold, DEFAULTS)
  assert.deepEqual(result, { text, cuts: [], spans: [], failed: false })
})

test('a listed word is deleted and the spacing closes up', async () => {
  const { text, cuts } = await scorch('like a legal gray area', { customWords: 'legal' })
  assert.equal(text, 'like a gray area')
  assert.deepEqual(
    cuts.map((c) => [c.kind, c.removed]),
    [['scorch', 'legal']],
  )
})

test('scorch why records a partial word hit with no guards', async () => {
  const original = 'like a legal gray area'
  const { text, cuts } = await scorch(original, { customWords: 'legal' })
  assert.equal(text, 'like a gray area')
  assert.deepEqual(cuts, [
    {
      kind: 'scorch',
      removed: 'legal',
      span: [7, 12],
      why: { hits: [{ text: 'legal', source: 'word' }], verdict: 'partial', guards: [] },
    },
  ])
  assertSpanInvariant(original, cuts)
})

test('scorch why records a promoted whole sentence with the fraction guard', async () => {
  const original = 'He nods. Her legal claim stands firm.'
  const { text, cuts } = await scorch(original, { customWords: 'legal claim' })
  assert.equal(text, 'He nods.')
  assert.equal(cuts.length, 1)
  assert.equal(cuts[0].why.verdict, 'whole')
  assert.ok(cuts[0].why.guards.includes('fraction'))
  assert.deepEqual(cuts[0].why.hits, [{ text: 'legal claim', source: 'word' }])
  assertSpanInvariant(original, cuts)
})

test('scorch why records a fallen quote as a whole verdict', async () => {
  const original = 'He nods first. "That is illegal." she said slowly today now. She waits there.'
  const { text, cuts } = await scorch(original, { customWords: 'illegal' })
  assert.equal(text, 'He nods first. She said slowly today now. She waits there.')
  assert.equal(cuts.length, 1)
  assert.equal(cuts[0].why.verdict, 'whole')
  assert.deepEqual(cuts[0].why.guards, ['below'])
  assert.deepEqual(cuts[0].why.hits, [{ text: 'illegal', source: 'word' }])
  assertSpanInvariant(original, cuts)
})

test('scorch why keeps fallen quote guards off a surviving outside match', async () => {
  const original =
    'He nods first. "That is illegal." she said slowly checking ledger today now. She waits there.'
  const { text, cuts } = await scorch(original, { customWords: 'illegal|ledger' })
  assert.equal(text, 'He nods first. She said slowly checking today now. She waits there.')
  assert.equal(cuts.length, 2)
  assert.equal(cuts[0].why.verdict, 'whole')
  assert.deepEqual(cuts[0].why.guards, ['below'])
  assert.deepEqual(cuts[0].why.hits, [{ text: 'illegal', source: 'word' }])
  assert.equal(cuts[1].why.verdict, 'partial')
  assert.deepEqual(cuts[1].why.guards, [])
  assert.deepEqual(cuts[1].why.hits, [{ text: 'ledger', source: 'word' }])
  assertSpanInvariant(original, cuts)
})

test('scorch why records a lemma hit with its lemma', async () => {
  const original = 'He smelled of ozone today now.'
  const { text, cuts } = await scorch(original, { customWords: 'smell' })
  assert.equal(text, 'He of ozone today now.')
  assert.deepEqual(cuts[0].why.hits, [{ text: 'smelled', source: 'lemma', lemma: 'V:smell' }])
  assert.equal(cuts[0].why.verdict, 'partial')
  assert.deepEqual(cuts[0].why.guards, [])
  assertSpanInvariant(original, cuts)
})

test('scorch why records a regex hit', async () => {
  const original = 'He smelled of ozone today now.'
  const { text, cuts } = await scorch(original, { customWords: '/smelled/' })
  assert.equal(text, 'He of ozone today now.')
  assert.deepEqual(cuts[0].why.hits, [{ text: 'smelled', source: 'regex' }])
  assert.equal(cuts[0].why.verdict, 'partial')
  assert.deepEqual(cuts[0].why.guards, [])
  assertSpanInvariant(original, cuts)
})

test('scorch why records a structural hit', async () => {
  const original = 'He nods there. His knuckles turned white around the cup. She sits down.'
  const { text, cuts } = await scorch(original, { useDefaultWords: true, customWords: '' })
  assert.equal(text, 'He nods there. She sits down.')
  assert.equal(cuts.length, 1)
  assert.deepEqual(cuts[0].why.hits, [{ text: 'His knuckles turned white', source: 'structural' }])
  assert.equal(cuts[0].why.verdict, 'whole')
  assert.ok(cuts[0].why.guards.includes('fraction'))
  assertSpanInvariant(original, cuts)
})

test('scorch deletes a verb whose infinitive is listed', async () => {
  assert.equal(
    (await scorch('He smelled of ozone today now.', { customWords: 'smell' })).text,
    'He of ozone today now.',
  )
})

test('scorch deletes a singular noun listed in the plural', async () => {
  // The deleted subject noun strands the verb, so the whole sentence goes.
  assert.equal(
    (await scorch('The clause binds the parties. He nods there today.', { customWords: 'clauses' }))
      .text,
    'He nods there today.',
  )
})

test('scorch deletes a plural noun listed in the singular', async () => {
  assert.equal(
    (await scorch('The clauses bind the parties. He nods there today.', { customWords: 'clause' }))
      .text,
    'He nods there today.',
  )
})

test('scorch deletes a listed plural by exact match as well as lemma', async () => {
  assert.equal(
    (await scorch('The clauses bind the parties. He nods there today.', { customWords: 'clauses' }))
      .text,
    'He nods there today.',
  )
})

test('scorch deletes the main verb and keeps its auxiliary for a listed infinitive', async () => {
  assert.equal(
    (await scorch('He has smelled the ozone today.', { customWords: 'smell' })).text,
    'He has the ozone today.',
  )
})

test('scorch deletes the main verb and leaves its complement gerund alone', async () => {
  const text = 'He stopped smelling the ozone today now.'
  assert.equal(
    (await scorch(text, { customWords: 'stop' })).text,
    'He smelling the ozone today now.',
  )
  assert.equal((await scorch(text, { customWords: 'smell' })).text, text)
})

test('scorch deletes a phrasal main verb and leaves its complement gerund alone', async () => {
  const text = 'He gave up smoking today now.'
  assert.equal((await scorch(text, { customWords: 'give' })).text, 'He up smoking today now.')
  assert.equal((await scorch(text, { customWords: 'smoke' })).text, text)
})

test('scorch deletes a verb after an infinitive marker for a listed inflected form', async () => {
  assert.equal(
    (await scorch('He had to smell the ozone today now.', { customWords: 'smelled' })).text,
    'He had to the ozone today now.',
  )
})

test('scorch deletes a bare plural listed in the singular', async () => {
  assert.equal(
    (await scorch('He read clauses today now.', { customWords: 'clause' })).text,
    'He read today now.',
  )
})

test('scorch deletes a singular listed in the plural after an article', async () => {
  assert.equal(
    (await scorch('He read a clause today now.', { customWords: 'clauses' })).text,
    'He read a today now.',
  )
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
    (await scorch('He smelled of ozone today now.', { customWords: '/smelled/' })).text,
    'He of ozone today now.',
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

test('a trap form still deletes by exact match, and its base form lemmatizes the verb', async () => {
  // Deleting just the verb would strand `I the ozone`; the verb guard
  // takes the whole sentence instead.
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

test('entry lemmas are typed, skip trap forms, and are cached by entry list', async () => {
  const words = ['smell', 'clauses', 'logged', 'noted', 'fined']
  const first = await entryLemmas(words)
  assert.deepEqual([...first].sort(), ['N:clause', 'V:smell'])
  first.delete('V:smell')
  assert.deepEqual([...(await entryLemmas(words))].sort(), ['N:clause', 'V:smell'])
  assert.deepEqual(await analyzeSentences('   '), {
    tagsBySpan: new Map(),
    lemmasBySpan: new Map(),
    structural: [],
  })
})

test('built-in gerund nouns do not lemmatize to ordinary verbs', async () => {
  const lemmas = await entryLemmas(
    splitList(DEFAULT_WORDS).filter((word) => SINGLE_WORD.test(word)),
  )
  // `rule` itself is a listed word and lemmatizes on its own reading;
  // the trapped `-ing` forms must not add hear/file from legal nouns.
  assert.equal(lemmas.has('V:hear'), false)
  assert.equal(lemmas.has('V:file'), false)
  assert.equal(lemmas.has('V:bind'), false)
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
    'Evidence: claim stands.',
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
  })
  assert.ok(text.includes('Traits:') && text.includes('sharp') && !text.includes('currency'))
})

test('a pipe-delimited field label is never scorched', async () => {
  const text = '- Side: filed down | Progress: halted today\nHe nods there today.'
  assert.equal((await scorch(text, { customWords: 'progress' })).text, text)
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
  assert.equal((await scorch(spared[0], defaults)).text, spared[0])
  assert.equal((await scorch(spared[1], defaults)).text, spared[1])
  assert.equal((await scorch(spared[2], defaults)).text, spared[2])
  assert.equal((await scorch(spared[3], defaults)).text, spared[3])
  assert.equal(
    (await scorch('He nods there. Strike one for the ledger tonight. She sits down.', defaults))
      .text,
    'He nods there. She sits down.',
  )
  assert.equal(
    (await scorch('He nods there. Point one. She sits down.', defaults)).text,
    'He nods there. She sits down.',
  )
  assert.equal(
    (await scorch('He nods there. Count: three for the ledger. She sits down.', defaults)).text,
    'He nods there. She sits down.',
  )
  assert.equal(
    (await scorch('He nods there. Exhibit A: the ledger page. She sits down.', defaults)).text,
    'He nods there. She sits down.',
  )
  assert.equal(
    (
      await scorch(
        'He nods there. You did the dishes, in the sink, at midnight sharp. She sits down.',
        defaults,
      )
    ).text,
    'He nods there. She sits down.',
  )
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

test('everyday inflections of balance, claim and condition are spared by default', async () => {
  const defaults = { useDefaultWords: true, customWords: '' }
  for (const text of [
    'She balanced on the railing with both arms out wide.',
    'She is claiming credit for the work done here today.',
    'Her medical condition kept her home today now.',
  ]) {
    // biome-ignore lint/performance/noAwaitInLoops: sequential scorch calls keep failure output readable
    assert.equal((await scorch(`He nods there. ${text}`, defaults)).text, `He nods there. ${text}`)
  }
})

test('broken remnants promote to whole instead of stranding function words', async () => {
  const defaults = { useDefaultWords: true, customWords: '' }
  for (const sentence of [
    'The ledger snaps shut on the desk today.',
    'A sterile procedure is documented here now.',
    'There is no invoice on that one tonight.',
    'The ledger applies to anything in this room tonight.',
  ]) {
    // biome-ignore lint/performance/noAwaitInLoops: sequential scorch calls keep failure output readable
    assert.equal((await scorch(`He nods there. ${sentence}`, defaults)).text, 'He nods there.')
  }
})

test('a whole cut before a closing tag keeps the tag out of the span', async () => {
  const original = '<div>Some intro text here. "Filed under legal protocol now</div> He nods there.'
  const { cuts } = await scorch(original, {
    useDefaultWords: true,
    customWords: '',
    opaqueTags: 'div',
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

test('scorch packs gate their entries independently', async () => {
  const defaults = { useDefaultWords: true, customWords: '' }
  const billed = 'He nods there. He paid the bill at the counter today.'
  assert.equal((await scorch(billed, defaults)).text, billed)
  assert.equal((await scorch(billed, { ...defaults, packAggressive: true })).text, 'He nods there.')
  const velvet = 'He nods there. She spoke in a velvet voice today now.'
  assert.equal((await scorch(velvet, defaults)).text, velvet)
  assert.equal(
    (await scorch(velvet, { ...defaults, packErotica: true })).text,
    'He nods there. She spoke in a voice today now.',
  )
  const breath = 'He nods there. Her breath hitches in her chest today.'
  assert.equal((await scorch(breath, { ...defaults, packBody: false })).text, breath)
  assert.equal((await scorch(breath, defaults)).text, 'He nods there.')
  const quip = 'He nods there. Most people would just accept that now.'
  assert.equal((await scorch(quip, { ...defaults, packQuotes: false })).text, quip)
  assert.equal((await scorch(quip, defaults)).text, 'He nods there.')
})

test('structural patterns cut goldfish-mouth and white-knuckles sentences', async () => {
  const defaults = { useDefaultWords: true, customWords: '' }
  const kept = 'He nods there. She sits down.'
  const tropes = [
    'Her mouth opens, then closes, then opens again.',
    'His jaw opens and closes and opens again.',
    'His mouth slowly opened, closed, and opened again.',
    'His mouth that opens, closes and opens again.',
    'His knuckles turned white around the cup.',
    'His knuckles that turn white gripped the cup.',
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
  ]
  const sparedResults = await Promise.all(spared.map((text) => scorch(text, defaults)))
  sparedResults.forEach((result, at) => {
    assert.equal(result.text, spared[at])
  })
})

test('structural indictment cuts every verb, spare praise and uncommaed prose', async () => {
  const defaults = { useDefaultWords: true, customWords: '' }
  const kept = 'He nods there. She sits down.'
  const tropes = [
    'You left the key, on the counter, at noon.',
    'You stood there, in the doorway, at midnight.',
    '"You left the key, on the counter, at noon."',
    'And you left the key, on the counter, at noon.',
    'No, you left the key, on the counter, at noon.',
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
        'He nods first. "You left the cup, in the kitchen, at noon…" she said slowly today now. She waits there.',
        defaults,
      )
    ).text,
    'He nods first. She said slowly today now. She waits there.',
  )
})

test('a partial cut ending after a dangling function word takes the whole sentence', async () => {
  const kept = 'He nods there. She sits down.'
  const cases = [
    ['He nods there. She quietly lost her balance. She sits down.', 'balance'],
    ['He nods there. She quietly broke the vase. She sits down.', 'vase'],
    ['He nods there. She quietly relied on balance. She sits down.', 'balance'],
    ['He nods there. She quietly lost her balance, then smiled there. She sits down.', 'balance'],
  ]
  const results = await Promise.all(
    cases.map(([text, words]) => scorch(text, { customWords: words })),
  )
  results.forEach((result) => {
    assert.equal(result.text, kept)
  })
})

test('built-in patterns stop at newlines, ellipses and closing quotes', async () => {
  const defaults = { useDefaultWords: true, customWords: '' }
  assert.equal(
    (await scorch('"Strike one"\n\nHe stared at her. She waits there.', defaults)).text,
    'He stared at her. She waits there.',
  )
  assert.equal(
    (await scorch('He nods there. Exhibit A... She backed away slowly.', defaults)).text,
    'He nods there. She backed away slowly.',
  )
  // Intl.Segmenter does not split at U+2026 even before a capital; outcome documented, no merge rule (R1).
  assert.equal(
    (await scorch('He nods there. Exhibit A… She backed away slowly.', defaults)).text,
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
    "You can't just say 'maybe' and walk away like nothing happened there today!",
    'There are rules about how you talk to people here.',
    'There are laws about how you talk to people here in this town.',
    "That's the law around here and everyone knows it well enough.",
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

test('a fallback crossing out of a multi-sentence quote cuts past the closing mark', async () => {
  const original =
    'She watches. "Well then. Learn from ME—" The recording takes everything now, the mug set down careful like evidence. She waits there.'
  const { text, cuts } = await scorch(original, { customWords: 'evidence' })
  assert.equal(text, 'She watches. "Well then. " She waits there.')
  assert.ok(cuts.some((cut) => cut.removed.includes('evidence')))
  assertSpanInvariant(original, cuts)
})

test('a cut quote capitalises its orphaned lowercase attribution', async () => {
  assert.equal(
    (
      await scorch(
        'He nods first. "That\'s illegal!" she snapped at him loudly. She waits there.',
        {
          customWords: "that's illegal",
        },
      )
    ).text,
    'He nods first. She snapped at him loudly. She waits there.',
  )
})

test('capitalisation ignores markup kept inside an earlier cut', async () => {
  assert.equal(
    (
      await scorch(
        'He nods first. Her <em>legal breath hitches.</em> "That\'s illegal!" she snapped at him loudly. She waits there.',
        { customWords: "legal|breath|hitches|that's illegal" },
      )
    ).text,
    'He nods first. She snapped at him loudly. She waits there.',
  )
})

test('a cut quote behind emphasis or tags still capitalises its attribution', async () => {
  const settings = { customWords: "that's illegal" }
  assert.equal(
    (
      await scorch(
        'He nods first. *"That\'s illegal!"* she snapped at him loudly. She waits there.',
        settings,
      )
    ).text,
    'He nods first. She snapped at him loudly. She waits there.',
  )
  assert.equal(
    (
      await scorch(
        'He nods first. <em>"That\'s illegal!"</em> she snapped at him loudly. She waits there.',
        settings,
      )
    ).text,
    'He nods first. She snapped at him loudly. She waits there.',
  )
  assert.equal(
    (
      await scorch(
        'He nods first. *"Hello there. That\'s illegal!"* she snapped at him loudly. She waits there.',
        settings,
      )
    ).text,
    'He nods first. *"Hello there."* she snapped at him loudly. She waits there.',
  )
})

test('a period-ended quote falls on its own words before a lowercase attribution', async () => {
  assert.equal(
    (
      await scorch(
        'He nods first. "That is illegal." she said slowly today now. She waits there.',
        {
          customWords: 'illegal',
        },
      )
    ).text,
    'He nods first. She said slowly today now. She waits there.',
  )
})

test('a quote falls on its own removed fraction even when the mixed sentence does not', async () => {
  assert.equal(
    (
      await scorch(
        'He nods first. "Her legal claim stands firm." she said slowly today now. She waits there.',
        { customWords: 'legal claim' },
      )
    ).text,
    'He nods first. She said slowly today now. She waits there.',
  )
})

test('a quote with a viable remainder keeps its lowercase attribution', async () => {
  assert.equal(
    (
      await scorch(
        'He nods first. "That illegal clause binds the parties today." she said slowly today now. She waits there.',
        { customWords: 'illegal' },
      )
    ).text,
    'He nods first. "That clause binds the parties today." she said slowly today now. She waits there.',
  )
})

test('an unpaired quote does not expand a scorch fallback to the end of the reply', async () => {
  assert.equal(
    (
      await scorch(`He is 6'2" tall. That legal claim stands firm. She waits there.`, {
        customWords: 'legal claim',
      })
    ).text,
    `He is 6'2" tall. She waits there.`,
  )
})

test('a second quote at the sentence end falls whole with the first', async () => {
  assert.equal(
    (
      await scorch(`He nods there. "That's a rule," he said, "that's illegal." She sits down.`, {
        customWords: 'rule|illegal',
      })
    ).text,
    'He nods there. She sits down.',
  )
})

test('an inch mark before dialogue does not flip quote parity', async () => {
  assert.equal(
    (
      await scorch(
        `He nods there. She is 6'2" tall today. "That's illegal," he said slowly today now. She sits down.`,
        { customWords: 'illegal' },
      )
    ).text,
    `He nods there. She is 6'2" tall today. He said slowly today now. She sits down.`,
  )
})

test('a comma-led knuckles clause trims instead of taking the main clause', async () => {
  const defaults = { useDefaultWords: true, customWords: '' }
  assert.equal(
    (
      await scorch(
        'He nods there. She set the mug down, her knuckles turning white. She sits down.',
        defaults,
      )
    ).text,
    'He nods there. She set the mug down. She sits down.',
  )
  assert.equal(
    (
      await scorch(
        'He nods there. She set the mug down, her knuckles turning white, and smiled at him today. She sits down.',
        defaults,
      )
    ).text,
    'He nods there. She set the mug down, and smiled at him today. She sits down.',
  )
  assert.equal(
    (
      await scorch(
        'Her voice comes out strangled, low, furious, and her knuckles go white on the sofa fabric.',
        defaults,
      )
    ).text,
    'Her voice comes out strangled, low, furious.',
  )
})

test('a knuckles clause after a closing quote keeps the quote mark', async () => {
  const defaults = { useDefaultWords: true, customWords: '' }
  assert.equal(
    (await scorch('"Put that down right now," her knuckles turned white.', defaults)).text,
    '"Put that down right now".',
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

test('a triple repeat match includes its final punctuation', async () => {
  const { cuts } = await scorch('He nods there. "Okay. Okay. Okay." she said slowly today now.', {
    useDefaultWords: true,
    customWords: '',
  })
  assert.equal(cuts[0].why.hits[0].text, 'Okay. Okay. Okay.')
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
      await scorch(
        'He nods there. His breath hitched in his chest today now. She waits there.',
        defaults,
      )
    ).text,
    'He nods there. She waits there.',
  )
  assert.equal(
    (
      await scorch(
        'He nods there. The muscle in his jaw twitched once there today. She waits there.',
        defaults,
      )
    ).text,
    'He nods there. She waits there.',
  )
})

test('the built-in list and custom words apply independently', async () => {
  const text = 'Like a legal gray area here today.'
  assert.equal((await scorch(text, { customWords: 'gray' })).text, 'Like a legal area here today.')
  assert.equal(
    (await scorch(text, { useDefaultWords: true, customWords: 'gray' })).text,
    'Like a area here today.',
  )
})

test('a tail with cold filler words and a with-opener is cut', async () => {
  const probs = {
    knuckles: 0.98,
    turn: 0.98,
    white: 0.98,
    demand: 0.98,
    that: 0.4,
    on: 0.4,
    with: 0.4,
  }
  const byWord = (value) =>
    pieces(value).map((piece) => ({ ...piece, prob: probs[piece.text.toLowerCase()] ?? 0.01 }))
  const { text } = await redpen('He stood there with knuckles that turn white on demand.', byWord, {
    ...DEFAULTS,
    useDefaultWords: false,
    customWords: '',
    threshold: 0.9,
  })
  assert.equal(text, 'He stood there.')
})

test('a tail after a clause opener leaves no comma behind', async () => {
  const probs = {
    knuckles: 0.98,
    turn: 0.98,
    white: 0.98,
    demand: 0.98,
    with: 0.4,
    that: 0.4,
    on: 0.4,
  }
  const byWord = (value) =>
    pieces(value).map((piece) => ({ ...piece, prob: probs[piece.text.toLowerCase()] ?? 0.01 }))
  const { text } = await redpen(
    'He stood there, with knuckles that turn white on demand.',
    byWord,
    {
      ...DEFAULTS,
      useDefaultWords: false,
      customWords: '',
      threshold: 0.9,
    },
  )
  assert.equal(text, 'He stood there.')
})

test('scorch deletes inside quotation marks', async () => {
  assert.equal(
    (await scorch('"That legal claim stands," she says to him.', { customWords: 'legal' })).text,
    '"That claim stands," she says to him.',
  )
})

test('an emptied quote pair and its spare spaces are cleaned away', async () => {
  assert.equal(
    (await scorch('He said "legal" loudly today.', { customWords: 'legal' })).text,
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

test('opaque tag values are scorched while the tags themselves survive', async () => {
  const text = '<sola_hud>Legal.</sola_hud> He nods.'
  assert.equal(
    (await scorch(text, { customWords: 'legal', opaqueTags: 'sola_hud' })).text,
    '<sola_hud></sola_hud> He nods.',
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

test('cleanup never rewrites an empty attribute', async () => {
  assert.equal(
    (await scorch('<span title="">Legal. He nods.</span>', { customWords: 'legal' })).text,
    '<span title=""> He nods.</span>',
  )
})

test('cleanup never rewrites attribute whitespace or punctuation', async () => {
  const text = '<sola_hud title="a  ,  b">Legal.</sola_hud> He nods.'
  assert.equal(
    (await scorch(text, { customWords: 'legal', opaqueTags: 'sola_hud' })).text,
    '<sola_hud title="a  ,  b"></sola_hud> He nods.',
  )
})

test('an empty word list is a no-op', async () => {
  assert.deepEqual(await scorch('Legal stuff.', { customWords: '' }), {
    text: 'Legal stuff.',
    cuts: [],
    spans: [],
    failed: false,
  })
  assert.deepEqual(await scorch('Legal stuff.', { customWords: [] }), {
    text: 'Legal stuff.',
    cuts: [],
    spans: [],
    failed: false,
  })
})

test('a status line is protected', async () => {
  assert.equal(
    (await scorch('[legal status]\nHe nods.', { customWords: 'legal' })).text,
    '[legal status]\nHe nods.',
  )
})

test('a status line wrapped in tags is protected from scorch', async () => {
  assert.equal(
    (await scorch('<small>[legal status]</small>\nHe nods.', { customWords: 'legal' })).text,
    '<small>[legal status]</small>\nHe nods.',
  )
  assert.equal(
    (await scorch('<p>[legal status]</p>\nHe nods.', { customWords: 'legal' })).text,
    '<p>[legal status]</p>\nHe nods.',
  )
})

test('a status line inside a scorched quote is protected', async () => {
  const { text } = await scorch(
    '"That\'s a new rule.\n[🕰️ Morning]\nI just made it up tonight." She smiles at him there.',
    { customWords: 'new rule' },
  )
  assert.equal(text, '"\n[🕰️ Morning]\nI just made it up tonight." She smiles at him there.')
})

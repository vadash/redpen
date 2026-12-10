import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULTS, fingerprintOf, redpen } from '../src/cut.js'
import { pieces, sentences } from '../src/text.js'
import { analyzeSentences, entryLemmas } from '../src/pos.js'
import { DEFAULT_WORDS, splitList } from '../src/lists.js'
import { parseMarkup, pruneEmptyTags, removeRanges } from '../src/markup.js'
import { batchedScorer, scorer } from './scorer.js'

const SINGLE_WORD = /^[\p{L}\p{N}]+$/u

// The model-lane tests turn scorch off so legal words in prose cannot interfere.
// biome-ignore lint/style/useDefaultParameterLast: prob stays positional in existing calls while settings is usually omitted
const run = async (text, hot, settings = {}, prob) =>
  (
    await redpen(text, scorer(hot, prob), {
      ...DEFAULTS,
      useDefaultWords: false,
      customWords: '',
      maxCutFraction: 1,
      ...settings,
    })
  ).text

test('defaults carry the settled settings', () => {
  assert.equal(DEFAULTS.threshold, 0.95)
  assert.equal(DEFAULTS.maxCutFraction, 0.3)
  assert.equal(DEFAULTS.cutSentences, true)
  assert.equal(DEFAULTS.cutTails, true)
  assert.equal(DEFAULTS.scorchFallback, 0.35)
  assert.equal(DEFAULTS.useDefaultWords, true)
  assert.equal(DEFAULTS.customWords, '')
  assert.ok(splitList(DEFAULT_WORDS).includes('legal'))
  assert.ok(splitList(DEFAULTS.opaqueTags).includes('sola_hud'))
})

test('settings fingerprint covers every default and normalizes list spellings', () => {
  const expected = '[0.95,0.3,true,true,0.35,true,["legal"],["style","script"]]'
  assert.equal(
    fingerprintOf({ ...DEFAULTS, customWords: 'legal', opaqueTags: 'style|script' }),
    expected,
  )
  assert.equal(
    fingerprintOf({ ...DEFAULTS, customWords: ['legal'], opaqueTags: ['style', 'script'] }),
    expected,
  )
  assert.notEqual(fingerprintOf({ ...DEFAULTS, threshold: 0.9 }), expected)
})

test('splitList accepts pipes, newlines, or arrays, then trims and dedupes', () => {
  assert.deepEqual(splitList('law | legal\nlegal\n\nrules'), ['law', 'legal', 'rules'])
  assert.deepEqual(splitList([' law ', 'legal', 'law']), ['law', 'legal'])
  assert.deepEqual(splitList(''), [])
  assert.deepEqual(splitList(undefined), [])
})

test('splitList keeps regex entries whole across pipes and slashes', () => {
  assert.deepEqual(
    splitList(`${String.raw`/a|b\/c/i | and/or`}\n${String.raw`/^\s*three\./imu`}`),
    [String.raw`/a|b\/c/i`, 'and/or', String.raw`/^\s*three\./imu`],
  )
})

test('splitList does not let an unclosed regex swallow following lines', () => {
  assert.deepEqual(splitList('/typo\nlegal'), ['/typo', 'legal'])
})

test('pieces split words and punctuation the way BERT does, with offsets', () => {
  assert.deepEqual(
    pieces("He didn't.").map((p) => p.text),
    ['He', 'didn', "'", 't', '.'],
  )
  const [, didn] = pieces("He didn't.")
  assert.deepEqual([didn.start, didn.end, didn.word], [3, 7, true])
})

test('sentences are found across lines and inside emphasis', () => {
  const text = '*He nods. She sits.*\n"Hi," she says.'
  assert.deepEqual(
    sentences(text).map((s) => text.slice(s.start, s.end)),
    ['*He nods.', 'She sits.', '*', '"Hi," she says.'],
  )
})

test('sentences accept the Mr. fragment Intl.Segmenter produces', () => {
  // Intl.Segmenter splits after Mr.; accepted, no abbreviation merge.
  const text = 'Mr. Smith went to the U.S. He paused... then left.'
  assert.deepEqual(
    sentences(text).map((s) => text.slice(s.start, s.end)),
    ['Mr.', 'Smith went to the U.S.', 'He paused... then left.'],
  )
})

test('sentences split after an ellipsis before a capital', () => {
  const text = 'He paused... Then left.'
  assert.deepEqual(
    sentences(text).map((s) => text.slice(s.start, s.end)),
    ['He paused...', 'Then left.'],
  )
})

test('sentences do not split decimals', () => {
  const text = 'The price is 3.5 dollars. He left.'
  assert.deepEqual(
    sentences(text).map((s) => text.slice(s.start, s.end)),
    ['The price is 3.5 dollars.', 'He left.'],
  )
})

test('sentences keep a quote and its narration together, then split at the full stop', () => {
  const text = '"Hi," she says. He nodded.'
  assert.deepEqual(
    sentences(text).map((s) => text.slice(s.start, s.end)),
    ['"Hi," she says.', 'He nodded.'],
  )
})

test('sentences split after a closing quote before narration', () => {
  const text = '"Hi." She left.'
  assert.deepEqual(
    sentences(text).map((s) => text.slice(s.start, s.end)),
    ['"Hi."', 'She left.'],
  )
})

test('sentences split at a newline even without terminal punctuation', () => {
  const text = 'First line\nSecond sentence. Third here.'
  assert.deepEqual(
    sentences(text).map((s) => text.slice(s.start, s.end)),
    ['First line', 'Second sentence.', 'Third here.'],
  )
})

test('a flagged tail after a comma is cut and the sentence keeps its full stop', async () => {
  assert.equal(
    await run('He sets the cup down, jaw tight.', ['jaw tight']),
    'He sets the cup down.',
  )
})

test('cleanup also runs when only the model lane cuts', async () => {
  assert.equal(
    await run('He sets the cup down, jaw tight .', ['jaw tight']),
    'He sets the cup down.',
  )
})

test('a flagged tail that starts at a clause opener is cut with its leading space', async () => {
  assert.equal(
    await run('She crosses the room and stays there, chest heaving.', [
      'and stays there, chest heaving',
    ]),
    'She crosses the room.',
  )
})

test('a fully flagged sentence is removed with its spacing', async () => {
  const text =
    'He takes the chair by the window. Her breath hitches. He opens the book on the table.'
  assert.equal(
    await run(text, ['Her breath hitches']),
    'He takes the chair by the window. He opens the book on the table.',
  )
})

test('a flagged span in the middle of a sentence is left alone', async () => {
  const mid = 'He sets, jaw tight, the cup down on the table.'
  assert.equal(await run(mid, ['jaw tight']), mid)
})

test('a flagged leading clause is cut and the kept sentence is capitalised', async () => {
  assert.equal(
    await run("Letting out a breath he didn't know he was holding, he opened the door.", [
      "Letting out a breath he didn't know he was holding",
    ]),
    'He opened the door.',
  )
  assert.equal(await run('Jaw tightening, she walked out.', ['Jaw tightening']), 'She walked out.')
  assert.equal(await run('Jaw tightening — she walked out.', ['Jaw tightening']), 'She walked out.')
  assert.equal(
    await run('Jaw tight, he sets the cup down on the table.', ['Jaw tight']),
    'He sets the cup down on the table.',
  )
  assert.equal(
    await run('He pauses. Jaw tightening, she walked out.', ['Jaw tightening']),
    'He pauses. She walked out.',
  )
})

test('a leading clause is kept when cutting it would leave fewer than three words', async () => {
  const text = 'Jaw tightening, she walked.'
  assert.equal(await run(text, ['Jaw tightening']), text)
})

test('dialogue is never cut by the model lane', async () => {
  const quote = '"I know the way. Come up, or send me away."'
  assert.equal(await run(quote, ['Come up, or send me away']), quote)
  assert.equal(await run(quote, ['I know the way']), quote)
  const reply = 'He opens the door for you and waits. "I know the way. Come up, or send me away."'
  assert.equal(await run(reply, ['Come up, or send me away']), reply)
})

test('a narration tail after a quote is cut while the quote stays intact', async () => {
  assert.equal(
    await run('"I know the way," he says to you, jaw tight.', ['jaw tight']),
    '"I know the way," he says to you.',
  )
})

test('a narration tail after a dialogue tag is cut', async () => {
  assert.equal(
    await run('"Wait," she said, knuckles turning white.', ['knuckles turning white']),
    '"Wait," she said.',
  )
})

test('dialogue spanning paragraphs is never cut, reopened or carried', async () => {
  const carried = '"I know the way.\n\nCome up here, or send me away." He waits by the door.'
  assert.equal(await run(carried, ['Come up here']), carried)
  const reopened = '"I know the way.\n\n"Come up here, or send me away." He waits by the door.'
  assert.equal(await run(reopened, ['Come up here']), reopened)
  const after = '"I know the way.\n\nCome up here, or send me away." Her breath hitches. He waits.'
  assert.equal(
    await run(after, ['Her breath hitches']),
    '"I know the way.\n\nCome up here, or send me away." He waits.',
  )
})

test('an unpaired quote does not hide the narration after it from the model', async () => {
  assert.equal(
    await run(`He is 6'2" tall and broad. Her breath hitches. He waits.`, ['Her breath hitches']),
    `He is 6'2" tall and broad. He waits.`,
  )
})

test('a hot sentence inside a content tag is cut and the empty tag is pruned', async () => {
  assert.equal(
    await run('<hotpink>Her breath hitches.</hotpink> She sits.', ['Her breath hitches']),
    'She sits.',
  )
})

test('a hot sentence inside an opaque tag is left alone', async () => {
  const text = '<sola_hud>Her breath hitches.</sola_hud> She sits.'
  assert.equal(await run(text, ['Her breath hitches']), text)
})

test('a status line is protected and is not scored', async () => {
  assert.equal(
    await run('[🕰️ 3 days later]\nHer breath hitches.', ['Her breath hitches']),
    '[🕰️ 3 days later]',
  )
})

test('a malformed or unclosed tag is opaque', async () => {
  const text = '<hotpink>Her breath hitches.'
  assert.equal(await run(text, ['Her breath hitches']), text)
})

test('tag attributes are markup and are never scored or altered', async () => {
  const text = '<span data-note="jaw tight">He sits.</span> She waits.'
  assert.equal(await run(text, ['jaw tight']), text)
})

test('scores under the threshold cut nothing', async () => {
  const text =
    'He takes the chair by the window. Her breath hitches. He opens the book on the table.'
  assert.equal(await run(text, ['Her breath hitches'], { threshold: 0.99 }, 0.95), text)
  assert.notEqual(await run(text, ['Her breath hitches'], { threshold: 0.9 }, 0.95), text)
})

test('a tail is kept when cutting it would leave fewer than three words', async () => {
  const text = 'He nods, jaw tight. Then he opens the door and walks out into the rain.'
  assert.equal(await run(text, ['jaw tight']), text)
})

test('sentence cuts and tail cuts can be switched off independently', async () => {
  const sentencesOnly = 'Her breath hitches.'
  assert.equal(
    await run(sentencesOnly, ['Her breath hitches'], { cutSentences: false }),
    sentencesOnly,
  )
  const tailOnly = 'He sets the cup down, jaw tight.'
  assert.equal(await run(tailOnly, ['jaw tight'], { cutTails: false }), tailOnly)
  const headOnly = 'Jaw tightening, she walked out.'
  assert.equal(await run(headOnly, ['Jaw tightening'], { cutTails: false }), headOnly)
  const text = 'He sets the cup down, jaw tight. Her breath hitches.'
  assert.equal(
    await run(text, ['jaw tight', 'Her breath hitches'], { cutTails: false, cutSentences: false }),
    text,
  )
})

test('the cut budget counts narration letters and digits only', async () => {
  const hot = 'Her breath hitches and she catches at the air with both hands now.'
  const text = `${hot} He takes the chair by the window and opens the book on the table and reads a while in the quiet room. The rain keeps tapping softly against the glass beside them through the evening.`
  assert.equal(await run(text, [hot], { maxCutFraction: 0.2 }), text)
  assert.equal(
    await run(text, [hot], { maxCutFraction: 0.3 }),
    'He takes the chair by the window and opens the book on the table and reads a while in the quiet room. The rain keeps tapping softly against the glass beside them through the evening.',
  )
})

test('a short reply still affords one typical slop sentence', async () => {
  assert.equal(
    await run('Her breath hitches. She crosses the room.', ['Her breath hitches'], {
      maxCutFraction: 0.3,
    }),
    'She crosses the room.',
  )
})

test('the result never goes empty', async () => {
  const text = 'Her breath hitches. He goes still.'
  const result = await redpen(text, scorer(['Her breath hitches', 'He goes still']), {
    ...DEFAULTS,
    useDefaultWords: false,
    customWords: '',
    maxCutFraction: 1,
  })
  assert.equal(result.text, text)
  assert.deepEqual(result.cuts, [])
})

test('the result reports what was cut', async () => {
  const { cuts } = await redpen('He sets the cup down, jaw tight.', scorer(['jaw tight']), {
    ...DEFAULTS,
    useDefaultWords: false,
    customWords: '',
    maxCutFraction: 1,
  })
  assert.deepEqual(
    cuts.map((c) => [c.kind, c.removed]),
    [['tail', ', jaw tight']],
  )
})

test('the result reports a head cut', async () => {
  const { cuts } = await redpen('Jaw tightening, she walked out.', scorer(['Jaw tightening']), {
    ...DEFAULTS,
    useDefaultWords: false,
    customWords: '',
    maxCutFraction: 1,
  })
  assert.deepEqual(
    cuts.map((c) => [c.kind, c.removed]),
    [['head', 'Jaw tightening,']],
  )
})

test('a sentence with slop at both ends keeps its clean core', async () => {
  const text =
    "Heart hammering against her ribs, she locked the door, letting out a breath she didn't know she was holding."
  assert.equal(
    await run(text, [
      'Heart hammering against her ribs',
      "letting out a breath she didn't know she was holding",
    ]),
    'She locked the door.',
  )
})

test('a combined head and tail cut reports both parts', async () => {
  const text =
    "Heart hammering against her ribs, she locked the door, letting out a breath she didn't know she was holding."
  const { cuts } = await redpen(
    text,
    scorer([
      'Heart hammering against her ribs',
      "letting out a breath she didn't know she was holding",
    ]),
    {
      ...DEFAULTS,
      useDefaultWords: false,
      customWords: '',
      maxCutFraction: 1,
    },
  )
  assert.deepEqual(
    cuts.map((c) => [c.kind, c.removed]),
    [
      ['head', 'Heart hammering against her ribs,'],
      ['tail', ", letting out a breath she didn't know she was holding"],
    ],
  )
})
test('the batch pre-score serves every model-lane text from its cache', async () => {
  const text =
    "Heart hammering against her ribs, she locked the door, letting out a breath she didn't know she was holding."
  const hot = [
    'Heart hammering against her ribs',
    "letting out a breath she didn't know she was holding",
  ]
  const score = batchedScorer(hot)
  const result = await redpen(text, score, {
    ...DEFAULTS,
    useDefaultWords: false,
    customWords: '',
    maxCutFraction: 1,
  })
  assert.equal(result.text, 'She locked the door.')
  assert.ok(score.calls.batch.length > 0)
  assert.deepEqual(score.calls.lone, [])
})

test('batch decisions equal lone decisions on the same inputs', async () => {
  const texts = [
    'Her breath hitches. She crosses the room.',
    'He sets the cup down, jaw tight.',
    'Jaw tightening, she walked out.',
    "Heart hammering against her ribs, she locked the door, letting out a breath she didn't know she was holding.",
    'She crosses the room. Her breath hitches. He sets the cup down, jaw tight.',
    'He sets the cup down on the table.',
  ]
  const hot = [
    'Her breath hitches',
    'jaw tight',
    'Jaw tightening',
    'Heart hammering against her ribs',
    "letting out a breath she didn't know she was holding",
  ]
  const settings = { ...DEFAULTS, useDefaultWords: false, customWords: '', maxCutFraction: 1 }
  for (const text of texts) {
    // biome-ignore lint/performance/noAwaitInLoops: each input decides on its own scorer pair, order keeps the diff readable on failure
    const [lone, batched] = await Promise.all([
      redpen(text, scorer(hot), settings),
      redpen(text, batchedScorer(hot), settings),
    ])
    assert.deepEqual(batched, lone)
  }
})

test('spans slice the original for model sentence and tail cuts', async () => {
  const text = 'She crosses the room. Her breath hitches. He sets the cup down, jaw tight.'
  const result = await redpen(text, scorer(['Her breath hitches', 'jaw tight']), {
    ...DEFAULTS,
    useDefaultWords: false,
    customWords: '',
    maxCutFraction: 1,
  })
  assert.equal(result.text, 'She crosses the room. He sets the cup down.')
  assert.equal(result.failed, false)
  assert.deepEqual(
    result.spans.map(([start, end]) => text.slice(start, end)),
    ['Her breath hitches. ', ', jaw tight'],
  )
  assert.deepEqual(result.spans, [
    [text.indexOf('Her breath hitches.'), text.indexOf('He sets')],
    [text.indexOf(', jaw tight'), text.indexOf(', jaw tight') + ', jaw tight'.length],
  ])
})

test('spans slice the original for a scorch-only word cut', async () => {
  const text = 'like a legal gray area'
  const result = await redpen(text, scorer([]), {
    ...DEFAULTS,
    useDefaultWords: false,
    customWords: 'legal',
  })
  assert.equal(result.text, 'like a gray area')
  assert.deepEqual(result.spans, [[text.indexOf('legal'), text.indexOf('legal') + 'legal'.length]])
  assert.deepEqual(
    result.spans.map(([start, end]) => text.slice(start, end)),
    ['legal'],
  )
})

test('spans map scorch ranges in post-model coordinates back to the original', async () => {
  const text = 'She crosses the room. Her breath hitches. He sets the legal cup down, jaw tight.'
  const result = await redpen(text, scorer(['Her breath hitches', 'jaw tight']), {
    ...DEFAULTS,
    useDefaultWords: false,
    customWords: 'legal',
    maxCutFraction: 1,
  })
  assert.equal(result.text, 'She crosses the room. He sets the cup down.')
  assert.equal(result.failed, false)
  assert.deepEqual(
    result.spans.map(([start, end]) => text.slice(start, end)),
    ['Her breath hitches. ', 'legal', ', jaw tight'],
  )
})

test('a clean reply reports no spans and no failure', async () => {
  const text = 'He sets the cup down on the table.'
  const result = await redpen(text, scorer([]), {
    ...DEFAULTS,
    useDefaultWords: false,
    customWords: '',
  })
  assert.deepEqual(result, { text, cuts: [], spans: [], failed: false })
})

test('a cut leaves surrounding tags intact', async () => {
  const text = '<scene_header>Night</scene_header> <hotpink>Her breath hitches.</hotpink> She sits.'
  const out = await run(text, ['Her breath hitches'])
  assert.equal(out, '<scene_header>Night</scene_header> She sits.')
})

test('a scorer failure leaves the message untouched and logs', async () => {
  const text = 'He sets the cup down, jaw tight.'
  const logged = []
  const original = console.error
  console.error = (...args) => logged.push(args)
  try {
    const result = await redpen(
      text,
      () => {
        throw new Error('model down')
      },
      { ...DEFAULTS, useDefaultWords: false, customWords: '' },
    )
    assert.deepEqual(result, { text, cuts: [], spans: [], failed: true })
  } finally {
    console.error = original
  }
  assert.equal(logged.length, 1)
})
test('a scorer failure does not run scorch and failed is reported', async () => {
  const text = 'like a legal gray area'
  const original = console.error
  console.error = () => undefined
  try {
    const result = await redpen(
      text,
      () => {
        throw new Error('model down')
      },
      { ...DEFAULTS, useDefaultWords: false, customWords: 'legal' },
    )
    assert.deepEqual(result, { text, cuts: [], spans: [], failed: true })
  } finally {
    console.error = original
  }
})

// Scorch-lane tests use a cold model scorer so only the word list can cut.
const scorch = (text, settings = {}) =>
  redpen(text, scorer([]), {
    ...DEFAULTS,
    useDefaultWords: false,
    customWords: [],
    opaqueTags: [],
    scorchFallback: 0.35,
    ...settings,
  })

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

test('scorch deletes a verb whose infinitive is listed', async () => {
  assert.equal(
    (await scorch('He smelled of ozone today now.', { customWords: 'smell' })).text,
    'He of ozone today now.',
  )
})

test('scorch deletes a singular noun listed in the plural', async () => {
  assert.equal(
    (await scorch('The clause binds the parties.', { customWords: 'clauses' })).text,
    'The binds the parties.',
  )
})

test('scorch deletes a plural noun listed in the singular', async () => {
  assert.equal(
    (await scorch('The clauses bind the parties.', { customWords: 'clause' })).text,
    'The bind the parties.',
  )
})

test('scorch deletes a listed plural by exact match as well as lemma', async () => {
  assert.equal(
    (await scorch('The clauses bind the parties.', { customWords: 'clauses' })).text,
    'The bind the parties.',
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
      await scorch('He nods. Her legal claim stands firm.', {
        customWords: 'legal claim',
        scorchFallback: 0.5,
      })
    ).text,
    'He nods. Her stands firm.',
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

test('a fallback inside a multi-sentence quote takes the whole quote', async () => {
  assert.equal(
    (
      await scorch(
        'He nods first. "That\'s a new rule. I just made it up tonight." She smiles at him there.',
        { customWords: 'new rule' },
      )
    ).text,
    'He nods first. She smiles at him there.',
  )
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
    'He nods first. She snapped at him loudly. She waits there.',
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
  assert.equal(text, '[🕰️ Morning] She smiles at him there.')
})

test('parse blanks opaque contents for the model but not for scorch', () => {
  const parsed = parseMarkup('<sola_hud>x</sola_hud> hi', { opaqueTags: ['sola_hud'] })
  assert.equal(parsed.modelMasked.length, 25)
  assert.equal(parsed.modelMasked, `${' '.repeat(22)} hi`)
  assert.equal(parsed.scorchMasked, `${' '.repeat(10)}x${' '.repeat(11)} hi`)
  assert.deepEqual(parsed.modelGuarded, [[10, 11]])
  assert.deepEqual(parsed.scorchGuarded, [])
  assert.deepEqual(parsed.tokenRanges, [
    [0, 10],
    [11, 22],
  ])
})

test('parse masks preserve length and newlines', () => {
  const text = '<hotpink>\nHer breath hitches.\n</hotpink>'
  const expected = `${' '.repeat(9)}\nHer breath hitches.\n${' '.repeat(10)}`
  const parsed = parseMarkup(text)
  assert.equal(parsed.modelMasked, expected)
  assert.equal(parsed.scorchMasked, expected)
  assert.equal(parsed.modelMasked.length, text.length)
})

test('parse guards raw contents and unclosed tails in both lanes and opaque contents only for the model', () => {
  const text = '<style>a{}</style><sola_hud>x</sola_hud> <b>y'
  const parsed = parseMarkup(text, { opaqueTags: ['sola_hud'] })
  assert.deepEqual(parsed.modelGuarded, [
    [7, 10],
    [28, 29],
    [44, 45],
  ])
  assert.deepEqual(parsed.scorchGuarded, [
    [7, 10],
    [44, 45],
  ])
})

test('parse hides an unclosed tail from both lanes', () => {
  const parsed = parseMarkup('<b>y')
  assert.equal(parsed.modelMasked, ' '.repeat(4))
  assert.equal(parsed.scorchMasked, ' '.repeat(4))
  assert.deepEqual(parsed.modelGuarded, [[3, 4]])
  assert.deepEqual(parsed.scorchGuarded, [[3, 4]])
})

test('an unclosed tag inside a closed parent ends at the parent close', async () => {
  const parsed = parseMarkup('<details><b>Note:</details>\n\nHer breath hitches.', {
    opaqueTags: ['details'],
  })
  assert.deepEqual(parsed.scorchGuarded, [[12, 17]])
  assert.deepEqual(parsed.modelGuarded, [[9, 17]])
  assert.equal(parsed.scorchMasked.endsWith('\n\nHer breath hitches.'), true)
  assert.equal(parsed.modelMasked.endsWith('\n\nHer breath hitches.'), true)
  assert.equal(
    await run('<details><b>Note:</details>\n\nHer breath hitches. He waits.', [
      'Her breath hitches',
    ]),
    '<details><b>Note:</details>\n\nHe waits.',
  )
})

test('parse keeps a quoted > inside the tag token', () => {
  assert.deepEqual(parseMarkup('<span title="a > b">x</span>').tokenRanges, [
    [0, 20],
    [21, 28],
  ])
})

test('parse leaves a bare < as prose', () => {
  const parsed = parseMarkup('a < b')
  assert.deepEqual(parsed.tokenRanges, [])
  assert.equal(parsed.modelMasked, 'a < b')
  assert.equal(parsed.scorchMasked, 'a < b')
})

test('parse treats an unclosed comment as markup to the end', () => {
  const parsed = parseMarkup('a<!-- b')
  assert.deepEqual(parsed.tokenRanges, [[1, 7]])
  assert.equal(parsed.modelMasked, 'a      ')
})

test('removeRanges deletes prose and keeps tag bytes when a range crosses them', () => {
  assert.equal(removeRanges('<b>x</b>y', [[0, 9]]).text, '<b></b>')
  assert.equal(
    removeRanges('abc', [
      [0, 2],
      [1, 3],
    ]).text,
    '',
  )
})

test('pruneEmptyTags removes nested empty content tags from the inside out', () => {
  assert.equal(pruneEmptyTags('a<b><i></i></b>b'), 'ab')
})

test('pruneEmptyTags keeps the surrounding space when it removes an empty tag', () => {
  assert.equal(pruneEmptyTags('<hotpink></hotpink> She sits.'), ' She sits.')
})

test('pruneEmptyTags keeps a tag whose only child is void or opaque', () => {
  assert.equal(pruneEmptyTags('<div><br></div>'), '<div><br></div>')
  assert.equal(
    pruneEmptyTags('<b><sola_hud></sola_hud></b>', { opaqueTags: ['sola_hud'] }),
    '<b><sola_hud></sola_hud></b>',
  )
})

test('pruneEmptyTags keeps punctuation-only tags', async () => {
  assert.equal(pruneEmptyTags('She stood up<em>.</em>'), 'She stood up<em>.</em>')
  assert.equal(pruneEmptyTags('<span>—</span>'), '<span>—</span>')
  assert.equal(pruneEmptyTags('<i>...</i>'), '<i>...</i>')
  assert.equal(pruneEmptyTags('a<b> </b>b'), 'ab')
  assert.equal(
    await run('She stood up, <em>her breath hitching.</em>', ['her breath hitching']),
    'She stood up<em>.</em>',
  )
})

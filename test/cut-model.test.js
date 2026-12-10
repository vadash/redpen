import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULTS, redpen } from '../src/cut.js'
import { assertSpanInvariant, batchedScorer, run, scorer } from './scorer.js'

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
    await run('She crosses the room, and stays there, chest heaving.', [
      'and stays there, chest heaving',
    ]),
    'She crosses the room.',
  )
})

test('a bare coordinator tail over a noun phrase is left alone', async () => {
  const text = 'He leans in, pressing over his mouth and nose until she stops breathing today.'
  assert.equal(await run(text, ['and nose until she stops breathing']), text)
})

test('a head cut leaving a verb-phrase fragment is left alone', async () => {
  const text = 'Her voice lost its edge, dropped to a low rasp by the door today.'
  assert.equal(await run(text, ['Her voice lost its edge']), text)
})

test('a head cut leaving a quantified subject is cut', async () => {
  assert.equal(
    await run('Her voice drops, nothing comes out today.', ['Her voice drops']),
    'Nothing comes out today.',
  )
})

test('a flagged sentence before inline dialogue is cut', async () => {
  assert.equal(
    await run('Her breath hitches. "Wait," he said.', ['Her breath hitches']),
    '"Wait," he said.',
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

test('cut spans slice the original for model sentence and head cuts', async () => {
  const settings = { ...DEFAULTS, useDefaultWords: false, customWords: '', maxCutFraction: 1 }
  const sentenceText = 'She crosses the room. Her breath hitches. He sets the cup down, jaw tight.'
  const sentenceResult = await redpen(
    sentenceText,
    scorer(['Her breath hitches', 'jaw tight']),
    settings,
  )
  assert.deepEqual(
    sentenceResult.cuts.map((cut) => cut.kind),
    ['sentence', 'tail'],
  )
  assertSpanInvariant(sentenceText, sentenceResult.cuts)
  for (const cut of sentenceResult.cuts) assert.equal('why' in cut, false)
  const headText = 'Jaw tightening, she walked out.'
  const headResult = await redpen(headText, scorer(['Jaw tightening']), settings)
  assert.deepEqual(
    headResult.cuts.map((cut) => cut.kind),
    ['head'],
  )
  assertSpanInvariant(headText, headResult.cuts)
})

test('cut spans slice the original for each part of a both cut', async () => {
  const text =
    "Heart hammering against her ribs, she locked the door, letting out a breath she didn't know she was holding."
  const { cuts } = await redpen(
    text,
    scorer([
      'Heart hammering against her ribs',
      "letting out a breath she didn't know she was holding",
    ]),
    { ...DEFAULTS, useDefaultWords: false, customWords: '', maxCutFraction: 1 },
  )
  assert.deepEqual(
    cuts.map((cut) => cut.kind),
    ['head', 'tail'],
  )
  assertSpanInvariant(text, cuts)
})

test('a mapped scorch cut span slices the original', async () => {
  const text = 'She crosses the room. Her breath hitches. He sets the legal cup down, jaw tight.'
  const result = await redpen(text, scorer(['Her breath hitches', 'jaw tight']), {
    ...DEFAULTS,
    useDefaultWords: false,
    customWords: 'legal',
    maxCutFraction: 1,
  })
  assert.equal(result.text, 'She crosses the room. He sets the cup down.')
  assertSpanInvariant(text, result.cuts)
  const scorchCut = result.cuts.find((cut) => cut.kind === 'scorch')
  assert.equal(text.slice(scorchCut.span[0], scorchCut.span[1]), 'legal')
})

test('a scorch cut on a capitalised head remainder slices the original', async () => {
  const text = 'Jaw tightening, legal words moved slowly today now.'
  const result = await redpen(text, scorer(['Jaw tightening']), {
    ...DEFAULTS,
    useDefaultWords: false,
    customWords: 'legal',
    maxCutFraction: 1,
  })
  assertSpanInvariant(text, result.cuts)
  const scorchCut = result.cuts.find((cut) => cut.kind === 'scorch')
  assert.deepEqual(scorchCut.span, [16, 21])
  assert.equal(scorchCut.removed, 'legal')
  assert.deepEqual(scorchCut.why.hits, [{ text: 'legal', source: 'word' }])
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

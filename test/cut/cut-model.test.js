import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULTS, redpen } from '../../src/cut/cut.js'
import { pieces } from '../../src/core/text.js'
import {
  assertSpanInvariant,
  batchedScorer,
  modelRun,
  run,
  scorer,
  stubUd,
  udParse as realUdParse,
} from '../scorer.js'

const bothText =
  "Heart hammering against her ribs, she locked the door, letting out a breath she didn't know she was holding."
const bothHot = [
  'Heart hammering against her ribs',
  "letting out a breath she didn't know she was holding",
]
test('a flagged tail after a comma is cut, keeps its full stop, and cleanup tidies spacing', async () => {
  assert.equal(
    await run('He sets the cup down, jaw tight.', ['jaw tight']),
    'He sets the cup down.',
  )
  assert.equal(
    await run('He sets the cup down, jaw tight .', ['jaw tight']),
    'He sets the cup down.',
  )
})

test('a coordinated finite-clause tail is kept even when every word scores hot', async () => {
  const text = 'She crosses the room, and stays there.'
  assert.equal(await run(text, ['and stays there'], { cutSentences: false }), text)
})

test('a coordinated clause behind a subordinator is kept', async () => {
  const text = 'The beer part takes a second longer to land, and when it does, her nose wrinkles.'
  assert.equal(await run(text, ['when it does, her nose wrinkles'], { cutSentences: false }), text)
  assert.equal(await run(text, ['it does, her nose wrinkles'], { cutSentences: false }), text)
})

test('the payload tails from the debug export are kept', async () => {
  const cases = [
    [
      'Somewhere on the patio a waiter drops a tray of cutlery, and neither of you flinches.',
      'and neither of you flinches',
    ],
    [
      "She checks it, then quietly takes two more with the lens aimed loose, and in the corner of the last one your hands are in frame holding the menu, and she doesn't crop them.",
      "and she doesn't crop them",
    ],
    [
      'Her thigh tries to slip between your legs to shove, finds your hip instead, and stays there.',
      'and stays there',
    ],
    [
      'The sound cuts through the room, unmistakable, and she freezes mid-thrash.',
      'and she freezes mid-thrash',
    ],
  ]
  for (const [text, hot] of cases)
    assert.equal(await run(text, [hot], { cutSentences: false }), text)
})

test('a rejected coordinated tail cannot turn moderate slop into a sentence cut', async () => {
  const text =
    'Then the money part arrives in her brain, and the outrage loses the fight instantly. She waits there.'
  assert.equal(await run(text, ['and the outrage loses the fight instantly']), text)
})

test('a modifier before a coordinated finite tail does not hide its clause', async () => {
  const text = 'The sound cuts through the room, unmistakable, and she freezes mid-thrash.'
  assert.equal(
    await run(text, ['unmistakable, and she freezes mid-thrash'], { cutSentences: false }),
    text,
  )
})

test('a bare -ed base imperative survives a model head cut', async () => {
  for (const remainder of ['Feed me first.', 'Speed up now.', 'Shed the coat.']) {
    assert.equal(await run(`Her voice drops, ${remainder}`, ['Her voice drops']), remainder)
  }
})

test('a long action sentence with one hot third is not deleted whole', async () => {
  const text =
    'She puts the cup by the door and checks the lock like a clerk counting every last coin again. She waits there.'
  assert.equal(await run(text, ['like a clerk counting every last coin again']), text)
})

test('a model tail stranding a kept case token falls to the next clause split', async () => {
  // Real-parse shape for `for once`: `for` is the case dependent of the
  // deleted `once`, so the once-led tail promotes and the comma split wins.
  const udParse = async (/** @type {string[]} */ texts) =>
    texts.map((text) => {
      const list = pieces(text)
      const onceAt = list.findIndex((piece) => piece.text.toLowerCase() === 'once')
      if (onceAt < 0) return []
      return list.map((piece, at) => {
        let deprel = 'dep'
        if (piece.text.toLowerCase() === 'for') deprel = 'case'
        else if (at === onceAt) deprel = 'root'
        return {
          text: piece.text,
          start: piece.start,
          end: piece.end,
          head: at === onceAt ? 0 : onceAt + 1,
          deprel,
          upos: piece.word ? 'ADV' : 'PUNCT',
        }
      })
    })
  const score = scorer(['once, one little sound escaping on every third breath'], 0.999, udParse)
  const result = await redpen(
    'The kiss takes her mid-sentence and she lets it, melting down into the cushions with him, beer-tipsy and quiet for once, one little sound escaping on every third breath.',
    score,
    { ...DEFAULTS, useDefaultWords: false, customWords: '', maxCutFraction: 1 },
  )
  assert.equal(
    result.text,
    'The kiss takes her mid-sentence and she lets it, melting down into the cushions with him, beer-tipsy and quiet for once.',
  )
})

test('a bare coordinator tail over a noun phrase is left alone', async () => {
  const text = 'He leans in, pressing over his mouth and nose until she stops breathing today.'
  assert.equal(await run(text, ['and nose until she stops breathing']), text)
})

test('a head cut leaving a verb-phrase fragment is left alone, a quantified subject is cut', async () => {
  const fragment = 'Her voice lost its edge, dropped to a low rasp by the door today.'
  assert.equal(await run(fragment, ['Her voice lost its edge']), fragment)
  assert.equal(
    await run('Her voice drops, nothing comes out today.', ['Her voice drops']),
    'Nothing comes out today.',
  )
})

test('a head cut leaving a subjectless irregular past fragment is left alone', async () => {
  const fragment = 'Her voice drops, slowly sank onto him by the door in the dark today.'
  assert.equal(await run(fragment, ['Her voice drops']), fragment)
  const caught = 'Her voice drops, slowly caught his wrist by the door in the dark today.'
  assert.equal(await run(caught, ['Her voice drops']), caught)
})

test('a head cut leaving a base -ing imperative is cut', async () => {
  assert.equal(
    await run('Her voice drops, Bring the cup here today now.', ['Her voice drops']),
    'Bring the cup here today now.',
  )
})

test('a head cut leaving a participial first clause is left alone', async () => {
  const participial =
    'She waits there. Her breath hitches badly, slowly dropping her voice until she spoke again today. She sits down.'
  assert.equal(await run(participial, ['Her breath hitches badly']), participial)
  assert.equal(
    await run(
      'She waits there. Her breath hitches badly, she slowly drops her voice until she speaks again today. She sits down.',
      ['Her breath hitches badly'],
    ),
    'She waits there. She slowly drops her voice until she speaks again today. She sits down.',
  )
})

test('a head cut leaving a past-tense absolute phrase after a present-tense clause is left alone', async () => {
  const text = 'She holds there, trembling, her lips folded hot around you, one word from falling.'
  assert.equal(await run(text, ['She holds there, trembling']), text)
})

test('a head cut leaving a copular clause is cut, a bare -ing opener and an absolute noun phrase are left', async () => {
  assert.equal(
    await run('Her breath hitches badly, it is legal here today now. She waits there.', [
      'Her breath hitches badly',
    ]),
    'It is legal here today now. She waits there.',
  )
  const ing =
    'Her breath hitches badly, dropping her voice until she said more words today. She waits there.'
  assert.equal(await run(ing, ['Her breath hitches badly']), ing)
  const absolute =
    'Her breath hitches badly, her lips right under your chin on this cold day. She waits there.'
  assert.equal(await run(absolute, ['Her breath hitches badly']), absolute)
})

test('a head cut before a bare subordinator and a maybe opener is cut', async () => {
  assert.equal(
    await run('Her jaw clenched as she walked across the room today.', ['Her jaw clenched']),
    'She walked across the room today.',
  )
  assert.equal(
    await run('Her breath hitches badly, maybe she should wait there today.', [
      'Her breath hitches badly',
    ]),
    'Maybe she should wait there today.',
  )
  assert.equal(
    await run("Her breath hitches badly, don't turn around today now please.", [
      'Her breath hitches badly',
    ]),
    "Don't turn around today now please.",
  )
})

test('a head cut before a clause coordinator takes the coordinator and keeps the clause', async () => {
  assert.equal(
    await run('He waits there. Her chest heaves, and she presses harder against you.', [
      'Her chest heaves',
    ]),
    'He waits there. She presses harder against you.',
  )
  assert.equal(
    await run('He waits there. Her chest heaves, but she presses harder against you.', [
      'Her chest heaves',
    ]),
    'He waits there. She presses harder against you.',
  )
  assert.equal(
    await run('He waits there. Her chest heaves, so she presses harder against you.', [
      'Her chest heaves',
    ]),
    'He waits there. She presses harder against you.',
  )
})

test('a head cut before a coordinator leading into a subordinator is left alone', async () => {
  const text = 'He waits there. Her chest heaves, and if she presses harder against you.'
  assert.equal(await run(text, ['Her chest heaves']), text)
})

test('a head cut before a comma after a subordinator or coordinator consumes the comma', async () => {
  assert.equal(
    await run('Her pulse spikes when, for a second, he stops.', ['Her pulse spikes']),
    'For a second, he stops.',
  )
  assert.equal(
    await run('Her chest heaves, and, for a beat, nobody moves.', ['Her chest heaves']),
    'For a beat, nobody moves.',
  )
})

test('a both cut whose tail strip leaves a verbless core is rejected', async () => {
  const parse = stubUd({
    her: ['nsubj', 'PRON', 'heaves'],
    chest: ['obj', 'NOUN', 'heaves'],
    heaves: ['root', 'VERB', null],
    and: ['cc', 'CCONJ', 'beat'],
    a: ['det', 'DET', 'beat'],
    quiet: ['amod', 'ADJ', 'beat'],
    beat: ['root', 'NOUN', null],
    which: ['nsubj', 'PRON', 'felt'],
    felt: ['root', 'VERB', null],
    endless: ['xcomp', 'ADJ', 'felt'],
  })
  const text = 'Her chest heaves, and a quiet beat, which felt endless.'
  const score = scorer(['Her chest heaves', 'which felt endless'], 0.999, parse)
  const result = await redpen(text, score, {
    ...DEFAULTS,
    useDefaultWords: false,
    customWords: '',
    maxCutFraction: 1,
  })
  assert.equal(result.text, text)
  assert.deepEqual(result.cuts, [])
})

test('a temporal head cut leaving fewer than three words falls whole instead', async () => {
  assert.equal(
    await run('Her jaw clenched as she walked. She waits there now.', ['Her jaw clenched']),
    'She waits there now.',
  )
})

test('a sentence with four hot words in nine falls whole without a clause break', async () => {
  assert.equal(
    await run('She waits there. Her breath hitches badly in her chest today now. She sits down.', [
      'Her breath hitches badly',
    ]),
    'She waits there. She sits down.',
  )
})

test('a flagged sentence before inline dialogue is cut', async () => {
  assert.equal(
    await run('Her breath hitches. "Wait," he said.', ['Her breath hitches']),
    '"Wait," he said.',
  )
})

test('a whole-sentence cut extends over a stranded one-word fragment', async () => {
  const original = 'Vanilla. Her mouth opens. Closes.'
  const { text, cuts } = await modelRun(original, ['Her mouth opens.'], {}, 0.9989)
  assert.equal(text, 'Vanilla.')
  assert.equal(cuts.length, 1)
  assert.equal(cuts[0].removed, 'Her mouth opens. Closes.')
  assertSpanInvariant(original, cuts)
})

test('a whole-sentence cut spares multi-word, question, new-line, and quoted fragments', async () => {
  assert.equal(
    await run('Vanilla. Her mouth opens today. She closes it slowly.', ['Her mouth opens today']),
    'Vanilla. She closes it slowly.',
  )
  assert.equal(
    await run('Vanilla. Her mouth opens today. Closes?', ['Her mouth opens today']),
    'Vanilla. Closes?',
  )
  assert.equal(
    await run('Vanilla. Her mouth opens today.\nCloses.', ['Her mouth opens today']),
    'Vanilla.\nCloses.',
  )
  assert.equal(
    await run('Vanilla. Her mouth opens today. "Closes." she said.', ['Her mouth opens today']),
    'Vanilla. "Closes." she said.',
  )
})

test('a fragment with its own planned cut is cut separately, not extended over, so nothing is charged or reported twice', async () => {
  const original = 'Vanilla. Her mouth opens. Closes. She waits there today.'
  const { text, cuts } = await modelRun(original, ['Her mouth opens.', 'Closes.'], {}, 0.9989)
  assert.equal(text, 'Vanilla. She waits there today.')
  assert.equal(cuts.length, 2)
  assert.deepEqual(
    cuts.map((cut) => cut.removed),
    ['Her mouth opens.', 'Closes.'],
  )
  assertSpanInvariant(original, cuts)
})

test('the extended fragment counts toward the cut budget', async () => {
  const text =
    'Vanilla is the scent she remembers from the kitchen table where they used to sit together every morning. Her mouth opens wide again today now while she stares at the door across the quiet room. Tightens.'
  const carrier =
    'Vanilla is the scent she remembers from the kitchen table where they used to sit together every morning.'
  assert.equal(
    await run(text, [
      'Her mouth opens wide again today now while she stares at the door across the quiet room.',
    ]),
    carrier,
  )
  assert.equal(
    await run(
      text,
      ['Her mouth opens wide again today now while she stares at the door across the quiet room.'],
      { maxCutFraction: 0.3 },
    ),
    text,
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
  const udParse = stubUd({
    he: ['nsubj', 'PRON', 'says'],
    says: ['root', 'VERB', null],
    to: ['case', 'ADP', 'you'],
    you: ['obl', 'PRON', 'says'],
    jaw: ['dep', 'NOUN', 'says'],
    tight: ['amod', 'ADJ', 'says'],
  })
  const result = await redpen(
    '"I know the way," he says to you, jaw tight.',
    scorer(['jaw tight'], 0.999, udParse),
    { ...DEFAULTS, useDefaultWords: false, customWords: '', maxCutFraction: 1 },
  )
  assert.equal(result.text, '"I know the way," he says to you.')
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
  const text = 'He nods, jaw tight indeed. Then he opens the door and walks out into the rain.'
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
  const hot =
    'Her breath hitches and she catches at the air with both hands while the whole room seems to tilt sideways around her suddenly now.'
  const rest =
    'He takes the chair by the window and opens the book on the table and reads a while in the quiet room. The rain keeps tapping softly against the glass beside them through the evening. The kettle hums on the stove behind him while the pages turn slowly under his thumb in the lamplight.'
  const text = `${hot} ${rest}`
  assert.equal(await run(text, [hot], { maxCutFraction: 0.3 }), text)
  assert.equal(await run(text, [hot], { maxCutFraction: 0.35 }), rest)
})

test('a short reply still affords one typical slop sentence', async () => {
  assert.equal(
    await run('Her breath hitches. She crosses the room.', ['Her breath hitches'], {
      maxCutFraction: 0.3,
    }),
    'She crosses the room.',
  )
})

test('a short reply affords a slop sentence above the old budget floor', async () => {
  assert.equal(
    await run(
      'Her breath hitches as she grips the edge of the table hard. She crosses the room and sits down by the window.',
      ['Her breath hitches as she grips the edge of the table hard'],
      { maxCutFraction: 0.3 },
    ),
    'She crosses the room and sits down by the window.',
  )
})

test('the result never goes empty', async () => {
  const text = 'Her breath hitches. He goes still.'
  const result = await modelRun(text, ['Her breath hitches', 'He goes still'])
  assert.equal(result.text, text)
  assert.deepEqual(result.cuts, [])
})

test('the result reports tail, head, and both-ends cuts', async () => {
  const tail = await modelRun('He sets the cup down, jaw tight.', ['jaw tight'])
  assert.deepEqual(
    tail.cuts.map((c) => [c.kind, c.removed]),
    [['tail', ', jaw tight']],
  )
  const head = await modelRun('Jaw tightening, she walked out.', ['Jaw tightening'])
  assert.deepEqual(
    head.cuts.map((c) => [c.kind, c.removed]),
    [['head', 'Jaw tightening,']],
  )
  const both = await modelRun(bothText, bothHot)
  assert.equal(both.text, 'She locked the door.')
  assert.deepEqual(
    both.cuts.map((c) => [c.kind, c.removed]),
    [
      ['head', 'Heart hammering against her ribs,'],
      ['tail', ", letting out a breath she didn't know she was holding"],
    ],
  )
})
test('the batch pre-score serves bodies, remainders, and cores from its cache', async () => {
  const score = batchedScorer(bothHot)
  const result = await redpen(bothText, score, {
    ...DEFAULTS,
    useDefaultWords: false,
    customWords: '',
    maxCutFraction: 1,
  })
  assert.equal(result.text, 'She locked the door.')
  assert.equal(score.calls.batch.length, 3)
  const [bodies, remainders, cores] = score.calls.batch
  assert.ok(bodies.every((body) => bothText.includes(body)))
  assert.ok(remainders.some((text) => text.includes('Heart hammering against her ribs')))
  assert.ok(remainders.some((text) => text.includes('letting out a breath')))
  assert.ok(cores.some((text) => text.toLowerCase().includes('she locked the door')))
  for (const text of [...remainders, ...cores]) assert.equal(score.calls.lone.includes(text), false)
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
    const [lone, batched] = await Promise.all([
      redpen(text, scorer(hot), settings),
      redpen(text, batchedScorer(hot), settings),
    ])
    assert.deepEqual(batched, lone)
  }
})

test('spans slice the original for model sentence and tail cuts', async () => {
  const text = 'She crosses the room. Her breath hitches. He sets the cup down, jaw tight.'
  const result = await modelRun(text, ['Her breath hitches', 'jaw tight'])
  assert.equal(result.text, 'She crosses the room. He sets the cup down.')
  assert.equal(result.failed, false)
  assert.deepEqual(
    result.cuts.map((cut) => cut.kind),
    ['sentence', 'tail'],
  )
  for (const cut of result.cuts) assert.equal('why' in cut, false)
  assertSpanInvariant(text, result.cuts)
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
  const result = await modelRun(text, [], { customWords: 'legal' })
  assert.equal(result.text, 'like a gray area')
  assert.deepEqual(result.spans, [[text.indexOf('legal'), text.indexOf('legal') + 'legal'.length]])
})

test('spans map scorch ranges in post-model coordinates back to the original', async () => {
  const text = 'She crosses the room. Her breath hitches. He sets the legal cup down, jaw tight.'
  const result = await modelRun(text, ['Her breath hitches', 'jaw tight'], { customWords: 'legal' })
  assert.equal(result.text, 'She crosses the room. He sets the cup down.')
  assert.equal(result.failed, false)
  assertSpanInvariant(text, result.cuts)
  assert.deepEqual(
    result.spans.map(([start, end]) => text.slice(start, end)),
    ['Her breath hitches. ', 'legal', ', jaw tight'],
  )
})

test('a scorch whole promotion over a model remainder keeps the model entry', async () => {
  const text = 'She filed the paper, heart hammering wildly. He nods and stays there a while now.'
  const result = await modelRun(text, ['heart hammering wildly'], { customWords: 'filed' })
  assert.equal(result.text, 'He nods and stays there a while now.')
  assertSpanInvariant(text, result.cuts)
  assert.deepEqual(
    result.cuts.map((cut) => [cut.kind, cut.removed]),
    [
      ['tail', ', heart hammering wildly'],
      ['scorch', 'She filed the paper'],
    ],
  )
  assert.equal(result.cuts[1]?.why?.hits[0]?.text, 'filed')
  assert.deepEqual(result.spans, [[0, 44]])
})

test('cut spans slice the original for each part of a both cut', async () => {
  const { cuts } = await modelRun(bothText, bothHot)
  assert.deepEqual(
    cuts.map((cut) => cut.kind),
    ['head', 'tail'],
  )
  assertSpanInvariant(bothText, cuts)
})

test('a scorch cut on a capitalised head remainder slices the original', async () => {
  const text = 'Jaw tightening, legal words moved slowly today now.'
  const result = await modelRun(text, ['Jaw tightening'], { customWords: 'legal' })
  assertSpanInvariant(text, result.cuts)
  const scorchCut = result.cuts.find((cut) => cut.kind === 'scorch')
  assert.deepEqual(scorchCut?.span, [16, 21])
  assert.equal(scorchCut?.removed, 'legal')
  assert.deepEqual(scorchCut?.why?.hits, [
    { text: 'legal', source: 'word', entry: 'word:legal', pack: 'custom' },
  ])
})

test('a clean reply reports no spans and no failure', async () => {
  const text = 'He sets the cup down on the table.'
  const result = await modelRun(text, [])
  assert.deepEqual(result, { text, cuts: [], spans: [], failed: false })
})

test('a cut leaves surrounding tags intact', async () => {
  const text = '<scene_header>Night</scene_header> <hotpink>Her breath hitches.</hotpink> She sits.'
  const out = await run(text, ['Her breath hitches'])
  assert.equal(out, '<scene_header>Night</scene_header> She sits.')
})

test('a scorer failure leaves the message untouched, skips scorch, and logs', async () => {
  const logged = []
  const original = console.error
  console.error = (...args) => logged.push(args)
  try {
    for (const [text, customWords] of [
      ['He sets the cup down, jaw tight.', ''],
      ['like a legal gray area', 'legal'],
    ]) {
      const result = await redpen(
        text,
        () => {
          throw new Error('model down')
        },
        { ...DEFAULTS, useDefaultWords: false, customWords },
      )
      assert.deepEqual(result, { text, cuts: [], spans: [], failed: true })
    }
  } finally {
    console.error = original
  }
  assert.equal(logged.length, 2)
})

test('a UD asset failure in a head remainder aborts instead of failing open', async () => {
  const assetError = Object.assign(new Error('asset gone'), { code: 'REDPEN_ASSET' })
  const score = scorer(['Her breath hitches badly'], 0.999, () => Promise.reject(assetError))
  await assert.rejects(
    redpen(
      'Her breath hitches badly, she drops her voice until she speaks again today now.',
      score,
      { ...DEFAULTS, useDefaultWords: false, customWords: '', maxCutFraction: 1 },
    ),
    (error) => error === assetError,
  )
})

test('a tail candidate without a UD parser aborts instead of cutting unguarded', async () => {
  const logged = []
  const original = console.error
  console.error = (...args) => logged.push(args)
  try {
    const score = scorer(['and stays there, chest heaving'], 0.999, /** @type {never} */ (null))
    const text = 'She crosses the room, and stays there, chest heaving.'
    const result = await redpen(text, score, {
      ...DEFAULTS,
      useDefaultWords: false,
      customWords: '',
      maxCutFraction: 1,
    })
    assert.deepEqual(result, { text, cuts: [], spans: [], failed: true })
    assert.equal(logged.length, 1)
  } finally {
    console.error = original
  }
})

test('a head remainder accepts a verb root behind a punct root', async () => {
  const udParse = async (/** @type {string[]} */ texts) =>
    texts.map((text) =>
      text.startsWith('Take')
        ? [
            { text: ',', start: 0, end: 1, head: 0, deprel: 'punct', upos: 'PUNCT' },
            { text: 'Take', start: 1, end: 5, head: 0, deprel: 'root', upos: 'VERB' },
            { text: 'cup', start: 6, end: 9, head: 2, deprel: 'obj', upos: 'NOUN' },
          ]
        : [],
    )
  const score = scorer(['Her voice drops'], 0.999, udParse)
  const result = await redpen('Her voice drops, Take the cup here today now.', score, {
    ...DEFAULTS,
    useDefaultWords: false,
    customWords: '',
    maxCutFraction: 1,
  })
  assert.equal(result.text, 'Take the cup here today now.')
})

test('head remainder UD checks batch into one parse call', async () => {
  /** @type {string[][]} */
  const calls = []
  const counting = (/** @type {string[]} */ texts) => {
    calls.push([...texts])
    return realUdParse(texts)
  }
  const score = scorer(['Her breath hitches, she drops badly'], 0.999, counting)
  const result = await redpen(
    'Her breath hitches, she drops badly, it is legal here today now.',
    score,
    { ...DEFAULTS, useDefaultWords: false, customWords: '', maxCutFraction: 1 },
  )
  assert.equal(result.text, 'She drops badly, it is legal here today now.')
  assert.equal(calls.length, 1)
  assert.equal(calls[0]?.length, 3)
})

test('head remainder UD checks batch across sentences into one parse call', async () => {
  /** @type {string[][]} */
  const calls = []
  const counting = (/** @type {string[]} */ texts) => {
    calls.push([...texts])
    return realUdParse(texts)
  }
  const text =
    'Her breath hitches badly, she drops her voice until she speaks again today. His chest heaves, he presses harder against you now.'
  const result = await redpen(
    text,
    scorer(['Her breath hitches badly', 'His chest heaves'], 0.999, counting),
    { ...DEFAULTS, useDefaultWords: false, customWords: '', maxCutFraction: 1 },
  )
  assert.equal(
    result.text,
    'She drops her voice until she speaks again today. He presses harder against you now.',
  )
  assert.equal(calls.length, 1)
  assert.equal(calls[0]?.length, 4)
  assert.ok(calls[0]?.some((candidate) => candidate.startsWith('Her breath hitches')))
  assert.ok(calls[0]?.some((candidate) => candidate.startsWith('His chest heaves')))
})

test('a tail at a bare with-opener is kept, after clause punctuation is cut', async () => {
  const probs = {
    knuckles: 0.98,
    turn: 0.98,
    white: 0.98,
    demand: 0.98,
    that: 0.4,
    on: 0.4,
    with: 0.4,
  }
  const udParse = stubUd({
    he: ['nsubj', 'PRON', 'stood'],
    stood: ['root', 'VERB', null],
    there: ['obj', 'PRON', 'stood'],
    with: ['case', 'ADP', 'that'],
    knuckles: ['compound', 'NOUN', 'that'],
    that: ['obl', 'PRON', 'turn'],
    turn: ['conj', 'VERB', 'stood'],
    white: ['advmod', 'ADJ', 'turn'],
    on: ['case', 'ADP', 'demand'],
    demand: ['obl', 'NOUN', 'turn'],
  })
  const byWord = Object.assign(
    (value) =>
      pieces(value).map((piece) => ({ ...piece, prob: probs[piece.text.toLowerCase()] ?? 0.01 })),
    { udParse },
  )
  const settings = { ...DEFAULTS, useDefaultWords: false, customWords: '', threshold: 0.9 }
  assert.equal(
    (await redpen('He stood there with knuckles that turn white on demand.', byWord, settings))
      .text,
    'He stood there with knuckles that turn white on demand.',
  )
  assert.equal(
    (await redpen('He stood there, with knuckles that turn white on demand.', byWord, settings))
      .text,
    'He stood there.',
  )
})

test('a coordinated clause tail stays even when an early hot word is context bleed', async () => {
  const byContext = Object.assign(
    (value) => {
      const bleeding = value.includes('sentence dies')
      const hotWords = new Set(
        bleeding
          ? ['grabs', 'the', 'sentence', 'dies', 'in', 'middle']
          : ['the', 'sentence', 'dies', 'in', 'middle'],
      )
      return pieces(value).map((piece) => ({
        ...piece,
        prob: hotWords.has(piece.text.toLowerCase()) ? 0.99 : 0.01,
      }))
    },
    { udParse: realUdParse },
  )
  const settings = { ...DEFAULTS, useDefaultWords: false, customWords: '', threshold: 0.9 }
  const { text } = await redpen(
    'She grabs his sleeve firmly, and the sentence dies in the middle.',
    byContext,
    settings,
  )
  assert.equal(text, 'She grabs his sleeve firmly, and the sentence dies in the middle.')
})

test('a meta sentence after a closed quote is cut, even when the quote ends in a space', async () => {
  const settings = { threshold: 0.5 }
  for (const [text, kept] of [
    ['"I think..." The sentence dies.', '"I think..."'],
    ['"I think-" The sentence dies.', '"I think-"'],
    [
      '"Oh my god, why is that the one that " The sentence never lands.',
      '"Oh my god, why is that the one that"',
    ],
  ]) {
    assert.equal(await run(text, ['The sentence dies', 'The sentence never lands'], settings), kept)
  }
})

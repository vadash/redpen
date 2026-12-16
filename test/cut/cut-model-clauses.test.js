import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULTS, redpen } from '../../src/cut/cut.js'
import { pieces } from '../../src/core/text.js'
import { run, scorer, stubUd } from '../scorer.js'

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
  assert.equal(await run(text, ['and stays there']), text)
})

test('coordinated copular tails keep their adjective and noun predicates', async () => {
  for (const [predicate, upos] of [
    ['quiet', 'ADJ'],
    ['fine', 'ADJ'],
    ['home', 'NOUN'],
  ]) {
    const parse = stubUd({
      she: ['nsubj', 'PRON', 'walks'],
      walks: ['root', 'VERB', null],
      across: ['case', 'ADP', 'hall'],
      hall: ['obl', 'NOUN', 'walks'],
      and: ['cc', 'CCONJ', predicate],
      room: ['nsubj', 'NOUN', predicate],
      is: ['cop', 'AUX', predicate],
      [predicate]: ['conj', upos, 'walks'],
    })
    const text = `She walks across the hall, and the room is ${predicate}.`
    const result = await redpen(text, scorer([`and the room is ${predicate}`], 0.999, parse), {
      ...DEFAULTS,
      useDefaultWords: false,
    })
    assert.equal(result.text, text)
  }
})

test('a both cut cannot remove a coordinated finite payload rejected by the tail lane', async () => {
  const text = 'Her chest heaves, she walks across the hall, and stays there.'
  const parse = stubUd({
    her: ['nsubj', 'PRON', 'heaves'],
    chest: ['obj', 'NOUN', 'heaves'],
    heaves: ['root', 'VERB', null],
    she: ['nsubj', 'PRON', 'walks'],
    walks: ['root', 'VERB', null],
    across: ['case', 'ADP', 'hall'],
    hall: ['obl', 'NOUN', 'walks'],
    and: ['cc', 'CCONJ', 'stays'],
    stays: ['conj', 'VERB', 'walks'],
    there: ['advmod', 'ADV', 'stays'],
  })
  const result = await redpen(text, scorer(['Her chest heaves', 'and stays there'], 0.999, parse), {
    ...DEFAULTS,
    useDefaultWords: false,
  })
  assert.equal(result.text, text)
})

test('a coordinated clause behind a subordinator is kept', async () => {
  const text = 'The beer part takes a second longer to land, and when it does, her nose wrinkles.'
  assert.equal(await run(text, ['when it does, her nose wrinkles']), text)
  assert.equal(await run(text, ['it does, her nose wrinkles']), text)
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
  for (const [text, hot] of cases) assert.equal(await run(text, [hot]), text)
})

test('a rejected coordinated tail cannot turn moderate slop into a sentence cut', async () => {
  const text =
    'Then the money part arrives in her brain, and the outrage loses the fight instantly. She waits there.'
  assert.equal(await run(text, ['and the outrage loses the fight instantly']), text)
})

test('a modifier before a coordinated finite tail does not hide its clause', async () => {
  const text = 'The sound cuts through the room, unmistakable, and she freezes mid-thrash.'
  assert.equal(await run(text, ['unmistakable, and she freezes mid-thrash']), text)
})

test('a bare -ed base imperative survives a model head cut', async () => {
  for (const remainder of ['Feed me first.', 'Speed up now.', 'Shed the coat.']) {
    assert.equal(await run(`Her voice drops, ${remainder}`, ['Her voice drops']), remainder)
  }
})

test('overwhelmingly hot blocked clauses still permit a whole sentence cut', async () => {
  const text = 'She waits, and she tallies every sigh and pause in silence. He opens the door.'
  assert.equal(
    await run(text, ['and she tallies every sigh and pause in silence']),
    'He opens the door.',
  )
})

test('a long action sentence with one hot third trims a detachable simile instead of deleting whole', async () => {
  const text =
    'She puts the cup by the door and checks the lock like a clerk counting every last coin again. She waits there.'
  assert.equal(
    await run(text, ['like a clerk counting every last coin again']),
    'She puts the cup by the door and checks the lock. She waits there.',
  )
  const untrimmable =
    'She puts the cup by the door and checks the heavy rusted brass lock on the porch gate. She waits there.'
  assert.equal(await run(untrimmable, ['heavy rusted brass lock']), untrimmable)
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

test('subjectless irregular past roots never become imperatives after a head cut', async () => {
  const pasts = ['stuck', 'bled', 'bred', 'fed', 'led', 'sped', 'bade', 'beheld', 'forsook', 'slew']
  for (const past of pasts) {
    const parse = stubUd({
      her: ['nmod:poss', 'PRON', 'voice'],
      voice: ['nsubj', 'NOUN', 'dropped'],
      dropped: ['root', 'VERB', null],
      slowly: ['advmod', 'ADV', past],
      [past]: ['root', 'VERB', null],
      him: ['obj', 'PRON', past],
      outside: ['advmod', 'ADV', past],
      today: ['obl', 'NOUN', past],
    })
    const text = `Her voice dropped, slowly ${past} him outside today.`
    const result = await redpen(text, scorer(['Her voice dropped'], 0.999, parse), {
      ...DEFAULTS,
      useDefaultWords: false,
      maxCutFraction: 1,
    })
    assert.equal(result.text, text, past)
    assert.deepEqual(result.cuts, [], past)
  }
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

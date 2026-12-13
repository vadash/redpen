import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { pieces } from '../../src/core/text.js'
import { guardValuesFrom, partialVerdict } from '../../src/cut/cut-scorch-remnant.js'
import { extendParentheticals } from '../../src/cut/cut-scorch-parenthetical.js'
import { assertSpanInvariant, scorch, stubUd } from '../scorer.js'

test('the supplied P3 cuts across a comma payload while the built-in repetition pattern spares it', async () => {
  const customWords = readFileSync(
    new URL('./fixtures/review-p3.txt', import.meta.url),
    'utf8',
  ).trim()
  const original = 'He waits there. "Okay. Okay okay, hear yourself."'
  assert.equal((await scorch(original, { useDefaultWords: true })).text, original)
  const custom = await scorch(original, { customWords })
  assert.equal(custom.text, 'He waits there.')
  assertSpanInvariant(original, custom.cuts)
  const payload = 'He waits there. "NO. No no no, I was THERE when you opened the door."'
  assert.equal(
    (await scorch(payload, { customWords })).text,
    'He waits there. "I was THERE when you opened the door."',
  )
})

test('a dropped distant leading match leaves the adjacent match local, regardless of list order', async () => {
  const original =
    'He waits there. She walks slowly quietly carefully softly gently lightly calmly brightly warmly swiftly neatly, and he smiles at her today. She leaves now.'
  const parse = stubUd({
    she: ['nsubj', 'PRON', 'walks'],
    walks: ['root', 'VERB', null],
    he: ['nsubj', 'PRON', 'smiles'],
    smiles: ['root', 'VERB', null],
    her: ['obj', 'PRON', 'smiles'],
    today: ['obl', 'NOUN', 'smiles'],
  })
  for (const customWords of ['She walks|slowly quietly', 'slowly quietly|She walks']) {
    const result = await scorch(original, { customWords, scorchFallback: 1 }, [], parse)
    assert.equal(
      result.text,
      'He waits there. She walks carefully softly gently lightly calmly brightly warmly swiftly neatly, and he smiles at her today. She leaves now.',
    )
    assertSpanInvariant(original, result.cuts)
  }
})

test('cross-sentence repetition leaves a comma-led payload untouched', async () => {
  for (const separator of [',', ';', ':', '—', '–']) {
    const original = `He waits there. "You bought. Okay. Okay okay${separator} hear yourself."`
    assert.equal(
      (await scorch(original, { useDefaultWords: true, customWords: '' })).text,
      original,
      separator,
    )
  }
})

test('odd dash runs never pair a break with an aside', () => {
  for (const text of [
    'She stops — then carries the cup — the clause, all of it — into the room.',
    'She carries the cup — the clause, all of it — into the room — then stops.',
  ]) {
    const start = text.indexOf('clause')
    const matches = [{ start, end: start + 'clause'.length }]
    assert.deepEqual(extendParentheticals(matches, { start: 0, end: text.length }, text, []), {
      matches,
      ranges: [],
    })
  }
})

test('paired parenthetical slop trims its aside, not the surrounding actions', async () => {
  for (const aside of [
    '— the clause, the finale clause, all of it ready to spill —',
    '(the clause, the finale clause, all of it ready to spill)',
    '(the clause (the finale clause), all of it ready to spill)',
  ]) {
    const result = await scorch(
      `He waits there. She picks up the cup ${aside} and sets it by the door.`,
      {
        customWords: 'clause',
        scorchFallback: 0.25,
      },
    )
    assert.equal(result.text, 'He waits there. She picks up the cup and sets it by the door.')
  }
})

test('parenthetical trimming keeps dialogue marks and tag bytes intact', async () => {
  const result = await scorch(
    'He waits there. "Bring the cup — the <em>clause</em>, all of it — and close the door." She leaves now.',
    { customWords: 'clause', scorchFallback: 0.25 },
  )
  assert.equal(result.text, 'He waits there. "Bring the cup and close the door." She leaves now.')
})

test('parenthetical pairs never cut across dialogue boundaries', async () => {
  for (const body of [
    '"Wait—" she carries the cup quietly, "—no!"',
    '“Wait—” she carries the cup quietly, “—no!”',
    '"Wait(" she carries the cup quietly, ")no!"',
    '"Wait(" she carries the cup quietly) and closes the door.',
    'She carries the cup (quietly, "stop) please!"',
  ]) {
    const original = `He waits there. ${body} She leaves now.`
    const result = await scorch(original, { customWords: 'quietly', scorchFallback: 1 })
    assert.deepEqual(
      result.cuts.map((cut) => cut.removed),
      ['quietly'],
    )
    assertSpanInvariant(original, result.cuts)
  }
})

test('unspaced em-dash asides leave a separator between surrounding words', async () => {
  for (const [body, expected] of [
    [
      'She picks up the cup—the clause, all of it—and sets it by the door.',
      'She picks up the cup—and sets it by the door.',
    ],
    [
      '"Bring the cup—the clause, all of it—and close the door," she says softly.',
      '"Bring the cup—and close the door," she says softly.',
    ],
    [
      'She carries the café—the clause, all of it—2 sign into the room.',
      'She carries the café—2 sign into the room.',
    ],
  ]) {
    const original = `He waits there. ${body} She leaves now.`
    const result = await scorch(original, { customWords: 'clause', scorchFallback: 0.25 })
    assert.equal(result.text, `He waits there. ${expected} She leaves now.`)
    assertSpanInvariant(original, result.cuts)
  }
})

test('an aside never exempts unrelated matches from the fallback fraction', async () => {
  for (const body of [
    'She (for the record) slowly carefully quietly carries the cup upstairs.',
    'She — for the record — slowly carefully quietly carries the cup upstairs.',
  ]) {
    const original = `He waits there. ${body} She leaves now.`
    const result = await scorch(original, {
      customWords: 'for the record|slowly|carefully|quietly',
      scorchFallback: 0.25,
    })
    assert.equal(result.text, 'He waits there. She leaves now.')
    assertSpanInvariant(original, result.cuts)
  }
})

test('an aside never exempts unrelated dialogue matches before quote promotion', async () => {
  const original =
    'He waits there. "I (for the record) slowly carefully quietly carry the cup upstairs," she says from the doorway. She leaves now.'
  const result = await scorch(original, {
    customWords: 'for the record|slowly|carefully|quietly',
    scorchFallback: 0.25,
  })
  assert.equal(result.text, 'He waits there. She says from the doorway. She leaves now.')
  assertSpanInvariant(original, result.cuts)
})

test('an aside does not count toward unrelated matches below the fallback fraction', async () => {
  for (const body of [
    'She (for the record) quietly carries the cup upstairs.',
    '"I (for the record) quietly carry the cup upstairs," she says from the doorway.',
  ]) {
    const original = `He waits there. ${body} She leaves now.`
    const result = await scorch(original, {
      customWords: 'for the record|quietly',
      scorchFallback: 0.25,
    })
    const expected = body.startsWith('"')
      ? 'He waits there. "I carry the cup upstairs," she says from the doorway. She leaves now.'
      : 'He waits there. She carries the cup upstairs. She leaves now.'
    assert.equal(result.text, expected)
    assertSpanInvariant(original, result.cuts)
  }
})

test('a comma trim never exempts unrelated matches from the fallback fraction', async () => {
  const original =
    'He waits there. She slowly carefully quietly carries the cup upstairs, breathless. She leaves now.'
  const result = await scorch(original, {
    customWords: 'slowly|carefully|quietly|breathless',
    scorchFallback: 0.25,
  })
  assert.equal(result.text, 'He waits there. She leaves now.')
  assertSpanInvariant(original, result.cuts)
})

test('a leading trim never exempts unrelated matches in the surviving clause', async () => {
  const original =
    'He waits there. Her chest rises under the light, and she slowly carefully quietly carries the cup upstairs. She leaves now.'
  const result = await scorch(
    original,
    {
      useDefaultWords: true,
      customWords: 'slowly|carefully|quietly',
      scorchFallback: 0.25,
    },
    ['Her chest rises.'],
  )
  assert.equal(result.text, 'He waits there. She leaves now.')
  assertSpanInvariant(original, result.cuts)
})

test('terminal comma clauses trim without deleting their viable prefix', async () => {
  for (const [body, expected] of [
    [
      "Pookie, that's the SWEATIEST part of me, you can't just.",
      "Pookie, that's the SWEATIEST part of me.",
    ],
    ['Fingerprint, passcode, the works, non-negotiable.', 'Fingerprint, passcode, the works.'],
    [
      'Fingerprint, passcode, the works, non-negotiable, then we leave.',
      'Fingerprint, passcode, the works, then we leave.',
    ],
  ]) {
    const result = await scorch(
      `He waits there. "${body}" She opens the door.`,
      { useDefaultWords: true, customWords: '', scorchFallback: 0.25 },
      ["You can't just."],
    )
    assert.equal(result.text, `He waits there. "${expected}" She opens the door.`)
  }
})

test('a second conjunct takes its coordinator without wiping the sentence', async () => {
  const body =
    'The cam voice pours out in her practiced purr, thin and breathy, while her hips work in small careful circles.'
  for (const [text, expected] of [
    [body, body.replace(' and breathy', '')],
    [
      `"${body}" She says from the doorway.`,
      `"${body.replace(' and breathy', '')}" She says from the doorway.`,
    ],
    [body.replace('and breathy', 'and <em>breathy</em>'), body.replace(' and breathy', '')],
  ]) {
    const original = `He waits there. ${text} She opens the door.`
    const options = { useDefaultWords: true, customWords: '', scorchFallback: 0.25 }
    assert.equal((await scorch(original, options)).text, original)
    const result = await scorch(original, options, ['Her voice is breathy.'])
    assert.equal(result.text, `He waits there. ${expected} She opens the door.`)
    assert.equal(result.cuts[0]?.why?.verdict, 'partial')
    assert.ok(
      result.cuts.flatMap((cut) => cut.why?.hits ?? []).some((hit) => hit.text === 'breathy'),
    )
    assertSpanInvariant(original, result.cuts)
  }
})

test('terminal comma trimming still rejects prefixes below the kept-word floors', async () => {
  const result = await scorch('He waits there. She looked, breathless. She opens the door.', {
    customWords: 'breathless',
    scorchFallback: 0.25,
  })
  assert.equal(result.text, 'He waits there. She opens the door.')
})

test('unioned guards read counts from a contributor that raised the guard', async () => {
  const text =
    "He nods there. \"No no no, I'll talk, I'm TALKING, don't take the hand, okay. Okay okay.\" She waits there."
  const { text: out, cuts } = await scorch(text, {
    useDefaultWords: true,
    customWords: ['/okay\\. Okay okay\\./iu'],
    scorchFallback: 0.25,
  })
  assert.equal(
    out,
    "He nods there. \"I'll talk, I'm TALKING, don't take the hand.\" She waits there.",
  )
  const partial = cuts.find((cut) => cut.why?.verdict === 'partial')
  assert.deepEqual(partial?.why?.guards, ['fraction', 'comma-trim'])
  const whole = cuts.find((cut) => cut.why?.verdict === 'whole')
  assert.deepEqual(whole?.why?.guards, ['fraction', 'below'])
  assert.equal(whole?.why?.fraction, 1)
  assert.equal(whole?.why?.keptPieces, 0)
  assert.equal(whole?.why?.keptContent, 0)
})

test('guard values cover each unioned numeric guard from its own verdict scope', () => {
  const contributors = [
    {
      whole: false,
      ranges: [],
      matches: [],
      guards: ['fraction'],
      fraction: 0.33,
      keptPieces: 8,
      keptContent: 3,
    },
    {
      whole: true,
      ranges: [],
      matches: [],
      guards: ['below'],
      fraction: 0.1,
      keptPieces: 1,
      keptContent: 1,
    },
  ]
  assert.deepEqual(guardValuesFrom(contributors, ['fraction', 'below']), {
    fraction: 0.33,
    keptPieces: 1,
    keptContent: 1,
  })
  assert.deepEqual(guardValuesFrom([...contributors].reverse()), {
    fraction: 0.1,
    keptPieces: 1,
    keptContent: 1,
  })
})

test('removed and kept counts use the same word segments', () => {
  const masked = "You're here."
  const context = {
    masked,
    found: pieces(masked).filter((piece) => piece.word),
    labels: [],
    opaqueRanges: [],
    sentences: [{ start: 0, end: masked.length }],
    quotes: [],
    ud: [[]],
    fallback: 0.5,
  }
  const verdict = partialVerdict({ start: 0, end: masked.length }, context, [{ start: 0, end: 6 }])
  assert.equal(verdict.counts.removedPieces, 1)
  assert.equal(verdict.counts.keptPieces, 1)
  assert.equal(verdict.counts.fraction, 0.5)
})

test('a retained leading match blocks widening the following match', async () => {
  const original =
    'He waits there. She walks slowly quietly carefully softly gently lightly calmly, and he smiles at her today. She leaves now.'
  const parse = stubUd({
    she: ['nsubj', 'PRON', 'walks'],
    walks: ['root', 'VERB', null],
    he: ['nsubj', 'PRON', 'smiles'],
    smiles: ['root', 'VERB', null],
    her: ['obj', 'PRON', 'smiles'],
    today: ['obl', 'NOUN', 'smiles'],
  })
  const result = await scorch(
    original,
    {
      customWords: 'She walks|slowly quietly carefully softly gently lightly calmly',
      scorchFallback: 1,
    },
    [],
    parse,
  )
  assert.equal(
    result.text,
    'He waits there. She walks, and he smiles at her today. She leaves now.',
  )
  assertSpanInvariant(original, result.cuts)
})

test('a nearby leading trim keeps its comma-and clause', async () => {
  const text =
    'He nods there. Her chest rises under you, and she smiles at him today. She waits there.'
  const { text: out } = await scorch(text, { useDefaultWords: true, customWords: '' }, [
    'Her chest rises under you.',
  ])
  assert.equal(out, 'He nods there. She smiles at him today. She waits there.')
})

test('a distant leading join leaves long scene clauses untouched', async () => {
  const cases = [
    [
      'Her chest rises and falls under you, freckles blazing down to her collarbone, and there are four pink ovals blooming on her throat where your fingertips held.',
      'Her chest rises and falls under you.',
    ],
    [
      'Her chest heaves under your hands, light moving across the room, the window rattling in the wind, and she watches the doorway.',
      'Her chest heaves against you.',
    ],
  ]
  for (const [body, prior] of cases) {
    const text = `He nods there. ${body} She waits there.`
    const { text: out, cuts } = await scorch(text, { useDefaultWords: true, customWords: '' }, [
      prior,
    ])
    assert.equal(out, text)
    assert.deepEqual(cuts, [])
  }
})

test('a comma-led clause takes a trailing degree result instead of stranding it on the kept verb', async () => {
  const text =
    'He nods there. You watch it form, watch her catch it behind her teeth, and she bites down on her own lip so hard it goes white, thrashing her blindfolded head from side to side. She waits there.'
  const { text: out } = await scorch(text, { useDefaultWords: true, customWords: '' })
  assert.equal(
    out,
    'He nods there. You watch it form, watch her catch it behind her teeth, thrashing her blindfolded head from side to side. She waits there.',
  )
})

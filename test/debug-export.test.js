import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEBUG_EXPORT_VERSION, buildDebugExport, builtinListText } from '../src/debug-export.js'

const SETTINGS = {
  enabled: true,
  threshold: 0.5,
  maxCutFraction: 0.4,
  cutSentences: true,
  cutTails: false,
  scorchFallback: 0.35,
  useDefaultWords: true,
  customWords: 'ledger',
  opaqueTags: 'div|span',
}

const SENTENCES = [
  'One lamp lit.',
  'Two ledgers opened.',
  'Three shutters closed.',
  'Four voices hushed.',
  'Five candles guttered.',
  'Six doors shut.',
]

function sentenceSpan(original, sentence) {
  const start = original.indexOf(sentence)
  return [start, start + sentence.length]
}

function record(original, cuts) {
  return { original, result: original, cuts, spans: [] }
}

test('worked example: scorch cut exports why, span and ±2 context', () => {
  const original =
    'Ana lit the lamp. The ledger opened itself, by law, in the lamplight. Smoke curled past the shutters. No one spoke.'
  const removed = 'The ledger opened itself, by law, in the lamplight.'
  const span = sentenceSpan(original, removed)
  const why = {
    hits: [
      { text: 'ledger', source: 'word' },
      { text: 'law', source: 'word' },
    ],
    verdict: 'whole',
    guards: ['fraction'],
  }
  const out = buildDebugExport({
    items: [
      {
        messageIndex: 3,
        swipeIndex: 1,
        record: record(original, [{ kind: 'scorch', removed, span, why }]),
      },
    ],
    settings: SETTINGS,
    messages: 7,
    exportedAt: '20261210-120000',
  })

  assert.equal(out.version, DEBUG_EXPORT_VERSION)
  assert.equal(out.version, '3.6.0')
  assert.equal(out.exportedAt, '20261210-120000')
  assert.deepEqual(out.settings, SETTINGS)
  assert.deepEqual(out.summary, { messages: 7, cutMessages: 1, cuts: 1 })
  assert.equal(out.entries.length, 1)
  assert.equal(out.entries[0].messageIndex, 3)
  assert.equal(out.entries[0].swipeIndex, 1)
  assert.equal(out.entries[0].cuts.length, 1)
  const [cut] = out.entries[0].cuts
  assert.equal(cut.kind, 'scorch')
  assert.deepEqual(cut.why, why)
  assert.equal('score' in cut, false)
  assert.equal(cut.removed, removed)
  assert.deepEqual(cut.span, span)
  assert.equal(cut.context.before, 'Ana lit the lamp.')
  assert.equal(cut.context.target, removed)
  assert.equal(cut.context.after, 'Smoke curled past the shutters. No one spoke.')
})

test('context edges: first and last sentences have an empty side', () => {
  const original = SENTENCES.join(' ')
  const firstSpan = sentenceSpan(original, SENTENCES[0])
  const lastSpan = sentenceSpan(original, SENTENCES[5])
  const out = buildDebugExport({
    items: [
      {
        messageIndex: 0,
        swipeIndex: 0,
        record: record(original, [
          { kind: 'sentence', score: 0.9, removed: SENTENCES[0], span: firstSpan },
        ]),
      },
      {
        messageIndex: 1,
        swipeIndex: 0,
        record: record(original, [
          { kind: 'sentence', score: 0.8, removed: SENTENCES[5], span: lastSpan },
        ]),
      },
    ],
    settings: SETTINGS,
    messages: 2,
    exportedAt: '20261210-120000',
  })

  assert.equal(out.entries[0].cuts[0].context.before, '')
  assert.equal(out.entries[0].cuts[0].context.target, SENTENCES[0])
  assert.equal(out.entries[0].cuts[0].context.after, `${SENTENCES[1]} ${SENTENCES[2]}`)
  assert.equal(out.entries[1].cuts[0].context.before, `${SENTENCES[3]} ${SENTENCES[4]}`)
  assert.equal(out.entries[1].cuts[0].context.target, SENTENCES[5])
  assert.equal(out.entries[1].cuts[0].context.after, '')
})

test('context: a span crossing two sentences covers both in target', () => {
  const original = SENTENCES.join(' ')
  const start = original.indexOf('opened.') - 4
  const end = original.indexOf(SENTENCES[2]) + 6
  const out = buildDebugExport({
    items: [
      {
        messageIndex: 0,
        swipeIndex: 0,
        record: record(original, [
          { kind: 'sentence', score: 0.7, removed: original.slice(start, end), span: [start, end] },
        ]),
      },
    ],
    settings: SETTINGS,
    messages: 1,
    exportedAt: '20261210-120000',
  })

  const [cut] = out.entries[0].cuts
  assert.equal(cut.context.before, SENTENCES[0])
  assert.equal(cut.context.target, `${SENTENCES[1]} ${SENTENCES[2]}`)
  assert.equal(cut.context.after, `${SENTENCES[3]} ${SENTENCES[4]}`)
})

test('context: ±2 cap stops two sentences each side in sentence 4 of 6', () => {
  const original = SENTENCES.join(' ')
  const out = buildDebugExport({
    items: [
      {
        messageIndex: 0,
        swipeIndex: 0,
        record: record(original, [
          {
            kind: 'sentence',
            score: 0.7,
            removed: SENTENCES[3],
            span: sentenceSpan(original, SENTENCES[3]),
          },
        ]),
      },
    ],
    settings: SETTINGS,
    messages: 1,
    exportedAt: '20261210-120000',
  })

  const [cut] = out.entries[0].cuts
  assert.equal(cut.context.before, `${SENTENCES[1]} ${SENTENCES[2]}`)
  assert.equal(cut.context.target, SENTENCES[3])
  assert.equal(cut.context.after, `${SENTENCES[4]} ${SENTENCES[5]}`)
})

test('context: two cuts in one sentence carry identical context', () => {
  const original = SENTENCES.join(' ')
  const span = sentenceSpan(original, SENTENCES[2])
  const mid = span[0] + 5
  const out = buildDebugExport({
    items: [
      {
        messageIndex: 0,
        swipeIndex: 0,
        record: record(original, [
          { kind: 'head', score: 0.6, removed: 'Three', span: [span[0], mid] },
          { kind: 'tail', score: 0.6, removed: 'shutters closed.', span: [mid, span[1]] },
        ]),
      },
    ],
    settings: SETTINGS,
    messages: 1,
    exportedAt: '20261210-120000',
  })

  const [head, tail] = out.entries[0].cuts
  assert.deepEqual(head.context, tail.context)
  assert.equal(head.context.target, SENTENCES[2])
})

test('eligibility: legacy-only records yield no entries, scanned count preserved', () => {
  const out = buildDebugExport({
    items: [
      {
        messageIndex: 0,
        swipeIndex: 0,
        record: record(SENTENCES.join(' '), [{ kind: 'scorch', removed: SENTENCES[1] }]),
      },
    ],
    settings: SETTINGS,
    messages: 5,
    exportedAt: '20261210-120000',
  })

  assert.deepEqual(out.entries, [])
  assert.deepEqual(out.summary, { messages: 5, cutMessages: 0, cuts: 0 })
})

test('eligibility: mixed records export spanned cuts only, in input order, model cuts without why', () => {
  const original = SENTENCES.join(' ')
  const out = buildDebugExport({
    items: [
      {
        messageIndex: 4,
        swipeIndex: 2,
        record: record(original, [
          { kind: 'scorch', removed: SENTENCES[0] },
          {
            kind: 'sentence',
            score: 0.95,
            removed: SENTENCES[1],
            span: sentenceSpan(original, SENTENCES[1]),
          },
        ]),
      },
      {
        messageIndex: 2,
        swipeIndex: 0,
        record: record(original, [
          {
            kind: 'scorch',
            removed: SENTENCES[4],
            span: sentenceSpan(original, SENTENCES[4]),
            why: { hits: [{ text: 'candles', source: 'word' }], verdict: 'whole', guards: [] },
          },
        ]),
      },
    ],
    settings: SETTINGS,
    messages: 9,
    exportedAt: '20261210-120000',
  })

  assert.deepEqual(out.summary, { messages: 9, cutMessages: 2, cuts: 2 })
  assert.deepEqual(
    out.entries.map((entry) => entry.messageIndex),
    [4, 2],
  )
  assert.deepEqual(
    out.entries.map((entry) => entry.cuts.length),
    [1, 1],
  )
  const [model] = out.entries[0].cuts
  assert.equal(model.kind, 'sentence')
  assert.equal(model.score, 0.95)
  assert.equal('why' in model, false)
  assert.equal(out.entries[1].cuts[0].why.verdict, 'whole')
})

test('size: post-cut result text is not exported per entry', () => {
  const original = SENTENCES.join(' ')
  const span = /** @type {[number, number]} */ (sentenceSpan(original, SENTENCES[1]))
  const result = `POSTCUTRESULT ${'filler sentence here. '.repeat(50)}`
  const out = buildDebugExport({
    items: [
      {
        messageIndex: 4,
        swipeIndex: 0,
        record: {
          original,
          result,
          cuts: [{ kind: 'sentence', score: 0.9, removed: SENTENCES[1], span }],
        },
      },
    ],
    settings: SETTINGS,
    messages: 5,
    exportedAt: '20261210-120000',
  })

  assert.equal(out.entries.length, 1)
  assert.equal('result' in out.entries[0], false)
  assert.equal(JSON.stringify(out).includes('POSTCUTRESULT'), false)
  assert.equal(out.entries[0].cuts[0].removed, SENTENCES[1])
})

test('builtinListText contains plain entries, patterns, structural lines and the lemma note', () => {
  const text = builtinListText()
  assert.ok(text.includes('ledger'))
  assert.ok(text.includes('strike'))
  assert.ok(text.includes('knuckles'))
  assert.ok(text.includes('mouth'))
  assert.ok(text.toLowerCase().includes('lemma'))
  assert.ok(text.includes('=== Words & phrases ==='))
  assert.ok(text.includes('=== Regex patterns ==='))
  assert.ok(text.includes('=== Structural tropes ==='))
  assert.ok(text.toLowerCase().includes('trap'))
  // Order runs plain entries, then the note, then patterns, then structural lines.
  assert.ok(text.indexOf('ledger') < text.indexOf('strike'))
  assert.ok(text.indexOf('strike') < text.indexOf('knuckles'))
  const noteAt = text.toLowerCase().indexOf('lemma')
  assert.ok(noteAt > text.indexOf('ledger'))
  assert.ok(noteAt < text.indexOf('strike'))
})

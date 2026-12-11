import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { buildDebugExport, builtinListText } from '../../src/app/debug-export.js'
import { MELODRAMA_FIRST_PATTERNS, MELODRAMA_PATTERNS } from '../../src/lists/list-melodrama.js'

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

const item = (messageIndex, swipeIndex, rec) => ({ messageIndex, swipeIndex, record: rec })
const exportWith = (items, messages = 1) =>
  buildDebugExport({ items, settings: SETTINGS, messages, exportedAt: '20261210-120000' })

test('export version matches the manifest and package versions', () => {
  const readJson = (name) =>
    JSON.parse(readFileSync(new URL(`../../${name}`, import.meta.url), 'utf8'))
  const manifest = readJson('manifest.json')
  const pkg = readJson('package.json')
  assert.equal(manifest.version, pkg.version)
  assert.equal(exportWith([]).version, pkg.version)
})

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
  const out = exportWith(
    [item(3, 1, record(original, [{ kind: 'scorch', removed, span, why }]))],
    7,
  )
  assert.equal(out.exportedAt, '20261210-120000')
  assert.deepEqual(out.settings, SETTINGS)
  assert.deepEqual(out.summary, {
    messages: 7,
    cutMessages: 1,
    cuts: 1,
    breakdown: {
      byKind: { scorch: 1 },
      verdicts: { whole: 1, partial: 0 },
      guards: { fraction: 1 },
    },
  })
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
  const out = exportWith(
    [
      item(
        0,
        0,
        record(original, [
          { kind: 'sentence', score: 0.9, removed: SENTENCES[0], span: firstSpan },
        ]),
      ),
      item(
        1,
        0,
        record(original, [{ kind: 'sentence', score: 0.8, removed: SENTENCES[5], span: lastSpan }]),
      ),
    ],
    2,
  )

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
  const out = exportWith([
    item(
      0,
      0,
      record(original, [
        { kind: 'sentence', score: 0.7, removed: original.slice(start, end), span: [start, end] },
      ]),
    ),
  ])

  const [cut] = out.entries[0].cuts
  assert.equal(cut.context.before, SENTENCES[0])
  assert.equal(cut.context.target, `${SENTENCES[1]} ${SENTENCES[2]}`)
  assert.equal(cut.context.after, `${SENTENCES[3]} ${SENTENCES[4]}`)
})

test('context: ±2 cap stops two sentences each side in sentence 4 of 6', () => {
  const original = SENTENCES.join(' ')
  const out = exportWith([
    item(
      0,
      0,
      record(original, [
        {
          kind: 'sentence',
          score: 0.7,
          removed: SENTENCES[3],
          span: sentenceSpan(original, SENTENCES[3]),
        },
      ]),
    ),
  ])

  const [cut] = out.entries[0].cuts
  assert.equal(cut.context.before, `${SENTENCES[1]} ${SENTENCES[2]}`)
  assert.equal(cut.context.target, SENTENCES[3])
  assert.equal(cut.context.after, `${SENTENCES[4]} ${SENTENCES[5]}`)
})

test('context: two cuts in one sentence carry identical context', () => {
  const original = SENTENCES.join(' ')
  const span = sentenceSpan(original, SENTENCES[2])
  const mid = span[0] + 5
  const out = exportWith([
    item(
      0,
      0,
      record(original, [
        { kind: 'head', score: 0.6, removed: 'Three', span: [span[0], mid] },
        { kind: 'tail', score: 0.6, removed: 'shutters closed.', span: [mid, span[1]] },
      ]),
    ),
  ])

  const [head, tail] = out.entries[0].cuts
  assert.deepEqual(head.context, tail.context)
  assert.equal(head.context.target, SENTENCES[2])
})

test('eligibility: records without cuts yield no entries, scanned count preserved', () => {
  const out = exportWith([item(0, 0, record(SENTENCES.join(' '), []))], 5)

  assert.deepEqual(out.entries, [])
  assert.deepEqual(out.summary, {
    messages: 5,
    cutMessages: 0,
    cuts: 0,
    breakdown: { byKind: {}, verdicts: { whole: 0, partial: 0 }, guards: {} },
  })
})

test('eligibility: mixed records export in input order, model cuts without why', () => {
  const original = SENTENCES.join(' ')
  const out = exportWith(
    [
      item(
        4,
        2,
        record(original, [
          {
            kind: 'sentence',
            score: 0.95,
            removed: SENTENCES[1],
            span: sentenceSpan(original, SENTENCES[1]),
          },
        ]),
      ),
      item(
        2,
        0,
        record(original, [
          {
            kind: 'scorch',
            removed: SENTENCES[4],
            span: sentenceSpan(original, SENTENCES[4]),
            why: { hits: [{ text: 'candles', source: 'word' }], verdict: 'whole', guards: [] },
          },
        ]),
      ),
    ],
    9,
  )

  assert.deepEqual(out.summary, {
    messages: 9,
    cutMessages: 2,
    cuts: 2,
    breakdown: {
      byKind: { sentence: 1, scorch: 1 },
      verdicts: { whole: 1, partial: 0 },
      guards: {},
    },
  })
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
  assert.equal(out.entries[1].cuts[0].why?.verdict, 'whole')
})

test('size: post-cut result text is not exported per entry', () => {
  const original = SENTENCES.join(' ')
  const span = /** @type {[number, number]} */ (sentenceSpan(original, SENTENCES[1]))
  const result = `POSTCUTRESULT ${'filler sentence here. '.repeat(50)}`
  const out = exportWith(
    [
      item(4, 0, {
        original,
        result,
        cuts: [{ kind: 'sentence', score: 0.9, removed: SENTENCES[1], span }],
      }),
    ],
    5,
  )

  assert.equal(out.entries.length, 1)
  assert.equal('result' in out.entries[0], false)
  assert.equal(JSON.stringify(out).includes('POSTCUTRESULT'), false)
  assert.equal(out.entries[0].cuts[0].removed, SENTENCES[1])
})

test('builtinListText contains plain entries, patterns, structural lines and the lemma note', () => {
  const text = builtinListText()
  assert.ok(text.includes('ledger'))
  assert.ok(text.includes('knuckles'))
  assert.ok(text.toLowerCase().includes('lemma'))
  assert.ok(text.includes('=== Clerical pack ==='))
  assert.ok(text.includes('=== Legal pack ==='))
  assert.ok(text.includes('=== Body pack ==='))
  assert.ok(text.includes('=== Structural tropes ==='))
})

test('builtinListText separates first-hit and repeat-gated melodrama entries', () => {
  const text = builtinListText()
  const packAt = text.indexOf('=== Melodrama pack ===')
  const firstHitAt = text.indexOf('first-hit:', packAt)
  const repeatAt = text.indexOf('repeat-gated:', packAt)
  const bodyAt = text.indexOf('=== Body pack ===', packAt)
  assert.ok(packAt >= 0 && firstHitAt > packAt && repeatAt > firstHitAt && bodyAt > repeatAt)
  const [firstEntry] = MELODRAMA_FIRST_PATTERNS
  const [repeatEntry] = MELODRAMA_PATTERNS
  assert.ok(firstEntry && repeatEntry)
  const firstEntryAt = text.indexOf(firstEntry)
  const repeatEntryAt = text.indexOf(repeatEntry)
  assert.ok(firstEntryAt > firstHitAt && firstEntryAt < repeatAt, 'first-hit entry under first-hit')
  assert.ok(repeatEntryAt > repeatAt && repeatEntryAt < bodyAt, 'repeat entry under repeat-gated')
})

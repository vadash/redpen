import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildDebugExport, exportableCutCounts } from '../../src/app/debug-export.js'
import { builtinListSections, builtinListText } from '../../src/lists/lists.js'
import { MELODRAMA_FIRST_PATTERNS, MELODRAMA_PATTERNS } from '../../src/lists/list-melodrama.js'

const SETTINGS = {
  enabled: true,
  threshold: 0.5,
  maxCutFraction: 0.4,
  scorchFallback: 0.35,
  useDefaultWords: true,
  customWords: 'zebraquilt',
  opaqueTags: 'div|span',
  ignoredKeys: ['word:secretkey'],
}

const SENTENCES = [
  'One lamp lit.',
  'Two ledgers opened.',
  'Three shutters closed.',
  'Four voices hushed.',
  'Five candles guttered.',
  'Six doors shut.',
]

const PROMPT = [
  'Judge Redpen cuts. ⟦C#⟧ marks text Redpen deleted; the why-line after each reply gives its reason.',
  'For every cut decide correct (slop, or fragment left by a word cut) or wrong (good prose cut, or broken remainder).',
  'Partial-cut previews show raw omissions before live cleanup, not the final reply.',
  'Reply ONLY with the WRONG list first — `C#: <one-line reason>` — then `ok: <count>`. Cite C# exactly; invent no cuts.',
].join('\n')

function sentenceSpan(original, sentence) {
  const start = original.indexOf(sentence)
  return [start, start + sentence.length]
}

function record(original, cuts) {
  return { original, result: original, cuts, spans: [] }
}

const item = (messageIndex, swipeIndex, rec) => ({
  messageIndex,
  swipeIndex,
  record: rec,
  priorText: rec?.original ?? '',
})

const exportWith = (
  items,
  messages = 1,
  /** @type {Parameters<typeof buildDebugExport>[0]['settings']} */ settings = SETTINGS,
) => buildDebugExport({ items, settings, messages })

test('dictionary: patterns used twice get Pn lines, single-use stays inline, per-cut dedup counts once', () => {
  const shared = 'pattern:/\\b(no|stop)\\b/iu'
  const unique = 'pattern:/\\bduck\\b/iu'
  const hit = (entry) => ({ text: 'no', source: 'regex', entry, pack: 'quips' })
  const doc = exportWith([
    item(
      0,
      0,
      record('Shared pattern one here. Other words follow on.', [
        {
          kind: 'scorch',
          removed: 'Shared pattern one here.',
          span: sentenceSpan(
            'Shared pattern one here. Other words follow on.',
            'Shared pattern one here.',
          ),
          why: { hits: [hit(shared), hit(shared)], verdict: 'whole', guards: [] },
        },
      ]),
    ),
    item(
      1,
      0,
      record('Second shared pattern reply. Unique pattern lands.', [
        {
          kind: 'scorch',
          removed: 'Second shared pattern reply.',
          span: sentenceSpan(
            'Second shared pattern reply. Unique pattern lands.',
            'Second shared pattern reply.',
          ),
          why: { hits: [hit(shared), hit(unique)], verdict: 'whole', guards: [] },
        },
      ]),
    ),
  ])

  assert.ok(doc.includes('patterns:\nP1: /\\b(no|stop)\\b/iu\n'))
  assert.equal(doc.split('pattern:P1').length - 1, 2)
  assert.ok(doc.includes('pattern:/\\bduck\\b/iu'))
  assert.ok(doc.indexOf('patterns:') < doc.indexOf('## msg 0'))
})

test('dictionary: a pattern duplicated within one cut stays inline', () => {
  const shared = 'pattern:/\\b(no|stop)\\b/iu'
  const hit = { text: 'no', source: 'regex', entry: shared, pack: 'quips' }
  const original = 'Only pattern here. Neighbour sentence stays.'
  const doc = exportWith([
    item(
      0,
      0,
      record(original, [
        {
          kind: 'scorch',
          removed: 'Only pattern here.',
          span: sentenceSpan(original, 'Only pattern here.'),
          why: { hits: [hit, { ...hit }], verdict: 'whole', guards: [] },
        },
      ]),
    ),
  ])

  assert.equal(doc.includes('patterns:'), false)
  assert.equal(doc.split('pattern:/\\b(no|stop)\\b/iu').length - 1, 1)
})

test('why: legacy hits without pack or stored guard values render bare', () => {
  const original = 'Alpha sentence here. Beta sentence follows on.'
  const doc = exportWith([
    item(
      0,
      0,
      record(original, [
        {
          kind: 'scorch',
          removed: 'Alpha sentence here.',
          span: sentenceSpan(original, 'Alpha sentence here.'),
          why: {
            hits: [{ text: 'ledger', source: 'word' }],
            verdict: 'whole',
            guards: ['fraction', 'below', 'dangling'],
          },
        },
        {
          kind: 'scorch',
          removed: 'Beta sentence follows on.',
          span: sentenceSpan(original, 'Beta sentence follows on.'),
          why: {
            hits: [{ text: 'again', source: 'word', repeatFrom: 3 }],
            verdict: 'whole',
            guards: [],
          },
        },
      ]),
    ),
  ])

  assert.ok(doc.includes('C1 scorch whole ledger guards: fraction, below, dangling'))
  assert.ok(doc.includes('C2 scorch whole /repeat(from=3) again'))
})

test('why: stored guard values render with 2dp fraction and kept counts', () => {
  const original = 'The quick clause survived intact.'
  const at = original.indexOf('quick')
  const doc = exportWith([
    item(
      0,
      0,
      record(original, [
        {
          kind: 'scorch',
          removed: 'quick',
          span: [at, at + 'quick'.length],
          why: {
            hits: [{ text: 'quick', source: 'word', entry: 'word:quick', pack: 'body' }],
            verdict: 'partial',
            guards: ['fraction', 'below', 'comma-trim'],
            fraction: 0.58,
            keptPieces: 0,
            keptContent: 2,
          },
        },
      ]),
    ),
  ])

  assert.ok(
    doc.includes(
      'C1 scorch partial body word:quick guards: fraction=0.58≥0.35, below(kept=0,content=2), comma-trim',
    ),
  )
  assert.ok(doc.includes('→ "The clause survived intact."'))
})

test('why: model score renders 2dp and is omitted when absent', () => {
  const original = SENTENCES.join(' ')
  const doc = exportWith([
    item(
      0,
      0,
      record(original, [
        {
          kind: 'sentence',
          score: 0.956,
          removed: SENTENCES[1],
          span: sentenceSpan(original, SENTENCES[1]),
        },
        {
          kind: 'head',
          removed: 'Three',
          span: [
            sentenceSpan(original, SENTENCES[2])[0],
            sentenceSpan(original, SENTENCES[2])[0] + 5,
          ],
        },
      ]),
    ),
  ])

  assert.ok(doc.includes('C1 model sentence 0.96'))
  assert.ok(doc.includes('C2 model head\n'))
})

test('summary: whole/partial, repeat-gated, guards and distinct-pack counts', () => {
  const original = 'First flagged sentence here. Second flagged sentence lands.'
  const doc = exportWith(
    [
      item(
        0,
        0,
        record(original, [
          {
            kind: 'scorch',
            removed: 'First flagged sentence here.',
            span: sentenceSpan(original, 'First flagged sentence here.'),
            why: {
              hits: [
                { text: 'alpha', source: 'word', entry: 'word:alpha', pack: 'legal' },
                { text: 'beta', source: 'word', entry: 'word:beta', pack: 'legal' },
                { text: 'gamma', source: 'word', entry: 'word:gamma', pack: 'clerical' },
              ],
              verdict: 'whole',
              guards: ['fraction', 'dangling'],
              fraction: 0.5,
            },
          },
          {
            kind: 'scorch',
            removed: 'Second flagged sentence lands.',
            span: sentenceSpan(original, 'Second flagged sentence lands.'),
            why: {
              hits: [
                {
                  text: 'alpha',
                  source: 'word',
                  entry: 'word:alpha',
                  pack: 'legal',
                  repeatFrom: 0,
                },
              ],
              verdict: 'partial',
              guards: ['below', 'dangling'],
              keptPieces: 1,
              keptContent: 1,
            },
          },
        ]),
      ),
    ],
    3,
  )

  assert.ok(
    doc.includes(
      'redpen v20.0.0 · messages=3 cutMessages=1 cuts=2 · scorch=2 · whole=1 partial=1 · repeat-gated=1\nguards: dangling=2 fraction=1 below=1 · packs: legal=2 clerical=1 counting=0 quips=0 melodrama=0 body=0 erotica=0 custom=0',
    ),
  )
})

test('summary: model-only export still enumerates every pack at zero', () => {
  const original = SENTENCES.join(' ')
  const doc = exportWith([
    item(
      0,
      0,
      record(original, [
        {
          kind: 'sentence',
          score: 0.9,
          removed: SENTENCES[1],
          span: sentenceSpan(original, SENTENCES[1]),
        },
      ]),
    ),
  ])

  assert.ok(
    doc.includes(
      'packs: clerical=0 legal=0 counting=0 quips=0 melodrama=0 body=0 erotica=0 custom=0',
    ),
  )
})

test('settings: defaults render numerics only', () => {
  const doc = exportWith([], 0, {})
  assert.ok(doc.includes('settings (export-time): thr=0.95 maxFrac=0.25 fallback=0.35\n'))
  assert.equal(doc.includes('packsOff'), false)
})

test('settings: non-default exceptions render in fixed order', () => {
  const doc = exportWith([], 0, {
    packLegal: false,
    packErotica: false,
    useDefaultWords: false,
    scorchOpaque: true,
    cleanTrackers: true,
    useDefaultOpaqueTags: false,
    customOpaqueTags: 'bond|hud',
  })
  assert.ok(
    doc.includes(
      'settings (export-time): thr=0.95 maxFrac=0.25 fallback=0.35 packsOff:legal,erotica useDefaultWords=false scorchOpaque=true cleanTrackers=true defaultOpaque=false customOpaque=bond|hud',
    ),
  )
})

test('eligibility: null and cut-free records yield no replies; counts helper agrees', () => {
  const items = [item(0, 0, null), item(1, 0, record(SENTENCES.join(' '), []))]
  const doc = exportWith(items, 5)

  assert.ok(doc.startsWith(PROMPT))
  assert.ok(doc.includes('redpen v20.0.0 · messages=5 cutMessages=0 cuts=0'))
  assert.equal(doc.includes('## msg'), false)
  assert.deepEqual(exportableCutCounts(items), { cuts: 0, cutMessages: 0 })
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

test('builtinListSections groups the same lines builtinListText joins flat', () => {
  const sections = builtinListSections()
  assert.deepEqual(
    sections.map(({ title }) => title),
    [
      'Clerical pack',
      'Legal pack',
      'Counting pack',
      'Quips pack',
      'Melodrama pack',
      'Body pack',
      'Erotica pack',
      'Structural tropes',
    ],
  )
  const joined = [
    'Built-in words and patterns (read-only):',
    ...sections.flatMap(({ title, lines }) => [`=== ${title} ===`, ...lines]),
  ].join('\n')
  assert.equal(builtinListText(), joined)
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

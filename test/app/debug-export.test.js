import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { buildDebugExport, exportableCutCounts } from '../../src/app/debug-export.js'
import { builtinListSections, builtinListText } from '../../src/lists/lists.js'
import { MELODRAMA_FIRST_PATTERNS, MELODRAMA_PATTERNS } from '../../src/lists/list-melodrama.js'

const SETTINGS = {
  enabled: true,
  threshold: 0.5,
  maxCutFraction: 0.4,
  cutSentences: true,
  cutTails: false,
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

const INLINE_TAG = /<\/?(em|br)>/iu

const PROMPT = [
  'Judge Redpen cuts. ⟦C#⟧ marks text Redpen deleted; the why-line after each reply gives its reason.',
  'For every cut decide correct (slop, or fragment left by a word cut) or wrong (good prose cut, or broken remainder).',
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

test('export version matches the manifest and package versions', () => {
  const readJson = (name) =>
    JSON.parse(readFileSync(new URL(`../../${name}`, import.meta.url), 'utf8'))
  const manifest = readJson('manifest.json')
  const pkg = readJson('package.json')
  assert.equal(manifest.version, pkg.version)
  assert.ok(exportWith([]).startsWith(`${PROMPT}\n\nredpen v${pkg.version} ·`))
})

test('worked example: prompt, summary, settings line, marked stream and why line', () => {
  const original =
    'Ana lit the lamp. The ledger opened itself, by law, in the lamplight. Smoke curled past the shutters. No one spoke.'
  const removed = 'The ledger opened itself, by law, in the lamplight.'
  const span = sentenceSpan(original, removed)
  const why = {
    hits: [
      { text: 'ledger', source: 'word', entry: 'word:ledger', pack: 'legal' },
      { text: 'law', source: 'word', entry: 'word:law', pack: 'clerical' },
    ],
    verdict: 'whole',
    guards: ['fraction'],
    fraction: 0.9,
  }
  const doc = exportWith(
    [item(3, 1, record(original, [{ kind: 'scorch', removed, span, why }]))],
    7,
  )

  assert.ok(
    doc.startsWith(
      `${PROMPT}\n\nredpen v16.0.0 · messages=7 cutMessages=1 cuts=1 · scorch=1 · whole=1 partial=0\n`,
    ),
  )
  assert.ok(
    doc.includes(
      'settings (export-time): thr=0.50 maxFrac=0.40 fallback=0.35 cutTails=false opaque=div|span ignoredKeys=1',
    ),
  )
  assert.equal(doc.includes('zebraquilt'), false)
  assert.ok(doc.includes('## msg 3 · swipe 1'))
  assert.ok(doc.includes(`Ana lit the lamp. ⟦C1⟧${removed}⟦/⟧ Smoke curled past the shutters.`))
  assert.equal(doc.includes('No one spoke.'), false)
  assert.ok(
    doc.includes('C1 scorch whole legal word:ledger, clerical word:law guards: fraction=0.90≥0.35'),
  )
})

test('stream: ±1 neighbours only, edges clamp', () => {
  const original = SENTENCES.join(' ')
  const doc = exportWith([
    item(
      0,
      0,
      record(original, [
        {
          kind: 'sentence',
          score: 0.9,
          removed: SENTENCES[0],
          span: sentenceSpan(original, SENTENCES[0]),
        },
      ]),
    ),
    item(
      1,
      0,
      record(original, [
        {
          kind: 'sentence',
          score: 0.8,
          removed: SENTENCES[5],
          span: sentenceSpan(original, SENTENCES[5]),
        },
      ]),
    ),
  ])

  assert.ok(doc.includes(`⟦C1⟧${SENTENCES[0]}⟦/⟧ ${SENTENCES[1]}`))
  assert.equal(doc.includes(SENTENCES[2]), false)
  assert.ok(doc.includes(`${SENTENCES[4]} ⟦C2⟧${SENTENCES[5]}⟦/⟧`))
  assert.equal(doc.includes(SENTENCES[3]), false)
})

test('stream: a span crossing two sentences marks across both', () => {
  const original = SENTENCES.join(' ')
  const start = original.indexOf('opened.') - 4
  const end = original.indexOf(SENTENCES[2]) + 6
  const doc = exportWith([
    item(
      0,
      0,
      record(original, [
        { kind: 'sentence', score: 0.7, removed: original.slice(start, end), span: [start, end] },
      ]),
    ),
  ])

  assert.ok(doc.includes(`⟦C1⟧${original.slice(start, end)}⟦/⟧`))
  assert.ok(doc.includes(SENTENCES[0]))
  assert.ok(doc.includes(SENTENCES[3]))
  assert.equal(doc.includes(SENTENCES[4]), false)
  assert.equal(doc.includes(SENTENCES[5]), false)
})

test('stream: two cuts in one sentence emit the sentence once with both markers', () => {
  const original = SENTENCES.join(' ')
  const span = sentenceSpan(original, SENTENCES[2])
  const mid = span[0] + 5
  const doc = exportWith([
    item(
      0,
      0,
      record(original, [
        { kind: 'head', score: 0.6, removed: 'Three', span: [span[0], mid] },
        { kind: 'tail', score: 0.6, removed: 'shutters closed.', span: [mid, span[1]] },
      ]),
    ),
  ])

  assert.equal(doc.split('shutters').length - 1, 1)
  assert.ok(doc.includes(`${SENTENCES[1]} ⟦C1⟧Three⟦/⟧⟦C2⟧ shutters closed.⟦/⟧ ${SENTENCES[3]}`))
  assert.ok(doc.includes('C1 model head 0.60'))
  assert.ok(doc.includes('C2 model tail 0.60'))
})

test('stream: disjoint groups separated by a standalone gap line', () => {
  const original = SENTENCES.join(' ')
  const doc = exportWith([
    item(
      0,
      0,
      record(original, [
        {
          kind: 'sentence',
          score: 0.9,
          removed: SENTENCES[0],
          span: sentenceSpan(original, SENTENCES[0]),
        },
        {
          kind: 'sentence',
          score: 0.9,
          removed: SENTENCES[5],
          span: sentenceSpan(original, SENTENCES[5]),
        },
      ]),
    ),
  ])

  assert.ok(doc.includes(`⟦/⟧ ${SENTENCES[1]}\n…\n${SENTENCES[4]} ⟦C2⟧`))
  assert.equal(doc.includes(SENTENCES[2]), false)
  assert.equal(doc.includes(SENTENCES[3]), false)
})

test('numbering: global in span order across replies in input order', () => {
  const original = SENTENCES.join(' ')
  const doc = exportWith(
    [
      item(
        4,
        2,
        record(original, [
          {
            kind: 'sentence',
            score: 0.95,
            removed: SENTENCES[4],
            span: sentenceSpan(original, SENTENCES[4]),
          },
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
            removed: SENTENCES[2],
            span: sentenceSpan(original, SENTENCES[2]),
            why: { hits: [{ text: 'candles', source: 'word' }], verdict: 'whole', guards: [] },
          },
        ]),
      ),
    ],
    9,
  )

  assert.ok(
    doc.includes('messages=9 cutMessages=2 cuts=3 · sentence=2 scorch=1 · whole=1 partial=0'),
  )
  assert.ok(doc.indexOf('## msg 4 · swipe 2') < doc.indexOf('## msg 2 · swipe 0'))
  assert.ok(doc.includes(`⟦C1⟧${SENTENCES[1]}⟦/⟧`))
  assert.ok(doc.includes(`⟦C2⟧${SENTENCES[4]}⟦/⟧`))
  assert.ok(doc.includes(`⟦C3⟧${SENTENCES[2]}⟦/⟧`))
  assert.ok(doc.indexOf('C1 model sentence 0.95') < doc.indexOf('C2 model sentence 0.95'))
  assert.ok(doc.indexOf('C2 model sentence 0.95') < doc.indexOf('C3 scorch whole candles'))
})

test('size: full original and post-cut result are absent; remainder only for partial', () => {
  const original = `${SENTENCES.join(' ')} The quick penalty clause survived intact.`
  const penalty = original.indexOf('penalty')
  const result = `POSTCUTRESULT ${'filler sentence here. '.repeat(50)}`
  const doc = exportWith([
    item(4, 0, {
      original,
      result,
      cuts: [
        {
          kind: 'scorch',
          removed: 'penalty',
          span: [penalty, penalty + 'penalty'.length],
          why: {
            hits: [{ text: 'penalty', source: 'word', entry: 'word:penalty', pack: 'legal' }],
            verdict: 'partial',
            guards: [],
          },
        },
      ],
    }),
  ])

  assert.equal(doc.includes(original), false)
  assert.equal(doc.includes('POSTCUTRESULT'), false)
  assert.ok(doc.includes('→ "The quick clause survived intact."'))
})

test('remainder: tail and head model cuts show survivors; whole cuts omit it', () => {
  const original = 'The quick clause survived intact today.'
  const span = sentenceSpan(original, 'intact today.')
  span[0] = original.indexOf('intact')
  const tailDoc = exportWith([
    item(0, 0, record(original, [{ kind: 'tail', score: 0.7, removed: 'intact today.', span }])),
  ])
  assert.ok(tailDoc.includes('→ "The quick clause survived"'))

  const headSpan = [0, original.indexOf('clause')]
  const headDoc = exportWith([
    item(
      0,
      0,
      record(original, [
        { kind: 'head', score: 0.7, removed: original.slice(0, headSpan[1]), span: headSpan },
      ]),
    ),
  ])
  assert.ok(headDoc.includes('→ "Clause survived intact today."'))

  const wholeDoc = exportWith([
    item(
      0,
      0,
      record(original, [
        {
          kind: 'scorch',
          removed: original,
          span: sentenceSpan(original, original),
          why: { hits: [{ text: 'clause', source: 'word' }], verdict: 'whole', guards: [] },
        },
      ]),
    ),
  ])
  assert.equal(wholeDoc.includes('→'), false)
})

test('remainder: a tail cut omits a head cut on the same sentence too', () => {
  const original = 'Alpha bravo charlie delta echo foxtrot.'
  const doc = exportWith([
    item(
      0,
      0,
      record(original, [
        { kind: 'head', score: 0.7, removed: 'Alpha bravo ', span: [0, 12] },
        { kind: 'tail', score: 0.7, removed: 'echo foxtrot.', span: [26, original.length] },
      ]),
    ),
  ])
  const remainderLine = doc.split('\n').find((line) => line.startsWith('→'))
  assert.equal(remainderLine, '→ "Charlie delta"')
})

test('remainder: an empty model survivor names the cuts that took its kept half', () => {
  const original = 'Alpha bravo, charlie delta.'
  const doc = exportWith([
    item(
      0,
      0,
      record(original, [
        { kind: 'head', score: 0.7, removed: 'Alpha bravo', span: [0, 11] },
        { kind: 'tail', score: 0.7, removed: 'charlie delta.', span: [13, original.length] },
      ]),
    ),
  ])
  assert.ok(doc.includes('C1 model head 0.70\n→ "" (rest cut by C2)'), doc)
  assert.ok(doc.includes('C2 model tail 0.70\n→ "" (rest cut by C1)'), doc)
  assert.equal(doc.includes('→ ""\n'), false)
})

test('remainder: partial cut with empty survivor still emits the remainder line', () => {
  const original = 'The quick clause survived intact.'
  const doc = exportWith([
    item(
      0,
      0,
      record(original, [
        {
          kind: 'scorch',
          removed: original,
          span: sentenceSpan(original, original),
          why: {
            hits: [{ text: 'quick', source: 'word', entry: 'word:quick', pack: 'body' }],
            verdict: 'partial',
            guards: [],
          },
        },
      ]),
    ),
  ])
  assert.ok(doc.includes('C1 scorch partial body word:quick\n→ ""'))
})

test('remainder: seam spacing follows clean (space before punct, empty quotes)', () => {
  const original = '"Drop noted, whatever now." She leaves.'
  const at = original.indexOf('noted')
  const doc = exportWith([
    item(
      0,
      0,
      record(original, [
        {
          kind: 'scorch',
          removed: 'noted',
          span: [at, at + 'noted'.length],
          why: {
            hits: [{ text: 'noted', source: 'word', entry: 'word:noted', pack: 'clerical' }],
            verdict: 'partial',
            guards: [],
          },
        },
      ]),
    ),
  ])
  assert.ok(doc.includes('→ ""Drop, whatever now.""'))
})

test('remainder: trailing emphasis closer split by the segmenter stays', () => {
  const original = 'She types *bit, infringement.* Deletes it.'
  const at = original.indexOf('infringement')
  const doc = exportWith([
    item(
      0,
      0,
      record(original, [
        {
          kind: 'scorch',
          removed: 'infringement',
          span: [at, at + 'infringement'.length],
          why: {
            hits: [
              { text: 'infringement', source: 'word', entry: 'word:infringement', pack: 'legal' },
            ],
            verdict: 'partial',
            guards: [],
          },
        },
      ]),
    ),
  ])
  assert.ok(doc.includes('→ "She types *bit.*"'))
})

test('remainder: merged spans omission leaves no lone period at a model+scorch seam', () => {
  const original = 'Alpha bravo charlie, delta echo fox.'
  const doc = exportWith([
    item(0, 0, {
      original,
      result: '',
      spans: [[0, original.length]],
      cuts: [
        {
          kind: 'scorch',
          removed: 'Alpha bravo charlie',
          span: [0, 19],
          why: {
            hits: [{ text: 'alpha', source: 'word', entry: 'word:alpha', pack: 'legal' }],
            verdict: 'partial',
            guards: [],
          },
        },
        {
          kind: 'tail',
          score: 0.9,
          removed: ', delta echo fox',
          span: [19, original.length - 1],
        },
      ],
    }),
  ])
  assert.ok(doc.includes('→ ""'))
  assert.equal(doc.includes('→ "."'), false)
})

test('remainder: space before a closing straight quote follows clean', () => {
  const original = '"Alpha bravo charlie" she said softly.'
  const at = original.indexOf('charlie')
  const doc = exportWith([
    item(
      0,
      0,
      record(original, [
        {
          kind: 'scorch',
          removed: 'charlie',
          span: [at, at + 'charlie'.length],
          why: {
            hits: [{ text: 'charlie', source: 'word', entry: 'word:charlie', pack: 'custom' }],
            verdict: 'partial',
            guards: [],
          },
        },
      ]),
    ),
  ])
  assert.ok(doc.includes('→ ""Alpha bravo" she said softly."'))
})

test('remainder: a sentence cut after a closed quote previews nothing', () => {
  const original = `"I'm fine," her breath hitched. She left the room.`
  const doc = exportWith([
    item(0, 0, {
      original,
      result: '',
      spans: [[12, 32]],
      cuts: [
        {
          kind: 'sentence',
          score: 1,
          removed: 'her breath hitched.',
          span: [12, 31],
        },
      ],
    }),
  ])
  assert.equal(doc.includes('→'), false)
})

test('remainder: lone orphaned emphasis closer previews nothing', () => {
  const original = 'She nods slowly. She *let out a breath.* He turns and walks away slowly now.'
  const doc = exportWith([
    item(0, 0, {
      original,
      result: '',
      spans: [[16, 39]],
      cuts: [
        {
          kind: 'sentence',
          score: 0.99,
          removed: 'She *let out a breath.',
          span: [17, 39],
        },
      ],
    }),
  ])
  assert.equal(doc.includes('→ "*"'), false)
  assert.equal(doc.includes('→'), false)
})

test('remainder: whole cut in a multi-sentence quote omits a lone surviving quote', () => {
  const original = '"Stay exactly here. The ledger sentence falls now." She waits there still.'
  const removed = 'The ledger sentence falls now.'
  const doc = exportWith([
    item(0, 0, {
      original,
      result: '',
      spans: [sentenceSpan(original, removed)],
      cuts: [
        {
          kind: 'scorch',
          removed,
          span: sentenceSpan(original, removed),
          why: {
            hits: [{ text: 'ledger', source: 'word', entry: 'word:ledger', pack: 'legal' }],
            verdict: 'whole',
            guards: ['dangling'],
          },
        },
      ],
    }),
  ])
  assert.equal(doc.includes('→'), false)
})

test('remainder: a cut sealing a quote previews the sealed quote', () => {
  const original = `"I'll talk, don't take the hand, okay. Okay okay." She waits there quietly.`
  const removed = 'okay. Okay okay.'
  const doc = exportWith([
    item(0, 0, {
      original,
      result: '',
      spans: [sentenceSpan(original, removed)],
      cuts: [
        {
          kind: 'scorch',
          removed,
          span: sentenceSpan(original, removed),
          why: {
            hits: [{ text: removed, source: 'regex', pack: 'melodrama' }],
            verdict: 'whole',
            guards: [],
          },
        },
      ],
    }),
  ])
  assert.ok(doc.includes('→ ""I\'ll talk, don\'t take the hand.""\n'), doc)
  assert.equal(doc.includes('hand,"'), false)
})

test('remainder: a cut at an inline-tagged opening previews the capitalised survivor', () => {
  const removed = 'No no no'
  for (const tag of ['em', 'q', 'font', 'pink']) {
    const original = `"<${tag}>No no no</${tag}>, put it back right now and keep walking today. She waits there.`
    const doc = exportWith([
      item(0, 0, {
        original,
        result: '',
        spans: [sentenceSpan(original, removed)],
        cuts: [
          {
            kind: 'scorch',
            removed,
            span: sentenceSpan(original, removed),
            why: {
              hits: [{ text: removed, source: 'word', pack: 'custom' }],
              verdict: 'partial',
              guards: [],
            },
          },
        ],
      }),
    ])
    assert.ok(doc.includes('→ ""Put it back right now and keep walking today.'), `${tag}\n${doc}`)
  }
})

test('remainder: a dash after the cut previews the capitalised survivor', () => {
  const original = '"No no no — you moved the cup today now please.'
  const removed = 'No no no'
  const doc = exportWith([
    item(0, 0, {
      original,
      result: '',
      spans: [sentenceSpan(original, removed)],
      cuts: [
        {
          kind: 'scorch',
          removed,
          span: sentenceSpan(original, removed),
          why: {
            hits: [{ text: removed, source: 'word', pack: 'custom' }],
            verdict: 'partial',
            guards: [],
          },
        },
      ],
    }),
  ])
  assert.ok(doc.includes('→ ""You moved the cup today now please.'), doc)
})

test('remainder: whole quote cut previews the capitalised attribution', () => {
  const original = `He nods first. "That's illegal!" she snapped at him loudly. She waits there.`
  const span = [15, 32]
  const doc = exportWith([
    item(0, 0, {
      original,
      result: '',
      spans: [span],
      cuts: [
        {
          kind: 'scorch',
          removed: '"That\'s illegal!"',
          span,
          why: {
            hits: [
              {
                text: "That's illegal",
                source: 'word',
                entry: "word:that's illegal",
                pack: 'custom',
              },
            ],
            verdict: 'whole',
            guards: [],
          },
        },
      ],
    }),
  ])
  assert.ok(doc.includes('→ "She snapped at him loudly."'))
})

test('remainder: whole quote cut does not preview the following sentence', () => {
  const original = `He nods first. "That's illegal!" The fifties lie scattered on the floorboards.`
  const span = [15, 32]
  const doc = exportWith([
    item(0, 0, {
      original,
      result: '',
      spans: [span],
      cuts: [
        {
          kind: 'scorch',
          removed: '"That\'s illegal!"',
          span,
          why: {
            hits: [
              {
                text: "That's illegal",
                source: 'word',
                entry: "word:that's illegal",
                pack: 'custom',
              },
            ],
            verdict: 'whole',
            guards: [],
          },
        },
      ],
    }),
  ])
  assert.equal(doc.includes('→'), false)
})

test('remainder: reply-edge punctuation follows clean', () => {
  const original = 'Alpha bravo, charlie delta.'
  const headDoc = exportWith([
    item(
      0,
      0,
      record(original, [{ kind: 'head', score: 0.7, removed: 'Alpha bravo', span: [0, 11] }]),
    ),
  ])
  assert.ok(headDoc.includes('→ "Charlie delta."'))
  const tailDoc = exportWith([
    item(
      0,
      0,
      record(original, [
        { kind: 'tail', score: 0.7, removed: 'charlie delta.', span: [13, original.length] },
      ]),
    ),
  ])
  assert.ok(tailDoc.includes('→ "Alpha bravo"'))
})

test('stream: seam punctuation inside merged spans rides the preceding marker', () => {
  const original = 'Alpha bravo charlie, delta echo fox.'
  const doc = exportWith([
    item(0, 0, {
      original,
      result: '',
      spans: [[0, original.length]],
      cuts: [
        {
          kind: 'scorch',
          removed: 'Alpha bravo charlie',
          span: [0, 19],
          why: {
            hits: [{ text: 'alpha', source: 'word', entry: 'word:alpha', pack: 'legal' }],
            verdict: 'partial',
            guards: [],
          },
        },
        {
          kind: 'tail',
          score: 0.9,
          removed: ', delta echo fox',
          span: [19, original.length - 1],
        },
      ],
    }),
  ])
  assert.ok(doc.includes('⟦C2⟧, delta echo fox.⟦/⟧'))
})

test('tags: opaque boundary stays labelled in the stream', () => {
  const original = '<sola_hud>Hunger: alpha noted bravo</sola_hud> She leaves now.'
  const at = original.indexOf('noted')
  const doc = exportWith(
    [
      item(
        0,
        0,
        record(original, [
          {
            kind: 'scorch',
            removed: 'noted',
            span: [at, at + 'noted'.length],
            why: {
              hits: [{ text: 'noted', source: 'word', entry: 'word:noted', pack: 'custom' }],
              verdict: 'partial',
              guards: ['hud-capped'],
            },
          },
        ]),
      ),
    ],
    1,
    { ...SETTINGS, scorchOpaque: true, opaqueTags: 'sola_hud' },
  )
  assert.ok(doc.includes('‹/sola_hud›'))
  assert.ok(doc.includes('guards: hud-capped(<sola_hud>)'))
})

test('why: repeat-gated hit excerpts its source prior', () => {
  const prior = 'She filed the flagged word once before in a longer prior reply sentence today.'
  const original = 'Alpha repeats the flagged word here. Beta follows on.'
  const doc = exportWith(
    [
      item(10, 0, record(prior, [])),
      item(
        12,
        0,
        record(original, [
          {
            kind: 'scorch',
            removed: 'Alpha repeats the flagged word here.',
            span: sentenceSpan(original, 'Alpha repeats the flagged word here.'),
            why: {
              hits: [
                {
                  text: 'flag',
                  source: 'word',
                  entry: 'word:flag',
                  pack: 'legal',
                  repeatFrom: 0,
                },
              ],
              verdict: 'whole',
              guards: [],
            },
          },
        ]),
      ),
    ],
    2,
  )
  assert.ok(doc.includes('legal/repeat@msg10 word:flag ← "'))
  assert.ok(doc.includes('flagged word'))
})

test('why: repeat-gated pattern hit excerpts its source prior by pattern', () => {
  const prior = 'Her chest tightens under the lamp light tonight in the quiet room.'
  const original = 'His chest rises and falls under the lamp tonight. She waits there.'
  const doc = exportWith(
    [
      item(10, 0, record(prior, [])),
      item(
        12,
        0,
        record(original, [
          {
            kind: 'scorch',
            removed: 'His chest rises and falls under the lamp tonight.',
            span: sentenceSpan(original, 'His chest rises and falls under the lamp tonight.'),
            why: {
              hits: [
                {
                  text: 'His chest rises',
                  source: 'regex',
                  entry: 'pattern:/\\b(?:his|her) chest\\s+(?:tightens|rises)\\b/iu',
                  pack: 'body',
                  repeatFrom: 0,
                },
              ],
              verdict: 'whole',
              guards: [],
            },
          },
        ]),
      ),
    ],
    2,
  )
  assert.ok(doc.includes('body/repeat@msg10 pattern:'))
  assert.ok(doc.includes('Her chest tightens'), doc)
})

test('why: repeat-gated hit names the prior message from the priors window', () => {
  const original = 'Alpha repeats the flagged word here. Beta follows on.'
  const doc = exportWith(
    [
      item(10, 0, null),
      item(11, 0, null),
      item(
        12,
        0,
        record(original, [
          {
            kind: 'scorch',
            removed: 'Alpha repeats the flagged word here.',
            span: sentenceSpan(original, 'Alpha repeats the flagged word here.'),
            why: {
              hits: [
                {
                  text: 'flag',
                  source: 'word',
                  entry: 'word:flag',
                  pack: 'legal',
                  repeatFrom: 1,
                },
              ],
              verdict: 'whole',
              guards: [],
            },
          },
        ]),
      ),
    ],
    3,
  )
  assert.ok(doc.includes('C1 scorch whole legal/repeat@msg11 word:flag'))
})

test('why: hud-capped guard names the enclosing opaque tag', () => {
  const original = '<div style="color:red">Traits: invoiced rewards hold.</div> She leaves now.'
  const at = original.indexOf('invoiced')
  const doc = exportWith([
    item(
      0,
      0,
      record(original, [
        {
          kind: 'scorch',
          removed: 'invoiced',
          span: [at, at + 'invoiced'.length],
          why: {
            hits: [{ text: 'invoiced', source: 'word', entry: 'word:invoiced', pack: 'clerical' }],
            verdict: 'partial',
            guards: ['hud-capped'],
          },
        },
      ]),
    ),
  ])
  assert.ok(doc.includes('guards: hud-capped(<div>)'))
})

test('tags: inline stripped, br becomes newline, block tags become blank line', () => {
  const brOriginal = 'First <em>line</em> here.<br>Second line follows.'
  const secondAt = brOriginal.indexOf('Second')
  const brDoc = exportWith([
    item(
      0,
      0,
      record(brOriginal, [
        {
          kind: 'sentence',
          score: 0.9,
          removed: 'Second',
          span: [secondAt, secondAt + 'Second'.length],
        },
      ]),
    ),
  ])
  assert.ok(brDoc.includes('First line here.\n⟦C1⟧Second⟦/⟧ line follows.'))
  assert.equal(INLINE_TAG.test(brDoc), false)

  const blockOriginal = '<p>Para text here.</p><p>Next para lives.</p>'
  const nextAt = blockOriginal.indexOf('Next')
  const blockDoc = exportWith([
    item(
      1,
      0,
      record(blockOriginal, [
        {
          kind: 'sentence',
          score: 0.9,
          removed: 'Next',
          span: [nextAt, nextAt + 'Next'.length],
        },
      ]),
    ),
  ])
  assert.ok(blockDoc.includes('Para text here.\n\n⟦C1⟧Next⟦/⟧ para lives.'))
  assert.equal(blockDoc.includes('<p>'), false)
})

test('stream: a span overlapping no sentence stands alone', () => {
  const original = 'Keep this.<div>hidden words stay</div> And that.'
  const at = original.indexOf('hidden words stay')
  const doc = exportWith([
    item(
      0,
      0,
      record(original, [
        {
          kind: 'scorch',
          removed: 'hidden words stay',
          span: [at, at + 'hidden words stay'.length],
          why: {
            hits: [{ text: 'hidden', source: 'word', entry: 'word:hidden', pack: 'body' }],
            verdict: 'whole',
            guards: [],
          },
        },
      ]),
    ),
  ])

  assert.ok(doc.includes('⟦C1⟧hidden words stay⟦/⟧'))
  assert.ok(doc.includes('C1 scorch whole body word:hidden'))
})

test('stream: ownerless span inside an emitted group still stands alone', () => {
  const original = SENTENCES.join(' ')
  const [, firstEnd] = sentenceSpan(original, SENTENCES[1])
  const [threeAt] = sentenceSpan(original, SENTENCES[2])
  const doc = exportWith([
    item(
      0,
      0,
      record(original, [
        { kind: 'sentence', score: 0.9, removed: 'Three', span: [threeAt, threeAt + 5] },
        { kind: 'sentence', score: 0.9, removed: ' ', span: [firstEnd, firstEnd + 1] },
      ]),
    ),
  ])

  assert.ok(doc.includes('…\n⟦C1⟧⟦/⟧'))
  assert.equal(doc.split('⟦C1⟧').length - 1, 1)
  assert.ok(doc.includes('⟦C2⟧Three⟦/⟧'))
})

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
      'redpen v16.0.0 · messages=3 cutMessages=1 cuts=2 · scorch=2 · whole=1 partial=1 · repeat-gated=1\nguards: dangling=2 fraction=1 below=1 · packs: legal=2 clerical=1 counting=0 quips=0 melodrama=0 body=0 erotica=0 custom=0',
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
  assert.ok(doc.includes('settings (export-time): thr=0.95 maxFrac=0.25 fallback=0.25\n'))
  assert.equal(doc.includes('packsOff'), false)
})

test('settings: non-default exceptions render in fixed order', () => {
  const doc = exportWith([], 0, {
    packLegal: false,
    packErotica: false,
    cutSentences: false,
    useDefaultWords: false,
    scorchOpaque: true,
    useDefaultOpaqueTags: false,
    customOpaqueTags: 'bond|hud',
  })
  assert.ok(
    doc.includes(
      'settings (export-time): thr=0.95 maxFrac=0.25 fallback=0.25 packsOff:legal,erotica cutSentences=false useDefaultWords=false scorchOpaque=true defaultOpaque=false customOpaque=bond|hud',
    ),
  )
})

test('eligibility: null and cut-free records yield no replies; counts helper agrees', () => {
  const items = [item(0, 0, null), item(1, 0, record(SENTENCES.join(' '), []))]
  const doc = exportWith(items, 5)

  assert.ok(doc.startsWith(PROMPT))
  assert.ok(doc.includes('redpen v16.0.0 · messages=5 cutMessages=0 cuts=0'))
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

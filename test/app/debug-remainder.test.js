import assert from 'node:assert/strict'
import { test } from 'node:test'
import { remainderOf } from '../../src/app/debug-remainder.js'
import { tagPiecesOf } from '../../src/app/debug-stream.js'
import { LANES, parseMarkup } from '../../src/core/markup.js'
import { sentences } from '../../src/core/text.js'
import { cleanup } from '../../src/cut/cut-cleanup.js'

test('sentence previews omit an emphasis closer whose partner survives in an earlier sentence', () => {
  const original = '*She waits. She keeps noted walking.*'
  const start = original.indexOf('noted')
  const span = /** @type {import('../../src/core/types.js').Range} */ ([start, start + 6])
  const { masked, quotes } = parseMarkup(original, { opaqueTags: [] }).lane(LANES.scorch)
  const { pieces } = tagPiecesOf(original, [])
  assert.equal(
    remainderOf(original, sentences(masked), pieces, span, [], [span], true, quotes),
    'She keeps walking.',
  )
  const surviving = original.slice(0, start) + original.slice(span[1])
  assert.equal(cleanup(surviving, [], false, [start]), '*She waits. She keeps walking.*')
})

test('remainder edges seal quoted comma and semicolon debris like live cleanup', () => {
  for (const [opening, closing] of [
    ['"', '"'],
    ['“', '”'],
    ['«', '»'],
  ]) {
    for (const separator of [',', ';']) {
      const original = `${opening}Keep walking${separator} noted${closing}`
      const start = original.indexOf('noted')
      const span = /** @type {import('../../src/core/types.js').Range} */ ([start, start + 5])
      const { masked, quotes } = parseMarkup(original, { opaqueTags: [] }).lane(LANES.scorch)
      const { pieces } = tagPiecesOf(original, [])
      assert.equal(
        remainderOf(original, sentences(masked), pieces, span, [], [span], true, quotes),
        `${opening}Keep walking.${closing}`,
      )
    }
  }
})

test('remainder: a sentence ending before a closing quote keeps the quote', () => {
  const original =
    '"All of it. Fingerprint, passcode, the works, non-negotiable." Water streams off her chin.'
  const sentenceStart = original.indexOf('Fingerprint')
  const quoteAt = original.lastIndexOf('"')
  const start = original.indexOf('non-negotiable')
  const span = /** @type {import('../../src/core/types.js').Range} */ ([
    start,
    start + 'non-negotiable'.length,
  ])
  const cut = /** @type {import('../../src/app/debug-export-types.js').NumberedCut} */ ({
    num: 1,
    kind: 'scorch',
    span,
    why: { hits: [], verdict: 'partial', guards: [] },
    hits: [],
  })
  const text = remainderOf(
    original,
    [{ start: sentenceStart, end: quoteAt }],
    [],
    span,
    [cut],
    [span],
    true,
    /** @type {import('../../src/core/types.js').Range[]} */ ([[0, quoteAt + 1]]),
  )
  assert.equal(text, 'Fingerprint, passcode, the works."')
})

test('remainder: a quote-opening repetition cut keeps the quote and capitalises the survivor', () => {
  const original =
    "Her hips chase the retreating toy, rising off the soaked cushion, and a raw sound scrapes out of her.\n\n\"No no no, put it BACK, that's backwards, things go IN, the whole point of tonight is things going nnh. I'm OPEN now, pookie, I'm open and there's just AIR in there, that's the worst feeling I've ever felt in my whole...\""
  const start = original.indexOf('No no no')
  const span = /** @type {import('../../src/core/types.js').Range} */ ([
    start,
    start + 'No no no'.length,
  ])
  const { masked, quotes } = parseMarkup(original, { opaqueTags: [] }).lane(LANES.scorch)
  const { pieces } = tagPiecesOf(original, [])
  const cut = /** @type {import('../../src/app/debug-export-types.js').NumberedCut} */ ({
    num: 1,
    kind: 'scorch',
    span,
    why: { hits: [], verdict: 'partial', guards: [] },
    hits: [],
  })
  const remainder = remainderOf(
    original,
    sentences(masked),
    pieces,
    span,
    [cut],
    [span],
    true,
    quotes,
  )
  assert.equal(
    `→ "${remainder}"`,
    `→ ""Put it BACK, that's backwards, things go IN, the whole point of tonight is things going nnh."`,
  )
})

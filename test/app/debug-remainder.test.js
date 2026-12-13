import assert from 'node:assert/strict'
import { test } from 'node:test'
import { remainderOf } from '../../src/app/debug-remainder.js'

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

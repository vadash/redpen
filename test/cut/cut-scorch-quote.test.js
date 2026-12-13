import assert from 'node:assert/strict'
import { test } from 'node:test'
import { extendCommaClauses } from '../../src/cut/cut-scorch-remnant.js'
import { pieces } from '../../src/core/text.js'
import { scorch, stubUd } from '../scorer.js'

test('a comma clause in a multi-sentence quote stops at its own sentence end', () => {
  const text = '"First line, filed\nSecond sentence."'
  const context = {
    masked: text,
    sentences: [],
    labels: [],
    opaqueRanges: [],
    cappedRanges: [],
    quotes: /** @type {[number, number][]} */ ([[0, text.length]]),
    statuses: [],
    matches: [],
    found: pieces(text).map((piece) => ({ ...piece, tags: [], lemma: '' })),
    fallback: 0.35,
    guarded: [],
    tokenRanges: [],
    ud: [],
  }
  const [extended] = extendCommaClauses([{ start: 11, end: 18 }], { start: 0, end: 18 }, context)
  assert.equal(extended?.end, 18)
})

test('a fallback in a blank-line-closed quote keeps the condemned sentence period', async () => {
  const original = 'She waits. "First fine sentence. Second ledger sentence.\n\nShe left.'
  const { text, cuts } = await scorch(
    original,
    { customWords: String.raw`/second\s+ledger\s+sentence/iu` },
    [],
    stubUd({}),
  )
  assert.equal(text, 'She waits. "First fine sentence.\n\nShe left.')
  assert.deepEqual(
    cuts.map((cut) => cut.removed),
    ['Second ledger sentence.'],
  )
})

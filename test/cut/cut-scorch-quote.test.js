import assert from 'node:assert/strict'
import { test } from 'node:test'
import { extendCommaClauses } from '../../src/cut/cut-scorch-clauses.js'
import { pieces } from '../../src/core/text.js'
import { scorch, stubUd, udParse } from '../scorer.js'

test('comma widening respects its sentence end and coordinated finite clauses', async () => {
  const text = '"First line, filed\nSecond sentence."'
  const context = {
    masked: text,
    sentences: [],
    labels: [],
    opaqueRanges: [],
    chatBodies: [],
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
  const coordinated = 'She reads the note, and she bites her lip and he closes the door.'
  const sentence = { start: 0, end: coordinated.length }
  const match = { start: coordinated.indexOf(','), end: coordinated.indexOf('lip') + 3 }
  const ud = await udParse([coordinated])
  assert.deepEqual(
    extendCommaClauses([match], sentence, {
      ...context,
      masked: coordinated,
      sentences: [sentence],
      quotes: [],
      found: pieces(coordinated).map((piece) => ({ ...piece, tags: [], lemma: '' })),
      ud,
    }),
    [match],
  )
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

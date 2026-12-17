import assert from 'node:assert/strict'
import { test } from 'node:test'
import { extendCommaClauses } from '../../src/cut/cut-scorch-clauses.js'
import { expandToQuote } from '../../src/cut/cut-scorch-quote.js'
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

test('expandToQuote keeps separate quotes disjoint without swallowing intervening narration', () => {
  const text = '*"First quote."* She crossed the room. *"Second quote."*'
  const sentence = { start: 0, end: text.length }
  const firstStart = text.indexOf('"First')
  const firstEnd = text.indexOf('."', firstStart) + 2
  const secondStart = text.indexOf('"Second')
  const secondEnd = text.indexOf('."', secondStart) + 2
  const quotes = /** @type {[number, number][]} */ ([
    [firstStart, firstEnd],
    [secondStart, secondEnd],
  ])
  assert.deepEqual(expandToQuote(text, sentence, quotes, [secondStart + 1, secondEnd - 1]), [
    [secondStart - 1, secondEnd + 1],
  ])
  assert.deepEqual(expandToQuote(text, sentence, quotes, [firstStart + 1, firstEnd - 1]), [
    [firstStart - 1, firstEnd + 1],
  ])
})

test('custom word inside a comma clause trims the containing clause instead of deleting the whole sentence', async () => {
  const narration =
    'He comes out of the shower pink and damp and walks straight into her, and she lets him, because the itinerary was already dying the second he padded out with wet hair. His nose finds her shoulder.'
  const narResult = await scorch(narration, { customWords: 'itinerary' })
  assert.equal(
    narResult.text,
    'He comes out of the shower pink and damp and walks straight into her, and she lets him. His nose finds her shoulder.',
  )
  assert.equal(narResult.cuts[0]?.why?.verdict, 'partial')

  const dialogue =
    'Then, already three steps toward the kitchen, volume doubled: "AND SOMEBODY\'S MASSAGING MY SHOULDERS WHILE THE DUMPLINGS SPIN, THAT\'S THE ITINERARY, GO."'
  const dlgResult = await scorch(dialogue, { customWords: 'itinerary' })
  assert.equal(
    dlgResult.text,
    'Then, already three steps toward the kitchen, volume doubled: "AND SOMEBODY\'S MASSAGING MY SHOULDERS WHILE THE DUMPLINGS SPIN, GO."',
  )
  assert.equal(dlgResult.cuts[0]?.why?.verdict, 'partial')
})

const TRAILING_COLON_LINE = /:\s*$/mu
const TRAILING_COLON_EOF = /:\s*$/u
const FUSED_COLON = /:\s*(?:$|She)/mu

test('cuts after a trailing colon either trim a detachable lead-in or stay uncut without stranding the colon', async () => {
  const unsplit =
    'She sets the cup down.\n\nAlready three steps toward the kitchen, volume doubled: "New canon."'
  const unsplitResult = await scorch(unsplit, { useDefaultWords: true, customWords: '' })
  assert.equal(TRAILING_COLON_LINE.test(unsplitResult.text), false, unsplitResult.text)
  assert.equal(unsplitResult.text, unsplit)

  const detachable =
    'She sets the cup down. He crosses the room, and adds the line: for the record.'
  const detResult = await scorch(detachable, { useDefaultWords: true, customWords: '' })
  assert.equal(detResult.text, 'She sets the cup down. He crosses the room.')

  const quoteFused =
    'She sets the cup down. He crosses the room, and calls out: "New canon." She leaves.'
  const fusedResult = await scorch(quoteFused, { useDefaultWords: true, customWords: '' })
  assert.equal(FUSED_COLON.test(fusedResult.text), false, fusedResult.text)
  assert.equal(fusedResult.text, quoteFused)

  const shortIntro = 'She sets the cup down.\n\nShe announces:\n"New canon."'
  const shortResult = await scorch(shortIntro, { useDefaultWords: true, customWords: '' })
  assert.equal(TRAILING_COLON_LINE.test(shortResult.text), false, shortResult.text)
  assert.equal(shortResult.text, 'She sets the cup down.')

  const longIntroNewline =
    'She sets the cup down.\n\nAlready three steps toward the kitchen, volume doubled:\n"New canon."'
  const longResult = await scorch(longIntroNewline, { useDefaultWords: true, customWords: '' })
  assert.equal(TRAILING_COLON_EOF.test(longResult.text), false, longResult.text)
  assert.equal(longResult.text, longIntroNewline)
})

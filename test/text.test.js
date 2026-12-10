import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pieces, sentences } from '../src/text.js'

test('pieces split words and punctuation the way BERT does, with offsets', () => {
  assert.deepEqual(
    pieces("He didn't.").map((p) => p.text),
    ['He', 'didn', "'", 't', '.'],
  )
  const [, didn] = pieces("He didn't.")
  assert.deepEqual([didn.start, didn.end, didn.word], [3, 7, true])
})

test('sentences are found across lines and inside emphasis', () => {
  const text = '*He nods. She sits.*\n"Hi," she says.'
  assert.deepEqual(
    sentences(text).map((s) => text.slice(s.start, s.end)),
    ['*He nods.', 'She sits.', '*', '"Hi," she says.'],
  )
})

test('sentences accept the Mr. fragment Intl.Segmenter produces', () => {
  // Intl.Segmenter splits after Mr.; accepted, no abbreviation merge.
  const text = 'Mr. Smith went to the U.S. He paused... then left.'
  assert.deepEqual(
    sentences(text).map((s) => text.slice(s.start, s.end)),
    ['Mr.', 'Smith went to the U.S.', 'He paused... then left.'],
  )
})

test('sentences split after an ellipsis before a capital', () => {
  const text = 'He paused... Then left.'
  assert.deepEqual(
    sentences(text).map((s) => text.slice(s.start, s.end)),
    ['He paused...', 'Then left.'],
  )
})

test('sentences do not split decimals', () => {
  const text = 'The price is 3.5 dollars. He left.'
  assert.deepEqual(
    sentences(text).map((s) => text.slice(s.start, s.end)),
    ['The price is 3.5 dollars.', 'He left.'],
  )
})

test('sentences keep a quote and its narration together, then split at the full stop', () => {
  const text = '"Hi," she says. He nodded.'
  assert.deepEqual(
    sentences(text).map((s) => text.slice(s.start, s.end)),
    ['"Hi," she says.', 'He nodded.'],
  )
})

test('sentences split after a closing quote before narration', () => {
  const text = '"Hi." She left.'
  assert.deepEqual(
    sentences(text).map((s) => text.slice(s.start, s.end)),
    ['"Hi."', 'She left.'],
  )
})

test('sentences split at a newline even without terminal punctuation', () => {
  const text = 'First line\nSecond sentence. Third here.'
  assert.deepEqual(
    sentences(text).map((s) => text.slice(s.start, s.end)),
    ['First line', 'Second sentence.', 'Third here.'],
  )
})

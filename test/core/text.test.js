import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isStopWord, pieces, sentences } from '../../src/core/text.js'

test('pieces split words and punctuation the way BERT does, with offsets', () => {
  assert.deepEqual(
    pieces("He didn't.").map((p) => p.text),
    ['He', 'didn', "'", 't', '.'],
  )
  const [, didn] = pieces("He didn't.")
  assert.deepEqual([didn.start, didn.end, didn.word], [3, 7, true])
})

test('sentences trim leading space, skip blank segments, and follow Intl splits', () => {
  /** @type {[string, string[]][]} */
  const cases = [
    ['*He nods. She sits.*\n"Hi," she says.', ['*He nods.', 'She sits.', '*', '"Hi," she says.']],
    ['"Hi," she says. He nodded.', ['"Hi," she says.', 'He nodded.']],
    ['First line\nSecond sentence. Third here.', ['First line', 'Second sentence.', 'Third here.']],
    ['  One here.  \n\n  Two here.', ['One here.', 'Two here.']],
  ]
  for (const [text, expected] of cases) {
    assert.deepEqual(
      sentences(text).map((s) => text.slice(s.start, s.end)),
      expected,
      text,
    )
  }
})

test('isStopWord uses the wink-derived base set with contraction decomposition', () => {
  for (const word of [
    'she',
    'hers',
    'herself',
    'its',
    'above',
    'back',
    'again',
    "shan't",
    "didn't",
    "that's",
  ]) {
    assert.equal(isStopWord(word), true, word)
  }
  for (const word of ['came', 'come', 'got', 'like', 'said', 'way']) {
    assert.equal(isStopWord(word), false, word)
  }
})

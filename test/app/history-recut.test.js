import assert from 'node:assert/strict'
import { test } from 'node:test'
import { processAll, recordOf, recutTargets, writeRecord } from '../../src/app/history.js'
import { DEFAULTS } from '../../src/cut/cut.js'
import { scorer } from '../scorer.js'

test('a whole-chat sweep applies new repeat rules to an unedited old record once', async () => {
  const text = 'She met his eyes. She met his eyes. She sat down.'
  const message = { mes: text }
  writeRecord(message, {
    original: text,
    result: text,
    spans: [],
    cuts: [],
    fingerprint:
      '[0.95,0.25,0.25,true,["legal"],[],true,[],false,true,true,true,true,true,true,true,["script","style"]]',
  })
  const chat = [{ mes: 'Greeting.' }, message]
  const options = { ...DEFAULTS, customWords: 'legal', opaqueTags: 'style|script' }
  await processAll(chat, scorer([]), options)
  assert.equal(message.mes, 'She met his eyes. She sat down.')
  assert.equal((await processAll(chat, scorer([]), options)).recorded, 1)
  assert.equal(recordOf(message)?.original, text)
})

/**
 * @param {string} result
 * @param {Array<import('../../src/core/types.js').WhyHit>} hits
 * @param {string} original
 * @returns {{ mes: string, is_user: boolean }}
 */
function recordedMessage(result, hits, original) {
  const message = { mes: result, is_user: false }
  writeRecord(message, {
    original,
    result,
    cuts: [
      {
        kind: 'scorch',
        removed: 'x',
        span: [0, 1],
        why: { hits, verdict: 'partial', guards: [] },
      },
    ],
    spans: [[0, 1]],
    fingerprint: 'stale',
  })
  return message
}

const preCut = 'At the food court, she logged it for the record.'
const court = { text: 'court', source: 'word', entry: 'word:court' }

test('phrase ignores target recorded hits across inline tag boundaries', () => {
  for (const original of [
    'At the food <em>court</em>, she waits.',
    'At the <em title="food court">food</em> court, she waits.',
  ]) {
    const chat = [{ mes: 'Greeting.' }, recordedMessage('result', [court], original)]
    assert.deepEqual(
      recutTargets(chat, ['word:food court']).map(({ index }) => index),
      [1],
    )
    assert.deepEqual(recutTargets(chat, ['word:em court']), [])
    assert.deepEqual(recutTargets(chat, ['word:she waits']), [])
  }
})

test('authored pattern ignores recut only their own entries, including pinned targets', () => {
  const entry = 'pattern:/court/iu'
  const chat = [
    { mes: 'Greeting.' },
    recordedMessage('word result', [court], preCut),
    recordedMessage(
      'lemma result',
      [{ text: 'court', source: 'lemma', entry: 'lemma:N:court', lemma: 'N:court' }],
      preCut,
    ),
    recordedMessage('pattern result', [{ text: 'court', source: 'regex', entry }], preCut),
  ]
  const authored = new Set([entry])
  assert.deepEqual(
    recutTargets(chat, [entry], false, chat.length, [1, 2], authored).map(({ index }) => index),
    [3],
  )
  assert.deepEqual(
    recutTargets(chat, [entry], true, chat.length, [], authored).map(({ index }) => index),
    [3, 2, 1],
  )
  assert.deepEqual(
    recutTargets(chat, ['pattern:/food court/iu'], false, chat.length, [], authored).map(
      ({ index }) => index,
    ),
    [3, 2, 1],
  )
})

test('recutTargets locates phrase and pattern ignores overlapping hits in the record original', () => {
  const chat = [{ mes: 'greeting words here' }, recordedMessage('result', [court], preCut)]
  for (const changed of [['word:food court'], ['pattern:/food court/iu']]) {
    assert.deepEqual(
      recutTargets(chat, changed).map((target) => target.index),
      [1],
    )
  }
  assert.deepEqual(recutTargets(chat, ['word:she logged']), [])
  assert.deepEqual(recutTargets(chat, ['pattern:/for the record/']), [])
})

test('recutTargets finds an older phrase ignore target in the record original', () => {
  const chat = [
    { mes: 'greeting words here' },
    recordedMessage('old result', [court], preCut),
    ...Array.from({ length: 12 }, (_, at) =>
      recordedMessage(
        `newer ${at}`,
        [{ text: 'legal', source: 'word', entry: 'word:legal' }],
        preCut,
      ),
    ),
  ]
  assert.deepEqual(
    recutTargets(chat, ['word:food court'], false, chat.length).map((target) => target.index),
    [1],
  )
})

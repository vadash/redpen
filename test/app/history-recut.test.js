import assert from 'node:assert/strict'
import { test } from 'node:test'
import { recutTargets, writeRecord } from '../../src/app/history.js'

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

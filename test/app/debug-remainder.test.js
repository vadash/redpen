import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildDebugExport } from '../../src/app/debug-export.js'

function preview(original, cuts, spans = []) {
  return buildDebugExport({
    items: [
      { messageIndex: 0, swipeIndex: 0, priorText: original, record: { original, cuts, spans } },
    ],
    settings: {},
    messages: 1,
  })
    .split('\n')
    .filter((line) => line.startsWith('→'))
}

const partial = (span) => ({ kind: 'head', removed: '', span })

test('raw previews preserve punctuation, case, and emphasis without simulating cleanup', () => {
  const original = '*She waits. She keeps noted walking.*'
  const start = original.indexOf('noted')
  assert.deepEqual(preview(original, [partial([start, start + 6])]), ['→ "She keeps walking."'])
  for (const [opening, closing] of [
    ['"', '"'],
    ['“', '”'],
    ['«', '»'],
  ]) {
    for (const separator of [',', ';']) {
      const text = `${opening}Keep walking${separator} noted${closing}`
      const at = text.indexOf('noted')
      assert.deepEqual(preview(text, [partial([at, at + 5])]), [
        `→ "${opening}Keep walking${separator} ${closing}"`,
      ])
    }
  }
  assert.deepEqual(preview('*noted walking*', [partial([1, 7])]), ['→ "*walking*"'])
})

test('raw previews use actual merged spans and omit every overlapping cut', () => {
  const original = 'Alpha bravo, charlie delta.'
  const cuts = [partial([0, 5]), partial([13, 20])]
  assert.deepEqual(
    preview(original, cuts, [
      [0, 13],
      [13, 20],
    ]),
    ['→ "delta."', '→ "delta."'],
  )
  assert.deepEqual(preview(original, cuts), ['→ "bravo, delta."', '→ "bravo, delta."'])
  assert.deepEqual(preview(original, cuts, [[0, original.length]]), ['→ ""', '→ ""'])
})

test('raw previews strip tag bytes and collapse block and br whitespace', () => {
  const original = '<p>noted <em>keep</em><br> walking</p>'
  const start = original.indexOf('noted')
  assert.deepEqual(preview(original, [partial([start, start + 6])]), ['→ "keep"'])
})

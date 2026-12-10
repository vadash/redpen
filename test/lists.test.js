import assert from 'node:assert/strict'
import { test } from 'node:test'
import { splitList } from '../src/lists.js'

test('splitList accepts pipes, newlines, or arrays, then trims and dedupes', () => {
  assert.deepEqual(splitList('law | legal\nlegal\n\nrules'), ['law', 'legal', 'rules'])
  assert.deepEqual(splitList([' law ', 'legal', 'law']), ['law', 'legal'])
  assert.deepEqual(splitList(''), [])
  assert.deepEqual(splitList(undefined), [])
})

test('splitList keeps regex entries whole across pipes and slashes', () => {
  assert.deepEqual(
    splitList(`${String.raw`/a|b\/c/i | and/or`}\n${String.raw`/^\s*three\./imu`}`),
    [String.raw`/a|b\/c/i`, 'and/or', String.raw`/^\s*three\./imu`],
  )
})

test('splitList does not let an unclosed regex swallow following lines', () => {
  assert.deepEqual(splitList('/typo\nlegal'), ['/typo', 'legal'])
})

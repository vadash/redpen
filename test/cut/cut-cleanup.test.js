import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cleanup } from '../../src/cut/cut-cleanup.js'

test('seam scrub runs before space collapse shifts its cut offsets', () => {
  assert.equal(cleanup('A  B.\n, C', [], false, [2, 8]), 'A B.\nC')
})

test('a seam cut removes the whole punctuation run, including separated and mixed marks', () => {
  assert.equal(cleanup('A B.\n,, C', [], false, [7]), 'A B.\nC')
  assert.equal(cleanup('A B.\n, , C', [], false, [8]), 'A B.\nC')
  assert.equal(cleanup('A B.\n—, C', [], false, [7]), 'A B.\nC')
  assert.equal(cleanup('A B. , , C', [], false, [8]), 'A B. C')
  assert.equal(cleanup('A B. —, C', [], false, [7]), 'A B. C')
})

test('seam punctuation outside the cut window stays', () => {
  assert.equal(cleanup('A B.\n, C', [], false, [1]), 'A B.\n, C')
})

test('a seam cut before a quoted-comma cut keeps both offsets aligned', () => {
  assert.equal(cleanup('A.\n, B.," Next', [], false, [5, 10]), 'A.\nB." Next')
})

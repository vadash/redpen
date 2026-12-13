import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cleanup } from '../../src/cut/cut-cleanup.js'

test('window edges seal comma and semicolon debris without doubling terminal punctuation', () => {
  for (const [opening, quote] of [
    ['"', '"'],
    ['“', '”'],
    ['‘', '’'],
    ['«', '»'],
  ]) {
    for (const separator of [',', ';']) {
      for (const terminal of ['', '.', '!', '?', '…', '—', '–']) {
        const text = `${opening}Keep walking${terminal}${separator}${quote}`
        assert.equal(
          cleanup(text, [], false, [text.length - 1]),
          `${opening}Keep walking${terminal || '.'}${quote}`,
          text,
        )
      }
    }
  }
})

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

test('a cut point inside a newline run keeps the next paragraph dash', () => {
  assert.equal(cleanup("A.\n\n—Wait, don't go.", [], false, [3]), "A.\n\n—Wait, don't go.")
  assert.equal(cleanup("A.\n\n\n—Wait, don't go.", [], false, [4]), "A.\n\n—Wait, don't go.")
})

test('a dash at the cut point is still a seam separator', () => {
  assert.equal(cleanup('A.\n—Wait', [], false, [3]), 'A.\nWait')
})

test('a seam cut before a quoted-comma cut keeps both offsets aligned', () => {
  assert.equal(cleanup('A.\n, B.," Next', [], false, [5, 10]), 'A.\nB." Next')
})

test('a cut-detached closing quote still collapses its separating space', () => {
  const text = '"First part.\n\nSecond part "'
  assert.equal(cleanup(text, [], false, [text.length]), '"First part.\n\nSecond part"')
})

test('an earlier cut does not seal an untouched quoted comma at EOF', () => {
  const text = 'He waits there.\n\n"Keep walking,"'
  assert.equal(cleanup(text, [], false, [3]), text)
})

test('a straight quote inside an opaque element does not flip narration quote parity', () => {
  const text = '<sola_hud>He said "hi</sola_hud> She said "fine." And left.'
  assert.equal(cleanup(text, ['sola_hud'], false, [text.indexOf('fine')]), text)
})

test('a straight quote inside an unclosed tag does not flip narration quote parity', () => {
  const text = '<b>He said "hi She said "fine." And left.'
  assert.equal(cleanup(text, [], false, [text.indexOf('fine')]), text)
})

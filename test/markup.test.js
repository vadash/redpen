import assert from 'node:assert/strict'
import { test } from 'node:test'
import { guardedRanges, maskForScoring, pruneEmptyTags, removeText, tagBalance, tokenRanges } from '../src/markup.js'

test('maskForScoring blanks tag tokens and keeps prose and newlines', () => {
  const text = '<hotpink>\nHer breath hitches.\n</hotpink>'
  assert.equal(maskForScoring(text), ' '.repeat(9) + '\nHer breath hitches.\n' + ' '.repeat(10))
})

test('guardedRanges covers opaque contents, raw contents, and unclosed tails', () => {
  const text = '<style>a{}</style><sola_hud>x</sola_hud> <b>y'
  assert.deepEqual(guardedRanges(text, { opaqueTags: ['sola_hud'] }), [[7, 10], [28, 29], [44, 45]])
  assert.deepEqual(guardedRanges(text, { opaqueTags: ['sola_hud'], opaqueContents: false }), [[7, 10], [44, 45]])
})

test('tokenRanges covers a whole tag and keeps a quoted > out of the token boundary', () => {
  assert.deepEqual(tokenRanges('<span title="a > b">x</span>'), [[0, 20], [21, 28]])
})

test('a bare < stays prose', () => {
  assert.deepEqual(tokenRanges('a < b'), [])
  assert.equal(maskForScoring('a < b'), 'a < b')
})

test('an unclosed comment is markup to the end', () => {
  assert.deepEqual(tokenRanges('a<!-- b'), [[1, 7]])
  assert.equal(maskForScoring('a<!-- b'), 'a      ')
})

test('removeText deletes prose and keeps tag bytes when a range crosses them', () => {
  assert.equal(removeText('<b>x</b>y', [[0, 9]]), '<b></b>')
  assert.equal(removeText('abc', [[0, 2], [1, 3]]), '')
})

test('pruneEmptyTags removes nested empty content tags from the inside out', () => {
  assert.equal(pruneEmptyTags('a<b><i></i></b>b'), 'ab')
})

test('pruneEmptyTags keeps the surrounding space when it removes an empty tag', () => {
  assert.equal(pruneEmptyTags('<hotpink></hotpink> She sits.'), ' She sits.')
})

test('pruneEmptyTags keeps a tag whose only child is void or opaque', () => {
  assert.equal(pruneEmptyTags('<div><br></div>'), '<div><br></div>')
  assert.equal(pruneEmptyTags('<b><sola_hud></sola_hud></b>', { opaqueTags: ['sola_hud'] }), '<b><sola_hud></sola_hud></b>')
})

test('tagBalance counts open and close tags and ignores voids and comments', () => {
  assert.deepEqual(tagBalance('<b>x</b>'), { open: 1, close: 1, balanced: true })
  assert.deepEqual(tagBalance('<b><i>x</b>'), { open: 2, close: 1, balanced: false })
  assert.deepEqual(tagBalance('<br><!-- x -->'), { open: 0, close: 0, balanced: true })
  assert.deepEqual(tagBalance('x</b>'), { open: 0, close: 1, balanced: false })
})

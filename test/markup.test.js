import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseMarkup, pruneEmptyTags, removeRanges } from '../src/markup.js'
import { run } from './scorer.js'

test('parse blanks opaque contents for the model but not for scorch', () => {
  const parsed = parseMarkup('<sola_hud>x</sola_hud> hi', { opaqueTags: ['sola_hud'] })
  assert.equal(parsed.modelMasked.length, 25)
  assert.equal(parsed.modelMasked, `${' '.repeat(22)} hi`)
  assert.equal(parsed.scorchMasked, `${' '.repeat(10)}x${' '.repeat(11)} hi`)
  assert.deepEqual(parsed.modelGuarded, [[10, 11]])
  assert.deepEqual(parsed.scorchGuarded, [])
  assert.deepEqual(parsed.tokenRanges, [
    [0, 10],
    [11, 22],
  ])
})

test('parse masks preserve length and newlines', () => {
  const text = '<hotpink>\nHer breath hitches.\n</hotpink>'
  const expected = `${' '.repeat(9)}\nHer breath hitches.\n${' '.repeat(10)}`
  const parsed = parseMarkup(text)
  assert.equal(parsed.modelMasked, expected)
  assert.equal(parsed.scorchMasked, expected)
  assert.equal(parsed.modelMasked.length, text.length)
})

test('parse guards raw contents and unclosed tails in both lanes and opaque contents only for the model', () => {
  const text = '<style>a{}</style><sola_hud>x</sola_hud> <b>y'
  const parsed = parseMarkup(text, { opaqueTags: ['sola_hud'] })
  assert.deepEqual(parsed.modelGuarded, [
    [7, 10],
    [28, 29],
    [44, 45],
  ])
  assert.deepEqual(parsed.scorchGuarded, [
    [7, 10],
    [44, 45],
  ])
})

test('parse hides an unclosed tail from both lanes', () => {
  const parsed = parseMarkup('<b>y')
  assert.equal(parsed.modelMasked, ' '.repeat(4))
  assert.equal(parsed.scorchMasked, ' '.repeat(4))
  assert.deepEqual(parsed.modelGuarded, [[3, 4]])
  assert.deepEqual(parsed.scorchGuarded, [[3, 4]])
})

test('an unclosed tag inside a closed parent ends at the parent close', async () => {
  const parsed = parseMarkup('<details><b>Note:</details>\n\nHer breath hitches.', {
    opaqueTags: ['details'],
  })
  assert.deepEqual(parsed.scorchGuarded, [[12, 17]])
  assert.deepEqual(parsed.modelGuarded, [[9, 17]])
  assert.equal(parsed.scorchMasked.endsWith('\n\nHer breath hitches.'), true)
  assert.equal(parsed.modelMasked.endsWith('\n\nHer breath hitches.'), true)
  assert.equal(
    await run('<details><b>Note:</details>\n\nHer breath hitches. He waits.', [
      'Her breath hitches',
    ]),
    '<details><b>Note:</details>\n\nHe waits.',
  )
})

test('parse keeps a quoted > inside the tag token', () => {
  assert.deepEqual(parseMarkup('<span title="a > b">x</span>').tokenRanges, [
    [0, 20],
    [21, 28],
  ])
})

test('parse leaves a bare < as prose', () => {
  const parsed = parseMarkup('a < b')
  assert.deepEqual(parsed.tokenRanges, [])
  assert.equal(parsed.modelMasked, 'a < b')
  assert.equal(parsed.scorchMasked, 'a < b')
})

test('parse treats an unclosed comment as markup to the end', () => {
  const parsed = parseMarkup('a<!-- b')
  assert.deepEqual(parsed.tokenRanges, [[1, 7]])
  assert.equal(parsed.modelMasked, 'a      ')
})

test('removeRanges deletes prose and keeps tag bytes when a range crosses them', () => {
  assert.equal(removeRanges('<b>x</b>y', [[0, 9]]).text, '<b></b>')
  assert.equal(
    removeRanges('abc', [
      [0, 2],
      [1, 3],
    ]).text,
    '',
  )
})

test('pruneEmptyTags removes nested empty content tags from the inside out', () => {
  assert.equal(pruneEmptyTags('a<b><i></i></b>b'), 'ab')
})

test('pruneEmptyTags keeps the surrounding space when it removes an empty tag', () => {
  assert.equal(pruneEmptyTags('<hotpink></hotpink> She sits.'), ' She sits.')
})

test('pruneEmptyTags keeps a tag whose only child is void or opaque', () => {
  assert.equal(pruneEmptyTags('<div><br></div>'), '<div><br></div>')
  assert.equal(
    pruneEmptyTags('<b><sola_hud></sola_hud></b>', { opaqueTags: ['sola_hud'] }),
    '<b><sola_hud></sola_hud></b>',
  )
})

test('pruneEmptyTags keeps punctuation-only tags', async () => {
  assert.equal(pruneEmptyTags('She stood up<em>.</em>'), 'She stood up<em>.</em>')
  assert.equal(pruneEmptyTags('<span>—</span>'), '<span>—</span>')
  assert.equal(pruneEmptyTags('<i>...</i>'), '<i>...</i>')
  assert.equal(pruneEmptyTags('a<b> </b>b'), 'ab')
  assert.equal(
    await run('She stood up, <em>her breath hitching.</em>', ['her breath hitching']),
    'She stood up<em>.</em>',
  )
})

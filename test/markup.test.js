import assert from 'node:assert/strict'
import { test } from 'node:test'
import { maskMarkup, pruneEmptyTags, removeText, scanMarkup, tagBalance } from '../src/markup.js'

test('empty text scans and masks to empty', () => {
  assert.deepEqual(scanMarkup(''), { tags: [], textRanges: [], markupRanges: [], opaqueRanges: [], rawRanges: [] })
  assert.equal(maskMarkup(''), '')
  assert.equal(pruneEmptyTags(''), '')
})

test('scanMarkup pairs a content tag and reports its inner text', () => {
  const text = '<hotpink>Her breath hitches.</hotpink> She sits.'
  const { tags, textRanges, markupRanges } = scanMarkup(text)
  assert.deepEqual(tags, [{
    name: 'hotpink',
    rawName: 'hotpink',
    start: 0,
    openEnd: 9,
    closeStart: 28,
    closeEnd: 38,
    end: 38,
    selfClosing: false,
    unclosed: false,
    opaque: false,
    raw: false,
  }])
  assert.deepEqual(textRanges, [[9, 28], [38, 48]])
  assert.deepEqual(markupRanges, [[0, 9], [28, 38]])
})

test('maskMarkup blanks tag tokens and keeps inner prose and newlines', () => {
  const text = '<hotpink>\nHer breath hitches.\n</hotpink>'
  assert.equal(maskMarkup(text), ' '.repeat(9) + '\nHer breath hitches.\n' + ' '.repeat(10))
})

test('removeText deletes inner text and keeps the tags byte for byte', () => {
  assert.equal(removeText('<hotpink>Her breath hitches.</hotpink> She sits.', [[9, 28]]), '<hotpink></hotpink> She sits.')
})

test('removeText leaves tag bytes when a range crosses them', () => {
  assert.equal(removeText('<b>x</b>y', [[0, 9]]), '<b></b>')
})

test('removeText merges overlapping ranges', () => {
  assert.equal(removeText('abc', [[0, 2], [1, 3]]), '')
})

test('pruneEmptyTags removes an empty content tag and keeps the surrounding space', () => {
  assert.equal(pruneEmptyTags('<hotpink></hotpink> She sits.', { opaqueTags: [] }), ' She sits.')
})

test('pruneEmptyTags keeps an empty opaque tag', () => {
  const text = '<sola_hud></sola_hud> x'
  assert.equal(pruneEmptyTags(text, { opaqueTags: ['sola_hud'] }), text)
})

test('pruneEmptyTags removes nested empty content tags from the inside out', () => {
  assert.equal(pruneEmptyTags('a<b><i></i></b>b'), 'ab')
})

test('pruneEmptyTags keeps a content tag that holds prose', () => {
  const text = '<hotpink>Her breath hitches.</hotpink>'
  assert.equal(pruneEmptyTags(text), text)
})

test('pruneEmptyTags keeps a content tag whose only child is void', () => {
  const text = '<div><br></div>'
  assert.equal(pruneEmptyTags(text), text)
})

test('pruneEmptyTags keeps a content tag that holds an opaque child', () => {
  const text = '<b><sola_hud></sola_hud></b>'
  assert.equal(pruneEmptyTags(text, { opaqueTags: ['sola_hud'] }), text)
})

test('scanMarkup marks an unclosed tag and never pairs it', () => {
  const { tags, textRanges } = scanMarkup('a <tag> b')
  assert.equal(tags.length, 1)
  assert.equal(tags[0].unclosed, true)
  assert.equal(tags[0].closeStart, null)
  assert.deepEqual(textRanges, [[0, 2], [7, 9]])
})

test('scanMarkup keeps a quoted > inside an attribute', () => {
  const { tags, textRanges } = scanMarkup('<tell note="a > b">x</tell>')
  assert.equal(tags.length, 1)
  assert.equal(tags[0].openEnd, 19)
  assert.equal(tags[0].closeEnd, 27)
  assert.deepEqual(textRanges, [[19, 20]])
})

test('scanMarkup keeps a quoted < inside an attribute', () => {
  const { tags, textRanges } = scanMarkup('<tell note="a < b">x</tell>')
  assert.equal(tags.length, 1)
  assert.equal(tags[0].name, 'tell')
  assert.deepEqual(textRanges, [[19, 20]])
})

test('scanMarkup treats style and svg contents as raw', () => {
  const { tags, rawRanges, opaqueRanges, textRanges } = scanMarkup('<style>a{}</style><svg><path/></svg>')
  assert.deepEqual(tags.map(tag => tag.name), ['style', 'svg'])
  assert.equal(tags.every(tag => tag.raw && tag.opaque), true)
  assert.deepEqual(rawRanges, [[7, 10], [23, 30]])
  assert.deepEqual(opaqueRanges, rawRanges)
  assert.deepEqual(textRanges, [])
})

test('maskMarkup always hides raw style contents', () => {
  assert.equal(maskMarkup('<style>a{}</style> z'), ' '.repeat(18) + ' z')
})

test('scanMarkup protects an unclosed raw block to the end', () => {
  const { tags, rawRanges, textRanges } = scanMarkup('<style>a{}')
  assert.equal(tags[0].unclosed, true)
  assert.deepEqual(rawRanges, [[7, 10]])
  assert.deepEqual(textRanges, [])
})

test('scanMarkup reads opaque tags from a case-insensitive string list', () => {
  const { tags, opaqueRanges, textRanges } = scanMarkup('<SOLA_HUD>x</SOLA_HUD>y', { opaqueTags: 'sola_hud' })
  assert.equal(tags[0].name, 'sola_hud')
  assert.equal(tags[0].opaque, true)
  assert.deepEqual(opaqueRanges, [[10, 11]])
  assert.deepEqual(textRanges, [[22, 23]])
})

test('maskMarkup hides opaque contents only when asked', () => {
  const text = '<sola_hud>x</sola_hud>y'
  assert.equal(maskMarkup(text, { opaqueTags: ['sola_hud'] }), ' '.repeat(10) + 'x' + ' '.repeat(11) + 'y')
  assert.equal(maskMarkup(text, { hideOpaque: true, opaqueTags: new Set(['SOLA_HUD']) }), ' '.repeat(22) + 'y')
})

test('scanMarkup treats comments as markup, not tags', () => {
  const { tags, markupRanges, textRanges } = scanMarkup('a<!-- x -->b')
  assert.equal(tags.length, 0)
  assert.deepEqual(markupRanges, [[1, 11]])
  assert.deepEqual(textRanges, [[0, 1], [11, 12]])
})

test('scanMarkup leaves a bare < in the text', () => {
  const { tags, markupRanges, textRanges } = scanMarkup('a < b')
  assert.equal(tags.length, 0)
  assert.deepEqual(markupRanges, [])
  assert.deepEqual(textRanges, [[0, 5]])
})

test('scanMarkup treats void and self-closing tags as single tokens', () => {
  const { tags } = scanMarkup('<br><img src="x"/>')
  assert.equal(tags.length, 2)
  assert.equal(tags.every(tag => tag.selfClosing && tag.end === tag.openEnd), true)
})

test('an unclosed comment is markup to the end', () => {
  const { tags, markupRanges, textRanges } = scanMarkup('a<!-- b')
  assert.equal(tags.length, 0)
  assert.deepEqual(markupRanges, [[1, 7]])
  assert.deepEqual(textRanges, [[0, 1]])
})

test('tagBalance counts open and close tags', () => {
  assert.deepEqual(tagBalance('<b>x</b>'), { open: 1, close: 1, balanced: true })
  assert.deepEqual(tagBalance('<b><i>x</b>'), { open: 2, close: 1, balanced: false })
  assert.deepEqual(tagBalance('<br>'), { open: 0, close: 0, balanced: true })
  assert.deepEqual(tagBalance('x</b>'), { open: 0, close: 1, balanced: false })
})

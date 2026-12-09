import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pieces, redpen } from '../src/cut.js'

const cold = async text => pieces(text).map(piece => ({ ...piece, prob: 0 }))

const run = (text, settings = {}) => redpen(text, cold, { words: [], opaqueTags: [], scorchFallback: 0.35, ...settings })

test('a listed word is deleted and the spacing closes up', async () => {
  const { text, cuts } = await run('like a legal gray area', { words: 'legal' })
  assert.equal(text, 'like a gray area')
  assert.deepEqual(cuts.map(c => [c.kind, c.removed]), [['scorch', 'legal']])
})

test('a listed phrase deletes its whole sentence', async () => {
  assert.equal((await run('He nods. That goes in my ledger.', { words: 'that goes in my ledger' })).text, 'He nods.')
})

test('a single all-slop sentence stays the original', async () => {
  assert.deepEqual(
    await run('That goes in my ledger.', { words: 'that goes in my ledger' }),
    { text: 'That goes in my ledger.', cuts: [] },
  )
})

test('when every sentence is all slop, the last sentence survives and the rest are scorched', async () => {
  const { text, cuts } = await run('That goes in my ledger. I logged it.', { words: 'ledger|logged', scorchFallback: 0 })
  assert.equal(text, 'I logged it.')
  assert.deepEqual(cuts.map(cut => cut.removed), ['That goes in my ledger.'])
})

test('fallback removes the sentence once the removed fraction reaches the slider', async () => {
  assert.equal((await run('He nods. Her legal claim stands firm.', { words: 'legal claim' })).text, 'He nods.')
  assert.equal((await run('He nods. Her legal claim stands firm.', { words: 'legal claim', scorchFallback: 0.5 })).text, 'He nods. Her stands firm.')
})

test('word deletion never leaves a sentence under three words', async () => {
  assert.equal((await run('He nods. She is legal.', { words: 'legal' })).text, 'He nods.')
})

test('a line-leading field label is never scorched', async () => {
  assert.equal((await run('Evidence: legal claim stands.', { words: 'evidence|legal' })).text, 'Evidence: claim stands.')
})

test('a fallback keeps the field label and removes the value', async () => {
  assert.equal((await run('Evidence: filed as proof.', { words: 'evidence|filed|proof' })).text, 'Evidence:')
})

test('scorch deletes inside quotation marks', async () => {
  assert.equal(
    (await run('"That legal claim stands," she says to him.', { words: 'legal' })).text,
    '"That claim stands," she says to him.',
  )
})

test('an emptied quote pair and its spare spaces are cleaned away', async () => {
  assert.equal((await run('He said "legal" loudly.', { words: 'legal' })).text, 'He said loudly.')
})

test('opaque tag values are scorched while the tags themselves survive', async () => {
  const text = '<sola_hud>Legal.</sola_hud> He nods.'
  assert.equal((await run(text, { words: 'legal', opaqueTags: 'sola_hud' })).text, '<sola_hud></sola_hud> He nods.')
})

test('an emptied content tag is pruned', async () => {
  assert.equal((await run('<b>Legal.</b> He nods.', { words: 'legal' })).text, 'He nods.')
})

test('style, script, and comment contents are untouched', async () => {
  assert.equal((await run('<style>.legal{}</style> He nods.', { words: 'legal' })).text, '<style>.legal{}</style> He nods.')
  assert.equal((await run('<script>legal()</script> He nods.', { words: 'legal' })).text, '<script>legal()</script> He nods.')
  assert.equal((await run('<!-- legal --> He nods.', { words: 'legal' })).text, '<!-- legal --> He nods.')
})

test('tag attributes are untouched', async () => {
  assert.equal((await run('<span title="legal">He nods.</span>', { words: 'legal' })).text, '<span title="legal">He nods.</span>')
})

test('cleanup never rewrites an empty attribute', async () => {
  assert.equal((await run('<span title="">Legal. He nods.</span>', { words: 'legal' })).text, '<span title=""> He nods.</span>')
})

test('cleanup never rewrites attribute whitespace or punctuation', async () => {
  const text = '<sola_hud title="a  ,  b">Legal.</sola_hud> x'
  assert.equal((await run(text, { words: 'legal', opaqueTags: 'sola_hud' })).text, '<sola_hud title="a  ,  b"></sola_hud> x')
})

test('an empty word list is a no-op', async () => {
  assert.deepEqual(await run('Legal stuff.', { words: '' }), { text: 'Legal stuff.', cuts: [] })
  assert.deepEqual(await run('Legal stuff.', { words: [] }), { text: 'Legal stuff.', cuts: [] })
})

test('a status line is protected', async () => {
  assert.equal((await run('[legal status]\nHe nods.', { words: 'legal' })).text, '[legal status]\nHe nods.')
})

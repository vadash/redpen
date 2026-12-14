import assert from 'node:assert/strict'
import { test } from 'node:test'
import { builtinWords } from '../../src/lists/lists.js'
import { analyzeSentences, entryLemmas } from '../../src/scorch/pos.js'
import { isNoun, isPossessive, isProperNoun, isVerb } from '../../src/scorch/pos-tags.js'

const SINGLE_WORD = /^[\p{L}\p{N}]+$/u

test('indictment fragments need adjacent sentence ranges even with warm annotations', async () => {
  const text = 'You. In my kitchen. At dawn.'
  const { structural } = await analyzeSentences(text)
  assert.deepEqual(structural, [
    { start: 0, end: text.length - 1, kind: 'legal', trope: 'indictment' },
  ])
  const partial = await analyzeSentences(text, [
    { start: 0, end: 4 },
    { start: 20, end: text.length },
  ])
  assert.deepEqual(partial.structural, [])
})

test('entry lemmas are typed, skip trap forms, and are cached by entry list', async () => {
  const words = ['smell', 'clauses', 'logged', 'noted', 'fined']
  const first = await entryLemmas(words)
  assert.deepEqual([...first].sort(), ['N:clause', 'N:smell', 'V:smell'])
  first.delete('V:smell')
  assert.deepEqual([...(await entryLemmas(words))].sort(), ['N:clause', 'N:smell', 'V:smell'])
})

test('built-in gerund nouns do not lemmatize to ordinary verbs, aggressive forms stay exact, legal nouns lemmatize as nouns, and witness does not', async () => {
  const lemmas = await entryLemmas(builtinWords({}).filter((word) => SINGLE_WORD.test(word)))
  assert.equal(lemmas.has('V:hear'), false)
  assert.equal(lemmas.has('V:file'), false)
  assert.equal(lemmas.has('V:bind'), false)
  assert.equal(lemmas.has('V:bank'), false)
  assert.equal(lemmas.has('V:sustain'), false)
  assert.equal(lemmas.has('V:judge'), false)
  assert.equal(lemmas.has('N:judge'), true)
  assert.equal(lemmas.has('V:appeal'), true)
  assert.equal(lemmas.has('V:account'), true)
  assert.equal(lemmas.has('V:witness'), false)
  assert.equal(lemmas.has('N:witness'), false)
})

test('a later verb phrase does not overwrite an earlier main verb lemma', async () => {
  const lemmaOfWord = async (text, word) => {
    const { pieces } = await analyzeSentences(text)
    return pieces.find((piece) => piece.text.toLowerCase() === word)?.lemma
  }
  assert.equal(await lemmaOfWord('The sound has gone muffled.', 'gone'), 'V:go')
  assert.equal(await lemmaOfWord('All I can hear is it dripping.', 'hear'), 'V:hear')
})

test('trap entries absent from built-in packs lemmatize when listed by the user', async () => {
  const lemmas = await entryLemmas(['claim', 'spark'])
  assert.equal(lemmas.has('V:claim'), true)
  assert.equal(lemmas.has('V:spark'), true)
})

test('noun-only entries emit no verb lemma', async () => {
  const lemmas = await entryLemmas(['permit', 'judge', 'bill', 'court', 'receipt'])
  assert.deepEqual([...lemmas].sort(), ['N:bill', 'N:court', 'N:judge', 'N:permit', 'N:receipt'])
})

test('pieces emit the UPOS label only', async () => {
  const { pieces } = await analyzeSentences('The sound has gone muffled.')
  const byText = (word) => pieces.find((piece) => piece.text.toLowerCase() === word)
  assert.deepEqual(byText('the')?.tags, ['DET'])
  assert.deepEqual(byText('sound')?.tags, ['NOUN'])
  assert.deepEqual(byText('gone')?.tags, ['VERB'])
})

test('pos-tag predicates read word pieces in sentence context', async () => {
  const wordsOf = async (text) =>
    (await analyzeSentences(text)).pieces.filter((piece) => piece.word)
  const atWord = (list, word) => list.findIndex((piece) => piece.text.toLowerCase() === word)
  const pieceAt = (list, word) => {
    const piece = list[atWord(list, word)]
    assert.ok(piece)
    return piece
  }
  let words = await wordsOf('She has to smell them, her knuckles white.')
  assert.equal(isVerb(pieceAt(words, 'smell')), true)
  assert.equal(isPossessive(words, atWord(words, 'her')), true)
  assert.equal(isNoun(pieceAt(words, 'knuckles')), true)
  words = await wordsOf('She saw her.')
  assert.equal(isPossessive(words, atWord(words, 'her')), false)
  words = await wordsOf('She saw Mary today.')
  assert.equal(isProperNoun(words, atWord(words, 'mary')), true)
  words = await wordsOf('Mary saw ruby clauses.')
  assert.equal(isProperNoun(words, atWord(words, 'mary')), false)
})

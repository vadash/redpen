import assert from 'node:assert/strict'
import { test } from 'node:test'
import { builtinWords } from '../../src/lists/lists.js'
import { analyzeSentences, entryLemmas } from '../../src/scorch/pos.js'
import {
  isCopula,
  isDate,
  isGerund,
  isInfinitive,
  isNoun,
  isPlural,
  isPossessive,
  isProperNoun,
  isVerb,
} from '../../src/scorch/pos-tags.js'

const SINGLE_WORD = /^[\p{L}\p{N}]+$/u

test('entry lemmas are typed, skip trap forms, and are cached by entry list', async () => {
  const words = ['smell', 'clauses', 'logged', 'noted', 'fined']
  const first = await entryLemmas(words)
  assert.deepEqual([...first].sort(), ['N:clause', 'N:smell', 'V:smell'])
  first.delete('V:smell')
  assert.deepEqual([...(await entryLemmas(words))].sort(), ['N:clause', 'N:smell', 'V:smell'])
})

test('entryLemmas stay correct after the cache evicts old word lists', async () => {
  const words = ['smell', 'clauses']
  assert.deepEqual([...(await entryLemmas(words))].sort(), ['N:clause', 'N:smell', 'V:smell'])
  for (let index = 0; index < 300; index++) {
    const churned = await entryLemmas([`cacheprobe${index}`])
    assert.equal(churned.has('V:smell'), false)
  }
  assert.deepEqual([...(await entryLemmas(words))].sort(), ['N:clause', 'N:smell', 'V:smell'])
})

test('built-in gerund nouns do not lemmatize to ordinary verbs', async () => {
  const lemmas = await entryLemmas(builtinWords({}).filter((word) => SINGLE_WORD.test(word)))
  // `rule` itself is a listed word and lemmatizes on its own reading;
  // the trapped `-ing` forms must not add hear/file from legal nouns.
  assert.equal(lemmas.has('V:hear'), false)
  assert.equal(lemmas.has('V:file'), false)
  assert.equal(lemmas.has('V:bind'), false)
  // `banked` must not reach `bank` (aggressive-only) and `sustained` must
  // not reach ordinary `sustain` prose; both keep exact matches only.
  assert.equal(lemmas.has('V:bank'), false)
  assert.equal(lemmas.has('V:sustain'), false)
  // Dual-POS legal nouns must not leak everyday verb lemmas (`she judged
  // the contest`, `account for the delay`, `witnessed the accident`):
  // the listed forms keep their exact match only.
  assert.equal(lemmas.has('V:judge'), false)
  assert.equal(lemmas.has('V:appeal'), false)
  assert.equal(lemmas.has('V:account'), false)
  assert.equal(lemmas.has('V:witness'), false)
  assert.equal(lemmas.has('N:witness'), false)
})

test('a plain analysis reuses the warm structural slice cache', async () => {
  const text = 'Cacheprobe zqxw sentence parses here now.'
  const structural = await analyzeSentences(text)
  const plain = await analyzeSentences(text, undefined, { structural: false })
  const at = structural.pieces.findIndex((piece) => piece.tags.length > 0)
  assert.ok(at >= 0)
  // Same array instance proves the second call read the `s:` entry
  // instead of re-parsing into a `p:` entry.
  assert.equal(plain.pieces[at]?.tags, structural.pieces[at]?.tags)
  assert.deepEqual(plain.structural, [])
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

test('pieces emit the UPOS label first, then the synthesized tags', async () => {
  const { pieces } = await analyzeSentences('The sound has gone muffled.')
  const byText = (word) => pieces.find((piece) => piece.text.toLowerCase() === word)
  assert.deepEqual(byText('the')?.tags, ['DET', 'Determiner'])
  assert.deepEqual(byText('sound')?.tags, ['NOUN', 'Noun'])
  assert.deepEqual(byText('gone')?.tags, ['VERB', 'Verb'])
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
  assert.equal(isInfinitive(words, atWord(words, 'smell')), true)
  assert.equal(isPossessive(words, atWord(words, 'her')), true)
  assert.equal(isNoun(pieceAt(words, 'knuckles')), true)
  assert.equal(isPlural(pieceAt(words, 'knuckles')), true)
  words = await wordsOf('She saw her.')
  assert.equal(isPossessive(words, atWord(words, 'her')), false)
  words = await wordsOf('All I can hear is it dripping.')
  assert.equal(isCopula(pieceAt(words, 'is')), true)
  assert.equal(isGerund(pieceAt(words, 'dripping')), true)
  assert.equal(isGerund({ ...pieceAt(words, 'dripping'), tags: ['VERB'] }), true)
  words = await wordsOf('He is being watched.')
  assert.equal(isGerund({ ...pieceAt(words, 'being'), tags: ['AUX'] }), true)
  words = await wordsOf('They sing loudly today.')
  assert.equal(isGerund({ ...pieceAt(words, 'sing'), tags: ['VERB'] }), false)
  words = await wordsOf('She saw Mary today.')
  assert.equal(isProperNoun(words, atWord(words, 'mary')), true)
  assert.equal(isDate(pieceAt(words, 'today')), true)
  words = await wordsOf('Mary saw ruby clauses.')
  assert.equal(isProperNoun(words, atWord(words, 'mary')), false)
})

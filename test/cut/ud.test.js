import assert from 'node:assert/strict'
import { test } from 'node:test'
// biome-ignore lint/performance/noNamespaceImport: loadUdParser takes the transformers namespace object
import * as transformers from '@huggingface/transformers'
import { udWords } from '../../src/core/text.js'
import { DEFAULTS, redpen } from '../../src/cut/cut.js'
import { configureTransformers, loadTokenizer } from '../../src/cut/model.js'
import { arcRule } from '../../src/scorch/ud-arcs.js'
import { decodeUD } from '../../src/scorch/ud-decode.js'
import { loadUdParser, prepareChunks } from '../../src/scorch/ud.js'
import { scorch, scorer, stubUd } from '../scorer.js'

configureTransformers(transformers)
const sharedTokenizer = await loadTokenizer(transformers)
const udParse = await loadUdParser(transformers, sharedTokenizer)
test('arcRule promotes a kept token whose head was deleted', () => {
  const tokens = [
    { head: 2, deprel: 'nsubj' },
    { head: 0, deprel: 'root' },
    { head: 4, deprel: 'det' },
    { head: 2, deprel: 'obj' },
  ]
  assert.deepEqual(arcRule(tokens, new Set([1])), {
    promote: true,
    reason: 'kept nsubj head deleted',
  })
})

test('arcRule skips a punct token whose head was deleted', () => {
  const tokens = [
    { head: 0, deprel: 'root' },
    { head: 1, deprel: 'punct' },
  ]
  assert.deepEqual(arcRule(tokens, new Set([0])), { promote: false, reason: '' })
})

test('arcRule skips a conj token that can reattach to a kept head', () => {
  const tokens = [
    { head: 2, deprel: 'conj' },
    { head: 3, deprel: 'conj' },
    { head: 0, deprel: 'root' },
  ]
  assert.deepEqual(arcRule(tokens, new Set([1])), { promote: false, reason: '' })
})

test('arcRule promotes a conjunct stranded behind its coordinator', () => {
  const tokens = [
    { head: 2, deprel: 'nsubj' },
    { head: 0, deprel: 'root' },
    { head: 2, deprel: 'obj' },
    { head: 5, deprel: 'cc' },
    { head: 3, deprel: 'conj' },
    { head: 2, deprel: 'advmod' },
  ]
  assert.deepEqual(arcRule(tokens, new Set([2])), {
    promote: true,
    reason: 'kept conj head deleted',
  })
})

test('arcRule promotes a deleted conjunct that strands the next coordinator', () => {
  const keptWordFirst = [
    { head: 2, deprel: 'nsubj' },
    { head: 0, deprel: 'root' },
    { head: 2, deprel: 'conj' },
    { head: 2, deprel: 'conj' },
    { head: 6, deprel: 'cc' },
    { head: 2, deprel: 'conj' },
  ]
  assert.deepEqual(arcRule(keptWordFirst, new Set([3]), 3, 6), {
    promote: true,
    reason: 'stranded coordinator after deleted conjunct',
  })
  assert.deepEqual(arcRule(keptWordFirst, new Set([3]), 2, 6), { promote: false, reason: '' })
  const afterComma = [
    { head: 2, deprel: 'nsubj' },
    { head: 0, deprel: 'root' },
    { head: 2, deprel: 'punct' },
    { head: 2, deprel: 'conj' },
    { head: 6, deprel: 'cc' },
    { head: 2, deprel: 'conj' },
  ]
  assert.deepEqual(arcRule(afterComma, new Set([3])), {
    promote: true,
    reason: 'stranded coordinator after deleted conjunct',
  })
  const afterDeletedWord = [
    { head: 2, deprel: 'nsubj' },
    { head: 0, deprel: 'root' },
    { head: 2, deprel: 'punct' },
    { head: 2, deprel: 'advmod' },
    { head: 2, deprel: 'conj' },
    { head: 6, deprel: 'cc' },
    { head: 2, deprel: 'conj' },
  ]
  assert.deepEqual(arcRule(afterDeletedWord, new Set([3, 4])), {
    promote: true,
    reason: 'stranded coordinator after deleted conjunct',
  })
})

test('arcRule promotes a deleted participle that leaves a verbless clause', async () => {
  assert.ok(udParse)
  const text = '"Drop noted, whatever, just, deeper, pookie, plee—"'
  const [tokens] = await udParse([text])
  const hit = tokens.findIndex((token) => token.text === 'noted')
  assert.ok(hit >= 0)
  assert.deepEqual(arcRule(tokens, new Set([hit])), {
    promote: true,
    reason: 'deleted participle of verbless clause',
  })
})

test('arcRule keeps a deleted participle when its clause keeps a predicate', async () => {
  assert.ok(udParse)
  const text = 'The logged file sat on the desk.'
  const [tokens] = await udParse([text])
  const hit = tokens.findIndex((token) => token.text === 'logged')
  assert.ok(hit >= 0)
  assert.deepEqual(arcRule(tokens, new Set([hit])), { promote: false, reason: '' })
})

test('arcRule promotes an acl whose noun head was deleted', () => {
  const tokens = [
    { head: 2, deprel: 'nsubj' },
    { head: 0, deprel: 'root' },
    { head: 2, deprel: 'obj' },
    { head: 3, deprel: 'acl:relcl' },
  ]
  assert.deepEqual(arcRule(tokens, new Set([2])), {
    promote: true,
    reason: 'kept acl:relcl head deleted',
  })
})

test('arcRule skips a PUNCT token mislabeled dep', () => {
  const tokens = [
    { head: 0, deprel: 'root' },
    { head: 1, deprel: 'dep', upos: 'PUNCT' },
  ]
  assert.deepEqual(arcRule(tokens, new Set([0])), { promote: false, reason: '' })
})

test('arcRule promotes when a deleted object strands a particle', () => {
  const tokens = [
    { head: 2, deprel: 'nsubj' },
    { head: 0, deprel: 'root' },
    { head: 2, deprel: 'compound:prt' },
    { head: 2, deprel: 'obj' },
  ]
  assert.deepEqual(arcRule(tokens, new Set([3])), {
    promote: true,
    reason: 'particle stranded by deleted object',
  })
})

test('arcRule promotes when a deleted object or ccomp strands its verb', () => {
  const obj = [
    { head: 2, deprel: 'nsubj' },
    { head: 0, deprel: 'root' },
    { head: 2, deprel: 'obj' },
  ]
  assert.deepEqual(arcRule(obj, new Set([2])), {
    promote: true,
    reason: 'deleted object of kept verb',
  })
  const ccomp = [
    { head: 2, deprel: 'nsubj' },
    { head: 0, deprel: 'root' },
    { head: 2, deprel: 'ccomp' },
  ]
  assert.deepEqual(arcRule(ccomp, new Set([2])), {
    promote: true,
    reason: 'deleted object of kept verb',
  })
})

test('arcRule keeps a verb with a surviving complement after an object cut', () => {
  const tokens = [
    { head: 2, deprel: 'nsubj' },
    { head: 0, deprel: 'root' },
    { head: 2, deprel: 'obj' },
    { head: 2, deprel: 'xcomp', upos: 'ADJ' },
  ]
  assert.deepEqual(arcRule(tokens, new Set([2])), { promote: false, reason: '' })
})

test('arcRule promotes when a bare participial xcomp hangs off the deleted object', () => {
  const tokens = [
    { head: 2, deprel: 'nsubj' },
    { head: 0, deprel: 'root' },
    { head: 2, deprel: 'obj' },
    { head: 2, deprel: 'xcomp', upos: 'VERB' },
  ]
  assert.deepEqual(arcRule(tokens, new Set([2])), {
    promote: true,
    reason: 'deleted object of kept verb',
  })
})

test('arcRule keeps a marked xcomp after an object cut', () => {
  const tokens = [
    { head: 2, deprel: 'nsubj' },
    { head: 0, deprel: 'root' },
    { head: 2, deprel: 'obj' },
    { head: 2, deprel: 'xcomp', upos: 'VERB' },
    { head: 4, deprel: 'mark' },
  ]
  assert.deepEqual(arcRule(tokens, new Set([2])), { promote: false, reason: '' })
})

test('arcRule excluded tokens never judge but outside arcs still do', () => {
  const tokens = [
    { head: 2, deprel: 'nsubj' },
    { head: 0, deprel: 'root' },
    { head: 2, deprel: 'obj' },
    { head: 2, deprel: 'dep' },
    { head: 6, deprel: 'cc' },
    { head: 3, deprel: 'conj' },
  ]
  assert.deepEqual(arcRule(tokens, new Set([2]), 0, 6, new Set([3])), {
    promote: true,
    reason: 'kept conj head deleted',
  })
  const hanging = [
    { head: 0, deprel: 'root' },
    { head: 1, deprel: 'obj' },
    { head: 2, deprel: 'nsubj' },
  ]
  assert.deepEqual(arcRule(hanging, new Set(), 0, 3, new Set([1])), {
    promote: false,
    reason: '',
  })
})

test('udWords keeps accented letters inside one token', () => {
  const text = "José drank café, naïve O'Brien didn't."
  const words = udWords(text)
  assert.deepEqual(
    words.map((word) => word.text),
    ['José', 'drank', 'café', ',', 'naïve', "O'Brien", 'did', "n't", '.'],
  )
  for (const word of words) assert.equal(text.slice(word.start, word.end), word.text)
})

test('prepareChunks keeps spans aligned past a zero-piece word', () => {
  /** @type {Record<string, number[]>} */
  const idsOf = { She: [11], '❤': [12], '\uFE0F': [], waited: [13] }
  const tokenizer = { encode: (/** @type {string} */ text) => idsOf[text] ?? [99] }
  /** @type {Map<string, number[]>} */
  const cache = new Map()
  const [prepared = { words: [], ids: [101, 102], spans: [] }] = prepareChunks(
    tokenizer,
    101,
    102,
    udWords('She \u2764\uFE0F waited.'),
    cache,
  )
  assert.deepEqual(prepared.ids, [101, 11, 12, 13, 99, 102])
  assert.deepEqual(prepared.spans, [
    [1, 2],
    [2, 3],
    [3, 3],
    [3, 4],
    [4, 5],
  ])
  assert.deepEqual(
    prepared.words.map((word) => word.text),
    ['She', '❤', '\uFE0F', 'waited', '.'],
  )
})

test('arcRule promotes when a deleted subject leaves a kept head', () => {
  const tokens = [
    { head: 2, deprel: 'nsubj' },
    { head: 0, deprel: 'root' },
    { head: 2, deprel: 'obj' },
  ]
  assert.deepEqual(arcRule(tokens, new Set([0])), {
    promote: true,
    reason: 'deleted subject of kept head',
  })
})

test('arcRule promotes when a deleted copula leaves a subject with its predicate', () => {
  const tokens = [
    { head: 3, deprel: 'nsubj' },
    { head: 3, deprel: 'cop' },
    { head: 0, deprel: 'root' },
  ]
  assert.deepEqual(arcRule(tokens, new Set([1])), {
    promote: true,
    reason: 'deleted copula of predicate',
  })
})

test('arcRule ignores an excluded subject for a deleted copula', () => {
  const tokens = [
    { head: 3, deprel: 'nsubj' },
    { head: 3, deprel: 'cop' },
    { head: 0, deprel: 'root' },
  ]
  assert.deepEqual(arcRule(tokens, new Set([1]), 0, 3, new Set([0])), {
    promote: false,
    reason: '',
  })
})

test('arcRule treats a head outside the slice as root', () => {
  const tokens = [
    { head: 0, deprel: 'root' },
    { head: 1, deprel: 'nsubj' },
    { head: 1, deprel: 'obj' },
    { head: 0, deprel: 'root' },
  ]
  assert.deepEqual(arcRule(tokens, new Set([0]), 2, 4), { promote: false, reason: '' })
})

test('arcRule ignores a kept token outside the slice', () => {
  const tokens = [
    { head: 2, deprel: 'nsubj' },
    { head: 0, deprel: 'root' },
    { head: 4, deprel: 'det' },
    { head: 0, deprel: 'root' },
  ]
  assert.deepEqual(arcRule(tokens, new Set([1]), 2, 4), { promote: false, reason: '' })
})

test('arcRule promotes a deleted root through the kept-head clause', () => {
  const tokens = [
    { head: 2, deprel: 'nsubj' },
    { head: 0, deprel: 'root' },
  ]
  assert.deepEqual(arcRule(tokens, new Set([1])), {
    promote: true,
    reason: 'kept nsubj head deleted',
  })
})

test('arcRule and decodeUD handle empty tokens', () => {
  assert.deepEqual(arcRule([], new Set()), { promote: false, reason: '' })
  assert.deepEqual(decodeUD(new Float32Array(0), /** @type {any} */ ({})), [])
})

test('udParse reads the copula parse of a simple sentence', async () => {
  assert.ok(udParse)
  const [tokens] = await udParse(['It is legal.'])
  const legalAt = tokens.findIndex((token) => token.text === 'legal')
  assert.ok(legalAt >= 0)
  assert.equal(tokens[legalAt].head, 0)
  assert.equal(tokens[legalAt].upos, 'ADJ')
  const cop = tokens.find((token) => token.head === legalAt + 1 && token.deprel === 'cop')
  assert.equal(cop?.text, 'is')
  assert.equal(cop?.upos, 'AUX')
})

test('udParse keeps offsets that round-trip on a quote-shaped sentence', async () => {
  assert.ok(udParse)
  const text = "She types you TEXTED FIRST, that's my bit, infringement."
  const [tokens] = await udParse([text])
  const hit = tokens.find((token) => token.text === 'infringement')
  assert.ok(hit)
  assert.equal(text.slice(hit.start, hit.end), 'infringement')
})

test('arcRule keeps the Kennedi C22 partial cut at infringement', async () => {
  assert.ok(udParse)
  const text = "She types *you TEXTED FIRST, that's my bit, infringement.* Deletes it."
  const [tokens] = await udParse([text])
  const hit = tokens.findIndex((token) => token.text === 'infringement')
  assert.ok(hit >= 0)
  assert.deepEqual(arcRule(tokens, new Set([hit])), { promote: false, reason: '' })
})

test('arcRule promotes the Kennedi C32 cut at redeem', async () => {
  assert.ok(udParse)
  const text = 'You have until the second stop sign to redeem yourself.'
  const [tokens] = await udParse([text])
  const hit = tokens.findIndex((token) => token.text === 'redeem')
  assert.ok(hit >= 0)
  assert.equal(arcRule(tokens, new Set([hit])).promote, true)
})

test('udParse keeps accented words as single tokens', async () => {
  assert.ok(udParse)
  const text = 'José drank café au lait today.'
  const [tokens] = await udParse([text])
  assert.ok(tokens.some((token) => token.text === 'José'))
  const cafe = tokens.find((token) => token.text === 'café')
  assert.ok(cafe)
  assert.equal(text.slice(cafe.start, cafe.end), 'café')
})

test('real UD emits case/obl/compound:prt, proving the shipped labels arcRule branches on', async () => {
  assert.ok(udParse)
  const [tokens] = await udParse(['She picked up the cup from the table.'])
  const byText = (/** @type {string} */ word) => tokens.find((token) => token.text === word)
  const table = byText('table')
  assert.ok(table)
  assert.equal(byText('up')?.deprel, 'compound:prt')
  assert.equal(table.deprel, 'obl')
  assert.equal(byText('from')?.deprel, 'case')
  assert.equal(byText('from')?.head, tokens.indexOf(table) + 1)
})

test('real UD labels drive the stranding branches of arcRule', async () => {
  assert.ok(udParse)
  /** @type {Array<[string, string[], string]>} */
  const cases = [
    ['She picked up the cup.', ['the', 'cup'], 'particle stranded by deleted object'],
    ['She quietly relied on balance.', ['balance'], 'kept case head deleted'],
    ['She bites her lip with a giggle.', ['giggle'], 'kept case head deleted'],
    ['He filed without looking up.', ['looking'], 'kept mark head deleted'],
    ['He wants to dance.', ['to'], 'deleted mark of kept head'],
    ['She could swim.', ['could'], 'deleted aux of kept head'],
  ]
  const parses = await udParse(cases.map(([text]) => text))
  cases.forEach(([text, deleteWords, reason], at) => {
    const tokens = parses[at]
    const deleted = new Set(
      tokens.flatMap((token, index) =>
        deleteWords.includes(token.text.toLowerCase()) ? [index] : [],
      ),
    )
    assert.deepEqual(arcRule(tokens, deleted), { promote: true, reason }, text)
  })
})

test('real UD cut of receipt promotes in reply context through the read xcomp controlling deployed', async () => {
  assert.ok(udParse)
  const isolated = 'mod_deedee: read receipt deployed.'
  const [alone] = await udParse([isolated])
  const aloneReceipt = alone.findIndex((token) => token.text === 'receipt')
  assert.ok(aloneReceipt >= 0)
  assert.deepEqual(arcRule(alone, new Set([aloneReceipt])), {
    promote: true,
    reason: 'deleted object of kept verb',
  })
  const [inContext] = await udParse(["mod_deedee: read receipt deployed. she's lethal today."])
  const contextReceipt = inContext.findIndex((token) => token.text === 'receipt')
  assert.ok(contextReceipt >= 0)
  assert.deepEqual(arcRule(inContext, new Set([contextReceipt])), {
    promote: true,
    reason: 'deleted object of kept verb',
  })
})

test('a deleted post-comma participle takes its tail with it', async () => {
  assert.ok(udParse)
  const text = 'The request gets processed while she works, filed without looking up.'
  const result = await redpen(text, scorer([], 0.999, udParse), {
    ...DEFAULTS,
    useDefaultWords: false,
    customWords: 'filed',
    opaqueTags: [],
    scorchFallback: 0.35,
  })
  assert.equal(result.text, 'The request gets processed while she works.')
  assert.deepEqual(
    result.cuts.map((cut) => cut.removed),
    [', filed without looking up'],
  )
})

test('a deleted conjunct takes its stranded coordinator with it', async () => {
  assert.ok(udParse)
  const text =
    'A laugh forces its way up through the moaning, breathless and high, her head shaking against the cushion.'
  const result = await scorch(text, {
    customWords: String.raw`/\b(?:breathless|breathlessly|breathy)\b/iu`,
    scorchFallback: 0.35,
    maxCutFraction: 0.35,
  })
  assert.equal(
    result.text,
    'A laugh forces its way up through the moaning, her head shaking against the cushion.',
  )
  assert.deepEqual(
    result.cuts.map((cut) => cut.removed),
    [', breathless and high'],
  )
})

test('a post-comma coordinator joins the widened tail', async () => {
  assert.ok(udParse)
  const result = await scorch('She works late, and filed, then left. The room stays quiet.', {
    customWords: 'filed',
    scorchFallback: 0.35,
    maxCutFraction: 0.35,
  })
  assert.equal(result.text, 'She works late, then left. The room stays quiet.')
  assert.deepEqual(
    result.cuts.map((cut) => cut.removed),
    [', and filed'],
  )
})

test('a quote-fused attribution does not widen a comma clause past the quote', async () => {
  const parse = stubUd({
    she: ['nsubj', 'PRON', 'works'],
    works: ['root', 'VERB', null],
    late: ['advmod', 'ADV', 'works'],
    on: ['case', 'ADP', 'report'],
    the: ['det', 'DET', 'report'],
    report: ['obl', 'NOUN', 'works'],
    filed: ['parataxis', 'VERB', 'works'],
    it: ['obj', 'PRON', 'filed'],
    he: ['nsubj', 'PRON', 'filed'],
    muttered: ['root', 'VERB', null],
  })
  const result = await scorch(
    '"She works late on the report, filed it" he muttered. The room stays quiet.',
    { customWords: 'filed', scorchFallback: 0.35, maxCutFraction: 0.35 },
    [],
    parse,
  )
  assert.equal(result.text, '"She works late on the report" he muttered. The room stays quiet.')
  assert.deepEqual(
    result.cuts.map((cut) => cut.removed),
    [', filed it'],
  )
})

test('udParse round-trips offsets past an emoji variation selector', async () => {
  assert.ok(udParse)
  const text = 'She waited \u2764\uFE0F there today.'
  const [tokens] = await udParse([text])
  for (const token of tokens) assert.equal(text.slice(token.start, token.end), token.text)
  assert.ok(tokens.some((token) => token.text === 'there'))
})

test('udParse returns tokens past the 512-piece encoder limit', async () => {
  assert.ok(udParse)
  const text = `${Array(60).fill('she walks to the market and buys warm bread near the river').join(', ')} today.`
  const [tokens] = await udParse([text])
  assert.equal(tokens.length, udWords(text).length)
  for (const token of tokens) {
    assert.equal(text.slice(token.start, token.end), token.text)
    assert.ok(
      token.head >= 0 && token.head <= tokens.length,
      `head ${token.head} for ${token.text}`,
    )
    assert.ok(token.deprel, `deprel for ${token.text}`)
  }
  assert.equal(tokens.at(-1)?.text, '.')
})

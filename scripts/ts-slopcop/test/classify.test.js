import assert from 'node:assert/strict'
import { test } from 'node:test'
import { estimateTokenCount } from 'tokenx'
import { classify } from '../classify.mjs'

const tok = (s) => estimateTokenCount(s)
const words = (n) => Array.from({ length: n }, () => 'alpha').join(' ')
const infoOf = (raw, minTokens) =>
  classify(
    { start: 0, end: raw.length },
    raw,
    minTokens === undefined ? undefined : { tagProseMinTokens: minTokens },
  )

test('directive line comment bills nothing', () => {
  const info = infoOf('// @ts-strict')
  assert.equal(info.kind, 'directive')
  assert.equal(info.proseTokens, 0)
})

test('biome-ignore block comment is a directive', () => {
  const info = infoOf('/* biome-ignore lint/x: reason words here */')
  assert.equal(info.kind, 'directive')
  assert.equal(info.proseTokens, 0)
})

test('custom directive pattern from config classifies as directive', () => {
  const raw = '// custom-marker reason here'
  const info = classify({ start: 0, end: raw.length }, raw, {
    classify: { directives: ['^\\s*custom-marker\\b'] },
  })
  assert.equal(info.kind, 'directive')
  assert.equal(info.proseTokens, 0)
  assert.equal(infoOf(raw).kind, 'prose')
})

test('custom namedTags from config change name stripping', () => {
  const raw = `/**\n * @param {string} name ${words(20)}\n */`
  const info = classify({ start: 0, end: raw.length }, raw, {
    classify: { namedTags: [] },
    tagProseMinTokens: 5,
  })
  assert.equal(info.tags[0].proseTokens, tok(`name ${words(20)}`))
})

test('directive mention mid-comment is prose', () => {
  const info = infoOf('// note: the @ts-strict directive')
  assert.equal(info.kind, 'prose')
  assert.equal(info.proseTokens, tok('note: the @ts-strict directive'))
})

test('line comment prose bills token count of trimmed body', () => {
  const info = infoOf('// alpha beta gamma')
  assert.equal(info.kind, 'prose')
  assert.equal(info.proseTokens, tok('alpha beta gamma'))
})

test('short tag description is free and pure-type', () => {
  const info = infoOf('/**\n * @param {string} name two words\n */')
  assert.equal(info.kind, 'pure-type')
  assert.equal(info.proseTokens, 0)
  assert.equal(info.tags.length, 1)
  assert.equal(info.tags[0].tag, 'param')
  assert.equal(info.tags[0].proseTokens, tok('two words'))
})

test('tag description over the minimum bills the whole entry', () => {
  const info = infoOf(`/**\n * @param {string} name ${words(31)}\n */`, 5)
  assert.equal(info.kind, 'prose')
  assert.equal(info.proseTokens, tok(words(31)))
  assert.equal(info.tags[0].proseTokens, tok(words(31)))
})

test('continuation prose joins its tag entry', () => {
  const info = infoOf(`/**\n * @param {{\n *   a: string,\n * }} o ${words(31)}\n */`, 5)
  assert.equal(info.tags[0].proseTokens, tok(words(31)))
  assert.equal(info.proseTokens, tok(words(31)))
})

test('bracketed nameless-tag description counts as prose', () => {
  const entry = `[${words(20)}]`
  const info = infoOf(`/**\n * @type {string} ${entry}\n */`, 5)
  assert.equal(info.kind, 'prose')
  assert.equal(info.proseTokens, tok(entry))
})

test('@returns with type only is pure-type', () => {
  const info = infoOf('/** @returns {string} */')
  assert.equal(info.kind, 'pure-type')
  assert.equal(info.proseTokens, 0)
  assert.equal(info.tags[0].tag, 'returns')
  assert.equal(info.tags[0].proseTokens, 0)
})

test('@returns description counts as prose', () => {
  const info = infoOf(`/**\n * @returns {string} ${words(20)}\n */`, 5)
  assert.equal(info.kind, 'prose')
  assert.equal(info.proseTokens, tok(words(20)))
})

test('@template description counts as prose', () => {
  const info = infoOf(`/**\n * @template ${words(20)}\n */`, 5)
  assert.equal(info.kind, 'prose')
  assert.equal(info.proseTokens, tok(words(20)))
})

test('@type with trailing words is prose not pure-type', () => {
  const info = infoOf(`/** @type {string} ${words(20)} */`)
  assert.equal(info.kind, 'prose')
  assert.equal(info.proseTokens, tok(words(20)))
})

test('multiline param closing line trailing description joins the entry', () => {
  const info = infoOf(`/**\n * @param {string} {\n *   a: string,\n * } o ${words(20)}\n */`, 5)
  const entry = `{ ${words(20)}`
  assert.equal(info.tags[0].proseTokens, tok(entry))
  assert.equal(info.proseTokens, tok(entry))
})

test('pure-type comment bills nothing', () => {
  const info = infoOf(`/** @type {${words(200)}} */`)
  assert.equal(info.kind, 'pure-type')
  assert.equal(info.proseTokens, 0)
})

test('tag metadata exposes name line offset and prose tokens', () => {
  const raw = `/**\n * @param {string} name two words\n * @returns {string} ${words(20)}\n */`
  const info = infoOf(raw, 5)
  assert.equal(info.tags.length, 2)
  assert.equal(info.tags[0].tag, 'param')
  assert.equal(info.tags[0].line, 2)
  assert.equal(raw.slice(info.tags[0].offset, info.tags[0].offset + 6), '@param')
  assert.equal(info.tags[1].tag, 'returns')
  assert.equal(info.tags[1].line, 3)
  assert.equal(info.tags[1].proseTokens, tok(words(20)))
})
test('tag hasProse marks a plain line following the tag entry', () => {
  const plain = infoOf('/** @returns {string}\n * the result\n */')
  assert.equal(plain.tags[0].tag, 'returns')
  assert.equal(plain.tags[0].proseTokens, 0)
  assert.equal(plain.tags[0].hasProse, true)
  assert.equal(infoOf('/** @returns {string} */').tags[0].hasProse, false)
  assert.equal(infoOf('/** @returns {string} the result */').tags[0].hasProse, false)
})

test('mid-line @example mention does not start a tag or empty the real tag', () => {
  const info = infoOf('/**\n * @param {string} name\n * the result, see @example for usage\n */')
  assert.equal(info.tags.length, 1)
  assert.equal(info.tags[0].tag, 'param')
  assert.equal(info.tags[0].hasProse, true)
})

test('prose line mentioning @user stays prose', () => {
  const info = infoOf('/**\n * contact @user\n */')
  assert.equal(info.kind, 'prose')
  assert.equal(info.proseTokens, tok('contact @user'))
})

test('tag at the trimmed line start still parses', () => {
  const info = infoOf('/**\n * @param {string} name two words\n */')
  assert.equal(info.tags.length, 1)
  assert.equal(info.tags[0].tag, 'param')
  assert.equal(info.tags[0].proseTokens, tok('two words'))
})

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULT_CONFIG } from '../defaults.mjs'
import { checkText } from '../engine.mjs'

const cfg = (mutate) => {
  const c = structuredClone(DEFAULT_CONFIG)
  if (mutate) mutate(c)
  return c
}
const findAll = (text, id, config) => checkText(text, 'src/x.js', config).filter((v) => v.id === id)
const find = (text, id, config) => findAll(text, id, config)[0]
const on = (id, limits) =>
  cfg((c) => {
    c.rules[id] = 'error'
    Object.assign(c.limits, limits)
  })

test('opt-in rules default to off and carry numeric limits', () => {
  assert.equal(DEFAULT_CONFIG.rules['header-lines'], 'off')
  assert.equal(DEFAULT_CONFIG.rules['comment-run'], 'off')
  assert.equal(DEFAULT_CONFIG.rules['empty-jsdoc-tags'], 'off')
  assert.equal(DEFAULT_CONFIG.rules['comment-width'], 'off')
  assert.equal(typeof DEFAULT_CONFIG.limits.headerLines, 'number')
  assert.equal(typeof DEFAULT_CONFIG.limits.commentRunLines, 'number')
  assert.equal(typeof DEFAULT_CONFIG.limits.commentWidth, 'number')
})

test('opt-in rules stay silent by default even over a tight cap', () => {
  const low = cfg((c) => {
    c.limits.headerLines = 1
    c.limits.commentRunLines = 1
    c.limits.commentWidth = 1
  })
  assert.equal(find('// one\n// two\n// three\nconst x = 1\n', 'header-lines', low), undefined)
  assert.equal(find('// one\n// two\n// three\nconst x = 1\n', 'comment-run', low), undefined)
  assert.equal(find('// xxxxxx\nconst x = 1\n', 'comment-width', low), undefined)
  assert.equal(
    find('/** @param {string} name */\nconst x = 1\n', 'empty-jsdoc-tags', low),
    undefined,
  )
})

test('header-lines passes a file header at cap and fails above cap', () => {
  const config = on('header-lines', { headerLines: 2 })
  assert.equal(find('// one\n// two\nconst x = 1\n', 'header-lines', config), undefined)
  const hit = find('// one\n// two\n// three\nconst x = 1\n', 'header-lines', config)
  assert.equal(hit.line, 1)
  assert.equal(hit.column, 1)
  assert.ok(hit.message.includes('3'))
  assert.ok(hit.message.includes('2'))
})

test('header-lines counts non-blank block lines in a file header', () => {
  const config = on('header-lines', { headerLines: 2 })
  const text = '/**\n * one\n * two\n * three\n */\nconst x = 1\n'
  const hit = find(text, 'header-lines', config)
  assert.equal(hit.line, 1)
  assert.ok(hit.message.includes('3'))
})

test('header-lines flags a function header above cap', () => {
  const config = on('header-lines', { headerLines: 2 })
  const text = 'const x = 1\n// one\n// two\n// three\nfunction f() {}\n'
  const hit = find(text, 'header-lines', config)
  assert.equal(hit.line, 2)
  assert.ok(hit.message.includes('3'))
  assert.ok(hit.message.includes('2'))
})

test('header-lines ignores directive and pure-type comments', () => {
  const config = on('header-lines', { headerLines: 2 })
  const fileText = '// @ts-strict\n/** @type {string} */\n/**\n * one\n * two\n */\nconst x = 1\n'
  assert.equal(find(fileText, 'header-lines', config), undefined)
  const fnText =
    'const x = 1\n// @ts-strict\n/** @type {string} */\n// one\n// two\nfunction f() {}\n'
  assert.equal(find(fnText, 'header-lines', config), undefined)
})

test('comment-run passes at cap and fails above cap at the run start', () => {
  const config = on('comment-run', { commentRunLines: 2 })
  assert.equal(find('// one\n// two\nconst x = 1\n', 'comment-run', config), undefined)
  const hits = findAll('// one\n// two\n// three\nconst x = 1\n', 'comment-run', config)
  assert.equal(hits.length, 1)
  assert.equal(hits[0].line, 1)
  assert.ok(hits[0].message.includes('3'))
  assert.ok(hits[0].message.includes('2'))
})

test('comment-run breaks on code and on a trailing comment line', () => {
  const config = on('comment-run', { commentRunLines: 2 })
  const text = '// one\n// two\nconst x = 1 // trailing\n// three\n// four\nconst y = 2\n'
  assert.equal(find(text, 'comment-run', config), undefined)
  const blankText = '// one\n\n// two\n// three\nconst x = 1\n'
  assert.equal(find(blankText, 'comment-run', config), undefined)
})

test('comment-run counts block lines and directive lines', () => {
  const config = on('comment-run', { commentRunLines: 2 })
  const block = '/* one\n   two\n   three */\nconst x = 1\n'
  const hit = find(block, 'comment-run', config)
  assert.equal(hit.line, 1)
  assert.ok(hit.message.includes('3'))
  const directive = '// @ts-strict\n// one\n// two\nconst x = 1\n'
  assert.ok(find(directive, 'comment-run', config).message.includes('3'))
  const blankInside = '/* one\n\nthree */\nconst x = 1\n'
  const blankHit = find(blankInside, 'comment-run', config)
  assert.equal(blankHit.line, 1)
  assert.ok(blankHit.message.includes('3'))
})

test('empty-jsdoc-tags flags bare tags and names each tag', () => {
  const config = on('empty-jsdoc-tags', {})
  const text = '/**\n * @param {string} name\n * @returns {string}\n */\nfunction f(name) {}\n'
  const hits = findAll(text, 'empty-jsdoc-tags', config)
  assert.equal(hits.length, 2)
  assert.equal(hits[0].line, 2)
  assert.ok(hits[0].message.includes('@param'))
  assert.equal(hits[1].line, 3)
  assert.ok(hits[1].message.includes('@returns'))
})

test('empty-jsdoc-tags ignores described tags and line comments', () => {
  const config = on('empty-jsdoc-tags', {})
  const described =
    '/**\n * @param {string} name the name\n * @returns {string} the result\n */\nfunction f(name) {}\n'
  assert.equal(find(described, 'empty-jsdoc-tags', config), undefined)
  assert.equal(
    find('// @param {string} name\nconst x = 1\n', 'empty-jsdoc-tags', config),
    undefined,
  )
  const plainBelow = '/** @returns {string}\n * the result\n */\nfunction f() {}\n'
  assert.equal(find(plainBelow, 'empty-jsdoc-tags', config), undefined)
})

test('comment-width passes a line comment at cap and fails above cap', () => {
  const config = on('comment-width', { commentWidth: 5 })
  assert.equal(find('//xxxxx\nconst x = 1\n', 'comment-width', config), undefined)
  const hit = find('//xxxxxx\nconst x = 1\n', 'comment-width', config)
  assert.equal(hit.line, 1)
  assert.ok(hit.message.includes('6'))
  assert.ok(hit.message.includes('5'))
  assert.equal(find('// 12345\nconst x = 1\n', 'comment-width', config), undefined)
  assert.ok(find('// 123456\nconst x = 1\n', 'comment-width', config).message.includes('6'))
})

test('comment-width measures block lines and skips blank content', () => {
  const config = on('comment-width', { commentWidth: 5 })
  assert.equal(find('/**\n * xxxxx\n */\nconst x = 1\n', 'comment-width', config), undefined)
  const hit = find('/**\n * xxxxxx\n */\nconst x = 1\n', 'comment-width', config)
  assert.equal(hit.line, 2)
  assert.ok(hit.message.includes('6'))
  assert.ok(find('/*xxxxxx*/\nconst x = 1\n', 'comment-width', config).message.includes('6'))
  assert.equal(find(`//${' '.repeat(10)}\nconst x = 1\n`, 'comment-width', config), undefined)
})

test('warn level is reported for each opt-in rule', () => {
  const warn = (id, limits) =>
    cfg((c) => {
      c.rules[id] = 'warn'
      Object.assign(c.limits, limits)
    })
  assert.equal(
    find('// one\n// two\nconst x = 1\n', 'header-lines', warn('header-lines', { headerLines: 1 }))
      ?.level,
    'warn',
  )
  assert.equal(
    find(
      '// one\n// two\nconst x = 1\n',
      'comment-run',
      warn('comment-run', { commentRunLines: 1 }),
    )?.level,
    'warn',
  )
  assert.equal(
    find(
      '/** @param {string} name */\nconst x = 1\n',
      'empty-jsdoc-tags',
      warn('empty-jsdoc-tags', {}),
    )?.level,
    'warn',
  )
  assert.equal(
    find('//xxxxxx\nconst x = 1\n', 'comment-width', warn('comment-width', { commentWidth: 5 }))
      ?.level,
    'warn',
  )
})

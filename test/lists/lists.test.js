import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  builtinWords,
  splitList,
  structuralPacks,
  tieredBuiltinWords,
} from '../../src/lists/lists.js'

test('splitList accepts pipes, newlines, or arrays, then trims and dedupes', () => {
  assert.deepEqual(splitList('law | legal\nlegal\n\nrules'), ['law', 'legal', 'rules'])
  assert.deepEqual(splitList([' law ', 'legal', 'law']), ['law', 'legal'])
  assert.deepEqual(splitList(''), [])
  assert.deepEqual(splitList(undefined), [])
})

test('splitList keeps regex entries whole across pipes and slashes', () => {
  assert.deepEqual(
    splitList(`${String.raw`/a|b\/c/i | and/or`}\n${String.raw`/^\s*three\./imu`}`),
    [String.raw`/a|b\/c/i`, 'and/or', String.raw`/^\s*three\./imu`],
  )
})

test('splitList does not let an unclosed regex swallow following lines', () => {
  assert.deepEqual(splitList('/typo\nlegal'), ['/typo', 'legal'])
})

test('default pool includes dissolved aggressive words and erotica by default', () => {
  const pool = builtinWords({})
  for (const entry of ['ledger', 'invoice', 'guttural', 'filed', 'clause']) {
    assert.ok(pool.includes(entry), entry)
  }
  assert.equal(new Set(pool).size, pool.length)
})

test('master switch empties the pool', () => {
  assert.deepEqual(builtinWords({ useDefaultWords: false }), [])
})

test('legal and clerical packs gate independently', () => {
  const noLegal = builtinWords({ packLegal: false })
  assert.ok(!noLegal.includes('clause'))
  assert.ok(!noLegal.includes('illegal'))
  assert.ok(!noLegal.some((entry) => entry.includes('xhibit')))
  assert.ok(noLegal.includes('filed'))
  assert.ok(noLegal.includes('ledger'))
  const noClerical = builtinWords({ packClerical: false })
  assert.ok(!noClerical.includes('filed'))
  assert.ok(!noClerical.includes('ledger'))
  assert.ok(!noClerical.includes('invoice'))
  assert.ok(noClerical.includes('clause'))
})

test('each family pack gates its own entries', () => {
  const cases = [
    ['packCounting', 'keeping score'],
    ['packQuips', 'people|men'],
    ['packMelodrama', '(okay|wait|stop'],
    ['packBody', 'hitches'],
    ['packErotica', 'guttural'],
  ]
  for (const [key, marker] of cases) {
    assert.ok(
      builtinWords({}).some((entry) => entry.includes(marker)),
      key,
    )
    assert.ok(!builtinWords({ [key]: false }).some((entry) => entry.includes(marker)), key)
  }
})

test('removed pack keys are inert', () => {
  assert.ok(builtinWords(/** @type {any} */ ({ packAggressive: false })).includes('ledger'))
  assert.ok(
    builtinWords(/** @type {any} */ ({ packQuotes: false })).some((entry) =>
      entry.includes('people|men'),
    ),
  )
})

test('structural packs follow master, legal and body gates', () => {
  assert.deepEqual(structuralPacks({}), { legal: true, body: true })
  assert.deepEqual(structuralPacks({ packLegal: false }), { legal: false, body: true })
  assert.deepEqual(structuralPacks({ packBody: false }), { legal: true, body: false })
  assert.deepEqual(structuralPacks({ useDefaultWords: false }), { legal: false, body: false })
  assert.deepEqual(structuralPacks({ useDefaultWords: false, packLegal: true }), {
    legal: false,
    body: false,
  })
})

test('tiered pool partitions every built-in entry exactly once', () => {
  const { first, repeat } = tieredBuiltinWords({})
  const firstEntries = first.map(({ entry }) => entry)
  const repeatEntries = repeat.map(({ entry }) => entry)
  assert.deepEqual(new Set([...firstEntries, ...repeatEntries]), new Set(builtinWords({})))
  assert.equal(new Set(firstEntries).size, firstEntries.length)
  assert.equal(new Set(repeatEntries).size, repeatEntries.length)
  assert.ok(firstEntries.some((entry) => entry.includes('(okay|wait|stop')))
  assert.ok(firstEntries.some((entry) => entry.includes('hitches')))
  assert.ok(repeatEntries.some((entry) => entry.includes('meet|meets|met')))
  assert.ok(repeatEntries.includes('court'))
  assert.ok(repeatEntries.includes('judge'))
  assert.ok(!firstEntries.includes('court'))
  assert.deepEqual(tieredBuiltinWords({ useDefaultWords: false }), { first: [], repeat: [] })
  const noBody = tieredBuiltinWords({ packBody: false })
  assert.ok(!noBody.repeat.some(({ pack }) => pack === 'body'))
})

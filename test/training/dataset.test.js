import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  buildPrototypeSpecs,
  buildTrainingDataset,
  normalizeKey,
} from '../../scripts/train-electra-head/dataset.mjs'
import { expandGrouped } from '../../scripts/train-electra-head/dataset-law-count.mjs'
import { PACKS, escapeLiteral, regexOf } from '../../src/lists/lists.js'

const WORD_BOUNDARY_START = '(?<![\\p{L}\\p{N}_])(?:'
const WORD_BOUNDARY_END = ')(?![\\p{L}\\p{N}_])'
const SCORCH = PACKS.flatMap((pack) =>
  [...pack.first, ...pack.repeat].map((entry) => ({
    pack: pack.key,
    pattern:
      regexOf(entry) ??
      new RegExp(`${WORD_BOUNDARY_START}${escapeLiteral(entry)}${WORD_BOUNDARY_END}`, 'iu'),
  })),
)
const BODY_TROPE = /breath (?:hitched|hitches|caught)|heart (?:raced|hammered|pounded)/iu
const LOAD_BEARING = /load[ -]bearing/iu
const PADDING = /today now|there today/iu
const { rows } = buildTrainingDataset()
const specs = buildPrototypeSpecs()
const holdout = JSON.parse(
  readFileSync(new URL('../../scripts/lab-paraphrase-corpus.json', import.meta.url), 'utf8'),
)
const holdoutKeys = new Set(
  [
    ...holdout.clean.map((item) => item.text),
    ...holdout.slop.flatMap((item) => [
      item.target,
      item.carrierBefore,
      item.carrierAfter,
      ...(item.priors ?? []),
    ]),
  ]
    .filter(Boolean)
    .map(normalizeKey),
)

function scorchHits(text) {
  return SCORCH.filter(({ pattern }) => {
    pattern.lastIndex = 0
    return pattern.test(text)
  }).map(({ pack }) => pack)
}

function rowFor(text) {
  return rows.find((candidate) => normalizeKey(candidate.text) === normalizeKey(text))
}

test('list patterns contribute positives without harness padding', () => {
  assert.deepEqual(rowFor('Rules are rules, kid.')?.y, [1, 0, 0, 0, 1])
  assert.equal(
    rows.some((row) => PADDING.test(row.text)),
    false,
  )
})

test('unquoted first-person narration is not labeled spoken slop', () => {
  assert.deepEqual(rowFor('I counted three before the door opened.')?.y, [0, 1, 0, 0, 0])
  assert.deepEqual(rowFor("I couldn't bring myself to tell him the truth.")?.y, [0, 0, 1, 0, 0])
})

test('character slots agree across possessors and subjects', () => {
  const generated = expandGrouped(
    ['{P} breath hitched in {S_POSS} throat while {S_MID} held {S_POSS} coat.'],
    {},
    1,
    'body',
    { body_tic: 1 },
    () => 0,
  )
  assert.equal(generated[0].text, 'Her breath hitched in her throat while she held her coat.')
})

test('emphatic repeated counts keep the original number', () => {
  const generated = expandGrouped(
    ['I counted {N} lies. {N_UP}. Every single one.'],
    { N: ['four'] },
    1,
    'count',
    { counting_bookkeeping: 1 },
    () => 0,
  )
  assert.equal(generated[0].text, 'I counted four lies. FOUR. Every single one.')
})

test('load-bearing belongs only to lawyermaxxing', () => {
  const matching = rows.filter((row) => LOAD_BEARING.test(row.text))
  assert.ok(matching.length > 0)
  for (const row of matching) assert.deepEqual(row.y.slice(0, 4), [1, 0, 0, 0], row.text)
  for (const prototype of specs.positive.filter((item) => LOAD_BEARING.test(item.text))) {
    assert.equal(prototype.pack, 'legal')
  }
})

test('breath hitches and racing hearts are never clean negatives', () => {
  assert.deepEqual(rowFor('Her breath hitched.')?.y, [0, 0, 0, 1, 0])
  const matching = rows.filter((row) => BODY_TROPE.test(row.text))
  assert.ok(matching.length > 0)
  for (const row of matching) assert.equal(row.y[3], 1, row.text)
})

test('clean clauses and prototype anchors contain no Scorch triggers', () => {
  for (const row of rows.filter((item) => item.y.every((value) => value === 0))) {
    assert.deepEqual(scorchHits(row.text), [], row.text)
  }
  for (const anchor of specs.negative) assert.deepEqual(scorchHits(anchor.text), [], anchor.text)
  for (const item of holdout.clean) assert.deepEqual(scorchHits(item.text), [], item.text)
})

test('training and prototype texts exclude every holdout clause', () => {
  for (const item of [...rows, ...specs.positive, ...specs.negative]) {
    assert.equal(holdoutKeys.has(normalizeKey(item.text)), false, item.text)
  }
  assert.equal(
    rows.some((row) => normalizeKey(row.text) === 'a beat'),
    false,
  )
})

test('source and tense variants of the same trope share a validation group', () => {
  const heartRows = rows.filter((row) => row.y[3] && row.text.includes('heart hammered'))
  assert.ok(heartRows.length > 1)
  assert.equal(new Set(heartRows.map((row) => row.group)).size, 1)
  const worstRows = rows.filter((row) => row.text.includes('worst part'))
  assert.ok(worstRows.length > 1)
  assert.equal(new Set(worstRows.map((row) => row.group)).size, 1)
})

test('clean and positive examples stay approximately balanced', () => {
  const positiveShare = rows.filter((row) => row.y.some(Boolean)).length / rows.length
  assert.ok(positiveShare >= 0.45 && positiveShare <= 0.55, `Positive share: ${positiveShare}`)
})

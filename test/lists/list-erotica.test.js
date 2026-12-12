// Erotica runs alone with a scorer that scores every piece 0.01 so only the
// erotica lists can cut. Each case rides behind a carrier sentence because a
// reply whose only sentence falls is left untouched. Body-home breath, jaw,
// and pupils forms stay negative here because the body pack is off.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULTS, redpen } from '../../src/cut/cut.js'
import { EROTICA_FIRST_PATTERNS, EROTICA_PATTERNS } from '../../src/lists/list-erotica.js'
import { scorer } from '../scorer.js'
import { patternCases, plainCases, readCaseRows, unchangedCases } from './harness.js'

const CARRIER = 'He nods slowly.'

const EROTICA_ONLY = {
  ...DEFAULTS,
  useDefaultWords: true,
  packClerical: false,
  packLegal: false,
  packCounting: false,
  packQuips: false,
  packMelodrama: false,
  packBody: false,
  packErotica: true,
  customWords: '',
}

const runErotica = (text) => redpen(text, scorer([]), EROTICA_ONLY, [text])

const rows = readCaseRows('erotica', { patterns: 3, plain: 2, traps: 1, negative: 1, extra: 3 })

const runSentence = async (sentence) => {
  const text = `${CARRIER} ${sentence}`
  return { text, result: await runErotica(text) }
}

test('pattern cases cover every erotica pattern entry', () => {
  assert.equal(rows.patterns.length, EROTICA_PATTERNS.length + EROTICA_FIRST_PATTERNS.length)
})

patternCases('erotica', CARRIER, rows.patterns, runSentence)
patternCases('erotica', CARRIER, rows.extra, runSentence, 'extra cuts')

plainCases('erotica', rows.plain, runSentence)

unchangedCases('erotica', rows.traps, runSentence, 'removed everyday form does not cut')

unchangedCases('erotica', rows.negative, runSentence, 'alone does not cut')

test('packErotica off spares an erotica pattern sentence', async () => {
  const text = `${CARRIER} His voice was thick with desire as he leaned closer.`
  const result = await redpen(text, scorer([]), { ...EROTICA_ONLY, packErotica: false })
  assert.deepEqual(result, { text, cuts: [], spans: [], failed: false })
})

// Keep pack gating integrated; lexical fixtures run without the pipeline.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULTS, redpen } from '../../src/cut/cut.js'
import { scorer } from '../scorer.js'
import { packCases, readCaseRows } from './harness.js'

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

const rows = readCaseRows('erotica', { patterns: 3, plain: 2, negative: 1, extra: 3 })

test('packErotica off spares an erotica pattern sentence', async () => {
  const text = `${CARRIER} His voice was thick with desire as he leaned closer.`
  const result = await redpen(text, scorer([]), { ...EROTICA_ONLY, packErotica: false })
  assert.deepEqual(result, { text, cuts: [], spans: [], failed: false })
})

packCases('erotica', rows)

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { LABELS } from '../../scripts/train-electra-head/dataset.mjs'
import {
  prunePrototypes,
  serializeHead,
} from '../../scripts/train-electra-head/train-artifacts.mjs'
import {
  calibrateModel,
  measureMetrics,
  selectThresholds,
} from '../../scripts/train-electra-head/train-calibration.mjs'
import {
  computeMeanVector,
  makeStratifiedGroupFolds,
  withGroupWeights,
} from '../../scripts/train-electra-head/train-data.mjs'
import { createTrainer } from '../../scripts/train-electra-head/train-mlp.mjs'
import { decodeSlopHead, unpackSlopHead } from '../../src/scorch/ud-slop-head.js'

for (const noise of [0, 0.005, 0.01]) {
  test(`training noise ${noise} stays on the inference unit sphere`, () => {
    const trainer = createTrainer({ noise })
    const input = new Float32Array(256)
    input[0] = 1
    const output = new Float64Array(256)
    trainer.perturbInput(input, output, 256, () => 1)
    assert.ok(Math.abs(Math.hypot(...output) - 1) < 1e-7)
  })
}

test('clean mixup keeps focal weight and unit-length input', () => {
  const trainer = createTrainer({ noise: 0.01 })
  const a = { vec: [1, 0], y: [0, 0, 0, 0, 0], isClean: true, cleanBaseW: 1.65 }
  const b = { ...a, vec: [0, 1] }
  const scratch = { xNoisy: new Float64Array(2), yEff: new Float64Array(5) }
  const weight = trainer.prepareSample(a, b, scratch, 2, () => 0.5)
  assert.ok(Math.abs(weight - 1.65) < 1e-12)
  assert.ok(Math.abs(Math.hypot(...scratch.xNoisy) - 1) < 1e-7)
})

test('SWA averages a moving constant-rate tail rather than decayed static weights', () => {
  const trainer = createTrainer({ lr: 0.006, swa: 8, swaLr: 0.3 })
  for (const epoch of [34, 35, 41])
    assert.ok(Math.abs(trainer.learningRateAt(epoch, 42) - 0.0018) < 1e-12)
})

test('group weighting reduces template clone dominance without changing class mass', () => {
  const y = [1, 0, 0, 0, 0]
  const rows = [
    { group: 'single', y },
    ...Array.from({ length: 4 }, () => ({ group: 'expanded', y })),
  ]
  const weighted = withGroupWeights(rows)
  assert.ok(Math.abs(weighted[0].weight - 5 / 3) < 1e-12)
  assert.ok(Math.abs(weighted[1].weight - 5 / 6) < 1e-12)
  assert.ok(Math.abs(weighted.reduce((sum, row) => sum + row.weight, 0) - 5) < 1e-12)
})

test('centering ignores synthetic slop and balances modern clean source groups', () => {
  const rows = [
    { group: 'real-hum-a', isClean: true, vec: [1, 0] },
    { group: 'real-hum-a', isClean: true, vec: [1, 0] },
    { group: 'real-hum-b', isClean: true, vec: [0, 1] },
    { group: 'real-hum-a', isClean: true, context: 'augmented', vec: [-1, -1] },
    { group: 'synthetic-clean', isClean: true, vec: [-1, -1] },
    ...Array.from({ length: 100 }, () => ({ group: 'slop-clones', isClean: false, vec: [-1, -1] })),
  ]
  assert.deepEqual([...computeMeanVector(rows, 2)], [0.5, 0.5])
})

test('mixed narration/dialogue template families never cross validation folds', () => {
  const rows = Array.from({ length: 12 }, (_, family) => [
    { group: `family-${family}`, y: [1, 0, 0, 0, 0] },
    { group: `family-${family}`, y: [1, 0, 0, 0, 1] },
  ]).flat()
  const folds = makeStratifiedGroupFolds(rows, 3)
  const assigned = new Map()
  folds.forEach((indices, fold) => {
    indices.forEach((idx) => {
      assigned.set(idx, fold)
    })
  })
  assert.equal(assigned.size, rows.length)
  for (let idx = 0; idx < rows.length; idx += 2)
    assert.equal(assigned.get(idx), assigned.get(idx + 1))
})

test('OOF thresholds share a clean false-positive budget including dramatic dialogue', () => {
  const rows = Array.from({ length: 200 }, (_, idx) => ({
    isClean: true,
    hardClean: idx < 20,
    y: [0, 0, 0, 0, 0],
  }))
  const predictions = rows.map((_, idx) => {
    const p = Object.fromEntries(LABELS.map((label) => [label, 0.1]))
    if (idx < 50) p[LABELS[idx % 4]] = 0.99 - idx * 0.001
    return p
  })
  const cuts = selectThresholds(rows, predictions)
  const metrics = measureMetrics(rows, predictions, cuts)
  assert.equal(metrics.cleanDialogueFp, 6)
  assert.equal(metrics.hardCleanFp, 6)
  assert.equal(metrics.cleanNarrationFp, 5)
  assert.ok(cuts.thresholds.lawyermaxxing < 0.99)
  assert.ok(cuts.narrationThresholds.lawyermaxxing >= cuts.thresholds.lawyermaxxing)
})

test('folded calibration survives int8 serialization without a runtime calibration branch', () => {
  const model = {
    w1: new Float64Array(1),
    b1: new Float64Array(1),
    w2: new Float64Array(5),
    b2: new Float64Array(5),
  }
  const calibration = Object.fromEntries(
    LABELS.map((label) => [label, { scale: 2, bias: Math.log(3) }]),
  )
  const calibrated = calibrateModel(model, calibration)
  const cuts = {
    thresholds: Object.fromEntries(LABELS.map((label) => [label, 0.7])),
    narrationThresholds: Object.fromEntries(LABELS.slice(0, 4).map((label) => [label, 0.8])),
  }
  const head = unpackSlopHead(serializeHead(calibrated, new Float32Array(1), 1, cuts, calibration))
  assert.ok(Math.abs(decodeSlopHead(new Float32Array([1]), head).lawyermaxxing - 0.75) < 1e-6)
})

test('prototype pruning removes a repeatedly clean-triggering anchor and preserves separated slop', () => {
  const result = prunePrototypes(
    Array.from({ length: 2 }, () => ({ isClean: true, vec: new Float32Array([1, 0]) })),
    [new Float32Array([1, 0]), new Float32Array([0, 1])],
    [new Float32Array([0, -1])],
    [{ id: 'unsafe' }, { id: 'safe' }],
  )
  assert.deepEqual(result.retained, [1])
  assert.equal(result.removed[0].id, 'unsafe')
})

test('prototype pruning ignores contextual duplicates when counting clean hits', () => {
  const result = prunePrototypes(
    [
      { isClean: true, vec: new Float32Array([1, 0]) },
      ...Array.from({ length: 3 }, () => ({
        isClean: true,
        context: 'augmented',
        vec: new Float32Array([1, 0]),
      })),
    ],
    [new Float32Array([1, 0]), new Float32Array([0, 1])],
    [new Float32Array([0, -1])],
    [{ id: 'kept' }, { id: 'safe' }],
  )
  assert.deepEqual(result.retained, [0, 1])
  assert.equal(result.removed.length, 0)
})

// Calibration and cut thresholds see grouped out-of-fold predictions, never the holdout benchmark.
import { LABELS } from './dataset.mjs'

const DOMAIN_LABELS = LABELS.slice(0, 4)
const DIALOGUE_CLEAN_FP_RATE = 0.03
const NARRATION_CLEAN_FP_RATE = 0.025
const BODY_CLEAN_FP_RATE = 0.005
const MIN_CLEAN_FP_BUDGET = 2
const SPOKEN_SLOP_THRESHOLD = 0.84
const sigmoid = (x) => (x >= 0 ? 1 / (1 + Math.exp(-x)) : Math.exp(x) / (1 + Math.exp(x)))
const logit = (p) =>
  Math.log(Math.max(1e-7, Math.min(1 - 1e-7, p)) / Math.max(1e-7, 1 - Math.min(1 - 1e-7, p)))

function fitLabel(rows, predictions, label, idx) {
  let scale = 1
  let bias = 0
  const x = predictions.map((p) => logit(p[label]))
  for (let iteration = 0; iteration < 40; iteration++) {
    let ga = 0.001 * (scale - 1)
    let gb = 0.001 * bias
    let aa = 0.001
    let ab = 0
    let bb = 0.001
    for (let i = 0; i < rows.length; i++) {
      const p = sigmoid(scale * x[i] + bias)
      const error = (p - rows[i].y[idx]) / rows.length
      const h = (p * (1 - p)) / rows.length
      ga += error * x[i]
      gb += error
      aa += h * x[i] * x[i]
      ab += h * x[i]
      bb += h
    }
    const det = aa * bb - ab * ab
    const da = (bb * ga - ab * gb) / det
    const db = (aa * gb - ab * ga) / det
    scale = Math.max(0.1, Math.min(5, scale - Math.max(-1, Math.min(1, da))))
    bias = Math.max(-8, Math.min(8, bias - Math.max(-1, Math.min(1, db))))
    if (Math.abs(da) + Math.abs(db) < 1e-6) break
  }
  return { scale, bias }
}

function fitCalibration(rows, predictions) {
  return Object.fromEntries(
    LABELS.map((label, idx) => [label, fitLabel(rows, predictions, label, idx)]),
  )
}

function applyCalibration(predictions, calibration) {
  return predictions.map((p) =>
    Object.fromEntries(
      LABELS.map((label) => {
        const { scale, bias } = calibration[label]
        return [label, sigmoid(scale * logit(p[label]) + bias)]
      }),
    ),
  )
}

function calibrateModel(model, calibration) {
  const hidden = model.b1.length
  const w2 = Float64Array.from(model.w2)
  const b2 = Float64Array.from(model.b2)
  LABELS.forEach((label, idx) => {
    const { scale, bias } = calibration[label]
    for (let i = 0; i < hidden; i++) w2[idx * hidden + i] *= scale
    b2[idx] = scale * b2[idx] + bias
  })
  return { ...model, w2, b2 }
}

function budgetThreshold(scores, rate) {
  const sorted = [...scores].sort((a, b) => b - a)
  const budget = Math.max(MIN_CLEAN_FP_BUDGET, Math.floor(sorted.length * rate))
  if (sorted.length <= budget) return 0.5
  return Math.max(0.5, Math.min(0.999, sorted[budget] + 1e-7))
}

function selectThresholds(rows, predictions, rates = {}) {
  const dialogueRate =
    typeof rates === 'number' ? rates : (rates.dialogue ?? DIALOGUE_CLEAN_FP_RATE)
  const narrationRate =
    typeof rates === 'number' ? rates : (rates.narration ?? NARRATION_CLEAN_FP_RATE)
  const clean = rows.flatMap((row, idx) => (row.isClean && row.context === undefined ? [idx] : []))
  const dialogue = budgetThreshold(
    clean.map((idx) => Math.max(...DOMAIN_LABELS.map((label) => predictions[idx][label]))),
    dialogueRate,
  )
  const narration = Math.max(
    dialogue,
    budgetThreshold(
      clean.map((idx) => Math.max(...DOMAIN_LABELS.map((label) => predictions[idx][label]))),
      narrationRate,
    ),
  )
  const body = Math.max(
    dialogue,
    budgetThreshold(
      clean.map((idx) => predictions[idx].body_tic),
      BODY_CLEAN_FP_RATE,
    ),
  )
  const thresholds = { spoken_slop: SPOKEN_SLOP_THRESHOLD }
  const narrationThresholds = {}
  for (const label of DOMAIN_LABELS) {
    thresholds[label] = label === 'body_tic' ? body : dialogue
    narrationThresholds[label] = label === 'body_tic' ? Math.max(narration, body) : narration
  }
  return { thresholds, narrationThresholds }
}

function measureMetrics(rows, predictions, cuts) {
  const byLabel = {}
  LABELS.forEach((label, idx) => {
    let tp = 0
    let fp = 0
    let fn = 0
    rows.forEach((row, at) => {
      const hit = predictions[at][label] >= cuts.thresholds[label]
      if (hit && row.y[idx]) tp++
      else if (hit) fp++
      else if (row.y[idx]) fn++
    })
    byLabel[label] = {
      tp,
      fp,
      fn,
      precision: tp / Math.max(1, tp + fp),
      recall: tp / Math.max(1, tp + fn),
      f1: (2 * tp) / Math.max(1, 2 * tp + fp + fn),
    }
  })
  const clean = rows.flatMap((row, idx) => (row.isClean ? [idx] : []))
  const hard = clean.filter((idx) => rows[idx].hardClean)
  const fpCount = (indices, thresholds) =>
    indices.filter((idx) =>
      DOMAIN_LABELS.some((label) => predictions[idx][label] >= thresholds[label]),
    ).length
  return {
    macroF1: LABELS.reduce((sum, label) => sum + byLabel[label].f1, 0) / LABELS.length,
    byLabel,
    cleanTotal: clean.length,
    cleanDialogueFp: fpCount(clean, cuts.thresholds),
    cleanNarrationFp: fpCount(clean, cuts.narrationThresholds),
    hardCleanTotal: hard.length,
    hardCleanFp: fpCount(hard, cuts.thresholds),
  }
}

export { applyCalibration, calibrateModel, fitCalibration, measureMetrics, selectThresholds }

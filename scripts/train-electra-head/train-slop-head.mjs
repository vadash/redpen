// Offline trainer for Track 6A (4th tiny JS head on frozen ELECTRA-small) and Track 6B (built-in prototype bank).
// Extracts 256d L2-normalized clause embeddings using the exact vendored quantized ELECTRA encoder,
// evaluates a regularized 2-layer GELU MLP via leak-free stratified grouped 5-fold cross-validation,
// trains the final SWA model on the full holdout-excluded dataset, quantizes weights to per-row int8,
// verifies quantized fidelity, and writes artifacts into 3rdparty/.

import { writeFileSync } from 'node:fs'
import process from 'node:process'
// biome-ignore lint/performance/noNamespaceImport: loadUdParser takes the transformers namespace object
import * as transformers from '@huggingface/transformers'
import { configureTransformers, loadTokenizer } from '../../src/cut/model.js'
import { loadUdParser } from '../../src/scorch/ud.js'
import {
  bytesToBase64,
  centerUnitVector,
  cosineSim,
  encodeUnitVectorInt8,
} from '../../src/scorch/ud-embeddings.js'
import { decodeSlopHead, unpackSlopHead } from '../../src/scorch/ud-slop-head.js'
import { LABELS, buildPrototypeSpecs, buildTrainingDataset, makePrng } from './dataset.mjs'

const numEnv = (name, fallback) => {
  const raw = process.env[name]
  if (raw === undefined || raw === '') return fallback
  const parsed = Number(raw)
  return Number.isFinite(parsed) ? parsed : fallback
}

const HIDDEN = Math.round(numEnv('SLOP_HIDDEN', 64))
const EPOCHS = Math.round(numEnv('SLOP_EPOCHS', 42))
const WARMUP_EPOCHS = Math.round(numEnv('SLOP_WARMUP', 3))
const SWA_EPOCHS = Math.round(numEnv('SLOP_SWA', 8))
const BATCH_SIZE = Math.round(numEnv('SLOP_BATCH', 48))
const LR = numEnv('SLOP_LR', 0.006)
const WEIGHT_DECAY = numEnv('SLOP_WD', 0.035)
const INPUT_NOISE = numEnv('SLOP_NOISE', 0.02)
const HIDDEN_DROPOUT = numEnv('SLOP_DROPOUT', 0.22)
const MIXUP_PROB = numEnv('SLOP_MIXUP', 0.2)
const POS_WEIGHT = numEnv('SLOP_POS_WEIGHT', 2.4)
const SPOKEN_POS_WEIGHT = numEnv('SLOP_SPOKEN_POS_WEIGHT', 2.8)
const CLEAN_WEIGHT = numEnv('SLOP_CLEAN_WEIGHT', 1.65)
const REAL_CLEAN_WEIGHT = numEnv('SLOP_REAL_CLEAN_WEIGHT', 0.85)
const CLEAN_FOCAL = numEnv('SLOP_CLEAN_FOCAL', 2.5)
const FOLDS = 5
const DRY_RUN = process.env.SLOP_DRY_RUN === '1'

const LABEL_POS_WEIGHTS = [POS_WEIGHT, POS_WEIGHT, POS_WEIGHT * 1.05, POS_WEIGHT, SPOKEN_POS_WEIGHT]

const LABEL_THRESHOLDS = {
  lawyermaxxing: 0.72,
  counting_bookkeeping: 0.72,
  meta_commentary: 0.76,
  body_tic: 0.74,
  spoken_slop: 0.84,
}

const gelu = (x) => 0.5 * x * (1 + Math.tanh(0.7978845608028654 * (x + 0.044715 * x * x * x)))

/**
 * Derivative of the tanh-approximation GELU activation.
 */
function geluGrad(x) {
  const c = 0.7978845608028654
  const inner = c * (x + 0.044715 * x * x * x)
  const th = Math.tanh(inner)
  const sech2 = 1 - th * th
  return 0.5 * (1 + th) + 0.5 * x * sech2 * c * (1 + 3 * 0.044715 * x * x)
}

const sigmoid = (x) => (x >= 0 ? 1 / (1 + Math.exp(-x)) : Math.exp(x) / (1 + Math.exp(x)))

/**
 * In-place Fisher-Yates shuffle using a deterministic PRNG.
 */
function shuffle(arr, rand) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1))
    const tmp = arr[i]
    arr[i] = arr[j]
    arr[j] = tmp
  }
}

/**
 * Primary stratification bucket for a labeled row, balancing domain, spoken register, and real vs synthetic clean prose.
 */
function bucketOf(row) {
  for (let i = 0; i < 4; i++) {
    if (row.y[i] === 1) return `${LABELS[i]}:${row.y[4] === 1 ? 'spoken' : 'narr'}`
  }
  return row.group.startsWith('real-hum-') ? 'clean:real' : 'clean:synth'
}

/**
 * Assign dataset rows into `k` stratified group folds so no template family crosses train/val.
 */
function makeStratifiedGroupFolds(rows, k, rand) {
  /** @type {Map<string, { group: string, bucket: string, indices: number[] }>} */
  const byGroup = new Map()
  rows.forEach((row, idx) => {
    const existing = byGroup.get(row.group)
    if (existing) {
      existing.indices.push(idx)
    } else {
      byGroup.set(row.group, { group: row.group, bucket: bucketOf(row), indices: [idx] })
    }
  })

  /** @type {Map<string, Array<{ group: string, indices: number[] }>>} */
  const byBucket = new Map()
  for (const entry of byGroup.values()) {
    const list = byBucket.get(entry.bucket)
    if (list) list.push(entry)
    else byBucket.set(entry.bucket, [entry])
  }

  /** @type {number[][]} */
  const folds = Array.from({ length: k }, () => [])
  for (const groups of byBucket.values()) {
    shuffle(groups, rand)
    groups.sort((a, b) => b.indices.length - a.indices.length)
    const sizes = new Int32Array(k)
    for (const grp of groups) {
      let bestFold = 0
      for (let f = 1; f < k; f++) {
        if (sizes[f] < sizes[bestFold]) bestFold = f
      }
      for (const idx of grp.indices) folds[bestFold].push(idx)
      sizes[bestFold] += grp.indices.length
    }
  }
  return folds
}

/**
 * Quantize a `[rows, cols]` Float64 weight matrix per row to int8 + per-row scale.
 */
function quantizeRows(mat, rows, cols) {
  const q = new Int8Array(rows * cols)
  const scales = new Array(rows)
  for (let r = 0; r < rows; r++) {
    const base = r * cols
    let maxAbs = 0
    for (let c = 0; c < cols; c++) {
      const a = Math.abs(mat[base + c])
      if (a > maxAbs) maxAbs = a
    }
    const scale = maxAbs > 1e-12 ? maxAbs / 127 : 1
    scales[r] = Number(scale.toPrecision(6))
    for (let c = 0; c < cols; c++) {
      q[base + c] = Math.max(-127, Math.min(127, Math.round(mat[base + c] / scale)))
    }
  }
  return {
    q: bytesToBase64(new Uint8Array(q.buffer, q.byteOffset, q.byteLength)),
    scales,
  }
}

/**
 * Forward pass through layer 1 of the MLP (deterministic inference path).
 */
function forwardHidden(vec, w1, b1, dim, z1, h1) {
  for (let i = 0; i < HIDDEN; i++) {
    let s = b1[i]
    const base = i * dim
    for (let d = 0; d < dim; d++) s += w1[base + d] * vec[d]
    z1[i] = s
    h1[i] = gelu(s)
  }
}

/**
 * Forward pass through the full MLP, returning per-label probabilities for one vector.
 */
function predictFloat64(vec, model, dim) {
  const z1 = new Float64Array(HIDDEN)
  const h1 = new Float64Array(HIDDEN)
  forwardHidden(vec, model.w1, model.b1, dim, z1, h1)
  /** @type {Record<string, number>} */
  const out = {}
  for (let l = 0; l < LABELS.length; l++) {
    let s = model.b2[l]
    const base = l * HIDDEN
    for (let i = 0; i < HIDDEN; i++) s += model.w2[base + i] * h1[i]
    out[LABELS[l]] = sigmoid(s)
  }
  return out
}

/**
 * Compute mean clean-aware BCE validation loss over `rows`.
 */
function evalValidationLoss(rows, model, dim) {
  const outDim = LABELS.length
  let loss = 0
  let weightSum = 0
  const z1 = new Float64Array(HIDDEN)
  const h1 = new Float64Array(HIDDEN)
  for (const row of rows) {
    forwardHidden(row.vec, model.w1, model.b1, dim, z1, h1)
    const w = row.isClean ? 1.25 : 1
    for (let l = 0; l < outDim; l++) {
      let s = model.b2[l]
      const base = l * HIDDEN
      for (let i = 0; i < HIDDEN; i++) s += model.w2[base + i] * h1[i]
      const p = Math.min(1 - 1e-7, Math.max(1e-7, sigmoid(s)))
      const y = row.y[l]
      loss -= w * (y * Math.log(p) + (1 - y) * Math.log(1 - p))
      weightSum += w
    }
  }
  return loss / Math.max(1, weightSum)
}

/**
 * Fill `xNoisy` with variance-matched uniform embedding noise for training regularization.
 */
function perturbInput(vec, xNoisy, dim, rand) {
  const uScale = INPUT_NOISE * 1.7320508
  if (uScale <= 0) {
    for (let d = 0; d < dim; d++) xNoisy[d] = vec[d]
    return
  }
  for (let d = 0; d < dim; d++) xNoisy[d] = vec[d] + (rand() * 2 - 1) * uScale
}

/**
 * Run layer 1 forward pass with inverted hidden dropout during training.
 */
function forwardHiddenDropout(xNoisy, w1, b1, dim, scratch, rand) {
  const { z1, h1, dropMask } = scratch
  const invKeep = HIDDEN_DROPOUT < 1 ? 1 / (1 - HIDDEN_DROPOUT) : 1
  for (let i = 0; i < HIDDEN; i++) {
    let s = b1[i]
    const base = i * dim
    for (let d = 0; d < dim; d++) s += w1[base + d] * xNoisy[d]
    z1[i] = s
    const keep = HIDDEN_DROPOUT > 0 && rand() < HIDDEN_DROPOUT ? 0 : invKeep
    dropMask[i] = keep
    h1[i] = gelu(s) * keep
  }
}

/**
 * Prepare training input vector and soft targets using spherical embedding mixup or input noise.
 */
function prepareSample(row, partner, scratch, dim, rand) {
  const { xNoisy, yEff } = scratch
  const uScale = INPUT_NOISE * 1.7320508
  if (partner) {
    const lam = 0.72 + rand() * 0.25
    let norm2 = 0
    for (let d = 0; d < dim; d++) {
      const n = uScale > 0 ? (rand() * 2 - 1) * uScale : 0
      const val = lam * row.vec[d] + (1 - lam) * partner.vec[d] + n
      xNoisy[d] = val
      norm2 += val * val
    }
    const invN = norm2 > 1e-12 ? 1 / Math.sqrt(norm2) : 1
    for (let d = 0; d < dim; d++) xNoisy[d] *= invN
    for (let l = 0; l < LABELS.length; l++) yEff[l] = lam * row.y[l] + (1 - lam) * partner.y[l]
    return row.isClean && partner.isClean ? Math.max(row.cleanBaseW, partner.cleanBaseW) : 0
  }
  perturbInput(row.vec, xNoisy, dim, rand)
  for (let l = 0; l < LABELS.length; l++) yEff[l] = row.y[l]
  return row.isClean ? row.cleanBaseW : 0
}

/**
 * Accumulate backprop gradients for one sample with spherical embedding mixup, input noise,
 * hidden dropout, per-label positive weighting, and hard-negative focal clean weighting.
 */
function accumulateSampleGrads(row, partner, params, grads, scratch, dim, bsz, rand) {
  const [w1, b1, w2, b2] = params
  const [gw1, gb1, gw2, gb2] = grads
  const { xNoisy, yEff, z1, h1, dropMask, dh1 } = scratch
  const cleanBaseW = prepareSample(row, partner, scratch, dim, rand)
  forwardHiddenDropout(xNoisy, w1, b1, dim, scratch, rand)

  dh1.fill(0)
  for (let l = 0; l < LABELS.length; l++) {
    let s = b2[l]
    const base = l * HIDDEN
    for (let i = 0; i < HIDDEN; i++) s += w2[base + i] * h1[i]
    const p = sigmoid(s)
    const t = yEff[l]
    const negW = cleanBaseW > 0 ? cleanBaseW * (1 + CLEAN_FOCAL * p * p) : 1
    const w = t >= 0.5 ? LABEL_POS_WEIGHTS[l] : negW
    const dl = (w * (p - t)) / bsz
    gb2[l] += dl
    for (let i = 0; i < HIDDEN; i++) {
      gw2[base + i] += dl * h1[i]
      dh1[i] += dl * w2[base + i]
    }
  }
  for (let i = 0; i < HIDDEN; i++) {
    const mask = dropMask[i]
    if (mask === 0) continue
    const dz = dh1[i] * mask * geluGrad(z1[i])
    gb1[i] += dz
    const base = i * dim
    for (let d = 0; d < dim; d++) gw1[base + d] += dz * xNoisy[d]
  }
}

/**
 * Apply one AdamW update step across parameter arrays.
 */
function applyAdamW(params, grads, m, v, decays, lr, step) {
  const b1Corr = 1 - 0.9 ** step
  const b2Corr = 1 - 0.999 ** step
  for (let pi = 0; pi < params.length; pi++) {
    const p = params[pi]
    const g = grads[pi]
    const mp = m[pi]
    const vp = v[pi]
    const wd = decays[pi]
    for (let i = 0; i < p.length; i++) {
      mp[i] = 0.9 * mp[i] + 0.1 * g[i]
      vp[i] = 0.999 * vp[i] + 0.001 * g[i] * g[i]
      p[i] -= lr * (mp[i] / b1Corr / (Math.sqrt(vp[i] / b2Corr) + 1e-8) + wd * p[i])
    }
  }
}

/**
 * Add current `params` into running SWA sum arrays.
 */
function accumulateSwa(swa, params) {
  for (let pi = 0; pi < params.length; pi++) {
    const dst = swa[pi]
    const src = params[pi]
    for (let i = 0; i < src.length; i++) dst[i] += src[i]
  }
}

/**
 * Convert accumulated SWA sum arrays into an averaged model snapshot.
 */
function finalizeSwa(swa, count) {
  const inv = 1 / Math.max(1, count)
  const scaled = swa.map((arr) => {
    const out = new Float64Array(arr.length)
    for (let i = 0; i < arr.length; i++) out[i] = arr[i] * inv
    return out
  })
  return { w1: scaled[0], b1: scaled[1], w2: scaled[2], b2: scaled[3] }
}

/**
 * Clone parameter tuple into a plain model snapshot object.
 */
function snapshotParams(params) {
  return {
    w1: Float64Array.from(params[0]),
    b1: Float64Array.from(params[1]),
    w2: Float64Array.from(params[2]),
    b2: Float64Array.from(params[3]),
  }
}

/**
 * Initialize MLP parameter arrays and optimizer state.
 */
function initMlpState(dim, seed) {
  const outDim = LABELS.length
  const rand = makePrng(seed)
  const w1 = new Float64Array(HIDDEN * dim)
  const b1 = new Float64Array(HIDDEN)
  const w2 = new Float64Array(outDim * HIDDEN)
  const b2 = new Float64Array(outDim)
  for (let i = 0; i < w1.length; i++) w1[i] = (rand() * 2 - 1) * Math.sqrt(2 / dim)
  for (let i = 0; i < w2.length; i++) w2[i] = (rand() * 2 - 1) * Math.sqrt(2 / HIDDEN)
  b2.fill(-0.9)
  const params = [w1, b1, w2, b2]
  return {
    rand,
    params,
    swa: params.map((p) => new Float64Array(p.length)),
    decays: [WEIGHT_DECAY, 0, WEIGHT_DECAY, 0],
    m: params.map((p) => new Float64Array(p.length)),
    v: params.map((p) => new Float64Array(p.length)),
    grads: params.map((p) => new Float64Array(p.length)),
    scratch: {
      xNoisy: new Float64Array(dim),
      yEff: new Float64Array(outDim),
      z1: new Float64Array(HIDDEN),
      h1: new Float64Array(HIDDEN),
      dropMask: new Float64Array(HIDDEN),
      dh1: new Float64Array(HIDDEN),
    },
  }
}

/**
 * Learning rate schedule with linear warmup followed by cosine annealing.
 */
function learningRateAt(epoch, totalEpochs) {
  if (WARMUP_EPOCHS > 0 && epoch < WARMUP_EPOCHS) {
    return LR * ((epoch + 1) / WARMUP_EPOCHS)
  }
  const progress = (epoch - WARMUP_EPOCHS) / Math.max(1, totalEpochs - WARMUP_EPOCHS)
  return LR * (0.05 + 0.95 * 0.5 * (1 + Math.cos(Math.PI * Math.min(1, progress))))
}

/**
 * Pick an optional spherical-mixup partner sample from `train` at probability `MIXUP_PROB`.
 */
function pickMixupPartner(train, indices, rand) {
  if (MIXUP_PROB <= 0 || rand() >= MIXUP_PROB) return null
  return train[indices[Math.floor(rand() * indices.length)]]
}

/**
 * Base negative weight for a clean clause (distinguishing curated hard negatives from bulk real fiction).
 */
function cleanBaseWeightFor(row, isClean) {
  if (!isClean) return 0
  return row.group.startsWith('real-hum-') ? REAL_CLEAN_WEIGHT : CLEAN_WEIGHT
}

/**
 * Train a regularized 2-layer GELU MLP `[dim -> hidden -> outDim]` with AdamW and tail SWA.
 */
function trainMlp(train, val, dim, { totalEpochs = EPOCHS, seed = 42 } = {}) {
  const state = initMlpState(dim, seed)
  const indices = train.map((_, idx) => idx)
  const swaStart = Math.max(0, totalEpochs - SWA_EPOCHS)
  let step = 0
  let swaCount = 0

  for (let epoch = 0; epoch < totalEpochs; epoch++) {
    shuffle(indices, state.rand)
    const lr = learningRateAt(epoch, totalEpochs)
    for (let start = 0; start < indices.length; start += BATCH_SIZE) {
      const end = Math.min(indices.length, start + BATCH_SIZE)
      for (const g of state.grads) g.fill(0)
      for (let bi = start; bi < end; bi++) {
        const partner = pickMixupPartner(train, indices, state.rand)
        accumulateSampleGrads(
          train[indices[bi]],
          partner,
          state.params,
          state.grads,
          state.scratch,
          dim,
          end - start,
          state.rand,
        )
      }
      step++
      applyAdamW(state.params, state.grads, state.m, state.v, state.decays, lr, step)
    }
    if (epoch >= swaStart) {
      accumulateSwa(state.swa, state.params)
      swaCount++
    }
  }
  const model = swaCount > 0 ? finalizeSwa(state.swa, swaCount) : snapshotParams(state.params)
  const valLoss = val && val.length > 0 ? evalValidationLoss(val, model, dim) : 0
  return { ...model, valLoss }
}

/**
 * Compute corpus mean embedding vector for isotropic mean-centering.
 */
function computeMeanVector(rows, dim) {
  const mean = new Float32Array(dim)
  for (const row of rows) {
    for (let d = 0; d < dim; d++) mean[d] += row.vec[d]
  }
  const inv = 1 / Math.max(1, rows.length)
  for (let d = 0; d < dim; d++) mean[d] *= inv
  return mean
}

/**
 * Serialize a trained model into the `slop-head.json` wire format.
 */
function serializeHead(model, meanVec, dim) {
  const w1q = quantizeRows(model.w1, HIDDEN, dim)
  const w2q = quantizeRows(model.w2, LABELS.length, HIDDEN)
  return {
    version: 1,
    dim,
    hidden: HIDDEN,
    labels: LABELS,
    mean: Array.from(meanVec, (v) => Number(v.toPrecision(5))),
    w1_q: w1q.q,
    w1_scale: w1q.scales,
    b1: Array.from(model.b1, (v) => Number(v.toPrecision(6))),
    w2_q: w2q.q,
    w2_scale: w2q.scales,
    b2: Array.from(model.b2, (v) => Number(v.toPrecision(6))),
    thresholds: { ...LABEL_THRESHOLDS },
  }
}

/**
 * Evaluate one label on out-of-fold validation predictions.
 */
function reportLabelMetric(rows, preds, labelIdx) {
  const name = LABELS[labelIdx]
  const thr = LABEL_THRESHOLDS[name] ?? 0.72
  let tp = 0
  let fp = 0
  let fn = 0
  rows.forEach((row, idx) => {
    const pred = preds[idx][name] >= thr ? 1 : 0
    const truth = row.y[labelIdx]
    if (pred === 1 && truth === 1) tp++
    else if (pred === 1 && truth === 0) fp++
    else if (pred === 0 && truth === 1) fn++
  })
  const prec = tp + fp > 0 ? tp / (tp + fp) : 1
  const rec = tp + fn > 0 ? tp / (tp + fn) : 1
  const f1 = prec + rec > 0 ? (2 * prec * rec) / (prec + rec) : 0
  console.log(
    `  ${name.padEnd(22)} @${thr.toFixed(2)}  P=${(prec * 100).toFixed(1)}%  R=${(rec * 100).toFixed(1)}%  F1=${(f1 * 100).toFixed(1)}%  (tp=${tp} fp=${fp} fn=${fn})`,
  )
  return f1
}

/**
 * Report out-of-fold quantized grouped CV metrics across every row in the dataset.
 */
function reportOutOfFoldMetrics(rows, preds) {
  console.log('\nGrouped 5-fold OOF metrics (unseen template families, quantized int8 head):')
  let macroF1 = 0
  for (let l = 0; l < LABELS.length; l++) macroF1 += reportLabelMetric(rows, preds, l)
  macroF1 /= LABELS.length

  let cleanTotal = 0
  let cleanFpDial = 0
  let cleanFpNarr = 0
  rows.forEach((row, idx) => {
    if (!row.isClean) return
    cleanTotal++
    const p = preds[idx]
    if (
      p.lawyermaxxing >= 0.72 ||
      p.counting_bookkeeping >= 0.72 ||
      p.meta_commentary >= 0.76 ||
      p.body_tic >= 0.74
    ) {
      cleanFpDial++
    }
    if (
      p.lawyermaxxing >= 0.84 ||
      p.counting_bookkeeping >= 0.84 ||
      p.meta_commentary >= 0.86 ||
      p.body_tic >= 0.91
    ) {
      cleanFpNarr++
    }
  })
  console.log(
    `  Macro F1: ${(macroF1 * 100).toFixed(2)}% | Clean FP (dial thr): ${cleanFpDial}/${cleanTotal} (${((cleanFpDial / Math.max(1, cleanTotal)) * 100).toFixed(2)}%) | Clean FP (narr thr): ${cleanFpNarr}/${cleanTotal} (${((cleanFpNarr / Math.max(1, cleanTotal)) * 100).toFixed(2)}%)`,
  )
}

/**
 * Evaluate contrastive prototype margin separation on centered dataset rows and audit self-margins.
 */
function reportPrototypeMargins(rows, posVecs, negVecs, specs) {
  let posHits = 0
  let cleanFps = 0
  let cleanMaxMargin = -1
  let posTotal = 0
  let cleanTotal = 0
  for (const row of rows) {
    const maxPos = Math.max(...posVecs.map((pv) => cosineSim(row.vec, pv)))
    const maxNeg = Math.max(...negVecs.map((nv) => cosineSim(row.vec, nv)))
    const margin = maxPos - maxNeg
    const hit = margin >= 0.14 && maxPos >= 0.52
    if (row.isClean) {
      cleanTotal++
      if (hit) cleanFps++
      if (margin > cleanMaxMargin) cleanMaxMargin = margin
    } else {
      posTotal++
      if (hit) posHits++
    }
  }
  const weakPos = specs.positive.filter((_, idx) => {
    const maxNeg = Math.max(...negVecs.map((nv) => cosineSim(posVecs[idx], nv)))
    return 1 - maxNeg < 0.25
  })
  console.log(
    `Prototype margin audit (@ sim>=0.52, margin>=0.14): pos=${posHits}/${posTotal} (${((posHits / Math.max(1, posTotal)) * 100).toFixed(1)}%), cleanFP=${cleanFps}/${cleanTotal} (${((cleanFps / Math.max(1, cleanTotal)) * 100).toFixed(2)}%, maxCleanMargin=${cleanMaxMargin.toFixed(3)}, lowMarginProtos=${weakPos.length})`,
  )
}

/**
 * Run stratified grouped K-fold CV and return out-of-fold quantized predictions.
 */
function runGroupedCv(embedded, dim) {
  const folds = makeStratifiedGroupFolds(embedded, FOLDS, makePrng(999))
  /** @type {Array<Record<string, number>>} */
  const oofPreds = new Array(embedded.length)
  let lossSum = 0

  for (let f = 0; f < FOLDS; f++) {
    const valSet = new Set(folds[f])
    const rawTrain = embedded.filter((_, idx) => !valSet.has(idx))
    const rawVal = embedded.filter((_, idx) => valSet.has(idx))
    const meanVec = computeMeanVector(rawTrain, dim)
    const train = rawTrain.map((row) => ({ ...row, vec: centerUnitVector(row.vec, meanVec) }))
    const val = rawVal.map((row) => ({ ...row, vec: centerUnitVector(row.vec, meanVec) }))

    const trained = trainMlp(train, val, dim, { totalEpochs: EPOCHS, seed: 42 + f * 17 })
    lossSum += trained.valLoss

    const unpacked = unpackSlopHead(serializeHead(trained, meanVec, dim))
    for (const idx of folds[f]) {
      oofPreds[idx] = decodeSlopHead(embedded[idx].vec, unpacked)
    }
  }
  console.log(`Grouped ${FOLDS}-fold CV mean val BCE: ${(lossSum / FOLDS).toFixed(4)}`)
  return oofPreds
}

/**
 * Verify max probability divergence introduced by int8 row quantization.
 */
function measureQuantDrift(centeredRows, rawRows, floatModel, unpackedHead, dim) {
  let maxDrift = 0
  for (let i = 0; i < rawRows.length; i++) {
    const fp = predictFloat64(centeredRows[i].vec, floatModel, dim)
    const qp = decodeSlopHead(rawRows[i].vec, unpackedHead)
    for (const label of LABELS) {
      const diff = Math.abs(fp[label] - qp[label])
      if (diff > maxDrift) maxDrift = diff
    }
  }
  return maxDrift
}

async function main() {
  console.log(
    `Config: hidden=${HIDDEN} epochs=${EPOCHS} warmup=${WARMUP_EPOCHS} swa=${SWA_EPOCHS} lr=${LR} wd=${WEIGHT_DECAY} noise=${INPUT_NOISE} dropout=${HIDDEN_DROPOUT} mixup=${MIXUP_PROB} posWeight=${POS_WEIGHT}/${SPOKEN_POS_WEIGHT} cleanWeight=${CLEAN_WEIGHT}/${REAL_CLEAN_WEIGHT} cleanFocal=${CLEAN_FOCAL}`,
  )
  console.log('Loading vendored ELECTRA-small UD encoder...')
  configureTransformers(transformers)
  const tokenizer = await loadTokenizer(transformers)
  const udParse = await loadUdParser(transformers, tokenizer)
  if (!udParse.embed) throw new Error('udParse.embed missing')

  const { rows, leakedFiltered } = buildTrainingDataset()
  const cleanCount = rows.filter((r) => r.y.every((v) => v === 0)).length
  console.log(
    `Dataset built: ${rows.length} unique clauses (${rows.length - cleanCount} positive, ${cleanCount} clean, ${leakedFiltered} holdout overlaps excluded)`,
  )

  const started = performance.now()
  const vectors = await udParse.embed(rows.map((r) => r.text))
  const dim = vectors[0].length
  console.log(
    `Embedded ${rows.length} clauses (${dim}d) in ${((performance.now() - started) / 1000).toFixed(1)}s`,
  )

  const embedded = rows
    .map((row, idx) => {
      const isClean = row.y.every((v) => v === 0)
      return { ...row, isClean, cleanBaseW: cleanBaseWeightFor(row, isClean), vec: vectors[idx] }
    })
    .filter((row) => row.vec.length === dim)

  const oofPreds = runGroupedCv(embedded, dim)
  reportOutOfFoldMetrics(embedded, oofPreds)

  if (DRY_RUN) {
    console.log('\nDry run complete; skipping artifact writes.')
    return
  }

  const fullMean = computeMeanVector(embedded, dim)
  const fullCentered = embedded.map((row) => ({ ...row, vec: centerUnitVector(row.vec, fullMean) }))
  console.log(
    `\nTraining final SWA model (${dim} -> ${HIDDEN} -> ${LABELS.length}) on ${fullCentered.length} clauses for ${EPOCHS} epochs (swa=${SWA_EPOCHS})...`,
  )
  const finalModel = trainMlp(fullCentered, null, dim, { totalEpochs: EPOCHS, seed: 2026 })
  const serializedHead = serializeHead(finalModel, fullMean, dim)
  const unpackedHead = unpackSlopHead(serializedHead)
  const maxDrift = measureQuantDrift(fullCentered, embedded, finalModel, unpackedHead, dim)

  const headOutUrl = new URL(
    '../../3rdparty/redpen-ud-electra-small-q8/slop-head.json',
    import.meta.url,
  )
  const headJson = JSON.stringify(serializedHead)
  writeFileSync(headOutUrl, headJson)
  console.log(
    `Wrote slop-head.json (${(headJson.length / 1024).toFixed(1)} KB; max int8 prob drift=${maxDrift.toFixed(4)})`,
  )

  console.log('\nEmbedding built-in prototype bank...')
  const specs = buildPrototypeSpecs()
  const posVecs = (await udParse.embed(specs.positive.map((p) => p.text))).map((v) =>
    centerUnitVector(v, fullMean),
  )
  const negVecs = (await udParse.embed(specs.negative.map((n) => n.text))).map((v) =>
    centerUnitVector(v, fullMean),
  )
  const serializedBank = {
    version: 1,
    dim,
    mean: serializedHead.mean,
    positive: specs.positive.map((p, idx) => ({
      id: p.id,
      pack: p.pack,
      vector: encodeUnitVectorInt8(posVecs[idx]),
    })),
    negative: specs.negative.map((n, idx) => ({
      id: n.id,
      vector: encodeUnitVectorInt8(negVecs[idx]),
    })),
  }
  const protoOutUrl = new URL(
    '../../3rdparty/redpen-ud-electra-small-q8/prototypes.json',
    import.meta.url,
  )
  const protoJson = JSON.stringify(serializedBank)
  writeFileSync(protoOutUrl, protoJson)
  console.log(
    `Wrote prototypes.json (${(protoJson.length / 1024).toFixed(1)} KB; ${serializedBank.positive.length} positive, ${serializedBank.negative.length} negative)`,
  )

  reportPrototypeMargins(fullCentered, posVecs, negVecs, specs)
}

await main()

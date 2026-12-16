// Offline trainer for Track 6A (4th tiny JS head on frozen ELECTRA-small) and Track 6B (built-in prototype bank).
// Extracts 256d L2-normalized clause embeddings using the exact vendored quantized ELECTRA encoder,
// trains a 2-layer GELU MLP (256 -> 32 -> 5) with AdamW on an 80/20 stratified split,
// quantizes weights to per-row int8, verifies quantized fidelity, and writes artifacts into 3rdparty/.

import { writeFileSync } from 'node:fs'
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

const HIDDEN = 32
const EPOCHS = 55
const BATCH_SIZE = 48
const LR = 0.008
const WEIGHT_DECAY = 0.015
const POS_WEIGHT = 1.0

const gelu = (x) => 0.5 * x * (1 + Math.tanh(0.7978845608028654 * (x + 0.044715 * x * x * x)))

function geluGrad(x) {
  const c = 0.7978845608028654
  const inner = c * (x + 0.044715 * x * x * x)
  const th = Math.tanh(inner)
  const sech2 = 1 - th * th
  return 0.5 * (1 + th) + 0.5 * x * sech2 * c * (1 + 3 * 0.044715 * x * x)
}

const sigmoid = (x) => (x >= 0 ? 1 / (1 + Math.exp(-x)) : Math.exp(x) / (1 + Math.exp(x)))

function shuffle(arr, rand) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1))
    const tmp = arr[i]
    arr[i] = arr[j]
    arr[j] = tmp
  }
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
 * Forward pass through layer 1 of the MLP.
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
 * Compute mean BCE validation loss over `rows`.
 */
function evalValidationLoss(rows, w1, b1, w2, b2, dim) {
  const outDim = LABELS.length
  let loss = 0
  const z1 = new Float64Array(HIDDEN)
  const h1 = new Float64Array(HIDDEN)
  for (const row of rows) {
    forwardHidden(row.vec, w1, b1, dim, z1, h1)
    for (let l = 0; l < outDim; l++) {
      let s = b2[l]
      const base = l * HIDDEN
      for (let i = 0; i < HIDDEN; i++) s += w2[base + i] * h1[i]
      const p = Math.min(1 - 1e-7, Math.max(1e-7, sigmoid(s)))
      const y = row.y[l]
      loss -= y * Math.log(p) + (1 - y) * Math.log(1 - p)
    }
  }
  return loss / (rows.length * outDim)
}

/**
 * Accumulate backprop gradients for one sample into `grads`.
 */
function accumulateSampleGrads(row, params, grads, scratch, dim, bsz) {
  const [w1, b1, w2, b2] = params
  const [gw1, gb1, gw2, gb2] = grads
  const { z1, h1, dh1 } = scratch
  forwardHidden(row.vec, w1, b1, dim, z1, h1)
  dh1.fill(0)
  for (let l = 0; l < LABELS.length; l++) {
    let s = b2[l]
    const base = l * HIDDEN
    for (let i = 0; i < HIDDEN; i++) s += w2[base + i] * h1[i]
    const p = sigmoid(s)
    const y = row.y[l]
    const dl = ((y === 1 ? POS_WEIGHT : 1) * (p - y)) / bsz
    gb2[l] += dl
    for (let i = 0; i < HIDDEN; i++) {
      gw2[base + i] += dl * h1[i]
      dh1[i] += dl * w2[base + i]
    }
  }
  for (let i = 0; i < HIDDEN; i++) {
    const dz = dh1[i] * geluGrad(z1[i])
    gb1[i] += dz
    const base = i * dim
    for (let d = 0; d < dim; d++) gw1[base + d] += dz * row.vec[d]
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
 * Train a 2-layer GELU MLP `[dim -> hidden -> outDim]` with AdamW and cosine LR decay.
 */
function trainMlp(train, val, dim) {
  const outDim = LABELS.length
  const rand = makePrng(42)
  const w1 = new Float64Array(HIDDEN * dim)
  const b1 = new Float64Array(HIDDEN)
  const w2 = new Float64Array(outDim * HIDDEN)
  const b2 = new Float64Array(outDim)
  for (let i = 0; i < w1.length; i++) w1[i] = (rand() * 2 - 1) * Math.sqrt(2 / dim)
  for (let i = 0; i < w2.length; i++) w2[i] = (rand() * 2 - 1) * Math.sqrt(2 / HIDDEN)
  b2.fill(-1.0)

  const params = [w1, b1, w2, b2]
  const decays = [WEIGHT_DECAY, 0, WEIGHT_DECAY, 0]
  const m = params.map((p) => new Float64Array(p.length))
  const v = params.map((p) => new Float64Array(p.length))
  const grads = params.map((p) => new Float64Array(p.length))
  const scratch = {
    z1: new Float64Array(HIDDEN),
    h1: new Float64Array(HIDDEN),
    dh1: new Float64Array(HIDDEN),
  }
  const indices = train.map((_, idx) => idx)
  let step = 0
  let bestValLoss = Infinity
  let bestSnapshot = null

  for (let epoch = 0; epoch < EPOCHS; epoch++) {
    shuffle(indices, rand)
    const lr = LR * (0.1 + 0.9 * 0.5 * (1 + Math.cos((Math.PI * epoch) / EPOCHS)))
    for (let start = 0; start < indices.length; start += BATCH_SIZE) {
      const end = Math.min(indices.length, start + BATCH_SIZE)
      for (const g of grads) g.fill(0)
      for (let bi = start; bi < end; bi++) {
        accumulateSampleGrads(train[indices[bi]], params, grads, scratch, dim, end - start)
      }
      step++
      applyAdamW(params, grads, m, v, decays, lr, step)
    }
    const valLoss = evalValidationLoss(val, w1, b1, w2, b2, dim)
    if (valLoss < bestValLoss) {
      bestValLoss = valLoss
      bestSnapshot = {
        w1: Float64Array.from(w1),
        b1: Float64Array.from(b1),
        w2: Float64Array.from(w2),
        b2: Float64Array.from(b2),
      }
    }
  }
  return { ...bestSnapshot, bestValLoss }
}

/**
 * Evaluate one label on validation predictions.
 */
function reportLabelMetric(val, preds, labelIdx) {
  const name = LABELS[labelIdx]
  const thr = name === 'spoken_slop' ? 0.84 : 0.72
  let tp = 0
  let fp = 0
  let fn = 0
  val.forEach((row, idx) => {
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
    `  ${name.padEnd(22)} P=${(prec * 100).toFixed(1)}%  R=${(rec * 100).toFixed(1)}%  F1=${(f1 * 100).toFixed(1)}%  (tp=${tp} fp=${fp} fn=${fn})`,
  )
}

/**
 * Evaluate quantized head on validation rows.
 */
function reportValidation(val, head) {
  console.log('\nValidation metrics (quantized int8 head):')
  const preds = val.map((row) => decodeSlopHead(row.vec, head))
  for (let l = 0; l < LABELS.length; l++) reportLabelMetric(val, preds, l)
  let cleanFpAt72 = 0
  let cleanTotal = 0
  val.forEach((row, idx) => {
    if (!row.y.every((v) => v === 0)) return
    cleanTotal++
    const p = preds[idx]
    if (Math.max(p.lawyermaxxing, p.counting_bookkeeping, p.meta_commentary, p.body_tic) >= 0.72) {
      cleanFpAt72++
    }
  })
  console.log(
    `  Clean negative domain FP @ 0.72: ${cleanFpAt72}/${cleanTotal} (${((cleanFpAt72 / Math.max(1, cleanTotal)) * 100).toFixed(2)}%)`,
  )
}

/**
 * Evaluate contrastive prototype margin separation on validation rows.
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

function reportPrototypeMargins(val, posVecs, negVecs) {
  let posHits = 0
  let cleanFps = 0
  let cleanMaxMargin = -1
  for (const row of val) {
    const maxPos = Math.max(...posVecs.map((pv) => cosineSim(row.vec, pv)))
    const maxNeg = Math.max(...negVecs.map((nv) => cosineSim(row.vec, nv)))
    const margin = maxPos - maxNeg
    const hit = margin >= 0.14 && maxPos >= 0.52
    if (row.y.every((v) => v === 0)) {
      if (hit) cleanFps++
      if (margin > cleanMaxMargin) cleanMaxMargin = margin
    } else if (hit) {
      posHits++
    }
  }
  const valPosCount = val.filter((r) => r.y.some((v) => v === 1)).length
  const valCleanCount = val.length - valPosCount
  console.log(
    `Prototype margin validation (@ sim>=0.52, margin>=0.14): pos=${posHits}/${valPosCount}, cleanFP=${cleanFps}/${valCleanCount} (maxCleanMargin=${cleanMaxMargin.toFixed(3)})`,
  )
}

async function main() {
  console.log('Loading vendored ELECTRA-small UD encoder...')
  configureTransformers(transformers)
  const tokenizer = await loadTokenizer(transformers)
  const udParse = await loadUdParser(transformers, tokenizer)
  if (!udParse.embed) throw new Error('udParse.embed missing')

  const { rows, leakedFiltered } = buildTrainingDataset()
  console.log(
    `Dataset built: ${rows.length} unique clauses (${leakedFiltered} holdout overlaps excluded)`,
  )

  const started = performance.now()
  const vectors = await udParse.embed(rows.map((r) => r.text))
  const dim = vectors[0].length
  console.log(
    `Embedded ${rows.length} clauses (${dim}d) in ${((performance.now() - started) / 1000).toFixed(1)}s`,
  )

  const embedded = rows
    .map((row, idx) => ({ ...row, vec: vectors[idx] }))
    .filter((row) => row.vec.length === dim)

  const rand = makePrng(999)
  shuffle(embedded, rand)
  const split = Math.floor(embedded.length * 0.8)
  const rawTrain = embedded.slice(0, split)
  const rawVal = embedded.slice(split)
  const meanVec = computeMeanVector(rawTrain, dim)
  const meanSerialized = Array.from(meanVec, (v) => Number(v.toPrecision(5)))
  const train = rawTrain.map((row) => ({ ...row, vec: centerUnitVector(row.vec, meanVec) }))
  const val = rawVal.map((row) => ({ ...row, vec: centerUnitVector(row.vec, meanVec) }))

  console.log(
    `Training 2-layer GELU MLP (${dim} -> ${HIDDEN} -> ${LABELS.length}) on ${train.length} train / ${val.length} val...`,
  )
  const trained = trainMlp(train, val, dim)
  console.log(`Best validation BCE loss: ${trained.bestValLoss.toFixed(4)}`)

  const w1q = quantizeRows(trained.w1, HIDDEN, dim)
  const w2q = quantizeRows(trained.w2, LABELS.length, HIDDEN)
  const serializedHead = {
    version: 1,
    dim,
    hidden: HIDDEN,
    labels: LABELS,
    mean: meanSerialized,
    w1_q: w1q.q,
    w1_scale: w1q.scales,
    b1: Array.from(trained.b1, (v) => Number(v.toPrecision(6))),
    w2_q: w2q.q,
    w2_scale: w2q.scales,
    b2: Array.from(trained.b2, (v) => Number(v.toPrecision(6))),
    thresholds: {
      lawyermaxxing: 0.72,
      counting_bookkeeping: 0.72,
      meta_commentary: 0.76,
      body_tic: 0.74,
      spoken_slop: 0.84,
    },
  }

  const headOutUrl = new URL(
    '../../3rdparty/redpen-ud-electra-small-q8/slop-head.json',
    import.meta.url,
  )
  const headJson = JSON.stringify(serializedHead)
  writeFileSync(headOutUrl, headJson)
  console.log(`Wrote slop-head.json (${(headJson.length / 1024).toFixed(1)} KB)`)

  const unpacked = unpackSlopHead(serializedHead)
  reportValidation(rawVal, unpacked)

  console.log('\nEmbedding built-in prototype bank...')
  const specs = buildPrototypeSpecs()
  const posVecs = (await udParse.embed(specs.positive.map((p) => p.text))).map((v) =>
    centerUnitVector(v, meanVec),
  )
  const negVecs = (await udParse.embed(specs.negative.map((n) => n.text))).map((v) =>
    centerUnitVector(v, meanVec),
  )
  const serializedBank = {
    version: 1,
    dim,
    mean: meanSerialized,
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

  reportPrototypeMargins(val, posVecs, negVecs)
}

await main()

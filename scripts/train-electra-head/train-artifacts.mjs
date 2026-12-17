// Calibration is folded into output weights before quantization; pruning audits the shipped int8 vectors.
import {
  bytesToBase64,
  centerUnitVector,
  cosineSim,
  decodeUnitVectorInt8,
  encodeUnitVectorInt8,
} from '../../src/scorch/ud-embeddings.js'
import { decodeSlopHead, unpackSlopHead } from '../../src/scorch/ud-slop-head.js'
import { LABELS, buildPrototypeSpecs } from './dataset.mjs'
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

function serializeHead(model, mean, dim, cuts, calibration) {
  const hidden = model.b1.length
  const w1 = quantizeRows(model.w1, hidden, dim)
  const w2 = quantizeRows(model.w2, LABELS.length, hidden)
  return {
    version: 2,
    dim,
    hidden,
    labels: LABELS,
    mean: Array.from(mean, (v) => Number(v.toPrecision(7))),
    w1_q: w1.q,
    w1_scale: w1.scales,
    b1: Array.from(model.b1, (v) => Number(v.toPrecision(7))),
    w2_q: w2.q,
    w2_scale: w2.scales,
    b2: Array.from(model.b2, (v) => Number(v.toPrecision(7))),
    ...cuts,
    calibration,
  }
}

function maxSimilarity(vec, bank) {
  let max = -1
  for (const other of bank) max = Math.max(max, cosineSim(vec, other))
  return max
}

function prunePrototypes(rows, positive, negative, specs) {
  const clean = rows.filter((row) => row.isClean && row.context === undefined)
  const cleanNeg = clean.map((row) => maxSimilarity(row.vec, negative))
  const retained = []
  const removed = []
  positive.forEach((vec, idx) => {
    const overlap = maxSimilarity(vec, negative)
    let cleanHits = 0
    clean.forEach((row, at) => {
      const sim = cosineSim(row.vec, vec)
      if (sim >= 0.52 && sim - cleanNeg[at] >= 0.14) cleanHits++
    })
    if (1 - overlap < 0.25 || cleanHits > 1) removed.push({ id: specs[idx].id, overlap, cleanHits })
    else retained.push(idx)
  })
  return { retained, removed }
}

async function buildPrototypeArtifact(udParse, rows, mean) {
  const specs = buildPrototypeSpecs()
  const vectors = await udParse.embed([
    ...specs.positive.map((p) => p.text),
    ...specs.negative.map((p) => p.text),
  ])
  const encoded = vectors.map((vec) => encodeUnitVectorInt8(centerUnitVector(vec, mean)))
  const quantized = encoded.map(decodeUnitVectorInt8)
  if (quantized.some((vec) => !vec)) throw new Error('Invalid prototype embedding')
  const positive = quantized.slice(0, specs.positive.length)
  const negative = quantized.slice(specs.positive.length)
  const centered = rows.map((row) => ({ ...row, vec: centerUnitVector(row.vec, mean) }))
  const audit = prunePrototypes(centered, positive, negative, specs.positive)
  const bank = {
    version: 1,
    dim: mean.length,
    mean: Array.from(mean),
    positive: audit.retained.map((idx) => ({
      id: specs.positive[idx].id,
      pack: specs.positive[idx].pack,
      vector: encoded[idx],
    })),
    negative: specs.negative.map((p, idx) => ({
      id: p.id,
      vector: encoded[specs.positive.length + idx],
    })),
  }
  return { bank, audit }
}

function measureQuantDrift(rows, model, mean, serialized, predictFloat64) {
  const head = unpackSlopHead(serialized)
  let maxDrift = 0
  for (const row of rows) {
    const fp = predictFloat64(centerUnitVector(row.vec, mean), model, mean.length)
    const qp = decodeSlopHead(row.vec, head)
    for (const label of LABELS) maxDrift = Math.max(maxDrift, Math.abs(fp[label] - qp[label]))
  }
  return maxDrift
}

export { buildPrototypeArtifact, measureQuantDrift, prunePrototypes, serializeHead }

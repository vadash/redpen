// @ts-strict

// Pure-JS 4th classification head on frozen ELECTRA-small word embeddings.
// Decodes multi-label clause domain probabilities [lawyermaxxing, counting_bookkeeping,
// meta_commentary, body_tic, spoken_slop] from an L2-normalized 256d clause vector.

/** @typedef {import('../core/types.js').FramePacks} FramePacks */
/** @typedef {import('../core/types.js').SlopHeadProbs} SlopHeadProbs */
/** @typedef {import('../scorch/dialogue-priors.js').DialoguePriorHit} DialoguePriorHit */

import { base64ToBytes, centerUnitVector } from './ud-embeddings.js'

/**
 * @typedef {{
 *   version: number,
 *   dim: number,
 *   hidden: number,
 *   labels: readonly string[],
 *   mean?: number[],
 *   w1_q: string,
 *   w1_scale: number[],
 *   b1: number[],
 *   w2_q: string,
 *   w2_scale: number[],
 *   b2: number[],
 *   thresholds?: Record<string, number>,
 * }} SerializedSlopHead
 */

/**
 * @typedef {{
 *   dim: number,
 *   hidden: number,
 *   labels: readonly string[],
 *   mean: Float32Array | null,
 *   w1: Float32Array,
 *   b1: Float32Array,
 *   w2: Float32Array,
 *   b2: Float32Array,
 *   thresholds: Record<string, number>,
 * }} DecodedSlopHead
 */

const SLOP_HEAD_SPEC = new URL(
  '../../3rdparty/redpen-ud-electra-small-q8/slop-head.json',
  import.meta.url,
).href

/** @type {Record<string, number>} */
const DEFAULT_DIALOGUE_THRESHOLDS = {
  lawyermaxxing: 0.72,
  counting_bookkeeping: 0.72,
  meta_commentary: 0.76,
  body_tic: 0.74,
  spoken_slop: 0.84,
}

/** @type {Record<string, number>} */
const DEFAULT_NARRATION_THRESHOLDS = {
  lawyermaxxing: 0.84,
  counting_bookkeeping: 0.84,
  meta_commentary: 0.86,
  body_tic: 0.91,
}

/** @type {Promise<DecodedSlopHead | null> | null} */
let headPromise = null

/**
 * @param {number} x
 * @returns {number}
 */
const gelu = (x) => 0.5 * x * (1 + Math.tanh(0.7978845608028654 * (x + 0.044715 * x * x * x)))

/**
 * @param {number} x
 * @returns {number}
 */
const sigmoid = (x) => (x >= 0 ? 1 / (1 + Math.exp(-x)) : Math.exp(x) / (1 + Math.exp(x)))

/**
 * Decode base64 int8 matrix bytes into a signed Int8Array view.
 * @param {string} b64
 * @returns {Int8Array}
 */
function decodeBase64Int8(b64) {
  const bytes = base64ToBytes(b64)
  if (!bytes) return new Int8Array(0)
  return new Int8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
}

/**
 * Dequantize a row-scaled int8 matrix `[rows, cols]` into a flat Float32Array.
 * @param {string} b64
 * @param {readonly number[]} scales
 * @param {number} rows
 * @param {number} cols
 * @returns {Float32Array}
 */
function dequantizeRows(b64, scales, rows, cols) {
  const q = decodeBase64Int8(b64)
  const out = new Float32Array(rows * cols)
  for (let r = 0; r < rows; r++) {
    const scale = scales[r] ?? 0
    const base = r * cols
    for (let c = 0; c < cols; c++) out[base + c] = q[base + c] * scale
  }
  return out
}

/**
 * Unpack serialized quantized head JSON into Float32 matrices ready for fast dot products.
 * @param {SerializedSlopHead} raw
 * @returns {DecodedSlopHead}
 */
function unpackSlopHead(raw) {
  return {
    dim: raw.dim,
    hidden: raw.hidden,
    labels: raw.labels,
    mean:
      Array.isArray(raw.mean) && raw.mean.length === raw.dim ? Float32Array.from(raw.mean) : null,
    w1: dequantizeRows(raw.w1_q, raw.w1_scale, raw.hidden, raw.dim),
    b1: Float32Array.from(raw.b1),
    w2: dequantizeRows(raw.w2_q, raw.w2_scale, raw.labels.length, raw.hidden),
    b2: Float32Array.from(raw.b2),
    thresholds: { ...DEFAULT_DIALOGUE_THRESHOLDS, ...(raw.thresholds ?? {}) },
  }
}

/**
 * Load the optional 4th ELECTRA head cross-environment; caches the unpacked result.
 * Returns null if the optional head asset is absent so partial environments degrade safely.
 * @returns {Promise<DecodedSlopHead | null>}
 */
function loadSlopHead() {
  if (headPromise) return headPromise
  headPromise = (async () => {
    try {
      /** @type {SerializedSlopHead} */
      let raw
      if (SLOP_HEAD_SPEC.startsWith('file:')) {
        const fsSpec = 'node:fs/promises'
        const { readFile } = await import(fsSpec)
        raw = JSON.parse(await readFile(new URL(SLOP_HEAD_SPEC), 'utf8'))
      } else {
        const response = await fetch(SLOP_HEAD_SPEC)
        if (!response.ok) return null
        raw = await response.json()
      }
      if (!raw || !Array.isArray(raw.labels) || typeof raw.w1_q !== 'string') return null
      return unpackSlopHead(raw)
    } catch {
      return null
    }
  })()
  return headPromise
}

/**
 * Run the 2-layer GELU MLP slop head on one L2-normalized clause embedding vector.
 * @param {Float32Array} vec
 * @param {DecodedSlopHead} head
 * @returns {SlopHeadProbs}
 */
function decodeSlopHead(vec, head) {
  const { dim, hidden, labels, mean, w1, b1, w2, b2 } = head
  const input = centerUnitVector(vec, mean)
  const h = new Float32Array(hidden)
  for (let i = 0; i < hidden; i++) {
    let sum = b1[i]
    const base = i * dim
    for (let d = 0; d < dim; d++) sum += w1[base + d] * input[d]
    h[i] = gelu(sum)
  }
  /** @type {Record<string, number>} */
  const out = {
    lawyermaxxing: 0,
    counting_bookkeeping: 0,
    meta_commentary: 0,
    body_tic: 0,
    spoken_slop: 0,
  }
  for (let l = 0; l < labels.length; l++) {
    let sum = b2[l]
    const base = l * hidden
    for (let i = 0; i < hidden; i++) sum += w2[base + i] * h[i]
    out[labels[l]] = sigmoid(sum)
  }
  return /** @type {SlopHeadProbs} */ (out)
}

/**
 * Return the first enabled pack name from `packs`, or null when all packs are off.
 * @param {FramePacks} packs
 * @returns {string | null}
 */
function firstEnabledPack(packs) {
  /** @type {readonly [boolean | undefined, string][]} */
  const order = [
    [packs.legal, 'legal'],
    [packs.clerical, 'clerical'],
    [packs.counting, 'counting'],
    [packs.quips, 'quips'],
    [packs.melodrama, 'melodrama'],
    [packs.body, 'body'],
  ]
  for (const [enabled, name] of order) {
    if (enabled) return name
  }
  return null
}

/**
 * Build the enabled domain label checks for `slopHeadPrior`.
 * @param {FramePacks} packs
 * @param {Record<string, number>} cut
 * @returns {Array<[string, keyof SlopHeadProbs, number]>}
 */
function domainChecksFor(packs, cut) {
  /** @type {Array<[string, keyof SlopHeadProbs, number]>} */
  const out = []
  if (packs.legal || packs.quips) {
    out.push([packs.legal ? 'legal' : 'quips', 'lawyermaxxing', cut.lawyermaxxing ?? 0.72])
  }
  if (packs.counting || packs.clerical) {
    out.push([
      packs.counting ? 'counting' : 'clerical',
      'counting_bookkeeping',
      cut.counting_bookkeeping ?? 0.72,
    ])
  }
  if (packs.melodrama) out.push(['melodrama', 'meta_commentary', cut.meta_commentary ?? 0.76])
  if (packs.body) out.push(['body', 'body_tic', cut.body_tic ?? 0.74])
  return out
}

/**
 * Pick the strongest enabled pack signaled by 4th-head probabilities for dialogue or narration.
 * @param {SlopHeadProbs} probs
 * @param {FramePacks} packs
 * @param {{ inDialogue: boolean, thresholds?: Record<string, number> }} options
 * @returns {(DialoguePriorHit & { score: number }) | null}
 */
function slopHeadPrior(probs, packs, { inDialogue, thresholds }) {
  const cut =
    thresholds ?? (inDialogue ? DEFAULT_DIALOGUE_THRESHOLDS : DEFAULT_NARRATION_THRESHOLDS)
  /** @type {{ pack: string, reason: string, score: number } | null} */
  let best = null
  for (const [pack, label, minScore] of domainChecksFor(packs, cut)) {
    const score = probs[label]
    if (score >= minScore && (!best || score > best.score)) {
      best = { pack, reason: `electra-head:${label}`, score }
    }
  }
  if (best || !inDialogue) return best
  const anyPack = firstEnabledPack(packs)
  const domainMax = Math.max(
    probs.lawyermaxxing,
    probs.counting_bookkeeping,
    probs.meta_commentary,
    probs.body_tic,
  )
  if (anyPack && probs.spoken_slop >= (cut.spoken_slop ?? 0.84) && domainMax >= 0.45) {
    return { pack: anyPack, reason: 'electra-head:spoken_slop', score: probs.spoken_slop }
  }
  return null
}

export {
  DEFAULT_DIALOGUE_THRESHOLDS,
  DEFAULT_NARRATION_THRESHOLDS,
  decodeSlopHead,
  loadSlopHead,
  slopHeadPrior,
  unpackSlopHead,
}

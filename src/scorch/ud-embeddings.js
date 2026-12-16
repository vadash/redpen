// @ts-strict

// Side-channel storage for frozen ELECTRA word embeddings produced alongside UD parses.
// Uses a WeakMap keyed by token arrays so UdToken shapes and serialization stay unchanged
// and garbage collection frees vectors as soon as token arrays go out of scope.

/** @typedef {import('../core/types.js').UdToken} UdToken */
/** @typedef {{ vectors: Float32Array, dim: number }} UdEmbeddingRecord */

const PUNCT_UPOS = 'PUNCT'
const PUNCT_DEPREL = 'punct'
const PUNCT_ONLY = /^[\p{P}\p{S}]+$/u
const WHITESPACE = /\s+/gu

/** @type {WeakMap<readonly UdToken[], UdEmbeddingRecord>} */
const EMBEDDINGS = new WeakMap()

/**
 * Attach flat `[n * dim]` word embeddings to a decoded UD token array.
 * @param {readonly UdToken[]} tokens
 * @param {Float32Array} vectors
 * @param {number} dim
 */
function setUdEmbeddings(tokens, vectors, dim) {
  if (tokens.length === 0 || dim <= 0 || vectors.length < tokens.length * dim) return
  EMBEDDINGS.set(tokens, { vectors, dim })
}

/**
 * Retrieve attached word embeddings for `tokens`, if produced by the real ELECTRA UD encoder.
 * @param {readonly UdToken[]} tokens
 * @returns {UdEmbeddingRecord | undefined}
 */
function getUdEmbeddings(tokens) {
  return EMBEDDINGS.get(tokens)
}

/**
 * Forward attached word embeddings from `source` to a copied token array of the same length.
 * @param {readonly UdToken[]} source
 * @param {readonly UdToken[]} target
 */
function copyUdEmbeddings(source, target) {
  const record = EMBEDDINGS.get(source)
  if (!record || source.length !== target.length) return
  EMBEDDINGS.set(target, record)
}

/**
 * Forward selected token indices' embeddings from `source` onto one or more target token arrays.
 * @param {readonly UdToken[]} source
 * @param {readonly number[]} indices
 * @param {readonly (readonly UdToken[])[]} targets
 */
function selectUdEmbeddings(source, indices, targets) {
  const record = EMBEDDINGS.get(source)
  if (!record || indices.length === 0) return
  const packed = new Float32Array(indices.length * record.dim)
  indices.forEach((srcIdx, dstIdx) => {
    packed.set(
      record.vectors.subarray(srcIdx * record.dim, (srcIdx + 1) * record.dim),
      dstIdx * record.dim,
    )
  })
  for (const target of targets) {
    if (target.length === indices.length)
      EMBEDDINGS.set(target, { vectors: packed, dim: record.dim })
  }
}

/**
 * Normalize a vector to unit L2 length in place; returns the vector or null when zero-norm.
 * @param {Float32Array} vec
 * @returns {Float32Array | null}
 */
function l2Normalize(vec) {
  let normSq = 0
  for (let i = 0; i < vec.length; i++) normSq += vec[i] * vec[i]
  if (normSq <= 1e-12) return null
  const inv = 1 / Math.sqrt(normSq)
  for (let i = 0; i < vec.length; i++) vec[i] *= inv
  return vec
}

/**
 * Mean-pool and L2-normalize ELECTRA word vectors across selected token indices.
 * Skips punctuation tokens when indices are omitted; falls back to all tokens if none remain.
 * @param {readonly UdToken[]} tokens
 * @param {readonly number[]} [indices]
 * @returns {Float32Array | null}
 */
function poolTokenVector(tokens, indices) {
  const record = EMBEDDINGS.get(tokens)
  if (!record) return null
  const { vectors, dim } = record
  const chosen =
    indices && indices.length > 0
      ? indices
      : tokens.flatMap((tok, idx) =>
          tok.upos === PUNCT_UPOS || tok.deprel === PUNCT_DEPREL ? [] : [idx],
        )
  const use = chosen.length > 0 ? chosen : tokens.map((_, idx) => idx)
  if (use.length === 0) return null
  const pooled = new Float32Array(dim)
  let count = 0
  for (const idx of use) {
    const base = idx * dim
    if (base + dim > vectors.length) continue
    for (let d = 0; d < dim; d++) pooled[d] += vectors[base + d]
    count++
  }
  if (count === 0) return null
  const inv = 1 / count
  for (let d = 0; d < dim; d++) pooled[d] *= inv
  return l2Normalize(pooled)
}

/**
 * Mean-pool and L2-normalize flat `[n * dim]` word vectors across non-punctuation word texts.
 * @param {Float32Array} vectors
 * @param {number} dim
 * @param {readonly { text: string }[]} words
 * @returns {Float32Array | null}
 */
function poolWordMatrix(vectors, dim, words) {
  if (words.length === 0 || dim <= 0 || vectors.length < words.length * dim) return null
  const nonPunct = words.flatMap((word, idx) => (PUNCT_ONLY.test(word.text) ? [] : [idx]))
  const use = nonPunct.length > 0 ? nonPunct : words.map((_, idx) => idx)
  const pooled = new Float32Array(dim)
  for (const idx of use) {
    const base = idx * dim
    for (let d = 0; d < dim; d++) pooled[d] += vectors[base + d]
  }
  const inv = 1 / use.length
  for (let d = 0; d < dim; d++) pooled[d] *= inv
  return l2Normalize(pooled)
}

/**
 * Subtract a corpus mean vector and re-normalize to unit length to remove transformer anisotropy.
 * Returns `vec` unchanged when `mean` is absent or dimension-mismatched.
 * @param {Float32Array} vec
 * @param {Float32Array | null | undefined} mean
 * @returns {Float32Array}
 */
function centerUnitVector(vec, mean) {
  if (!mean || mean.length !== vec.length) return vec
  const centered = new Float32Array(vec.length)
  for (let i = 0; i < vec.length; i++) centered[i] = vec[i] - mean[i]
  return l2Normalize(centered) ?? vec
}

/**
 * Cosine similarity between two L2-normalized vectors of matching dimension.
 * @param {Float32Array} a
 * @param {Float32Array} b
 * @returns {number}
 */
function cosineSim(a, b) {
  const len = Math.min(a.length, b.length)
  let sum = 0
  for (let i = 0; i < len; i++) sum += a[i] * b[i]
  return sum
}

/**
 * Encode raw bytes to standard base64 without relying on Node-only globals.
 * @param {Uint8Array} bytes
 * @returns {string}
 */
function bytesToBase64(bytes) {
  let binary = ''
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i])
  return btoa(binary)
}

/**
 * Decode standard base64 into bytes using the standard Web/Node `atob` global.
 * @param {string} b64
 * @returns {Uint8Array | null}
 */
function base64ToBytes(b64) {
  const clean = b64.replace(WHITESPACE, '')
  if (clean.length === 0) return null
  try {
    const binary = atob(clean)
    const out = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
    return out
  } catch {
    return null
  }
}

/**
 * Quantize an L2-normalized Float32 vector to int8 + float32 scale and pack as base64.
 * @param {Float32Array} vec
 * @returns {string}
 */
function encodeUnitVectorInt8(vec) {
  let maxAbs = 0
  for (let i = 0; i < vec.length; i++) {
    const abs = Math.abs(vec[i])
    if (abs > maxAbs) maxAbs = abs
  }
  const scale = maxAbs > 1e-12 ? maxAbs / 127 : 1
  const buf = new ArrayBuffer(4 + vec.length)
  const view = new DataView(buf)
  view.setFloat32(0, scale, true)
  const q = new Int8Array(buf, 4)
  for (let i = 0; i < vec.length; i++) {
    q[i] = Math.max(-127, Math.min(127, Math.round(vec[i] / scale)))
  }
  return bytesToBase64(new Uint8Array(buf))
}

/**
 * Decode a base64-packed int8 unit vector back into a normalized Float32Array.
 * @param {string} encoded
 * @returns {Float32Array | null}
 */
function decodeUnitVectorInt8(encoded) {
  const bytes = base64ToBytes(encoded)
  if (!bytes || bytes.length <= 4) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const scale = view.getFloat32(0, true)
  if (!Number.isFinite(scale) || scale <= 0) return null
  const q = new Int8Array(bytes.buffer, bytes.byteOffset + 4, bytes.byteLength - 4)
  const vec = new Float32Array(q.length)
  for (let i = 0; i < q.length; i++) vec[i] = q[i] * scale
  return l2Normalize(vec)
}

export {
  base64ToBytes,
  bytesToBase64,
  centerUnitVector,
  copyUdEmbeddings,
  cosineSim,
  decodeUnitVectorInt8,
  encodeUnitVectorInt8,
  getUdEmbeddings,
  l2Normalize,
  poolTokenVector,
  poolWordMatrix,
  selectUdEmbeddings,
  setUdEmbeddings,
}

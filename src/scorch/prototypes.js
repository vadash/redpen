// @ts-strict

// Semantic prototype bank and custom "Ban Vibe" matcher over frozen ELECTRA embeddings.
// Computes contrastive margin `max(sim_pos) - max(sim_neg)` against shipped pack prototypes
// and clean RP negative anchors, plus user-saved custom prototype vectors.

/** @typedef {import('../core/types.js').CustomPrototype} CustomPrototype */
/** @typedef {import('../core/types.js').FramePacks} FramePacks */
/** @typedef {import('../scorch/dialogue-priors.js').DialoguePriorHit} DialoguePriorHit */

import { centerUnitVector, cosineSim, decodeUnitVectorInt8 } from './ud-embeddings.js'

/**
 * @typedef {{ id: string, pack: string, vector: string }} SerializedPrototype
 * @typedef {{ version: number, dim: number, mean?: number[], positive: readonly SerializedPrototype[], negative: readonly { id: string, vector: string }[] }} SerializedPrototypeBank
 * @typedef {{ id: string, pack: string, vec: Float32Array }} DecodedPrototype
 * @typedef {{ dim: number, mean: Float32Array | null, positive: DecodedPrototype[], negative: Float32Array[] }} DecodedPrototypeBank
 * @typedef {{ pack: string, sim: number, negSim: number, margin: number, bestId: string }} BuiltinPrototypeHit
 * @typedef {{ id: string, text: string, sim: number, negSim: number, margin: number }} CustomPrototypeHit
 */

const PROTOTYPES_SPEC = new URL(
  '../../3rdparty/redpen-ud-electra-small-q8/prototypes.json',
  import.meta.url,
).href

const DIALOGUE_PROTO_MIN_SIM = 0.52
const DIALOGUE_PROTO_MIN_MARGIN = 0.14
const NARRATION_PROTO_MIN_SIM = 0.62
const NARRATION_PROTO_MIN_MARGIN = 0.18
const CUSTOM_PROTO_HIGH_SIM = 0.78
const CUSTOM_PROTO_MIN_SIM = 0.62
const CUSTOM_PROTO_MIN_MARGIN = 0.14
const CUSTOM_VECTOR_CACHE_LIMIT = 256

/** @type {Promise<DecodedPrototypeBank | null> | null} */
let bankPromise = null

/** @type {Map<string, Float32Array | null>} */
const customVectorCache = new Map()

/**
 * Decode and cache a user-stored base64 int8 prototype vector.
 * @param {string} encoded
 * @returns {Float32Array | null}
 */
function decodeCustomVector(encoded) {
  if (customVectorCache.has(encoded)) return customVectorCache.get(encoded) ?? null
  const vec = decodeUnitVectorInt8(encoded)
  customVectorCache.set(encoded, vec)
  while (customVectorCache.size > CUSTOM_VECTOR_CACHE_LIMIT) {
    const oldest = customVectorCache.keys().next().value
    if (oldest === undefined) break
    customVectorCache.delete(oldest)
  }
  return vec
}

/**
 * Unpack serialized prototype JSON into Float32 unit vectors.
 * @param {SerializedPrototypeBank} raw
 * @returns {DecodedPrototypeBank}
 */
function unpackPrototypeBank(raw) {
  /** @type {DecodedPrototype[]} */
  const positive = []
  for (const item of raw.positive ?? []) {
    const vec = decodeUnitVectorInt8(item.vector)
    if (vec) positive.push({ id: item.id, pack: item.pack, vec })
  }
  /** @type {Float32Array[]} */
  const negative = []
  for (const item of raw.negative ?? []) {
    const vec = decodeUnitVectorInt8(item.vector)
    if (vec) negative.push(vec)
  }
  const dim = raw.dim ?? 256
  const mean =
    Array.isArray(raw.mean) && raw.mean.length === dim ? Float32Array.from(raw.mean) : null
  return { dim, mean, positive, negative }
}

/**
 * Load the built-in prototype bank cross-environment; returns null if absent.
 * @returns {Promise<DecodedPrototypeBank | null>}
 */
function loadPrototypeBank() {
  if (bankPromise) return bankPromise
  bankPromise = (async () => {
    try {
      /** @type {SerializedPrototypeBank} */
      let raw
      if (PROTOTYPES_SPEC.startsWith('file:')) {
        const fsSpec = 'node:fs/promises'
        const { readFile } = await import(fsSpec)
        raw = JSON.parse(await readFile(new URL(PROTOTYPES_SPEC), 'utf8'))
      } else {
        const response = await fetch(PROTOTYPES_SPEC)
        if (!response.ok) return null
        raw = await response.json()
      }
      if (!raw || !Array.isArray(raw.positive)) return null
      return unpackPrototypeBank(raw)
    } catch {
      return null
    }
  })()
  return bankPromise
}

/**
 * Maximum cosine similarity between `vec` and the clean RP negative anchors.
 * @param {Float32Array} vec
 * @param {DecodedPrototypeBank | null} bank
 * @returns {number}
 */
function maxNegativeSim(vec, bank) {
  if (!bank || bank.negative.length === 0) return 0
  let best = -1
  for (const anchor of bank.negative) {
    const sim = cosineSim(vec, anchor)
    if (sim > best) best = sim
  }
  return best
}

/**
 * Whether a built-in prototype pack is currently enabled.
 * @param {string} pack
 * @param {FramePacks} packs
 * @returns {boolean}
 */
function packEnabled(pack, packs) {
  switch (pack) {
    case 'legal':
      return packs.legal
    case 'clerical':
      return packs.clerical
    case 'counting':
      return packs.counting
    case 'quips':
      return packs.quips
    case 'melodrama':
      return packs.melodrama
    case 'body':
      return Boolean(packs.body)
    default:
      return false
  }
}

/**
 * Score one L2-normalized clause embedding against enabled built-in prototypes using contrastive margin.
 * @param {Float32Array} vec
 * @param {DecodedPrototypeBank} bank
 * @param {FramePacks} packs
 * @returns {BuiltinPrototypeHit | null}
 */
function scoreBuiltinPrototypes(vec, bank, packs) {
  const query = centerUnitVector(vec, bank.mean)
  let bestSim = -1
  /** @type {DecodedPrototype | null} */
  let bestProto = null
  for (const proto of bank.positive) {
    if (!packEnabled(proto.pack, packs)) continue
    const sim = cosineSim(query, proto.vec)
    if (sim > bestSim) {
      bestSim = sim
      bestProto = proto
    }
  }
  if (!bestProto) return null
  const negSim = maxNegativeSim(query, bank)
  return {
    pack: bestProto.pack,
    sim: bestSim,
    negSim,
    margin: bestSim - negSim,
    bestId: bestProto.id,
  }
}

/**
 * Match one L2-normalized clause embedding against user-saved custom "Ban Vibe" prototypes.
 * @param {Float32Array} vec
 * @param {readonly CustomPrototype[]} customPrototypes
 * @param {DecodedPrototypeBank | null} bank
 * @returns {CustomPrototypeHit | null}
 */
function matchCustomPrototypes(vec, customPrototypes, bank) {
  if (!customPrototypes || customPrototypes.length === 0) return null
  const mean = bank?.mean ?? null
  const query = centerUnitVector(vec, mean)
  const negSim = maxNegativeSim(query, bank)
  /** @type {CustomPrototypeHit | null} */
  let best = null
  for (const proto of customPrototypes) {
    if (!proto || typeof proto.vector !== 'string') continue
    const rawTarget = decodeCustomVector(proto.vector)
    if (!rawTarget) continue
    const target = centerUnitVector(rawTarget, mean)
    const sim = cosineSim(query, target)
    const margin = sim - negSim
    const passes =
      sim >= CUSTOM_PROTO_HIGH_SIM ||
      (sim >= CUSTOM_PROTO_MIN_SIM && margin >= CUSTOM_PROTO_MIN_MARGIN)
    if (!passes) continue
    if (!best || sim > best.sim) {
      best = { id: proto.id, text: proto.text, sim, negSim, margin }
    }
  }
  return best
}

/**
 * Evaluate built-in prototype contrastive margin as a Key-2 dialogue prior.
 * @param {Float32Array} vec
 * @param {DecodedPrototypeBank | null} bank
 * @param {FramePacks} packs
 * @param {{ inDialogue: boolean }} options
 * @returns {(DialoguePriorHit & { sim: number, margin: number }) | null}
 */
function prototypePrior(vec, bank, packs, { inDialogue }) {
  if (!bank) return null
  const hit = scoreBuiltinPrototypes(vec, bank, packs)
  if (!hit) return null
  const minSim = inDialogue ? DIALOGUE_PROTO_MIN_SIM : NARRATION_PROTO_MIN_SIM
  const minMargin = inDialogue ? DIALOGUE_PROTO_MIN_MARGIN : NARRATION_PROTO_MIN_MARGIN
  if (hit.sim < minSim || hit.margin < minMargin) return null
  return {
    pack: hit.pack,
    reason: `prototype:${hit.bestId}`,
    sim: hit.sim,
    margin: hit.margin,
  }
}

export {
  CUSTOM_PROTO_HIGH_SIM,
  CUSTOM_PROTO_MIN_MARGIN,
  CUSTOM_PROTO_MIN_SIM,
  DIALOGUE_PROTO_MIN_MARGIN,
  DIALOGUE_PROTO_MIN_SIM,
  NARRATION_PROTO_MIN_MARGIN,
  NARRATION_PROTO_MIN_SIM,
  loadPrototypeBank,
  matchCustomPrototypes,
  prototypePrior,
  scoreBuiltinPrototypes,
  unpackPrototypeBank,
}

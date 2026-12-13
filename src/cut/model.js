// @ts-strict

import { pieces } from '../core/text.js'
import { loadUdParser } from '../scorch/ud.js'

/**
 * @typedef {{ ids: number[], owner: number[] }
 * } TokenRow
 */

const MAX_TOKENS = 128
const MODEL = 'redpen-slop-11m-q8'
const WINDOWS_DRIVE_PREFIX = /^\/([A-Za-z]:)/u

const WINDOW_OVERLAP = 16

/**
 * Skip zero-token pieces such as emoji forward, or closing an empty window respawns overlapping rows.
 * @param {number[][]} subs
 * @param {number} start
 * @param {number} capacity
 * @param {number} cls
 * @param {number} sep
 * @returns {{ ids: number[], owner: number[], end: number }}
 */
function windowSlice(subs, start, capacity, cls, sep) {
  const ids = [cls]
  const owner = [-1]
  let end = start
  while (end < subs.length) {
    const sub = subs[end]
    if (sub.length === 0) {
      end++
      continue
    }
    const take =
      ids.length - 1 + sub.length > capacity ? sub.slice(0, capacity - (ids.length - 1)) : sub
    if (take.length === 0) break
    for (const id of take) {
      ids.push(id)
      owner.push(end)
    }
    end++
    if (take.length < sub.length) break
  }
  ids.push(sep)
  owner.push(-1)
  return { ids, owner, end }
}
/**
 * Sentences past `MAX_TOKENS` split into sliding windows with a 16-piece overlap so their tails still score. Probabilities merge with `Math.max` across windows.
 * @param {{ encode: (text: string, options?: object) => number[] }} tokenizer
 * @param {number} cls
 * @param {number} sep
 * @param {string} text
 * @returns {{ found: import('../core/types.js').Piece[], rows: { ids: number[], owner: number[] }[] }}
 */

function windowRows(tokenizer, cls, sep, text) {
  const found = pieces(text)
  const subs = found.map((piece) => tokenizer.encode(piece.text, { add_special_tokens: false }))
  const capacity = MAX_TOKENS - 2
  /** @type {TokenRow[]} */
  const rows = []
  let start = 0
  while (start < found.length) {
    const slice = windowSlice(subs, start, capacity, cls, sep)
    rows.push({ ids: slice.ids, owner: slice.owner })
    if (slice.end >= found.length) break
    start = Math.max(start + 1, slice.end - WINDOW_OVERLAP)
  }
  if (rows.length === 0) rows.push({ ids: [cls, sep], owner: [-1, -1] })
  return { found, rows }
}

/**
 * @param {number[]} probs
 * @param {number[]} owner
 * @param {ArrayLike<number>} logits flat `[rows, tokens, 2]` data
 * @param {number} base offset of this row's first token pair in `logits`
 */
function accumulateProbs(probs, owner, logits, base) {
  for (let token = 0; token < owner.length; token++) {
    if (owner[token] < 0) continue
    const clean = logits[base + token * 2]
    const slop = logits[base + token * 2 + 1]
    probs[owner[token]] = Math.max(probs[owner[token]], 1 / (1 + Math.exp(clean - slop)))
  }
}

/**
 * Sort rows by length and pad each chunk only to its longest row, or one reply-wide pad stretches every short sentence to the longest window.
 * @param {(input: object) => Promise<{ logits: { data: ArrayLike<number> } }>} network
 * @param {(values: BigInt64Array, shape: number[]) => object} tensor
 * @param {{ encode: (text: string, options?: object) => number[], pad_token_id?: number }} tokenizer
 * @param {number} cls
 * @param {number} sep
 * @param {string[]} texts
 * @returns {Promise<import('../core/types.js').ScoredPiece[][]>}
 */
async function batchRows(network, tensor, tokenizer, cls, sep, texts) {
  if (texts.length === 0) return []
  const encoded = texts.map((text) => windowRows(tokenizer, cls, sep, text))
  const rows = encoded.flatMap((entry, text) => entry.rows.map((row) => ({ ...row, text })))
  const pad = tokenizer.pad_token_id ?? 0
  const probs = encoded.map((entry) => entry.found.map(() => 0))
  const byLength = [...rows].sort((a, b) => b.ids.length - a.ids.length)
  const chunkSize = 8
  for (let start = 0; start < byLength.length; start += chunkSize) {
    const chunk = byLength.slice(start, start + chunkSize)
    const maxLen = Math.max(...chunk.map((row) => row.ids.length))
    const total = chunk.length * maxLen
    const inputIds = new BigInt64Array(total)
    const attentionMask = new BigInt64Array(total)
    const tokenTypeIds = new BigInt64Array(total)
    chunk.forEach((row, at) => {
      const base = at * maxLen
      row.ids.forEach((id, i) => {
        inputIds[base + i] = BigInt(id)
        attentionMask[base + i] = 1n
      })
      for (let i = row.ids.length; i < maxLen; i++) inputIds[base + i] = BigInt(pad)
    })
    // biome-ignore lint/performance/noAwaitInLoops: chunks run sequentially so only one chunk's logits are live at a time
    const { logits } = await network({
      input_ids: tensor(inputIds, [chunk.length, maxLen]),
      attention_mask: tensor(attentionMask, [chunk.length, maxLen]),
      token_type_ids: tensor(tokenTypeIds, [chunk.length, maxLen]),
    })
    chunk.forEach((row, at) => {
      accumulateProbs(probs[row.text], row.owner, logits.data, at * maxLen * 2)
    })
  }
  return encoded.map((entry, text) =>
    entry.found.map((piece, index) => ({ ...piece, prob: probs[text][index] })),
  )
}

/**
 * Return the path, not the full URL, because the transformers.js metadata probe treats an http(s) local path as a remote URL, skips the local check, and reports every file missing, so tokenizer loading dies reading `tokenizer_class`.
 */
/** @returns {string} */
function localModelPath() {
  const root = new URL('../../3rdparty/', import.meta.url)
  if (root.protocol !== 'file:') return root.pathname
  return decodeURIComponent(root.pathname).replace(WINDOWS_DRIVE_PREFIX, '$1')
}

/**
 * Point transformers at the vendored models and WASM; no CDN. The single-segment name resolves against `env.localModelPath`. Caches stay off so a stale copy cannot hide a missing vendored file. Set WASM paths in browser only, because under Node they dump stack noise.
 * @param {typeof import('@huggingface/transformers')} transformers
 */
export function configureTransformers(transformers) {
  transformers.env.allowLocalModels = true
  transformers.env.allowRemoteModels = false
  transformers.env.useBrowserCache = false
  transformers.env.useWasmCache = false
  transformers.env.localModelPath = localModelPath()
  const wasmRoot = `${localModelPath()}transformers-4.3.2/`
  const { wasm } = transformers.env.backends.onnx
  if (typeof window !== 'undefined') {
    if (!wasm) throw new Error('ONNX WASM backend is missing in the browser.')
    wasm.wasmPaths = {
      mjs: `${wasmRoot}ort-wasm-simd-threaded.asyncify.mjs`,
      wasm: `${wasmRoot}ort-wasm-simd-threaded.asyncify.wasm`,
    }
  }
}

/**
 * Load the one BERT WordPiece vocabulary both encoders use. The slop
 * config reports 128, but the shared vocabulary also serves the UD
 * parser's 512-piece chunks, and `model_max_length` is a getter over
 * the underlying config. Caller configures transformers first.
 * @param {typeof import('@huggingface/transformers')} transformers
 * @returns {Promise<import('@huggingface/transformers').PreTrainedTokenizer>}
 */
export async function loadTokenizer(transformers) {
  const { AutoTokenizer } = transformers
  const tokenizer = await AutoTokenizer.from_pretrained(MODEL)
  tokenizer._tokenizerConfig.model_max_length = 512
  return tokenizer
}

/**
 * Load the shared tokenizer, the slop model, and the UD parser before returning, so a missing asset fails here rather than later inside a guard.
 * @param {typeof import('@huggingface/transformers')} transformers
 * @param {{ onProgress?: import('@huggingface/transformers').ProgressCallback }} [options]
 */
export async function loadScorer(transformers, { onProgress } = {}) {
  configureTransformers(transformers)
  const { AutoModelForTokenClassification, Tensor } = transformers
  const tokenizer = await loadTokenizer(transformers)
  const network = await AutoModelForTokenClassification.from_pretrained(MODEL, {
    dtype: 'q8',
    progress_callback: onProgress,
  })
  const [cls, sep] = tokenizer.encode('')
  // Build an int64 tensor from values and shape.
  const tensor = (values, shape) => new Tensor('int64', values, shape)

  /** @type {import('../core/types.js').Score} */
  const score = async (text) => (await batchRows(network, tensor, tokenizer, cls, sep, [text]))[0]
  score.batch = (texts) => batchRows(network, tensor, tokenizer, cls, sep, texts)
  score.udParse = await loadUdParser(transformers, tokenizer)
  return score
}

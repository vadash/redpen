// @ts-strict

import { pieces } from '../core/text.js'
import { loadUdParser } from '../scorch/ud.js'

/**
 * @typedef {{ ids: number[], owner: number[], first: number }} TokenRow
 * @typedef {import('@huggingface/transformers').PreTrainedModel['sessions']['model']} Session
 * @typedef {(values: BigInt64Array, shape: number[]) => import('@huggingface/transformers').Tensor['ort_tensor']} MakeTensor
 */

const MAX_TOKENS = 128
const MODEL = 'redpen-slop-11m-q8'
const HIDDEN = '/bert/encoder/layer.3/output/LayerNorm/Add_1_output_0'
const WIDTH = 256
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
 * @returns {{ found: import('../core/types.js').Piece[], rows: TokenRow[] }}
 */

function windowRows(tokenizer, cls, sep, text) {
  const found = pieces(text)
  const subs = found.map((piece) => tokenizer.encode(piece.text, { add_special_tokens: false }))
  const capacity = MAX_TOKENS - 2
  /** @type {TokenRow[]} */
  const rows = []
  let start = 0
  let first = 0
  while (start < found.length) {
    const slice = windowSlice(subs, start, capacity, cls, sep)
    rows.push({ ids: slice.ids, owner: slice.owner, first })
    first = slice.end
    if (slice.end >= found.length) break
    start = Math.max(start + 1, slice.end - WINDOW_OVERLAP)
  }
  if (rows.length === 0) rows.push({ ids: [cls, sep], owner: [-1, -1], first: 0 })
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
 * Overlap gives context, but each piece contributes to the pool in its first window only.
 * @param {Float32Array} vector
 * @param {TokenRow} row
 * @param {Float32Array} data
 * @param {number} base
 */
function pool(vector, row, data, base) {
  for (let token = 0; token < row.owner.length; token++) {
    if (row.owner[token] < row.first) continue
    const offset = (base + token) * WIDTH
    for (let i = 0; i < WIDTH; i++) vector[i] += data[offset + i]
  }
}

/**
 * Fetch only the requested output so live scoring never copies hidden states out of WASM.
 * @param {Session} session
 * @param {MakeTensor} tensor
 * @param {number} pad
 * @param {ReturnType<typeof windowRows>[]} encoded
 * @param {string} output
 * @param {(row: TokenRow & { text: number }, data: Float32Array, base: number) => void} consume
 */
async function batchRows(session, tensor, pad, encoded, output, consume) {
  const rows = encoded.flatMap((entry, text) => entry.rows.map((row) => ({ ...row, text })))
  const byLength = rows.sort((a, b) => b.ids.length - a.ids.length)
  const chunkSize = 8
  for (let start = 0; start < byLength.length; start += chunkSize) {
    const chunk = byLength.slice(start, start + chunkSize)
    const maxLen = chunk[0].ids.length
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
    const shape = [chunk.length, maxLen]
    // biome-ignore lint/performance/noAwaitInLoops: keep one chunk's output live at a time
    const result = await session.run(
      {
        input_ids: tensor(inputIds, shape),
        attention_mask: tensor(attentionMask, shape),
        token_type_ids: tensor(tokenTypeIds, shape),
      },
      [output],
    )
    const data = /** @type {Float32Array} */ (result[output].data)
    chunk.forEach((row, at) => {
      consume(row, data, at * maxLen)
    })
  }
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
 * Load the shared BERT WordPiece vocabulary. Its config allows the UD parser's
 * 512-piece chunks; slop scoring still builds 128-token windows.
 * Caller configures transformers first.
 * @param {typeof import('@huggingface/transformers')} transformers
 * @returns {Promise<import('@huggingface/transformers').PreTrainedTokenizer>}
 */
export function loadTokenizer(transformers) {
  const { AutoTokenizer } = transformers
  return AutoTokenizer.from_pretrained(MODEL)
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
  const session = network.sessions.model
  const pad = tokenizer.pad_token_id ?? 0
  /** @type {MakeTensor} */
  const tensor = (values, shape) => new Tensor('int64', values, shape).ort_tensor
  /** @param {string} text */
  const encode = (text) => windowRows(tokenizer, cls, sep, text)

  /** @param {string[]} texts */
  const batch = async (texts) => {
    const encoded = texts.map(encode)
    const probs = encoded.map((entry) => entry.found.map(() => 0))
    await batchRows(session, tensor, pad, encoded, 'logits', (row, data, base) => {
      accumulateProbs(probs[row.text], row.owner, data, base * 2)
    })
    return encoded.map((entry, text) =>
      entry.found.map((piece, index) => ({ ...piece, prob: probs[text][index] })),
    )
  }
  /** @type {import('../core/types.js').Score} */
  const score = async (text) => (await batch([text]))[0]
  score.batch = batch
  score.embed = async (texts) => {
    const vectors = texts.map(() => new Float32Array(WIDTH))
    await batchRows(session, tensor, pad, texts.map(encode), HIDDEN, (row, data, base) => {
      pool(vectors[row.text], row, data, base)
    })
    for (const vector of vectors) {
      const norm = Math.hypot(...vector)
      if (norm > 0) for (let i = 0; i < WIDTH; i++) vector[i] /= norm
    }
    return vectors
  }
  score.udParse = await loadUdParser(transformers, tokenizer)
  return score
}

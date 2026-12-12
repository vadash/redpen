// @ts-strict

import { pieces } from '../core/text.js'
import { loadUdParser } from '../scorch/ud.js'

const MAX_TOKENS = 128
// Vendored directory name under `3rdparty/`; q8 copy of upstream `dempfi/redpen-slop-11m`.
// A single segment keeps transformers.js treating it as a model id resolved
// against `env.localModelPath` (see `loadScorer`).
const MODEL = 'redpen-slop-11m-q8'
const WINDOWS_DRIVE_PREFIX = /^\/([A-Za-z]:)/u

const WINDOW_OVERLAP = 16

/**
 * One window of token ids from piece `start`, filling up to `capacity`
 * subwords between the boundary tokens. A piece longer than the room
 * left contributes its first subwords and closes the window.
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
    // Zero-token pieces (emoji etc.) encode to nothing: skip forward
    // instead of closing an empty window that respawns overlapping rows.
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
 * Token rows for one text. Sentences past `MAX_TOKENS` split into sliding
 * windows with a 16-piece overlap so their tails still score; the caller
 * merges per-piece probabilities with `Math.max` across windows.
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
  /** @type {{ ids: number[], owner: number[] }[]} */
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
 * Network calls over length-bucketed chunks: rows sorted by length, each
 * chunk padded only to its own longest row (`pad` ids with a zero mask),
 * logits sliced back per row. One reply-wide pad would stretch every
 * short sentence to the longest window's length.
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
 * `3rdparty/` root transformers.js resolves `MODEL` against: a file-system
 * path under Node (`file:` URLs are not readable by its file loader), or the
 * URL path in the browser (extension files are served next to `index.js`).
 * The path, not the full URL: its metadata probe treats an http(s) local
 * path as a remote URL, skips the local check, and reports every file
 * missing — the tokenizer file list then comes back empty and
 * `AutoTokenizer` dies reading `tokenizer_class`.
 * @returns {string}
 */
function localModelPath() {
  const root = new URL('../../3rdparty/', import.meta.url)
  if (root.protocol !== 'file:') return root.pathname
  return decodeURIComponent(root.pathname).replace(WINDOWS_DRIVE_PREFIX, '$1')
}

/**
 * @param {typeof import('@huggingface/transformers')} transformers
 * @param {{ onProgress?: import('@huggingface/transformers').ProgressCallback }} [options]
 */
export async function loadScorer(transformers, { onProgress } = {}) {
  // Vendored weights only: local models are off by default in browsers, and
  // remote fallback would silently re-download from Hugging Face on a miss.
  transformers.env.allowLocalModels = true
  transformers.env.allowRemoteModels = false
  // Caches off: a cached load would hide a missing vendored file behind a stale copy.
  transformers.env.useBrowserCache = false
  transformers.env.useWasmCache = false
  transformers.env.localModelPath = localModelPath()
  // Vendored ONNX Runtime WASM (asyncify pair, the transformers.js default
  // selection): without this the web build points wasmPaths at jsDelivr
  // onnxruntime-web. Browser only: under Node the onnxruntime-node backend
  // ignores it, but setting it there makes transformers.js fetch-preload
  // file:// URLs and dump stack noise on stderr. A missing WASM backend
  // in the browser fails the load instead of falling back to CDN defaults.
  const wasmRoot = `${localModelPath()}transformers-4.3.2/`
  const { wasm } = transformers.env.backends.onnx
  if (typeof window !== 'undefined') {
    if (!wasm) throw new Error('ONNX WASM backend is missing in the browser.')
    wasm.wasmPaths = {
      mjs: `${wasmRoot}ort-wasm-simd-threaded.asyncify.mjs`,
      wasm: `${wasmRoot}ort-wasm-simd-threaded.asyncify.wasm`,
    }
  }
  const { AutoTokenizer, AutoModelForTokenClassification, Tensor } = transformers
  const tokenizer = await AutoTokenizer.from_pretrained(MODEL)
  const network = await AutoModelForTokenClassification.from_pretrained(MODEL, {
    dtype: 'q8',
    progress_callback: onProgress,
  })
  const [cls, sep] = tokenizer.encode('')
  const tensor = (values, shape) => new Tensor('int64', values, shape)

  /** @type {import('../core/types.js').Score} */
  const score = async (text) => (await batchRows(network, tensor, tokenizer, cls, sep, [text]))[0]
  score.batch = (texts) => batchRows(network, tensor, tokenizer, cls, sep, texts)
  // Atomic: the scorer returns only when the UD parser also loads, so a
  // missing UD model fails here and not later inside a guard.
  score.udParse = await loadUdParser(transformers)
  return score
}

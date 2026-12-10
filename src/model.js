import { pieces } from './text.js'

const MAX_TOKENS = 128
// Vendored directory name under `3rdparty/`; upstream `dempfi/redpen-slop-11m`.
// A single segment keeps transformers.js treating it as a model id resolved
// against `env.localModelPath` (see `loadScorer`).
const MODEL = 'redpen-slop-11m'
const WINDOWS_DRIVE_PREFIX = /^\/([A-Za-z]:)/u

/**
 * Token ids and piece ownership for one text: `owner[token]` is the index
 * into `found` the token belongs to, or -1 for the boundary tokens.
 * @param {{ encode: (text: string, options?: object) => number[] }} tokenizer
 * @param {number} cls
 * @param {number} sep
 * @param {string} text
 */
function encodeRow(tokenizer, cls, sep, text) {
  const found = pieces(text)
  const ids = [cls]
  const owner = [-1]
  for (const [index, piece] of found.entries()) {
    const sub = tokenizer.encode(piece.text, { add_special_tokens: false })
    if (ids.length + sub.length > MAX_TOKENS - 1) break
    for (const id of sub) {
      ids.push(id)
      owner.push(index)
    }
  }
  ids.push(sep)
  owner.push(-1)
  return { found, ids, owner }
}

/**
 * @param {import('./types.js').Piece[]} found
 * @param {number[]} owner
 * @param {ArrayLike<number>} logits flat `[rows, tokens, 2]` data
 * @param {number} base offset of this row's first token pair in `logits`
 * @returns {import('./types.js').ScoredPiece[]}
 */
function scoredRow(found, owner, logits, base) {
  const probs = found.map(() => 0)
  for (let token = 0; token < owner.length; token++) {
    if (owner[token] < 0) continue
    const clean = logits[base + token * 2]
    const slop = logits[base + token * 2 + 1]
    probs[owner[token]] = Math.max(probs[owner[token]], 1 / (1 + Math.exp(clean - slop)))
  }
  return found.map((piece, index) => ({ ...piece, prob: probs[index] }))
}

/**
 * One network call for the whole batch: rows padded to the longest one
 * (`pad` ids with a zero mask), logits sliced back per row.
 * @param {(input: object) => Promise<{ logits: { data: ArrayLike<number> } }>} network
 * @param {(values: number[], shape: number[]) => object} tensor
 * @param {{ encode: (text: string, options?: object) => number[], pad_token_id?: number }} tokenizer
 * @param {number} cls
 * @param {number} sep
 * @param {string[]} texts
 * @returns {Promise<import('./types.js').ScoredPiece[][]>}
 */
async function batchRows(network, tensor, tokenizer, cls, sep, texts) {
  if (texts.length === 0) return []
  const rows = texts.map((text) => encodeRow(tokenizer, cls, sep, text))
  const maxLen = Math.max(...rows.map((row) => row.ids.length))
  const pad = tokenizer.pad_token_id ?? 0
  const padRow = (row, fill) => row.concat(Array(maxLen - row.length).fill(fill))
  const { logits } = await network({
    input_ids: tensor(
      rows.flatMap((row) => padRow(row.ids, pad)),
      [texts.length, maxLen],
    ),
    attention_mask: tensor(
      rows.flatMap((row) =>
        padRow(
          row.ids.map(() => 1),
          0,
        ),
      ),
      [texts.length, maxLen],
    ),
    token_type_ids: tensor(
      rows.flatMap((row) =>
        padRow(
          row.ids.map(() => 0),
          0,
        ),
      ),
      [texts.length, maxLen],
    ),
  })
  return rows.map((row, at) => scoredRow(row.found, row.owner, logits.data, at * maxLen * 2))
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
  const root = new URL('../3rdparty/', import.meta.url)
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
  transformers.env.localModelPath = localModelPath()
  // Vendored ONNX Runtime WASM (asyncify pair, the transformers.js default
  // selection): without this the web build points wasmPaths at jsDelivr
  // onnxruntime-web. Node ignores it (onnxruntime-node backend).
  const wasmRoot = `${localModelPath()}transformers-4.3.2/`
  const wasm = transformers.env.backends.onnx.wasm
  if (wasm) {
    wasm.wasmPaths = {
      mjs: `${wasmRoot}ort-wasm-simd-threaded.asyncify.mjs`,
      wasm: `${wasmRoot}ort-wasm-simd-threaded.asyncify.wasm`,
    }
  }
  const { AutoTokenizer, AutoModelForTokenClassification, Tensor } = transformers
  const tokenizer = await AutoTokenizer.from_pretrained(MODEL)
  const network = await AutoModelForTokenClassification.from_pretrained(MODEL, {
    dtype: 'fp32',
    progress_callback: onProgress,
  })
  const [cls, sep] = tokenizer.encode('')
  const tensor = (values, shape) => new Tensor('int64', BigInt64Array.from(values, BigInt), shape)

  /** @type {import('./types.js').Score} */
  const score = async (text) => (await batchRows(network, tensor, tokenizer, cls, sep, [text]))[0]
  score.batch = (texts) => batchRows(network, tensor, tokenizer, cls, sep, texts)
  return score
}

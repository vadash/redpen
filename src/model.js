import { pieces } from './text.js'

const MAX_TOKENS = 128
const LEADING_SLASHES = /^\/+/u
const TRAILING_SLASHES = /\/+$/u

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
 * @param {import('./cut.js').Piece[]} found
 * @param {number[]} owner
 * @param {ArrayLike<number>} logits flat `[rows, tokens, 2]` data
 * @param {number} base offset of this row's first token pair in `logits`
 * @returns {import('./cut.js').ScoredPiece[]}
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
 * @returns {Promise<import('./cut.js').ScoredPiece[][]>}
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
 * @param {typeof import('@huggingface/transformers')} transformers
 * @param {{ model?: string, onProgress?: import('@huggingface/transformers').ProgressCallback }} [options]
 */
export async function loadScorer(transformers, { model = MODEL, onProgress } = {}) {
  const { AutoTokenizer, AutoModelForTokenClassification, Tensor } = transformers
  const tokenizer = await AutoTokenizer.from_pretrained(model)
  const network = await AutoModelForTokenClassification.from_pretrained(model, {
    dtype: 'fp32',
    progress_callback: onProgress,
  })
  const [cls, sep] = tokenizer.encode('')
  const tensor = (values, shape) => new Tensor('int64', BigInt64Array.from(values, BigInt), shape)

  /** @type {import('./cut.js').Score} */
  const score = async (text) => {
    const { found, ids, owner } = encodeRow(tokenizer, cls, sep, text)
    const { logits } = await network({
      input_ids: tensor(ids, [1, ids.length]),
      attention_mask: tensor(
        ids.map(() => 1),
        [1, ids.length],
      ),
      token_type_ids: tensor(
        ids.map(() => 0),
        [1, ids.length],
      ),
    })
    return scoredRow(found, owner, logits.data, 0)
  }
  score.batch = (texts) => batchRows(network, tensor, tokenizer, cls, sep, texts)
  return score
}

export const MODEL = 'dempfi/redpen-slop-11m'

/**
 * Whether the model file is already in the browser cache, so loading it
 * downloads nothing. Any failure (no Cache API, cache disabled, lookup
 * error) reports false, so callers fall back to warning about a download.
 * @param {{ useBrowserCache?: boolean, cacheKey: string, remoteHost: string, remotePathTemplate: string }} env
 * @param {Pick<CacheStorage, 'open'>} [caches]
 */
export async function modelCached(env, caches) {
  if (!env.useBrowserCache || !caches) return false
  const cache = await caches.open(env.cacheKey).catch(() => null)
  if (!cache) return false
  const host = env.remoteHost.endsWith('/') ? env.remoteHost.slice(0, -1) : env.remoteHost
  const path = env.remotePathTemplate
    .replaceAll('{model}', MODEL)
    .replaceAll('{revision}', 'main')
    .replace(LEADING_SLASHES, '')
    .replace(TRAILING_SLASHES, '')
  const url = `${host}/${path}/onnx/model.onnx`
  return (await cache.match(url).catch(() => undefined)) !== undefined
}

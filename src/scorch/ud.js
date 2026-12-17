// @ts-strict

// A single-segment model id lets the loader resolve it against the
// caller-set local model path. The heads specifier stays a variable
// so a literal import does not pull the heads file into the type checker.

import { udWords } from '../core/text.js'
import { decodeUD, meanPool, prepareHeads } from './ud-decode.js'
import { poolWordMatrix, setUdEmbeddings } from './ud-embeddings.js'

/** @typedef {import('../core/types.js').UdToken} UdToken */
/** @typedef {import('../core/types.js').UdParse} UdParse */
/** @typedef {import('../core/types.js').Word} Word */
/** @typedef {import('../core/types.js').Prepared} Prepared */
/** @typedef {import('../core/types.js').CodedError} CodedError */

/** @type {string} */
const MODEL = 'redpen-ud-electra-small-q8'
/** @type {string} */
const HEADS_SPEC = new URL(
  '../../3rdparty/redpen-ud-electra-small-q8/ud-heads.json',
  import.meta.url,
).href

const MAX_PIECES = 512
const WORD_CACHE_LIMIT = 4096
const CHUNK_TOKEN_BUDGET = 1536
const CHUNK_MAX_ROWS = 24

/**
 * Load head weights cross-environment: `node:fs` for file URLs (Node
 * tests), fetch otherwise (browsers). No JSON import attributes, so
 * hosts without import-attribute support never see them.
 * @returns {Promise<any>}
 */
async function loadHeads() {
  if (HEADS_SPEC.startsWith('file:')) {
    const fsSpec = 'node:fs/promises'
    const { readFile } = await import(fsSpec)
    return prepareHeads(JSON.parse(await readFile(new URL(HEADS_SPEC), 'utf8')))
  }
  const response = await fetch(HEADS_SPEC)
  if (!response.ok)
    throw new Error(`redpen: failed to load UD heads (${response.status} ${response.statusText})`)
  return prepareHeads(await response.json())
}

/**
 * @param {Map<string, number[]>} cache
 * @param {string} word
 * @param {number[]} pieceIds
 */
function rememberIds(cache, word, pieceIds) {
  cache.set(word, pieceIds)
  while (cache.size > WORD_CACHE_LIMIT) {
    const oldest = cache.keys().next().value
    if (oldest === undefined) break
    cache.delete(oldest)
  }
}
const CLAUSE_BREAK = new Set([',', ';', ':', '.', '!', '?', '—', '–', '…'])

/**
 * Piece ids per word, each word encoding alone (cached per surface) so
 * pieces align with `udWords` on contractions.
 * @param {{ encode: (text: string, options?: object) => number[] }} tokenizer
 * @param {Word[]} words
 * @param {Map<string, number[]>} cache
 * @returns {number[][]}
 */
function wordPieces(tokenizer, words, cache) {
  return words.map((word) => {
    let pieceIds = cache.get(word.text)
    if (!pieceIds) {
      pieceIds = tokenizer.encode(word.text, { add_special_tokens: false })
      rememberIds(cache, word.text, pieceIds)
    }
    return pieceIds
  })
}

/**
 * End (exclusive) of the chunk starting at `start`: greedy fit within
 * `MAX_PIECES`, backed off to just after clause punctuation when that
 * break keeps at least half the chunk, so the next chunk parses as its
 * own clause. A single word longer than a chunk fills it alone.
 * @param {Word[]} words
 * @param {number[][]} pieces
 * @param {number} start
 * @returns {number}
 */
function chunkEnd(words, pieces, start) {
  let end = start
  let length = 2
  while (end < words.length && length + (pieces[end]?.length ?? 0) <= MAX_PIECES) {
    length += pieces[end].length
    end++
  }
  if (end === start) return start + 1
  if (end >= words.length) return end
  let at = end - 1
  while (at > start && !CLAUSE_BREAK.has(words[at]?.text ?? '')) at--
  return CLAUSE_BREAK.has(words[at]?.text ?? '') && (at + 1 - start) * 2 >= end - start
    ? at + 1
    : end
}

/**
 * One encoder pass over `words[start..end)`: piece ids wrapped in
 * cls/sep with per-word spans. A word longer than the remaining room
 * keeps only the pieces that fit. A word with no pieces gets an
 * empty span at the current offset, so later spans never shift.
 * @param {number} cls
 * @param {number} sep
 * @param {Word[]} words
 * @param {number[][]} pieces
 * @param {number} start
 * @param {number} end
 * @returns {Prepared}
 */
function buildChunk(cls, sep, words, pieces, start, end) {
  const ids = [cls]
  /** @type {Array<[number, number]>} */
  const spans = []
  /** @type {Word[]} */
  const chunkWords = []
  for (let i = start; i < end; i++) {
    let pieceIds = pieces[i] ?? []
    const room = MAX_PIECES - 2 - (ids.length - 1)
    if (pieceIds.length > room) pieceIds = pieceIds.slice(0, Math.max(0, room))
    spans.push([ids.length, ids.length + pieceIds.length])
    ids.push(...pieceIds)
    chunkWords.push(words[i])
  }
  ids.push(sep)
  return { words: chunkWords, ids, spans }
}

/**
 * Piece-id chunks for one text, each within `MAX_PIECES` (the model's
 * position limit): a text longer than that parses as several chunks
 * instead of losing its tail.
 * @param {{ encode: (text: string, options?: object) => number[] }} tokenizer
 * @param {number} cls
 * @param {number} sep
 * @param {Word[]} words
 * @param {Map<string, number[]>} cache word surface to piece ids
 * @returns {Prepared[]}
 */
function prepareChunks(tokenizer, cls, sep, words, cache) {
  const pieces = wordPieces(tokenizer, words, cache)
  /** @type {Prepared[]} */
  const chunks = []
  let start = 0
  while (start < words.length) {
    const end = chunkEnd(words, pieces, start)
    chunks.push(buildChunk(cls, sep, words, pieces, start, end))
    start = end
  }
  return chunks
}

/**
 * Tag an asset/runtime error with `REDPEN_ASSET` before rethrowing.
 * @param {unknown} error
 * @returns {never}
 */
function rethrowAssetError(error) {
  if (error !== null && typeof error === 'object') {
    const marked = /** @type {CodedError} */ (error)
    if (marked.code === undefined) marked.code = 'REDPEN_ASSET'
  }
  throw error
}

/**
 * Copy one encoded chunk's flat word vectors into the per-text buffer at `offset`.
 * @param {Array<Float32Array | null>} buffers
 * @param {number} at
 * @param {number} totalWords
 * @param {number} offset
 * @param {Float32Array} wordVecs
 * @param {number} dim
 */
function storeChunkVectors(buffers, at, totalWords, offset, wordVecs, dim) {
  let buf = buffers[at]
  const need = Math.max(totalWords, offset + wordVecs.length / dim) * dim
  if (!buf || buf.length < need) {
    const grown = new Float32Array(need)
    if (buf) grown.set(buf)
    buf = grown
    buffers[at] = buf
  }
  buf.set(wordVecs, offset * dim)
}

/**
 * Pack length-sorted rows into chunks bounded by row count and padded token count, so short sentences share a worker roundtrip while long rows do not pad a fixed-size batch.
 * @template {{ ids: number[] }} Row
 * @param {Row[]} rows
 * @param {number} budget
 * @param {number} maxRows
 * @returns {{ chunk: Row[], maxLen: number }[]}
 */
function packChunks(rows, budget, maxRows) {
  /** @type {{ chunk: Row[], maxLen: number }[]} */
  const chunks = []
  let start = 0
  while (start < rows.length) {
    /** @type {Row[]} */
    const chunk = []
    let maxLen = 0
    while (start + chunk.length < rows.length && chunk.length < maxRows) {
      const row = rows[start + chunk.length]
      const nextMax = Math.max(maxLen, row.ids.length)
      if (chunk.length > 0 && (chunk.length + 1) * nextMax > budget) break
      chunk.push(row)
      maxLen = nextMax
    }
    chunks.push({ chunk, maxLen })
    start += chunk.length
  }
  return chunks
}

/**
 * Run length-sorted encoder batches over `texts`, invoking `onChunk` with each chunk's mean-pooled word vectors.
 * @param {{
 *   texts: string[],
 *   tokenizer: { encode: (text: string, options?: object) => number[] },
 *   cls: number,
 *   sep: number,
 *   pad: number,
 *   wordCache: Map<string, number[]>,
 *   network: any,
 *   tensor: (values: BigInt64Array, shape: number[]) => any,
 *   onChunk: (row: Prepared & { at: number, offset: number }, wordVecs: Float32Array, hiddenDim: number, totalWords: number) => void,
 * }} input
 * @returns {Promise<Word[][]>}
 */
async function runEncoderBatches({
  texts,
  tokenizer,
  cls,
  sep,
  pad,
  wordCache,
  network,
  tensor,
  onChunk,
}) {
  const wordsByText = texts.map((text) => udWords(text))
  /** @type {Array<Prepared & { at: number, offset: number }>} */
  const active = []
  wordsByText.forEach((words, at) => {
    if (words.length === 0) return
    let offset = 0
    for (const chunk of prepareChunks(tokenizer, cls, sep, words, wordCache)) {
      active.push({ ...chunk, at, offset })
      offset += chunk.words.length
    }
  })
  const byLength = [...active].sort((a, b) => b.ids.length - a.ids.length)
  for (const { chunk, maxLen } of packChunks(byLength, CHUNK_TOKEN_BUDGET, CHUNK_MAX_ROWS)) {
    const total = chunk.length * maxLen
    const inputIds = new BigInt64Array(total)
    const attentionMask = new BigInt64Array(total)
    chunk.forEach((row, at) => {
      const base = at * maxLen
      row.ids.forEach((id, i) => {
        inputIds[base + i] = BigInt(id)
        attentionMask[base + i] = 1n
      })
      for (let i = row.ids.length; i < maxLen; i++) inputIds[base + i] = BigInt(pad)
    })
    // biome-ignore lint/performance/noAwaitInLoops: chunks run sequentially so only one chunk's hidden states are live at a time
    const { last_hidden_state } = await network({
      input_ids: tensor(inputIds, [chunk.length, maxLen]),
      attention_mask: tensor(attentionMask, [chunk.length, maxLen]),
    })
    const [, , hiddenDim] = last_hidden_state.dims
    chunk.forEach((row, at) => {
      const hidden = last_hidden_state.data.subarray(
        at * maxLen * hiddenDim,
        (at + 1) * maxLen * hiddenDim,
      )
      onChunk(row, meanPool(hidden, row.spans, hiddenDim), hiddenDim, wordsByText[row.at].length)
    })
  }
  return wordsByText
}

/**
 * Load the UD encoder and heads with the caller's shared tokenizer, then
 * return the parse function. Any load or parse failure throws. There is
 * no fallback parse. Failures carry the `REDPEN_ASSET` code so callers
 * abort instead of continuing without a parse.
 * @param {typeof import('@huggingface/transformers')} transformers
 * @param {import('@huggingface/transformers').PreTrainedTokenizer} tokenizer
 * @returns {Promise<UdParse>}
 */
export async function loadUdParser(transformers, tokenizer) {
  const { AutoModel, Tensor } = transformers
  const network = await AutoModel.from_pretrained(MODEL, { dtype: 'q8' })
  const heads = await loadHeads()
  const [cls, sep] = tokenizer.encode('')
  const pad = tokenizer.pad_token_id ?? 0
  // Build an int64 tensor from values and shape.
  const tensor = (values, shape) => new Tensor('int64', values, shape)

  /** @type {Map<string, number[]>} */
  const wordCache = new Map()
  /** @type {UdParse} */
  const udParse = async (texts) => {
    try {
      /** @type {UdToken[][]} */
      const results = texts.map(() => [])
      /** @type {Array<Float32Array | null>} */
      const vecBuffers = texts.map(() => null)
      let vecDim = 0
      const wordsByText = await runEncoderBatches({
        texts,
        tokenizer,
        cls,
        sep,
        pad,
        wordCache,
        network,
        tensor,
        onChunk: (row, wordVecs, hiddenDim, totalWords) => {
          vecDim = hiddenDim
          storeChunkVectors(vecBuffers, row.at, totalWords, row.offset, wordVecs, hiddenDim)
          const decoded = decodeUD(wordVecs, heads, hiddenDim)
          const out = results[row.at] ?? []
          results[row.at] = out
          row.words.forEach((word, i) => {
            const token = decoded[i]
            out[row.offset + i] = {
              text: word.text,
              start: word.start,
              end: word.end,
              head: token && token.head > 0 ? row.offset + token.head : 0,
              deprel: token?.deprel ?? '',
              upos: token?.upos ?? '',
            }
          })
        },
      })
      results.forEach((tokens, at) => {
        const buf = vecBuffers[at]
        if (buf && vecDim > 0 && tokens.length === wordsByText[at].length) {
          setUdEmbeddings(tokens, buf, vecDim)
        }
      })
      return results
    } catch (error) {
      rethrowAssetError(error)
    }
  }

  udParse.embed = async (texts) => {
    try {
      /** @type {Array<Float32Array | null>} */
      const vecBuffers = texts.map(() => null)
      let vecDim = 0
      const wordsByText = await runEncoderBatches({
        texts,
        tokenizer,
        cls,
        sep,
        pad,
        wordCache,
        network,
        tensor,
        onChunk: (row, wordVecs, hiddenDim, totalWords) => {
          vecDim = hiddenDim
          storeChunkVectors(vecBuffers, row.at, totalWords, row.offset, wordVecs, hiddenDim)
        },
      })
      return wordsByText.map((words, at) => {
        const buf = vecBuffers[at]
        if (!buf || vecDim <= 0) return new Float32Array(0)
        return poolWordMatrix(buf, vecDim, words) ?? new Float32Array(0)
      })
    } catch (error) {
      rethrowAssetError(error)
    }
  }
  return udParse
}
export { prepareChunks }

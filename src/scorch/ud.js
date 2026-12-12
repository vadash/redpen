// @ts-strict

import { decodeUD, meanPool } from './ud-decode.js'

/** @typedef {import('../core/types.js').UdToken} UdToken */
/** @typedef {import('../core/types.js').UdParse} UdParse */
/** @typedef {{ text: string, start: number, end: number }} Word */
/** @typedef {{ words: Word[], ids: number[], spans: Array<[number, number]> }} Prepared */

// A single segment keeps transformers.js treating it as a model id resolved
// against `env.localModelPath`, set by the caller before load.
const MODEL = 'redpen-ud-electra-small-q8'
// Variable specifier on purpose: a literal would pull the 2.8 MB heads
// file into the type checker's program.
/** @type {string} */
const HEADS_SPEC = new URL(
  '../../3rdparty/redpen-ud-electra-small-q8/ud-heads.json',
  import.meta.url,
).href

const TOKEN_RE = /[\p{L}\p{M}\p{N}_]+(?:['’][\p{L}\p{M}\p{N}_]+)*|[^\s\p{L}\p{M}\p{N}_]/gu
const CONTRACTION = /(n['’]t|['’](?:s|re|ve|ll|m|d))$/iu
const MAX_PIECES = 512
const WORD_CACHE_LIMIT = 4096
const BATCH_SIZE = 8

/**
 * Split text into word and punctuation tokens with character offsets.
 * Contractions split so each part gets its own arcs, because a merged
 * contraction breaks the parse.
 * @param {string} text
 * @returns {Word[]}
 */
function splitWords(text) {
  /** @type {Word[]} */
  const out = []
  for (const match of text.matchAll(TOKEN_RE)) {
    const [word] = match
    const at = match.index
    const cut = word.search(CONTRACTION)
    if (cut > 0) {
      out.push({ text: word.slice(0, cut), start: at, end: at + cut })
      out.push({ text: word.slice(cut), start: at + cut, end: at + word.length })
    } else {
      out.push({ text: word, start: at, end: at + word.length })
    }
  }
  return out
}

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
    return JSON.parse(await readFile(new URL(HEADS_SPEC), 'utf8'))
  }
  const response = await fetch(HEADS_SPEC)
  if (!response.ok)
    throw new Error(`redpen: failed to load UD heads (${response.status} ${response.statusText})`)
  return response.json()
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
 * Piece ids per word. Each word encodes alone (cached per surface): a
 * whole-text encode cannot align its pieces with `splitWords` on
 * contractions, and a word whose pieces encode to nothing (bare
 * symbol, variation selector) gets an empty span at the current offset
 * so later spans never shift.
 * @param {{ encode: (text: string, options?: object) => number[] }} tokenizer
 * @param {Word[]} words
 * @param {Map<string, number[]>} cache word surface to piece ids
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
  let length = 2 // cls + sep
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
 * keeps only the pieces that fit.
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
 * The first chunk of `prepareChunks`: piece ids and per-word spans
 * fitting one encoder pass.
 * @param {{ encode: (text: string, options?: object) => number[] }} tokenizer
 * @param {number} cls
 * @param {number} sep
 * @param {Word[]} words
 * @param {Map<string, number[]>} cache word surface to piece ids
 * @returns {Prepared}
 */
function prepareWords(tokenizer, cls, sep, words, cache) {
  return (
    prepareChunks(tokenizer, cls, sep, words, cache)[0] ?? { words: [], ids: [cls, sep], spans: [] }
  )
}
/**
 * Load the UD encoder and heads, then return the parse function. Any load
 * or parse failure throws. There is no fallback parse.
 * @param {typeof import('@huggingface/transformers')} transformers
 * @returns {Promise<UdParse>}
 */
export async function loadUdParser(transformers) {
  const { AutoModel, AutoTokenizer, Tensor } = transformers
  const tokenizer = await AutoTokenizer.from_pretrained(MODEL)
  const network = await AutoModel.from_pretrained(MODEL, { dtype: 'q8' })
  const heads = await loadHeads()
  const [cls, sep] = tokenizer.encode('')
  const pad = tokenizer.pad_token_id ?? 0
  const tensor = (values, shape) => new Tensor('int64', values, shape)

  /** @type {Map<string, number[]>} */
  const wordCache = new Map()
  /** @type {UdParse} */
  const udParse = async (texts) => {
    try {
      /** @type {UdToken[][]} */
      const results = texts.map(() => [])
      /** @type {Array<Prepared & { at: number, offset: number }>} */
      const active = []
      texts.forEach((text, at) => {
        const words = splitWords(text)
        if (words.length === 0) return
        let offset = 0
        for (const chunk of prepareChunks(tokenizer, cls, sep, words, wordCache)) {
          active.push({ ...chunk, at, offset })
          offset += chunk.words.length
        }
      })
      const byLength = [...active].sort((a, b) => b.ids.length - a.ids.length)
      for (let start = 0; start < byLength.length; start += BATCH_SIZE) {
        const chunk = byLength.slice(start, start + BATCH_SIZE)
        const maxLen = Math.max(...chunk.map((row) => row.ids.length))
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
        chunk.forEach((row, at) => {
          const hidden = last_hidden_state.data.subarray(at * maxLen * 256, (at + 1) * maxLen * 256)
          const decoded = decodeUD(meanPool(hidden, row.spans), heads)
          const out = results[row.at] ?? []
          results[row.at] = out
          row.words.forEach((word, i) => {
            const token = decoded[i]
            out[row.offset + i] = {
              text: word.text,
              start: word.start,
              end: word.end,
              // Chunk heads are 1-based inside the chunk; rebase past 0.
              head: token && token.head > 0 ? row.offset + token.head : 0,
              deprel: token?.deprel ?? '',
              upos: token?.upos ?? '',
            }
          })
        })
      }
      return results
    } catch (error) {
      // Asset and parse failures carry one marker so callers can abort
      // instead of failing open on a missing parse.
      if (error !== null && typeof error === 'object') {
        const marked = /** @type {{ code?: string }} */ (error)
        if (marked.code === undefined) marked.code = 'REDPEN_ASSET'
      }
      throw error
    }
  }
  return udParse
}
export { prepareWords, splitWords }

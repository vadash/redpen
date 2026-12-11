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
/**
 * Piece ids and per-word spans for one text. Each word encodes alone
 * (cached per surface): a whole-sentence encode cannot align its
 * pieces with `splitWords` on contractions, and a word whose pieces
 * encode to nothing (bare symbol, variation selector) gets an empty
 * span at the current offset so later spans never shift.
 * @param {{ encode: (text: string, options?: object) => number[] }} tokenizer
 * @param {number} cls
 * @param {number} sep
 * @param {Word[]} words
 * @param {Map<string, number[]>} cache word surface to piece ids
 * @returns {Prepared}
 */
function prepareWords(tokenizer, cls, sep, words, cache) {
  const ids = [cls]
  /** @type {Array<[number, number]>} */
  const spans = []
  for (const word of words) {
    let pieceIds = cache.get(word.text)
    if (!pieceIds) {
      pieceIds = tokenizer.encode(word.text, { add_special_tokens: false })
      rememberIds(cache, word.text, pieceIds)
    }
    spans.push([ids.length, ids.length + pieceIds.length])
    ids.push(...pieceIds)
  }
  ids.push(sep)
  let kept = words
  if (ids.length > MAX_PIECES) {
    ids.length = MAX_PIECES
    ids[MAX_PIECES - 1] = sep
    const limit = MAX_PIECES - 1
    /** @type {Array<[number, number]>} */
    const keptSpans = []
    kept = []
    spans.forEach((span, i) => {
      if (span[0] >= limit) return
      span[1] = Math.min(span[1], limit)
      keptSpans.push(span)
      kept.push(words[i])
    })
    spans.length = 0
    spans.push(...keptSpans)
  }
  return { words: kept, ids, spans }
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
      /** @type {Array<Prepared & { at: number }>} */
      const active = []
      texts.forEach((text, at) => {
        const words = splitWords(text)
        if (words.length === 0) return
        active.push({ ...prepareWords(tokenizer, cls, sep, words, wordCache), at })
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
          results[row.at] = row.words.map((word, i) => ({
            text: word.text,
            start: word.start,
            end: word.end,
            head: decoded[i].head,
            deprel: decoded[i].deprel,
            upos: decoded[i].upos ?? '',
          }))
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

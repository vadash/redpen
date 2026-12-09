// @ts-strict

/**
 * @typedef {Object} ChatMessage
 * @property {string} mes
 * @property {boolean} [is_user]
 * @property {boolean} [is_system]
 * @typedef {Object} TicOptions
 * @property {string | string[]} [opaqueTags]
 * @property {Iterable<string>} [dismissed]
 * @property {Iterable<string>} [adopted]
 * @property {Iterable<string>} [listed]
 * @typedef {Object} TicRow
 * @property {string} key
 * @property {string} phrase
 * @property {number} count
 * @property {string} example
 * @property {number} lastReply
 * @typedef {Object} RetainedToken
 * @property {string} token
 * @property {number} start
 * @property {number} end
 * @typedef {Object} AnalyzedSentence
 * @property {number} start
 * @property {number} end
 * @property {RetainedToken[]} tokens
 * @typedef {Object} AnalyzedMessage
 * @property {AnalyzedSentence[]} sentences
 * @property {string} masked
 * @typedef {Object} Gram
 * @property {string} key
 * @property {number} length
 * @property {number} start
 * @property {number} end
 * @typedef {Object} Occurrence
 * @property {string} key
 * @property {number} length
 * @property {Set<number>} replies
 * @property {string} phrase
 * @property {string} example
 * @property {number} lastReply
 * @property {string} setKey
 */

import { isStopWord, segmentWords, statusRanges } from './cut.js'
import { eligible } from './history.js'
import { splitList } from './lists.js'
import { parseMarkup } from './markup.js'
import { pieceLemmas, pieceTags } from './pos.js'
import { blankRanges, mergeRanges, sentences } from './text.js'

const WINDOW = 10
const MIN_REPLIES = 3
// Compromise tags known names, but invented possessive character names
// (`Zorblax's`, `Gandalf's`) get no ProperNoun tag; a capitalised
// possessive is a name for skeleton purposes. Stopwords are filtered
// before this test, so `That's`/`It's` never reach it.
const CAPITALISED_POSSESSIVE = /^[\p{Lu}][\p{L}\p{M}]*['’](?:s|S)?$/u

// Analysis depends on which tags are opaque, so the tag list is part of the
// key; reusing an entry masked under other tags would leak hidden text.
/** @type {Map<string, Promise<AnalyzedMessage>>} */
const cache = new Map()

/**
 * Retained skeleton tokens per sentence of one message. Masking blanks
 * ranges without shrinking the text, so every offset still indexes the
 * original message.
 * @param {string} mes
 * @param {string[]} opaqueTags
 * @returns {Promise<AnalyzedMessage>}
 */
async function analyze(mes, opaqueTags) {
  const { modelMasked, modelGuarded } = parseMarkup(mes, { opaqueTags })
  const statuses = statusRanges(modelMasked)
  const masked = blankRanges(modelMasked, statuses)
  const found = segmentWords(masked)
  const tags = await pieceTags(masked, found)
  const lemmas = await pieceLemmas(masked, found)
  const ranges = sentences(masked)
  /** @type {AnalyzedSentence[]} */
  const analyzed = ranges.map((range) => ({
    start: range.start,
    end: range.end,
    tokens: [],
  }))
  found.forEach((piece, at) => {
    if (isStopWord(piece.text)) return
    if (tags[at]?.includes('ProperNoun') || CAPITALISED_POSSESSIVE.test(piece.text)) return
    const rangeAt = ranges.findIndex(
      (range) => piece.start >= range.start && piece.start < range.end,
    )
    const sentence = analyzed[rangeAt]
    if (!sentence) return
    sentence.tokens.push({
      token: lemmas[at] ?? piece.text.toLowerCase(),
      start: piece.start,
      end: piece.end,
    })
  })
  // Tokens either side of a blanked opaque/status range are not
  // contiguous prose: split the sentence there so no gram bridges it.
  // Plain markup (`<em>`) is not guarded, so emphasis still joins.
  /** @type {AnalyzedSentence[]} */
  let split = analyzed
  for (const [start, end] of mergeRanges([...modelGuarded, ...statuses])) {
    /** @type {AnalyzedSentence[]} */
    const next = []
    for (const sentence of split) {
      if (end <= sentence.start || start >= sentence.end) {
        next.push(sentence)
        continue
      }
      const before = sentence.tokens.filter((token) => token.end <= start)
      const after = sentence.tokens.filter((token) => token.start >= end)
      if (before.length > 0) next.push({ start: sentence.start, end: start, tokens: before })
      if (after.length > 0) next.push({ start: end, end: sentence.end, tokens: after })
    }
    split = next
  }
  return { sentences: split, masked }
}

/**
 * @param {string} mes
 * @param {string[]} opaqueTags
 * @returns {Promise<AnalyzedMessage>}
 */
function cachedAnalysis(mes, opaqueTags) {
  const key = JSON.stringify([mes, opaqueTags])
  let found = cache.get(key)
  if (!found) {
    found = analyze(mes, opaqueTags)
    cache.set(key, found)
    found.catch(() => {
      if (cache.get(key) === found) cache.delete(key)
    })
  }
  return found
}

/**
 * Contiguous 3- and 4-token grams of a skeleton, plus the whole
 * sentence when it holds exactly two tokens (three and four are
 * already covered by the loop grams).
 * @param {AnalyzedSentence} sentence
 * @returns {Gram[]}
 */
function gramsOf(sentence) {
  const { tokens } = sentence
  /** @type {Gram[]} */
  const found = []
  /**
   * @param {number} from
   * @param {number} length
   */
  const add = (from, length) => {
    const part = tokens.slice(from, from + length)
    const [first] = part
    const last = part.at(-1)
    if (!first || !last) return
    const key = part.map((token) => token.token).join(' ')
    found.push({ key, length, start: first.start, end: last.end })
  }
  for (let at = 0; at + 3 <= tokens.length; at++) add(at, 3)
  for (let at = 0; at + 4 <= tokens.length; at++) add(at, 4)
  if (tokens.length === 2) add(0, tokens.length)
  return found
}

/**
 * Every gram occurrence in the windowed replies, visited in chat order so
 * the stored surface form is that of the most recent reply.
 * @param {ChatMessage[]} messages
 * @param {number[]} indexes
 * @param {string[]} opaqueTags
 * @returns {Promise<Map<string, Occurrence>>}
 */
async function collectOccurrences(messages, indexes, opaqueTags) {
  const analyses = await Promise.all(
    indexes.map((at) => {
      const message = messages[at]
      return message ? cachedAnalysis(message.mes, opaqueTags) : null
    }),
  )
  /** @type {Map<string, Occurrence>} */
  const found = new Map()
  indexes.forEach((at, position) => {
    const message = messages[at]
    const analysis = analyses[position]
    if (!message || !analysis) return
    for (const sentence of analysis.sentences) {
      for (const gram of gramsOf(sentence)) {
        let occurrence = found.get(gram.key)
        if (!occurrence) {
          occurrence = {
            key: gram.key,
            length: gram.length,
            replies: new Set(),
            phrase: '',
            example: '',
            lastReply: at,
            setKey: '',
          }
          found.set(gram.key, occurrence)
        }
        occurrence.replies.add(at)
        occurrence.phrase = analysis.masked.slice(gram.start, gram.end).replace(/\s+/gu, ' ').trim()
        occurrence.example = analysis.masked
          .slice(sentence.start, sentence.end)
          .replace(/\s+/gu, ' ')
          .trim()
        occurrence.lastReply = at
      }
    }
  })
  return found
}

/**
 * Prunes each candidate to the longest gram sharing its reply set, drops
 * suppressed rows, and sorts by count, then most recent reply.
 * @param {Occurrence[]} candidates
 * @param {TicOptions} options
 * @returns {TicRow[]}
 */
function rowsFrom(candidates, options) {
  /** @type {Map<string, number>} */
  const longestBySet = new Map()
  for (const occurrence of candidates) {
    occurrence.setKey = [...occurrence.replies].sort((a, b) => a - b).join(',')
    const longest = longestBySet.get(occurrence.setKey) ?? 0
    if (occurrence.length > longest) longestBySet.set(occurrence.setKey, occurrence.length)
  }
  const dismissed = new Set(options.dismissed ?? [])
  const adopted = new Set(options.adopted ?? [])
  const listed = new Set([...(options.listed ?? [])].map((entry) => entry.toLowerCase()))
  /** @type {TicRow[]} */
  const rows = candidates
    .filter((occurrence) => occurrence.length === longestBySet.get(occurrence.setKey))
    .filter(
      (occurrence) =>
        !dismissed.has(occurrence.key) &&
        !adopted.has(occurrence.key) &&
        !listed.has(occurrence.phrase.toLowerCase()),
    )
    .map((occurrence) => ({
      key: occurrence.key,
      phrase: occurrence.phrase,
      count: occurrence.replies.size,
      example: occurrence.example,
      lastReply: occurrence.lastReply,
    }))
  rows.sort((a, b) => b.count - a.count || b.lastReply - a.lastReply)
  return rows
}

/**
 * Repeated phrases across the last ten assistant replies. A phrase counts
 * once per reply.
 * @param {ChatMessage[]} messages
 * @param {TicOptions} [options]
 * @returns {Promise<TicRow[]>}
 */
export async function findTics(messages, options = {}) {
  const opaqueTags = splitList(options.opaqueTags)
  /** @type {number[]} */
  const eligibleIndexes = []
  messages.forEach((message, at) => {
    if (eligible(message, at)) eligibleIndexes.push(at)
  })
  const found = await collectOccurrences(messages, eligibleIndexes.slice(-WINDOW), opaqueTags)
  const candidates = [...found.values()].filter(
    (occurrence) => occurrence.replies.size >= MIN_REPLIES,
  )
  return rowsFrom(candidates, options)
}

/** Drops every cached message analysis. */
export function clearTicCache() {
  cache.clear()
}

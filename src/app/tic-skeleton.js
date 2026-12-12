// @ts-strict

/** @typedef {import('../core/types.js').ChatMessage} ChatMessage */
/** @typedef {import('../core/types.js').AnnotatedPiece} AnnotatedPiece */
/**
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
 * @property {boolean} whole Whether the gram is the whole sentence.
 * @typedef {Object} Occurrence
 * @property {string} key
 * @property {number} length
 * @property {Set<number>} replies
 * @property {string} phrase
 * @property {Set<string>} surfaceForms
 * @property {string} example
 * @property {number} lastReply
 * @property {boolean} whole
 */

import { LANES, parseMarkup } from '../core/markup.js'
import { isStopWord, segmentWords, sentences } from '../core/text.js'
import { analyzeSentences } from '../scorch/pos.js'
import { isProperNoun } from '../scorch/pos-tags.js'

// Wink tags known names, but invented possessive character names
// (`Zorblax's`, `Gandalf's`) get no proper-noun reading; a capitalised
// possessive is a name for skeleton purposes. Stopwords are filtered
// before this test, so `That's`/`It's` never reach it.
const CAPITALISED_POSSESSIVE = /^[\p{Lu}][\p{L}\p{M}]*['’](?:s|S)?$/u
const CAPITAL_START = /^\p{Lu}/u

const WHITESPACE_RUN = /\s+/gu

// Analysis depends on which tags are opaque, so the tag list is part of the
// key; reusing an entry masked under other tags would leak hidden text.
// Bounded like the sentence cache in pos.js: a long single-chat session
// otherwise retains every intermediate swipe/edit `mes` string in memory.
const TIC_CACHE_LIMIT = 256
/** @type {Map<string, Promise<AnalyzedMessage>>} */
const cache = new Map()

/**
 * Quote-delimited segments of one sentence, clipped to its range and
 * closed with the tail after the last overlapping quote.
 * @param {AnalyzedSentence} sentence
 * @param {ReadonlyArray<readonly [number, number]>} quotes
 * @returns {{ start: number, end: number }[]}
 */
function quoteSegments(sentence, quotes) {
  /** @type {{ start: number, end: number }[]} */
  const segments = []
  let at = sentence.start
  for (const [start, end] of quotes) {
    if (end <= sentence.start) continue
    if (start >= sentence.end) break
    const clippedStart = Math.max(start, sentence.start)
    const clippedEnd = Math.min(end, sentence.end)
    if (clippedStart > at) segments.push({ start: at, end: clippedStart })
    segments.push({ start: clippedStart, end: clippedEnd })
    at = clippedEnd
  }
  if (at < sentence.end) segments.push({ start: at, end: sentence.end })
  return segments
}

/**
 * Splits sentences at quote boundaries, keeping quoted wording as its
 * own fragment: tokens either side of a quote are not contiguous
 * prose, so no gram bridges the marks, while dialogue still counts on
 * its own tokens.
 * @param {AnalyzedSentence[]} analyzed
 * @param {ReadonlyArray<readonly [number, number]>} quotes
 * @returns {AnalyzedSentence[]}
 */
function splitAtQuotes(analyzed, quotes) {
  /** @type {AnalyzedSentence[]} */
  const split = []
  for (const sentence of analyzed) {
    const segments = quoteSegments(sentence, quotes)
    const [only] = segments
    if (
      segments.length === 0 ||
      (segments.length === 1 && only.start === sentence.start && only.end === sentence.end)
    ) {
      split.push(sentence)
      continue
    }
    for (const segment of segments) {
      const tokens = sentence.tokens.filter(
        (token) => token.start >= segment.start && token.start < segment.end,
      )
      if (tokens.length > 0) split.push({ start: segment.start, end: segment.end, tokens })
    }
  }
  return split
}

/**
 * Whether `piece` opens a quote: walking back over spaces and emphasis
 * markers reaches an opening quote. A capital there is dialogue casing
 * (`She shouted, "Stop!"`), not a name, so it must not enter
 * `properForms` and suppress the word across the reply.
 * @param {string} masked
 * @param {AnnotatedPiece} piece
 * @returns {boolean}
 */
function isQuoteInitial(masked, piece) {
  let at = piece.start - 1
  while (
    at >= 0 &&
    (masked[at] === ' ' || masked[at] === '\t' || masked[at] === '*' || masked[at] === '_')
  )
    at--
  return at >= 0 && '"“«‘’\''.includes(masked[at])
}

/**
 * Fills skeleton tokens from annotated word pieces, skipping stopwords
 * and proper nouns. A piece keeps its lowercased form unless the shared
 * sentence analysis carries a lemma for it.
 * @param {AnalyzedSentence[]} analyzed
 * @param {{ start: number, end: number }[]} ranges
 * @param {AnnotatedPiece[]} found
 * @param {string} masked Masked message text the pieces index into.
 */
function fillSkeletonTokens(analyzed, ranges, found, masked) {
  // The first found piece of a range is its sentence head. It never
  // counts as a name, because wink reads a capitalised common noun
  // there as a proper noun and a capital alone proves nothing.
  /** @type {Set<number>} range indexes already started */
  const startedRanges = new Set()
  /** @type {Set<number>} indexes into `found` */
  const headIndexes = new Set()
  /** @type {Set<string>} */
  const properForms = new Set()
  found.forEach((piece, at) => {
    const rangeAt = ranges.findIndex(
      (range) => piece.start >= range.start && piece.start < range.end,
    )
    if (rangeAt < 0) return
    if (!startedRanges.has(rangeAt)) {
      startedRanges.add(rangeAt)
      headIndexes.add(at)
      return
    }
    if (CAPITAL_START.test(piece.text) && !isQuoteInitial(masked, piece))
      properForms.add(piece.text.toLowerCase())
  })
  /**
   * Whether `found[at]` is a name: a proper noun past its sentence
   * head, so the predicate sees its index within its sentence pieces.
   * @param {number} at index into `found`
   * @returns {boolean}
   */
  const isProper = (at) => isProperNoun(found, at) && !headIndexes.has(at)
  found.forEach((piece, at) => {
    if (isProper(at)) properForms.add(piece.text.toLowerCase())
  })
  found.forEach((piece, at) => {
    if (isStopWord(piece.text)) return
    if (isProper(at) || CAPITALISED_POSSESSIVE.test(piece.text)) return
    if (properForms.has(piece.text.toLowerCase())) return
    const rangeAt = ranges.findIndex(
      (range) => piece.start >= range.start && piece.start < range.end,
    )
    const sentence = analyzed[rangeAt]
    if (!sentence) return
    sentence.tokens.push({
      token: piece.lemma || piece.text.toLowerCase(),
      start: piece.start,
      end: piece.end,
    })
  })
}
/**
 * Retained skeleton tokens per sentence of one message. Masking blanks
 * ranges without shrinking the text, so every offset still indexes the
 * original message.
 * @param {string} mes
 * @param {string[]} opaqueTags
 * @returns {Promise<AnalyzedMessage>}
 */

async function analyze(mes, opaqueTags) {
  const lane = parseMarkup(mes, { opaqueTags }).lane(LANES.tic)
  const { masked, quotes } = lane
  const found = segmentWords(masked)
  const ranges = sentences(masked)
  // One wink parse per sentence feeds both tags and lemmas.
  const { pieces: annotated } = await analyzeSentences(
    masked,
    ranges.filter((range) =>
      found.some((piece) => piece.start >= range.start && piece.start < range.end),
    ),
    { structural: false, pieces: found },
  )
  /** @type {AnalyzedSentence[]} */
  const analyzed = ranges.map((range) => ({
    start: range.start,
    end: range.end,
    tokens: [],
  }))
  fillSkeletonTokens(analyzed, ranges, annotated, masked)
  // Tokens either side of a blanked opaque/status range are not
  // contiguous prose: split the sentence there so no gram bridges it.
  // Plain markup (`<em>`) is not guarded, so emphasis still joins.
  /** @type {AnalyzedSentence[]} */
  let split = analyzed
  for (const [start, end] of lane.guarded) {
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
  if (quotes.length > 0) split = splitAtQuotes(split, quotes)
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
  if (found) {
    // LRU touch: re-insert as most-recently-used so eviction drops the
    // stalest analysis, not the oldest-inserted live one.
    cache.delete(key)
    cache.set(key, found)
    return found
  }
  found = analyze(mes, opaqueTags)
  cache.set(key, found)
  if (cache.size > TIC_CACHE_LIMIT) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined && oldest !== key) cache.delete(oldest)
  }
  found.catch(() => {
    if (cache.get(key) === found) cache.delete(key)
  })
  return found
}

/**
 * Contiguous 1-, 2-, 3-, and 4-token grams of a skeleton. A gram spanning the whole sentence marks `whole`, which spares short sentences from the bigram reply floor in `findTics`. Unigrams need `MIN_UNIGRAM_REPLIES` (see `findTics`): skeleton tokens are already non-stopword/non-name, but a single content word in a few replies is ordinary prose, not yet a habit.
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
    found.push({ key, length, start: first.start, end: last.end, whole: length === tokens.length })
  }
  for (let length = 1; length <= 4; length++)
    for (let at = 0; at + length <= tokens.length; at++) add(at, length)
  return found
}

/**
 * @param {string} value
 * @returns {string}
 */
function squash(value) {
  return value.replace(WHITESPACE_RUN, ' ').trim()
}

/**
 * Every gram occurrence in the windowed replies, visited in chat order so
 * the stored surface form is that of the most recent reply.
 * @param {ChatMessage[]} messages
 * @param {number[]} indexes
 * @param {string[]} opaqueTags
 * @returns {Promise<Map<string, Occurrence>>}
 */
export async function collectOccurrences(messages, indexes, opaqueTags) {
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
            surfaceForms: new Set(),
            example: '',
            lastReply: at,
            whole: gram.whole,
          }
          found.set(gram.key, occurrence)
        }
        occurrence.replies.add(at)
        occurrence.whole ||= gram.whole
        const phrase = squash(analysis.masked.slice(gram.start, gram.end))
        occurrence.phrase = phrase
        // Surface forms differing only by capitalisation are one variant.
        if (
          ![...occurrence.surfaceForms].some((form) => form.toLowerCase() === phrase.toLowerCase())
        )
          occurrence.surfaceForms.add(phrase)
        occurrence.example = squash(analysis.masked.slice(sentence.start, sentence.end))
        occurrence.lastReply = at
      }
    }
  })
  return found
}

/** Drops every cached message analysis. */
export function clearTicCache() {
  cache.clear()
}

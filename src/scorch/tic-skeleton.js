// @ts-strict

/** @typedef {import('../core/types.js').ChatMessage} ChatMessage */
/** @typedef {import('../core/types.js').AnnotatedPiece} AnnotatedPiece */
/** @typedef {import('../core/types.js').Sentence} Sentence */
/** @typedef {{ token: string, start: number, end: number }} RetainedToken */
/** @typedef {{ start: number, end: number, tokens: RetainedToken[] }} AnalyzedSentence */
/** @typedef {{ sentences: AnalyzedSentence[], masked: string, quotes: import('../core/types.js').Lane['quotes'] }} AnalyzedMessage */
/** @typedef {import('../core/types.js').Span} Span */
/** @typedef {{ key: string, length: number, start: number, end: number, whole: boolean }} Gram */
/** @typedef {{ text: string, matches: Span[] }} ContextSentence */
/** @typedef {{ messageIndex: number, sentences: ContextSentence[] }} ContextReply */
/** @typedef {{ key: string, length: number, replies: Set<number>, phrase: string, surfaceForms: Set<string>, contexts: Map<number, ContextSentence[]>, lastReply: number, whole: boolean }} Occurrence */

import { LANES, parseMarkup } from '../core/markup.js'
import { isStopWord, segmentWords, sentences } from '../core/text.js'
import { analyzeSentences } from './pos.js'
import { isProperNoun } from './pos-tags.js'

const CAPITALISED_POSSESSIVE = /^[\p{Lu}][\p{L}\p{M}]*['’](?:s|S)?$/u
const CAPITAL_START = /^\p{Lu}/u
const HAS_LOWER = /\p{Ll}/u

const WHITESPACE_RUN = /\s+/gu
const WHITESPACE_CHAR = /\s/u

const TIC_CACHE_LIMIT = 256
/** @type {Map<string, Promise<AnalyzedMessage>>} */
const cache = new Map()

/**
 * A capitalised word with a lowercase letter. An ALL-CAPS shout is not a name.
 * @param {string} text
 * @returns {boolean}
 */
function capitalisedName(text) {
  return CAPITAL_START.test(text) && HAS_LOWER.test(text)
}

/**
 * Quote delimited segments of one sentence, clipped to its range and closed with the tail after the last overlapping quote.
 * @param {AnalyzedSentence} sentence
 * @param {ReadonlyArray<readonly [number, number]>} quotes
 * @returns {Sentence[]}
 */
function quoteSegments(sentence, quotes) {
  /** @type {Sentence[]} */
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
 * Split sentences at quote boundaries, keeping quoted wording as its own fragment.
 * Tokens either side of a quote are not contiguous prose, so no gram bridges the marks, while dialogue still counts on its own tokens.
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
 * Whether a piece opens a quote after walking back over spaces and emphasis markers.
 * A capital there is dialogue casing, not a name, so it must not enter the proper forms and suppress the word across the reply.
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
 * Fill skeleton tokens from word pieces, skipping stopwords and proper nouns. Keep the lowercased form unless analysis carries a lemma.
 * A capitalised possessive counts as a name because invented names get no proper noun reading.
 * @param {AnalyzedSentence[]} analyzed
 * @param {{ start: number, end: number }[]} ranges
 * @param {AnnotatedPiece[]} found
 * @param {string} masked
 */
function fillSkeletonTokens(analyzed, ranges, found, masked) {
  /** @type {Set<number>} */
  const startedRanges = new Set()
  /** @type {Set<number>} */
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
    if (capitalisedName(piece.text) && !isQuoteInitial(masked, piece))
      properForms.add(piece.text.toLowerCase())
  })
  /**
   * Whether a piece is a name. The sentence head never counts because the tagger reads a capitalised common noun there as a proper noun.
   * @param {number} at
   * @returns {boolean}
   */
  const isProper = (at) =>
    capitalisedName(found[at]?.text ?? '') && isProperNoun(found, at) && !headIndexes.has(at)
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
 * Retained skeleton tokens per sentence of one message. Masking blanks ranges without shrinking text, so offsets still index the original message.
 * Split at blanked guarded ranges so no gram bridges hidden text. Plain markup stays unguarded, so emphasis joins.
 * @param {string} mes
 * @param {string[]} opaqueTags
 * @returns {Promise<AnalyzedMessage>}
 */

async function analyze(mes, opaqueTags) {
  const lane = parseMarkup(mes, { opaqueTags }).lane(LANES.tic)
  const { masked, quotes } = lane
  const found = segmentWords(masked)
  const ranges = sentences(masked)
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
  return { sentences: split, masked, quotes }
}

/**
 * Cache by message text and opaque tag list together. Analysis depends on the tag list, so reuse under other tags would leak hidden text.
 * The cache stays bounded. A hit moves back to most recently used, so eviction drops the stalest analysis.
 * @param {string} mes
 * @param {string[]} opaqueTags
 * @returns {Promise<AnalyzedMessage>}
 */
function cachedAnalysis(mes, opaqueTags) {
  const key = JSON.stringify([mes, opaqueTags])
  let found = cache.get(key)
  if (found) {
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
 * Contiguous 1 to 4 token grams. A whole sentence gram marks whole, which spares short sentences from the bigram reply floor.
 * Unigrams need the unigram reply floor because one content word in a few replies is ordinary prose, not yet a habit.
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
 * Collapse whitespace in one sentence fragment and remap detector spans onto the displayed text.
 * Detector spans start and end on word pieces, so every boundary lands on a non-space character.
 * @param {string} raw
 * @param {Span[]} spans
 * @returns {ContextSentence}
 */
function contextSentence(raw, spans) {
  /** @type {Set<number>} */
  const wanted = new Set()
  for (const span of spans) {
    wanted.add(span.start)
    wanted.add(span.end)
  }
  /** @type {Map<number, number>} */
  const boundaries = new Map()
  let text = ''
  let gap = false
  for (let at = 0; at < raw.length; at++) {
    if (WHITESPACE_CHAR.test(raw[at])) {
      if (text) gap = true
      continue
    }
    if (gap) {
      text += ' '
      gap = false
    }
    if (wanted.has(at)) boundaries.set(at, text.length)
    text += raw[at]
    if (wanted.has(at + 1)) boundaries.set(at + 1, text.length)
  }
  return {
    text,
    matches: spans.map(({ start, end }) => ({
      start: boundaries.get(start) ?? 0,
      end: boundaries.get(end) ?? text.length,
    })),
  }
}

/**
 * Grams of one sentence grouped by key, so every repeated match shares one context entry.
 * @param {AnalyzedSentence} sentence
 * @returns {Map<string, Gram[]>}
 */
function gramsByKey(sentence) {
  /** @type {Map<string, Gram[]>} */
  const byKey = new Map()
  for (const gram of gramsOf(sentence)) {
    const grams = byKey.get(gram.key)
    if (grams) grams.push(gram)
    else byKey.set(gram.key, [gram])
  }
  return byKey
}

/**
 * Occurrence for one key, created on its first gram.
 * @param {Map<string, Occurrence>} found
 * @param {string} key
 * @param {number} length
 * @param {number} at
 * @returns {Occurrence}
 */
function occurrenceFor(found, key, length, at) {
  const known = found.get(key)
  if (known) return known
  const occurrence = {
    key,
    length,
    replies: new Set(),
    phrase: '',
    surfaceForms: new Set(),
    contexts: new Map(),
    lastReply: at,
    whole: false,
  }
  found.set(key, occurrence)
  return occurrence
}

/**
 * Record whole-sentence coverage and every surface form from the grams found in one sentence.
 * @param {Occurrence} occurrence
 * @param {string} masked
 * @param {Gram[]} grams
 */
function recordGrams(occurrence, masked, grams) {
  for (const gram of grams) {
    occurrence.whole ||= gram.whole
    const phrase = squash(masked.slice(gram.start, gram.end))
    occurrence.phrase = phrase
    if (![...occurrence.surfaceForms].some((form) => form.toLowerCase() === phrase.toLowerCase()))
      occurrence.surfaceForms.add(phrase)
  }
}

/**
 * Store one matching sentence for the reply, carrying every detector span in it.
 * @param {Occurrence} occurrence
 * @param {number} at
 * @param {string} masked
 * @param {AnalyzedSentence} sentence
 * @param {Gram[]} grams
 */
function recordContext(occurrence, at, masked, sentence, grams) {
  const raw = masked.slice(sentence.start, sentence.end)
  const spans = grams.map((gram) => ({
    start: gram.start - sentence.start,
    end: gram.end - sentence.start,
  }))
  let contexts = occurrence.contexts.get(at)
  if (!contexts) {
    contexts = []
    occurrence.contexts.set(at, contexts)
  }
  contexts.push(contextSentence(raw, spans))
}

/**
 * Every gram occurrence in the windowed replies, visited in chat order so the stored surface form comes from the most recent reply.
 * Surface forms differing only by capitalisation count as one variant.
 * A context stores one entry per matching sentence per reply, with every gram span in it, so duplicates stay marked and the reply still counts once.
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
      for (const [key, grams] of gramsByKey(sentence)) {
        const occurrence = occurrenceFor(found, key, grams[0].length, at)
        occurrence.replies.add(at)
        occurrence.lastReply = at
        recordGrams(occurrence, analysis.masked, grams)
        recordContext(occurrence, at, analysis.masked, sentence, grams)
      }
    }
  })
  return found
}

/** Drops every cached message analysis. */
export function clearTicCache() {
  cache.clear()
}

export { cachedAnalysis, gramsOf }

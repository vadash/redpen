// @ts-strict

// Remainder preview: what survives of one sentence after a cut, shown as live cleanup leaves it.
// Slice local edge emphasis and opening capitalisation stay here. Shared cleanup primitives do the seam work.

import {
  capitaliseSliceOpening,
  isSentenceOpening,
  quoteOpensSentence,
} from '../cut/cut-capitalise.js'
import { parityClosingQuotes, scrubFragmentText } from '../cut/cut-cleanup.js'
import { lowercaseAfter, trailingQuote } from '../cut/cut-text.js'
import { ANY_WHITESPACE } from '../cut/cut-tidy.js'
import { BR_SENTINEL, overlapsSentence, sliceWalk, WORD_CHAR } from './debug-stream.js'

/** @typedef {import('../core/types.js').Range} Range */
/** @typedef {import('../core/types.js').ReadonlyRange} ReadonlyRange */
/** @typedef {import('../core/types.js').Sentence} Sentence */
/** @typedef {import('./debug-export-types.js').TagPiece} TagPiece */
/** @typedef {import('./debug-export-types.js').NumberedCut} NumberedCut */

const TAG_STRIP = /<\/?[A-Za-z][\w:-]*(?:\s[^>]*)?>/gu
const SPACE_OR_TAB = /[ \t]/u
const OPENING_RUN = /^[ \t*_"“«]*$/u
const EMPHASIS_BOUNDARY_BEFORE = /[.!?…[,;:]/u
const LEADING_EDGE_PUNCT = /^(?:[,;:]+|[—–]+)[ \t]*/u
const QUOTED_COMMA_END = /[,;]+([”’»"])[ \t]*$/u
const TRAILING_COMMAS = /[,;]+$/u
const CLOSING_QUOTE_CHARS = new Set(['"', '”', '’', '»'])
const SENTENCE_TERMINAL = /[.!?…—–]["”’»]?$/u
const TERMINAL_BEFORE_QUOTE = /[.!?…]/u

/**
 * Apply the live seam scrub to slice text so the preview shows no spacing that live cleanup already removed.
 * Straight quotes pair over the slice alone. The slice is already whitespace collapsed, so no double space collapse runs.
 * @param {string} text
 * @returns {string}
 */
function scrubRemainder(text) {
  return scrubFragmentText(text, parityClosingQuotes(text), 0, {
    collapseSpaces: false,
    smartClosersFirst: false,
  })
}

/**
 * Drop emphasis runs at the slice edges that have no partner inside the slice. Paired runs stay.
 * A partner may sit outside the slice, so drop a trailing run only when no marker remains inside and it sits at a clause or sentence boundary.
 * @param {string} text
 * @returns {string}
 */
function stripUnpairedEmphasisEdges(text) {
  let out = text
  for (const marker of ['*', '_']) out = stripUnpairedMarker(out, marker)
  return out
}

/**
 * One marker's edge runs in `stripUnpairedEmphasisEdges`.
 * @param {string} text
 * @param {string} marker
 * @returns {string}
 */
function stripUnpairedMarker(text, marker) {
  if (!text.includes(marker)) return text
  let out = text
  let lead = 0
  while (out[lead] === marker) lead++
  if (lead > 0 && out.split(marker).length - 1 === lead) out = out.slice(lead).trimStart()
  let trailing = 0
  while (trailing < out.length && out[out.length - 1 - trailing] === marker) trailing++
  if (trailing > 0) {
    const rest = out.slice(0, out.length - trailing)
    const before = rest.trimEnd().at(-1) ?? ''
    if (!rest.includes(marker) && (before === '' || EMPHASIS_BOUNDARY_BEFORE.test(before)))
      out = rest.trimEnd()
  }
  return out
}

/**
 * Whether a straight quote at `at` closes a pair in the masked lane, so an attribute quote in markup cannot invert parity.
 * @param {string} original
 * @param {ReadonlyArray<ReadonlyRange>} quotes
 * @param {number} at
 * @returns {boolean}
 */
function straightCloser(original, quotes, at) {
  return quotes.some(([start, end]) => end === at + 1 && original[start] === '"')
}

/**
 * Closing quote just past a cut that crosses this sentence's end.
 * @param {string} original
 * @param {number} end
 * @param {ReadonlyArray<Range>} omit
 * @param {ReadonlyArray<ReadonlyRange>} quotes
 * @returns {number}
 */
function crossedQuoteAt(original, end, omit, quotes) {
  let at = -1
  for (const [start, rangeEnd] of omit) {
    if (start >= end || rangeEnd <= end) continue
    at = Math.max(at, rangeEnd)
  }
  if (at < 0 || !CLOSING_QUOTE_CHARS.has(original[at] ?? '')) return -1
  if (original[at] === '"' && !straightCloser(original, quotes, at)) return -1
  return at
}

/**
 * @param {string} text
 * @param {string} quote
 * @returns {string}
 */
function sealQuote(text, quote) {
  const body = text.replace(TRAILING_COMMAS, '')
  return `${SENTENCE_TERMINAL.test(body) ? body : `${body}.`}${quote}`
}

/**
 * Whether a closing quote at `at` seals a sentence terminal just before it. Emphasis may sit between the terminal and the quote.
 * @param {string} original
 * @param {number} at
 * @param {ReadonlyArray<ReadonlyRange>} quotes
 * @returns {boolean}
 */
function sealsTerminal(original, at, quotes) {
  const quote = original[at] ?? ''
  if (!CLOSING_QUOTE_CHARS.has(quote)) return false
  let before = at - 1
  while (before >= 0 && (original[before] === '*' || original[before] === '_')) before--
  if (!TERMINAL_BEFORE_QUOTE.test(original[before] ?? '')) return false
  return quote !== '"' || straightCloser(original, quotes, at)
}

/**
 * Capitalise the remainder's first letter when a removed range covered
 * the sentence opening. A cut inside the opening run still orphans the opener, as a scorch head cut does.
 * @param {string} original
 * @param {string} text
 * @param {number} sentenceStart
 * @param {Range[]} omit
 * @param {ReadonlySet<string>} opaqueNames
 * @returns {string}
 */
function capitaliseRemainder(original, text, sentenceStart, omit, opaqueNames) {
  const head = omit.find(([start, end]) => {
    if (start <= sentenceStart && sentenceStart < end) return true
    return (
      start > sentenceStart &&
      isSentenceOpening(original, start, opaqueNames) &&
      OPENING_RUN.test(original.slice(sentenceStart, start).replace(TAG_STRIP, ''))
    )
  })
  if (!head || !isSentenceOpening(original, head[0], opaqueNames)) return text
  return capitaliseSliceOpening(text)
}

/**
 * Survivor of the first overlapping sentence after all removals drop.
 * `spans` win over report cuts because a report can miss seam punctuation.
 * Only a scorch removal orphans an attribution, so a quoted opening can move the preview to the next sentence.
 * @param {string} original
 * @param {Sentence[]} found
 * @param {TagPiece[]} pieces
 * @param {Range} span
 * @param {NumberedCut[]} numbered
 * @param {Range[]} spans
 * @param {boolean} [attribution]
 * @param {ReadonlyArray<ReadonlyRange>} [quotes]
 * @returns {string | null}
 */
function remainderOf(
  original,
  found,
  pieces,
  span,
  numbered,
  spans,
  attribution = false,
  quotes = [],
) {
  let sentence = found.find((candidate) => overlapsSentence(candidate, span))
  if (!sentence) return null
  const tagRanges = pieces.map((piece) => /** @type {Range} */ ([piece.start, piece.end]))
  const opaqueNames = new Set(pieces.filter((piece) => piece.opaque).map((piece) => piece.name))
  let first = sentenceSurvivor(original, sentence, pieces, tagRanges, numbered, spans, quotes)
  for (
    let at = found.indexOf(sentence) + 1;
    !WORD_CHAR.test(first.text) && at < found.length;
    at++
  ) {
    const next = found[at]
    if (!overlapsSentence(next, span)) break
    sentence = next
    first = sentenceSurvivor(original, sentence, pieces, tagRanges, numbered, spans, quotes)
  }
  const cleaned = capitaliseRemainder(original, first.text, sentence.start, first.omit, opaqueNames)
  if (cleaned.trim() !== '') return cleaned
  if (!attribution) return cleaned
  const next = found[found.indexOf(sentence) + 1]
  if (!next) return cleaned
  const quoteRange = first.omit.find(
    ([start, end]) =>
      trailingQuote(original, start, end) >= 0 && quoteOpensSentence(original, start),
  )
  if (!quoteRange) return cleaned
  const [, quoteEnd] = quoteRange
  if (quoteEnd > next.start) return cleaned
  if (!SPACE_OR_TAB.test(original.slice(quoteEnd, next.start))) return cleaned
  for (let at = quoteEnd; at < next.start; at++) {
    const char = original[at] ?? ''
    const inTag = tagRanges.some(([start, end]) => start <= at && at < end)
    if (!inTag && !ANY_WHITESPACE.test(char) && char !== '*' && char !== '_') return cleaned
  }
  if (lowercaseAfter(original, quoteEnd, { spaced: true }) < 0) return cleaned
  return capitaliseSliceOpening(
    sentenceSurvivor(original, next, pieces, tagRanges, numbered, spans, quotes).text,
    { attribution: true },
  )
}

/**
 * Survivor of one sentence after every overlapping removal drops, with remainder edge rules applied.
 * The end extends over a trailing emphasis run because the segmenter starts a new sentence at the marker and splits the closer from its sentence.
 * @param {string} original
 * @param {Sentence} cand
 * @param {TagPiece[]} pieces
 * @param {Range[]} tagRanges
 * @param {NumberedCut[]} numbered
 * @param {Range[]} spans
 * @returns {{ text: string, omit: Range[] }}
 */
function sentenceSurvivor(original, cand, pieces, tagRanges, numbered, spans, quotes) {
  let { end } = cand
  while (end < original.length && (original[end] === '*' || original[end] === '_')) end++
  if (sealsTerminal(original, end, quotes)) end++
  /**
   * @param {Range} range
   * @returns {boolean}
   */
  const overlaps = (range) => cand.start < range[1] && range[0] < end
  const omit =
    spans.length > 0
      ? spans.filter(overlaps)
      : numbered.filter((cut) => overlaps(cut.span)).map((cut) => cut.span)
  const raw = sliceWalk(original, cand.start, end, pieces, null, omit, true)
  let trimmed = raw.replace(/\s+/gu, ' ')
  while (trimmed.startsWith(BR_SENTINEL) || trimmed.startsWith(' ')) trimmed = trimmed.slice(1)
  while (trimmed.endsWith(BR_SENTINEL) || trimmed.endsWith(' ')) trimmed = trimmed.slice(0, -1)
  const joined = trimmed
    .replaceAll(BR_SENTINEL, '\n')
    .split('\n')
    .map((line) => line.trim())
    .join('\n')
  const cleaned = applyRemainderEdges(
    stripUnpairedEmphasisEdges(scrubRemainder(joined)),
    original,
    cand.start,
    end,
    omit,
    tagRanges,
  )
  const quoteAt = crossedQuoteAt(original, end, omit, quotes)
  const text = cleaned === '' || quoteAt < 0 ? cleaned : sealQuote(cleaned, original[quoteAt])
  return { text, omit }
}

/**
 * Drop a seam's leading separator when a removal covers the opening, at the reply edge or a later sentence, and a seam orphaned quoted comma as live cleanup drops them.
 * Normal dialogue with no seam after its quote keeps the comma. A removal after the quote or between comma and quote orphans it.
 * @param {string} cleaned
 * @param {string} original
 * @param {number} start Sentence start.
 * @param {number} end Sentence end, emphasis extended.
 * @param {Range[]} omit
 * @param {Range[]} tagRanges
 * @returns {string}
 */
function applyRemainderEdges(cleaned, original, start, end, omit, tagRanges) {
  let out = cleaned
  if (omit.some(([rangeStart, rangeEnd]) => rangeStart <= start && start < rangeEnd))
    out = out.replace(LEADING_EDGE_PUNCT, '')
  /**
   * @param {number} at
   * @returns {boolean}
   */
  const hidden = (at) =>
    omit.some(([rangeStart, rangeEnd]) => rangeStart <= at && at < rangeEnd) ||
    tagRanges.some(([rangeStart, rangeEnd]) => rangeStart <= at && at < rangeEnd)
  /**
   * @param {number} from
   * @returns {number}
   */
  const visibleBefore = (from) => {
    let at = from
    while (at >= start && (hidden(at) || ANY_WHITESPACE.test(original[at] ?? ''))) at--
    return at
  }
  const lastVisible = visibleBefore(end - 1)
  const lastChar = original[lastVisible] ?? ''
  if (lastVisible >= start && '”’»"'.includes(lastChar)) {
    const commaAt = visibleBefore(lastVisible - 1)
    const prevChar = original[commaAt] ?? ''
    const orphaned = omit.some(
      ([rangeStart, rangeEnd]) =>
        rangeStart > lastVisible || (rangeStart > commaAt && rangeEnd <= lastVisible),
    )
    if ((prevChar === ',' || prevChar === ';') && orphaned)
      out = out.replace(QUOTED_COMMA_END, (_whole, quote, offset) => {
        const head = out.slice(0, offset).trimEnd()
        return `${SENTENCE_TERMINAL.test(head) ? '' : '.'}${quote}`
      })
  }
  if (
    (lastChar === ',' || lastChar === ';') &&
    omit.some(([rangeStart]) => rangeStart > lastVisible && rangeStart < end)
  )
    out = out.replace(TRAILING_COMMAS, '')
  if (omit.length > 0 && original.slice(end).trim() === '') out = out.replace(TRAILING_COMMAS, '')
  return out
}

export { remainderOf }

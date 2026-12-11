// @ts-strict

/** @typedef {import('../core/types.js').Match} Match */
/** @typedef {import('../core/types.js').Piece} Piece */
/** @typedef {import('../core/types.js').ScorchPiece} ScorchPiece */
/** @typedef {import('../core/types.js').ScorchContext} ScorchContext */

import { segmentWords } from '../core/text.js'

// Partial-cut policy helpers shared by the remnant verdicts: kept-word
// floors, guard-name order, and piece/segment lookups over a context.
// Grammar viability (whether a cut strands a subject/head/copula) now
// comes from UD arcs in the remnant module, not from tags here.
const MIN_WORDS_KEPT = 3
const MIN_CONTENT_WORDS_KEPT = 2
const ALL_BLANK = /^\s*$/u
const SMART_CLOSING_QUOTE_COMMA = /[,;:]\s*[”’»]\s*$/u
const STRAIGHT_CLOSING_QUOTE_COMMA = /[,;:]\s*"\s*$/u
// Guard names in why-report order; the one encoding every consumer filters.
const GUARD_ORDER = Object.freeze(['fraction', 'below', 'dangling', 'hud-capped', 'comma-trim'])

/**
 * Guard names in `picked`, in why-report order.
 * @param {ReadonlySet<string>} picked
 * @returns {string[]}
 */
function guardsOf(picked) {
  return GUARD_ORDER.filter((guard) => picked.has(guard))
}
/**
 * @param {Piece} piece
 * @param {Match[]} matches
 * @returns {boolean}
 */
function removedBy(piece, matches) {
  return matches.some((match) => piece.start >= match.start && piece.end <= match.end)
}

/**
 * Whether a match opens with a comma, marking a comma-led clause trim.
 * A match nested inside a comma-led match counts too: the outer span
 * already exempts the whole clause, so its sub-matches must not
 * re-trigger the dangling guard from inside deleted text.
 * @param {ScorchContext} context
 * @param {Match} match
 * @param {Match[]} [inSentence]
 * @returns {boolean}
 */
function isCommaLed(context, match, inSentence = []) {
  if (context.masked[match.start] === ',') return true
  return inSentence.some(
    (other) =>
      other !== match &&
      context.masked[other.start] === ',' &&
      match.start >= other.start &&
      match.end <= other.end,
  )
}

/**
 * Word pieces of the context inside `[start, end]`.
 * @param {ScorchContext} context
 * @param {number} start
 * @param {number} end
 * @returns {ScorchPiece[]}
 */
function piecesIn(context, start, end) {
  return context.found.filter((piece) => piece.start >= start && piece.end <= end)
}

/**
 * Merged word segments of the masked text inside `[start, end]`, offsets
 * rebased to the full text.
 * @param {ScorchContext} context
 * @param {number} start
 * @param {number} end
 * @returns {Piece[]}
 */
function segmentsIn(context, start, end) {
  return segmentWords(context.masked.slice(start, end)).map((segment) => ({
    ...segment,
    start: segment.start + start,
    end: segment.end + start,
  }))
}

export {
  ALL_BLANK,
  GUARD_ORDER,
  MIN_CONTENT_WORDS_KEPT,
  MIN_WORDS_KEPT,
  SMART_CLOSING_QUOTE_COMMA,
  STRAIGHT_CLOSING_QUOTE_COMMA,
  guardsOf,
  isCommaLed,
  piecesIn,
  removedBy,
  segmentsIn,
}

// @ts-strict

/** @typedef {import('../core/types.js').Range} Range */
/** @typedef {import('../core/types.js').ScoredPiece} ScoredPiece */
/** @typedef {import('../core/types.js').Span} Span */
/** @typedef {import('../core/types.js').UdToken} UdToken */

import { HAS_WORD, MIN_WORDS_KEPT, overlaps } from '../core/text.js'
import { STILL_SLOP, isHotRun, wordPieces } from './cut-model-candidates.js'
import { headRemainderHasVerb, tailDropsClause, tailStrands } from './cut-model-validate.js'
import { appendPairs } from './cut-scorch-parenthetical.js'

const SEPARATOR = /[\s,;:]/u
const SPACE = /[ \t]/u
const MODIFIER = /^(?:acl|advcl|amod|xcomp)\b/u
const SUBJECT = /^(?:nsubj|csubj)/u
const ABSOLUTE =
  /^\s+(?:(?:the|a|an|his|her|its|their|my|our|your)\s+)?(?:[\p{L}’'-]+\s+){1,3}[\p{L}’'-]+ing\b/iu

/**
 * Adjacent commas can enclose a modifier. A comma inside a paired aside
 * cannot close a modifier outside it.
 * @param {string} body
 * @param {Range[]} pairs
 */
function appendCommaPairs(body, pairs) {
  const asides = pairs.length
  let open = -1
  for (const mark of body.matchAll(/[,;:()—]/gu)) {
    if (
      mark[0] !== ',' ||
      pairs.some(([from, to], at) => at < asides && from <= mark.index && mark.index < to)
    ) {
      open = -1
      continue
    }
    if (open >= 0) pairs.push([open, mark.index + 1])
    open = mark.index
  }
}

/**
 * The scorer and UD parser must see the same seam as the live cut.
 * Paired tight dashes already leave one dash between the words.
 * @param {string} body
 * @param {number} start
 * @param {number} end
 * @returns {Span | null}
 */
function middleSpan(body, start, end) {
  if (HAS_WORD.test(body[start - 1]) && HAS_WORD.test(body[end])) return null
  if (body[start] === ',' && ABSOLUTE.test(body.slice(end))) return { start, end: end - 1 }
  let from = start
  if (SEPARATOR.test(body[end])) {
    while (from > 0 && SPACE.test(body[from - 1])) from--
  }
  return { start: from, end }
}

/**
 * @param {ScoredPiece[]} words
 * @param {number} first
 * @param {number} after
 */
function commaBleed(words, first, after) {
  return (words[first - 1]?.prob ?? 0) >= STILL_SLOP || (words[after]?.prob ?? 0) >= STILL_SLOP
}

/**
 * @param {string} body
 * @param {ScoredPiece[]} scored
 * @returns {Span[]}
 */
function middleCandidates(body, scored) {
  /** @type {Range[]} */
  const pairs = []
  appendPairs(body, 0, body.length, pairs)
  appendCommaPairs(body, pairs)
  if (pairs.length === 0) return []
  const words = wordPieces(scored)
  if (words.length <= MIN_WORDS_KEPT) return []
  /** @type {Span[]} */
  const candidates = []
  for (const [start, end] of pairs) {
    if (words[0].end > start || words[words.length - 1].start < end) continue
    const first = words.findIndex((word) => word.start >= start)
    const after = words.findIndex((word) => word.start >= end)
    if (first === after || words.length - (after - first) < MIN_WORDS_KEPT) continue
    if (body[start] === ',' && commaBleed(words, first, after)) continue
    if (!isHotRun(words.slice(first, after))) continue
    const span = middleSpan(body, start, end)
    if (span) candidates.push(span)
  }
  return candidates
}

/**
 * A list of actions may have only one coordinator, attached to the last
 * verb. The middle verb still carries an action. Bare participles can
 * describe the surrounding action without introducing another one.
 * @param {UdToken[]} tokens
 * @param {number} at
 * @returns {boolean}
 */
function independentPredicate(tokens, at) {
  const token = tokens[at]
  if (token.deprel === 'cop' || token.upos === 'AUX') return true
  if (token.upos !== 'VERB') return false
  if (token.head === 0) return true
  if (token.text.toLowerCase().endsWith('ing')) return false
  if (!MODIFIER.test(token.deprel)) return true
  return tokens.some((child) => child.head === at + 1 && SUBJECT.test(child.deprel))
}

/**
 * @param {UdToken[]} tokens
 * @param {UdToken[]} remainderTokens
 * @param {Span} span
 * @returns {boolean}
 */
function middleValid(tokens, remainderTokens, span) {
  if (tokens.length === 0 || !headRemainderHasVerb(remainderTokens)) return false
  if (tailDropsClause(tokens, span) || tailStrands(tokens, span)) return false
  return !tokens.some(
    (token, at) =>
      overlaps(token.start, token.end, span.start, span.end) && independentPredicate(tokens, at),
  )
}

export { middleCandidates, middleValid }

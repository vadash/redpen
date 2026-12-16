// @ts-strict

// Interior paired-aside candidates validated directly through `arcRule()`,
// kept-subgraph verb checks, and unified finite-clause preservation.
/** @typedef {import('../core/types.js').Range} Range */
/** @typedef {import('../core/types.js').ScoredPiece} ScoredPiece */
/** @typedef {import('../core/types.js').Span} Span */
/** @typedef {import('../core/types.js').UdToken} UdToken */

import { HAS_WORD, MIN_WORDS_KEPT } from '../core/text.js'
import { isHotRun, spanFloor, stillSlop, wordPieces } from './cut-model-candidates.js'
import { arcRule } from '../scorch/ud-arcs.js'
import {
  keptTokensHaveVerb,
  tailDropsClause,
  tailStrands,
  tokensInSpan,
} from './cut-model-validate.js'
import { appendPairs } from './cut-scorch-parenthetical.js'

const SEPARATOR = /[\s,;:]/u
const SPACE = /[ \t]/u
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
 * @param {number} limit
 */
function commaBleed(words, first, after, limit) {
  return (words[first - 1]?.prob ?? 0) >= limit || (words[after]?.prob ?? 0) >= limit
}

/**
 * @param {string} body
 * @param {ScoredPiece[]} scored
 * @param {readonly UdToken[]} [tokens]
 * @param {number} [floor]
 * @param {number} [bleedLimit]
 * @returns {Span[]}
 */
function middleCandidates(
  body,
  scored,
  tokens = undefined,
  floor = spanFloor(),
  bleedLimit = stillSlop(),
) {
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
    if (body[start] === ',' && commaBleed(words, first, after, bleedLimit)) continue
    if (!isHotRun(words.slice(first, after), tokens, floor)) continue
    const span = middleSpan(body, start, end)
    if (span) candidates.push(span)
  }
  return candidates
}

/**
 * An intrusive non-verbal modifier aside between a verb and its object (`He sets, jaw tight, the cup down`)
 * can trick UD into attaching the post-aside noun to the deleted `advmod` inside the commas.
 * Exclude such impossible post-aside heads when checking `arcRule()`.
 * @param {UdToken[]} tokens
 * @param {Set<number>} deleted
 * @param {Span} span
 * @returns {boolean}
 */
function asideStrands(tokens, deleted, span) {
  if (!tailStrands(tokens, span)) return false
  const hasVerbalDeleted = [...deleted].some(
    (idx) => tokens[idx].upos === 'VERB' || tokens[idx].upos === 'AUX',
  )
  if (hasVerbalDeleted) return true
  /** @type {Set<number>} */
  const crossAside = new Set()
  tokens.forEach((token, idx) => {
    if (deleted.has(idx) || token.start < span.end) return
    const headIdx = token.head - 1
    if (headIdx >= 0 && deleted.has(headIdx) && tokens[headIdx].deprel === 'advmod')
      crossAside.add(idx)
  })
  if (crossAside.size === 0) return true
  return arcRule(tokens, deleted, 0, tokens.length, crossAside).promote
}

/**
 * Validate an interior omission directly against `bodyTokens` using `arcRule()`,
 * kept-subgraph verb checks, and unified finite-clause preservation.
 * @param {UdToken[]} tokens
 * @param {Span} span
 * @param {string} [body]
 * @returns {boolean}
 */
function middleValid(tokens, span, body) {
  if (tokens.length === 0) return false
  const deleted = tokensInSpan(tokens, span)
  if (!keptTokensHaveVerb(tokens, deleted)) return false
  return !tailDropsClause(tokens, span, body, true) && !asideStrands(tokens, deleted, span)
}

export { middleCandidates, middleValid }

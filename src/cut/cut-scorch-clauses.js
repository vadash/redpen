// @ts-strict

// Clause widening runs before the remnant verdict so viable clauses can survive partial cuts.
/** @typedef {import('../core/types.js').Sentence} Sentence */
/** @typedef {import('../core/types.js').Match} Match */
/** @typedef {import('../core/types.js').ScorchContext} ScorchContext */

import { arcRule } from '../scorch/ud-arcs.js'
import {
  belowFloors,
  clauseCeiling,
  partialVerdict,
  piecesIn,
  remnant,
  removedBy,
} from './cut-scorch-remnant.js'
import { extendParentheticals } from './cut-scorch-parenthetical.js'

const ALL_BLANK = /^\s*$/u

/**
 * Base deprel before any `:` subtype.
 * @param {{ deprel: string }} token
 * @returns {string}
 */
function deprelBase(token) {
  return token.deprel.split(':')[0]
}

/**
 * End of the comma clause at `match`: next `,`/`;`, else the last word.
 * A match inside a quote stops at the quote's own sentence punctuation,
 * so a fused attribution after the closing mark never joins the cut.
 * @param {ScorchContext} context
 * @param {Sentence} sentence
 * @param {Match} match
 * @returns {number}
 */
function trailingClauseEnd(context, sentence, match) {
  const { masked, found } = context
  const { end: matchEnd } = match
  const { end: ceiling, boundary: boundaryPattern } = clauseCeiling(context, sentence, match)
  const boundary = masked.slice(matchEnd, ceiling).search(boundaryPattern)
  if (boundary >= 0) return matchEnd + boundary
  let end = matchEnd
  for (const piece of found) {
    if (piece.start >= matchEnd && piece.end <= ceiling) end = Math.max(end, piece.end)
  }
  return end
}

/**
 * Widen a comma-led match to its clause end so trailing modifiers die
 * with the deleted head instead of forcing a whole cut.
 * @param {Match[]} matches
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @returns {Match[]}
 */
function extendCommaClauses(matches, sentence, context) {
  return matches.map((match) =>
    context.masked[match.start] === ','
      ? { ...match, end: Math.max(match.end, trailingClauseEnd(context, sentence, match)) }
      : match,
  )
}

/**
 * A deleted conjunct takes its adjacent coordinator, so the kept conjunct does not end in `and`.
 * @param {Match[]} matches
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @returns {Match[]}
 */
function extendCoordinators(matches, sentence, context) {
  const at = context.sentences.findIndex(
    (candidate) => sentence.start >= candidate.start && sentence.end <= candidate.end,
  )
  const tokens = context.ud[at] ?? []
  return matches.map((match) => {
    const conjunct = tokens.findIndex(
      (token) =>
        token.start >= match.start && token.end <= match.end && deprelBase(token) === 'conj',
    )
    if (conjunct < 0) return match
    const coordinator = tokens.find(
      (token) =>
        token.head === conjunct + 1 &&
        deprelBase(token) === 'cc' &&
        token.start >= sentence.start &&
        token.end <= match.start &&
        ALL_BLANK.test(context.masked.slice(token.end, match.start)),
    )
    return coordinator ? { ...match, start: coordinator.start } : match
  })
}

const POST_COMMA = /,[ \t]*(?:and[ \t]+)?$/u

/**
 * Whether deleting `match` strands the post-comma tail it heads.
 * @param {ScorchContext} context
 * @param {Sentence} sentence
 * @param {Match} match
 * @returns {boolean}
 */
function tailArcPromotes(context, sentence, match) {
  const at = context.sentences.findIndex(
    (candidate) => sentence.start >= candidate.start && sentence.end <= candidate.end,
  )
  if (at < 0) return false
  const tokens = context.ud?.[at] ?? []
  if (tokens.length === 0) return false
  const before = context.masked.slice(sentence.start, match.start)
  const tailStart = POST_COMMA.test(before) ? sentence.start + before.lastIndexOf(',') : match.start
  const { end: ceiling, boundary: boundaryPattern } = clauseCeiling(context, sentence, match)
  const boundary = context.masked.slice(match.end, ceiling).search(boundaryPattern)
  const boundaryAt = boundary < 0 ? ceiling : match.end + boundary
  const lo = tokens.findIndex((token) => token.end > tailStart)
  const hiAt = tokens.findIndex((token) => token.start >= boundaryAt)
  const hi = hiAt < 0 ? tokens.length : hiAt
  if (lo < 0 || hi <= lo) return false
  /** @type {Set<number>} */
  const deleted = new Set()
  tokens.forEach((token, index) => {
    if (token.start < match.end && match.start < token.end) deleted.add(index)
  })
  return arcRule(tokens, deleted, lo, hi).promote
}

/**
 * Widen a match heading a post-comma tail to the comma and tail end.
 * @param {Match[]} matches
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @returns {Match[]}
 */
function extendPostCommaTails(matches, sentence, context) {
  return matches.map((match) => {
    const before = context.masked.slice(sentence.start, match.start)
    if (context.masked[match.start] === ',' || !POST_COMMA.test(before)) return match
    const start = sentence.start + before.lastIndexOf(',')
    const end =
      match.end > sentence.end
        ? (piecesIn(context, match.start, sentence.end).at(-1)?.end ?? sentence.end)
        : Math.max(match.end, trailingClauseEnd(context, sentence, match))
    const terminal =
      piecesIn(context, match.end, end).every((piece) => removedBy(piece, matches)) &&
      !belowFloors(remnant({ start: sentence.start, end: start }, context, matches))
    if (!terminal && !tailArcPromotes(context, sentence, match)) return match
    return { ...match, start, end }
  })
}

/**
 * Shared sentence and quote verdict. Retry dangling comma-led matches at their clause end before whole fallback.
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @param {Match[]} matches
 * @returns {{ removed: Match[], verdict: import('../core/types.js').PartialVerdict }}
 */
function clauseVerdict(sentence, context, matches) {
  const coordinated = extendCoordinators(matches, sentence, context)
  const parenthetical = extendParentheticals(coordinated, sentence, context.masked, context.quotes)
  const widened = extendPostCommaTails(parenthetical.matches, sentence, context)
  const verdict = partialVerdict(sentence, context, widened, parenthetical.ranges)
  if (!verdict.whole || !verdict.dangling || !verdict.commaTrim)
    return { removed: widened, verdict }
  const extended = extendCommaClauses(widened, sentence, context)
  if (!extended.some((match, at) => match.end !== widened[at]?.end))
    return { removed: widened, verdict }
  const retried = partialVerdict(sentence, context, extended, parenthetical.ranges)
  return retried.whole ? { removed: widened, verdict } : { removed: extended, verdict: retried }
}

export { clauseVerdict, extendCommaClauses }

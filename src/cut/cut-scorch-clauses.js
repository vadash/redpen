// @ts-strict

// Clause widening runs before the remnant verdict so viable clauses can survive partial cuts.
/** @typedef {import('../core/types.js').Range} Range */
/** @typedef {import('../core/types.js').Sentence} Sentence */
/** @typedef {import('../core/types.js').Match} Match */
/** @typedef {import('../core/types.js').ScorchContext} ScorchContext */
/** @typedef {import('../core/types.js').UdToken} UdToken */

import { segmentWords } from '../core/text.js'
import { arcRule } from '../scorch/ud-arcs.js'
import { belowFloors, clauseCeiling, piecesIn, remnant, removedBy } from './cut-scorch-remnant.js'

const ALL_BLANK = /^\s*$/u
const QUOTE_CLAUSE_BOUNDARY = /[,;.!?…]/u
const SUBJECT_DEPRELS = new Set(['nsubj', 'csubj', 'expl'])
const LEADING_JOIN = /,[ \t]+and\b/giu
const LEADING_JOIN_WORD_LIMIT = 6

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
 * Base deprel before any `:` subtype.
 * @param {{ deprel: string }} token
 * @returns {string}
 */
function deprelBase(token) {
  return token.deprel.split(':')[0]
}

/**
 * Whether tokens in `[start, end)` hold a kept finite predicate with a
 * kept subject, so the clause can stand when the leading clause goes.
 * @param {UdToken[]} tokens
 * @param {number} start
 * @param {number} end
 * @param {Match[]} removed
 * @returns {boolean}
 */
function finiteClause(tokens, start, end, removed) {
  const kept = tokens
    .map((token, at) => ({ token, at }))
    .filter(
      ({ token }) =>
        token.start >= start &&
        token.end <= end &&
        !removedBy({ start: token.start, end: token.end }, removed),
    )
  for (const { token, at } of kept) {
    if (token.upos !== 'VERB' && token.upos !== 'AUX') continue
    const subject = kept.some(
      ({ token: child }) => child.head === at + 1 && SUBJECT_DEPRELS.has(deprelBase(child)),
    )
    if (subject) return true
  }
  return false
}

/**
 * Whether the clause after one comma-and join is independent and above
 * the kept-word floors, returning the coordinator end or -1.
 * @param {ScorchContext} context
 * @param {Sentence} sentence
 * @param {Match} match
 * @param {Match[]} matches
 * @param {number} ccEnd
 * @param {number} ceiling
 * @returns {number}
 */
function leadingJoinEnd(context, sentence, match, matches, ccEnd, ceiling) {
  let clauseStart = ccEnd
  while (
    clauseStart < ceiling &&
    (context.masked[clauseStart] === ' ' || context.masked[clauseStart] === '\t')
  )
    clauseStart++
  if (clauseStart >= ceiling) return -1
  const boundary = context.masked.slice(clauseStart, ceiling).search(QUOTE_CLAUSE_BOUNDARY)
  const clauseEnd = boundary < 0 ? ceiling : clauseStart + boundary
  if (
    matches.some((other) => other !== match && other.start < clauseEnd && clauseStart < other.end)
  )
    return -1
  const tokens = context.ud?.[context.sentences.indexOf(sentence)] ?? []
  if (!finiteClause(tokens, clauseStart, clauseEnd, matches)) return -1
  if (belowFloors(remnant({ start: clauseStart, end: clauseEnd }, context, matches))) return -1
  return ccEnd
}

/**
 * End of a leading match's trim: the coordinator of a nearby comma-and
 * clause that can stand alone. Return null when a valid clause sits too
 * far away; -1 means no independent comma-and clause follows.
 * @param {ScorchContext} context
 * @param {Sentence} sentence
 * @param {Match} match
 * @param {Match[]} matches
 * @returns {number | null}
 */
function leadingTrimEnd(context, sentence, match, matches) {
  if (context.masked[match.start] === ',') return -1
  const keptBefore = piecesIn(context, sentence.start, match.start).some(
    (piece) => !removedBy(piece, matches),
  )
  if (keptBefore) return -1
  const { end: ceiling } = clauseCeiling(context, sentence, match)
  const tail = context.masked.slice(match.end, ceiling)
  for (const join of tail.matchAll(LEADING_JOIN)) {
    const comma = match.end + (join.index ?? 0)
    const ccEnd = comma + join[0].length
    if (leadingJoinEnd(context, sentence, match, matches, ccEnd, ceiling) < 0) continue
    return segmentWords(context.masked.slice(match.end, comma)).length <= LEADING_JOIN_WORD_LIMIT
      ? ccEnd
      : null
  }
  return -1
}

/**
 * Extend a leading match across a nearby comma-and clause. Distant
 * joins stay untouched so long scene clauses do not get swept away.
 * @param {Match[]} matches
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @returns {{ matches: Match[], trimRanges: Range[] }}
 */
function extendLeadingTrims(matches, sentence, context) {
  /** @type {Match[]} */
  const extended = []
  /** @type {Range[]} */
  const trimRanges = []
  let active = matches
  for (const match of matches) {
    const end = leadingTrimEnd(context, sentence, match, active)
    if (end === null) {
      active = active.filter((other) => other !== match)
      continue
    }
    if (end > match.end) {
      extended.push({ ...match, end })
      trimRanges.push([match.start, end])
    } else extended.push(match)
  }
  return { matches: extended, trimRanges }
}

export { extendCommaClauses, extendCoordinators, extendLeadingTrims, extendPostCommaTails }

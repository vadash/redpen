// @ts-strict

// Remainder validation for model-lane candidates: a cut stands only
// when the kept subgraph still reads as a clause with a finite verb,
// passes `arcRule()`, and preserves coordinated finite payload clauses.
/** @typedef {import('../core/types.js').ScoredPiece} ScoredPiece */
/** @typedef {import('../core/types.js').Span} Span */
/** @typedef {import('../core/types.js').UdToken} UdToken */

import { verbForm } from '../scorch/pos.js'
import { arcRule } from '../scorch/ud-arcs.js'
import { dropsEvent, isBeatConjPredicate } from './cut-model-actions.js'
import { stillSlop, tailOf } from './cut-model-candidates.js'
import { restoreSpan } from './cut-span.js'

/** @type {ReadonlySet<number>} */
const EMPTY_SET = new Set()
const CLAUSE_COORDINATORS = new Set(['and', 'but', 'or', 'nor', 'so', 'yet'])

/**
 * Direct non-deleted children of `headIdx` in `tokens`.
 * @param {readonly UdToken[]} tokens
 * @param {number} headIdx
 * @param {ReadonlySet<number>} deleted
 * @returns {UdToken[]}
 */
function keptChildrenOf(tokens, headIdx, deleted) {
  const target = headIdx + 1
  /** @type {UdToken[]} */
  const children = []
  for (let at = 0; at < tokens.length; at++) {
    if (!deleted.has(at) && tokens[at].head === target) children.push(tokens[at])
  }
  return children
}

/**
 * Copular predicate accepts through its kept `cop` child. A verb or aux root
 * needs an `aux` child or a non-participle wink form; a subjectless past-only
 * root rejects as a fragment rather than an imperative.
 * @param {readonly UdToken[]} tokens
 * @param {number} rootAt
 * @param {ReadonlySet<number>} [deleted]
 * @returns {boolean}
 */
function rootHasVerb(tokens, rootAt, deleted = EMPTY_SET) {
  const root = tokens[rootAt]
  if (!root || deleted.has(rootAt) || root.deprel === 'punct' || root.upos === 'PUNCT') return false
  const children = keptChildrenOf(tokens, rootAt, deleted)
  if (children.some((token) => token.deprel === 'cop')) return true
  if (root.upos !== 'VERB' && root.upos !== 'AUX') return false
  const auxLike = children.some((token) => token.deprel.startsWith('aux'))
  const hasSubject = children.some((token) => {
    const [base] = token.deprel.split(':')
    return base === 'nsubj' || base === 'csubj' || base === 'expl'
  })
  const form = verbForm(root.text)
  if (!auxLike && !hasSubject && form === 'past') return false
  return auxLike || form !== 'participle'
}

/**
 * Finite tense of a root via its kept `aux`/`cop` child or wink verb morphology.
 * @param {readonly UdToken[]} tokens
 * @param {number} rootAt
 * @param {ReadonlySet<number>} [deleted]
 * @returns {'past' | 'present'}
 */
function rootTense(tokens, rootAt, deleted = EMPTY_SET) {
  const children = keptChildrenOf(tokens, rootAt, deleted)
  const finite =
    children.find((token) => token.deprel.startsWith('aux')) ??
    children.find((token) => token.deprel === 'cop') ??
    tokens[rootAt]
  return finite && verbForm(finite.text) === 'past' ? 'past' : 'present'
}

/**
 * Whether the sentence's first finite root is present tense.
 * @param {readonly UdToken[]} tokens
 * @returns {boolean}
 */
function presentTenseSentence(tokens) {
  const rootAt = tokens.findIndex((token, at) => token.head === 0 && rootHasVerb(tokens, at))
  return rootAt >= 0 && rootTense(tokens, rootAt) === 'present'
}

/**
 * Kept root indices after removing `deleted`: non-deleted non-punct tokens whose
 * head is root (`0`) or sits inside `deleted`.
 * @param {readonly UdToken[]} tokens
 * @param {ReadonlySet<number>} deleted
 * @returns {number[]}
 */
function keptRootsOf(tokens, deleted) {
  /** @type {number[]} */
  const roots = []
  for (let at = 0; at < tokens.length; at++) {
    const token = tokens[at]
    if (deleted.has(at) || token.upos === 'PUNCT' || token.deprel === 'punct') continue
    const headAt = token.head - 1
    if (headAt < 0 || deleted.has(headAt)) roots.push(at)
  }
  return roots
}

/**
 * Whether the kept subgraph of `tokens` (excluding `deleted`) retains a valid finite root.
 * `presentReply` rejects a past-tense kept root, which after a present-tense clause reads as a dangling absolute phrase.
 * @param {readonly UdToken[]} tokens
 * @param {ReadonlySet<number>} deleted
 * @param {boolean} [presentReply]
 * @returns {boolean}
 */
function keptTokensHaveVerb(tokens, deleted, presentReply = false) {
  return keptRootsOf(tokens, deleted).some(
    (at) =>
      rootHasVerb(tokens, at, deleted) &&
      (!presentReply || rootTense(tokens, at, deleted) === 'present'),
  )
}

/**
 * Whether a standalone parsed token list contains a valid finite root.
 * @param {readonly UdToken[]} tokens
 * @param {boolean} [presentReply]
 * @returns {boolean}
 */
function tokensHaveVerb(tokens, presentReply = false) {
  return keptTokensHaveVerb(tokens, EMPTY_SET, presentReply)
}

/**
 * Indices of UD tokens overlapping any span in `spans`.
 * @param {readonly UdToken[]} tokens
 * @param {readonly Span[]} spans
 * @returns {Set<number>}
 */
function tokensInSpans(tokens, spans) {
  /** @type {Set<number>} */
  const set = new Set()
  tokens.forEach((token, at) => {
    if (spans.some((span) => token.start < span.end && span.start < token.end)) set.add(at)
  })
  return set
}

/**
 * Indices of UD tokens overlapping `span`.
 * @param {readonly UdToken[]} tokens
 * @param {Span} span
 * @returns {Set<number>}
 */
function tokensInSpan(tokens, span) {
  return tokensInSpans(tokens, [span])
}

/**
 * Whether every word piece in a rescored remainder sits below the residual-slop limit.
 * @param {ScoredPiece[]} scored
 * @param {number} [limit]
 * @returns {boolean}
 */
function isClean(scored, limit = stillSlop()) {
  return scored.every((piece) => !piece.word || piece.prob < limit)
}

/**
 * Locate a trailing hot run inside a rescored head remainder and map it back to body coordinates.
 * @param {string} body
 * @param {Span} head
 * @param {ScoredPiece[]} rescored
 * @param {number} keptCredit
 * @param {number} [floor]
 * @returns {{ coreText: string, tail: Span, inner: Span } | null}
 */
function headCore(body, head, rescored, keptCredit, floor) {
  const remainder = body.slice(0, head.start) + body.slice(head.end)
  const tailAfterHead = tailOf(rescored, keptCredit, undefined, floor)
  if (!tailAfterHead) return null
  const coreText = remainder.slice(0, tailAfterHead.start) + remainder.slice(tailAfterHead.end)
  const tail = restoreSpan(tailAfterHead, head.start, head.end)
  if (!tail) return null
  return { coreText, tail, inner: tailAfterHead }
}

/**
 * Whether a token inside a deleted span is a finite predicate (copular, aux-backed, or non-participle verb).
 * @param {readonly UdToken[]} tokens
 * @param {number} at
 * @returns {boolean}
 */
function isFinitePredicate(tokens, at) {
  const token = tokens[at]
  const copular = tokens.some((child) => child.head === at + 1 && child.deprel === 'cop')
  if (copular) return true
  if (token.upos !== 'VERB' && token.upos !== 'AUX') return false
  if (tokens.some((child) => child.head === at + 1 && child.deprel.startsWith('aux'))) return true
  return verbForm(token.text) !== 'participle'
}

/**
 * Whether a deleted token at `at` is a coordinated or interior finite clause that carries scene payload.
 * Concrete coordinated clauses stay protected, while an additive `and` reaction beat can be trimmed.
 * @param {UdToken[]} tokens
 * @param {Span} span
 * @param {string} [body]
 * @param {boolean} [interior]
 * @returns {boolean}
 */
function tailDropsClause(tokens, span, body, interior = false) {
  const allowBeat = typeof body === 'string' && body.length > 0 && !dropsEvent(tokens, span, body)

  return tokens.some((token, at) => {
    if (!(token.start < span.end && span.start < token.end)) return false
    const [base] = token.deprel.split(':')
    if (interior && (token.head === 0 || base === 'parataxis') && isFinitePredicate(tokens, at))
      return true
    if (base !== 'conj' || !isFinitePredicate(tokens, at)) return false
    const hasCoordinator = tokens.some(
      (child) =>
        child.head === at + 1 &&
        child.deprel === 'cc' &&
        child.start < span.end &&
        span.start < child.end &&
        CLAUSE_COORDINATORS.has(child.text.toLowerCase()),
    )
    if (!hasCoordinator && !interior) return false
    return !(hasCoordinator && allowBeat && isBeatConjPredicate(tokens, at, span))
  })
}

/**
 * Whether deleting `span` strands a kept token on a deleted one under `arcRule()`.
 * @param {UdToken[]} bodyTokens
 * @param {Span} span
 * @returns {boolean}
 */
function tailStrands(bodyTokens, span) {
  return arcRule(bodyTokens, tokensInSpan(bodyTokens, span)).promote
}

/**
 * Whether deleting `head` and `tail` from `bodyTokens` keeps a finite, unstranded core.
 * @param {UdToken[]} bodyTokens
 * @param {Span} head
 * @param {Span} tail
 * @param {string} body
 * @param {boolean} [presentReply]
 * @returns {boolean}
 */
function bodyHeadCoreValid(bodyTokens, head, tail, body, presentReply = false) {
  if (tailDropsClause(bodyTokens, tail, body)) return false
  const deleted = tokensInSpans(bodyTokens, [head, tail])
  const afterHead = tokensInSpan(bodyTokens, tail)
  if (arcRule(bodyTokens, afterHead, 0, bodyTokens.length, tokensInSpan(bodyTokens, head)).promote)
    return false
  return keptTokensHaveVerb(bodyTokens, deleted, presentReply)
}

/**
 * Fallback validation for a stripped head core when no body UD parse existed.
 * @param {UdToken[]} remainderTokens
 * @param {UdToken[]} coreTokens
 * @param {Span} inner
 * @param {boolean} [presentReply]
 * @returns {boolean}
 */
function headCoreValid(remainderTokens, coreTokens, inner, presentReply = false) {
  if (tailDropsClause(remainderTokens, inner)) return false
  if (arcRule(remainderTokens, tokensInSpan(remainderTokens, inner)).promote) return false
  return tokensHaveVerb(coreTokens, presentReply)
}

/**
 * @param {readonly UdToken[]} tokens
 * @param {boolean} [presentReply]
 * @returns {boolean}
 */
function headRemainderHasVerb(tokens, presentReply = false) {
  return tokensHaveVerb(tokens, presentReply)
}

export {
  bodyHeadCoreValid,
  headCore,
  headCoreValid,
  headRemainderHasVerb,
  isClean,
  keptTokensHaveVerb,
  presentTenseSentence,
  tailDropsClause,
  tailStrands,
  tokensHaveVerb,
  tokensInSpan,
  tokensInSpans,
}

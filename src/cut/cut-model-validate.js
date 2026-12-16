// @ts-strict

// Remainder validation for model-lane candidates: a cut stands only
// when the kept remainder still reads as a clause with a finite verb
// and carries no stranded slop tail.
/** @typedef {import('../core/types.js').Score} Score */
/** @typedef {import('../core/types.js').ScoredPiece} ScoredPiece */
/** @typedef {import('../core/types.js').Span} Span */
/** @typedef {import('../core/types.js').SentenceDecision} SentenceDecision */
/** @typedef {import('../core/types.js').UdParse} UdParse */
/** @typedef {import('../core/types.js').UdToken} UdToken */

import { arcRule } from '../scorch/ud-arcs.js'
import { dropsEvent, isBeatConjPredicate } from './cut-model-actions.js'
import {
  STILL_SLOP,
  headCandidates,
  hot,
  tailCandidates,
  tailOf,
  wordPieces,
} from './cut-model-candidates.js'
import { restoreSpan } from './cut-span.js'

const ING_BASE_VERBS = new Set([
  'bring',
  'cling',
  'fling',
  'ring',
  'sing',
  'sling',
  'spring',
  'sting',
  'string',
  'swing',
  'wring',
])

const PAST_ONLY_VERBS = new Set([
  'arose',
  'ate',
  'awoke',
  'bade',
  'became',
  'began',
  'beheld',
  'bent',
  'bit',
  'blew',
  'bore',
  'bought',
  'bound',
  'broke',
  'brought',
  'built',
  'burnt',
  'came',
  'caught',
  'chose',
  'clung',
  'crept',
  'dealt',
  'did',
  'drank',
  'drew',
  'dreamt',
  'drove',
  'dug',
  'dwelt',
  'fell',
  'felt',
  'fled',
  'flew',
  'flung',
  'forbade',
  'forgave',
  'forgot',
  'forsook',
  'found',
  'froze',
  'gave',
  'got',
  'grew',
  'ground',
  'had',
  'heard',
  'held',
  'hid',
  'hung',
  'kept',
  'knew',
  'knelt',
  'laid',
  'leapt',
  'learnt',
  'left',
  'lent',
  'lit',
  'lost',
  'made',
  'meant',
  'met',
  'mistook',
  'paid',
  'ran',
  'rang',
  'rode',
  'rose',
  'said',
  'sang',
  'sank',
  'sat',
  'saw',
  'sent',
  'shone',
  'shook',
  'shot',
  'showed',
  'shrank',
  'slew',
  'slid',
  'slung',
  'slunk',
  'smelt',
  'snuck',
  'sold',
  'sought',
  'spat',
  'spelt',
  'spent',
  'spilt',
  'spoilt',
  'spoke',
  'spun',
  'sprang',
  'stank',
  'stole',
  'stood',
  'strode',
  'struck',
  'strung',
  'strove',
  'stuck',
  'stung',
  'swam',
  'swept',
  'swore',
  'swung',
  'taught',
  'thought',
  'threw',
  'told',
  'took',
  'tore',
  'trod',
  'undid',
  'understood',
  'was',
  'wept',
  'were',
  'went',
  'withdrew',
  'woke',
  'won',
  'wore',
  'wound',
  'wrung',
  'wrote',
])

/**
 * Copular predicate accepts through its cop child. A verb or aux root needs an aux child, a base `-ing` surface such as `bring`, or a non-`-ing` surface, because a bare `-ing` form with no aux is a fragment continuation. A subjectless past-only root rejects as a fragment, never as an imperative.
 * @param {UdToken[]} tokens
 * @param {number} rootAt
 * @returns {boolean}
 */
function rootHasVerb(tokens, rootAt) {
  const root = tokens[rootAt]
  if (!root || root.deprel === 'punct' || root.upos === 'PUNCT') return false
  const children = tokens.filter((token) => token.head === rootAt + 1)
  if (children.some((token) => token.deprel === 'cop')) return true
  if (root.upos !== 'VERB' && root.upos !== 'AUX') return false
  const auxLike = children.some((token) => token.deprel.startsWith('aux'))
  const hasSubject = children.some((token) => {
    const [base] = token.deprel.split(':')
    return base === 'nsubj' || base === 'csubj' || base === 'expl'
  })
  const surface = root.text.toLowerCase()
  if (
    !auxLike &&
    !hasSubject &&
    ((surface.endsWith('ed') && !ED_BASE_VERBS.has(surface)) || PAST_ONLY_VERBS.has(surface))
  )
    return false
  return auxLike || ING_BASE_VERBS.has(surface) || !surface.endsWith('ing')
}

const ED_BASE_VERBS = new Set([
  'bleed',
  'breed',
  'embed',
  'exceed',
  'feed',
  'impede',
  'need',
  'precede',
  'proceed',
  'recede',
  'seed',
  'shed',
  'shred',
  'sled',
  'speed',
  'succeed',
  'wed',
])

/**
 * Finite tense of a root. An auxiliary or copula child carries the finite form; otherwise the root's surface does. Regular `-ed` and past-only surfaces are past, so a present-tense reply can reject a past-tense head remainder.
 * @param {UdToken[]} tokens
 * @param {number} rootAt
 * @returns {'past' | 'present'}
 */
function rootTense(tokens, rootAt) {
  const children = tokens.filter((token) => token.head === rootAt + 1)
  const finite =
    children.find((token) => token.deprel.startsWith('aux')) ??
    children.find((token) => token.deprel === 'cop') ??
    tokens[rootAt]
  const surface = finite?.text.toLowerCase() ?? ''
  if (PAST_ONLY_VERBS.has(surface)) return 'past'
  if (surface.endsWith('ed') && !ED_BASE_VERBS.has(surface)) return 'past'
  return 'present'
}

/**
 * Whether the sentence's first finite root is present tense. A sentence with no finite root returns false, so the head check keeps its structural verdict.
 * @param {UdToken[]} tokens
 * @returns {boolean}
 */
function presentTenseSentence(tokens) {
  const rootAt = tokens.findIndex((token, at) => token.head === 0 && rootHasVerb(tokens, at))
  return rootAt >= 0 && rootTense(tokens, rootAt) === 'present'
}

/**
 * The MST may root several tokens, and punctuation roots never count. `presentReply` rejects a past-tense root, which after a present-tense clause reads as a dangling absolute phrase.
 * @param {UdToken[]} tokens
 * @param {boolean} [presentReply]
 * @returns {boolean}
 */
function tokensHaveVerb(tokens, presentReply = false) {
  return tokens.some((token, at) => {
    if (token.head !== 0 || !rootHasVerb(tokens, at)) return false
    return !presentReply || rootTense(tokens, at) === 'present'
  })
}

/**
 * @param {UdToken[]} tokens
 * @param {Span} span
 * @returns {Set<number>}
 */
function tokensInSpan(tokens, span) {
  return new Set(
    tokens.flatMap((token, at) => (token.start < span.end && span.start < token.end ? [at] : [])),
  )
}

/**
 * @param {ScoredPiece[]} scored
 * @returns {boolean}
 */
function isClean(scored) {
  return scored.every((piece) => !piece.word || piece.prob < STILL_SLOP)
}

/**
 * @param {string} body
 * @param {Span} head
 * @param {ScoredPiece[]} rescored
 * @param {number} keptCredit
 * @returns {{ coreText: string, tail: Span, inner: Span } | null}
 */
function headCore(body, head, rescored, keptCredit) {
  const remainder = body.slice(0, head.start) + body.slice(head.end)
  const tailAfterHead = tailOf(rescored, keptCredit)
  if (!tailAfterHead) return null
  const coreText = remainder.slice(0, tailAfterHead.start) + remainder.slice(tailAfterHead.end)
  const tail = restoreSpan(tailAfterHead, head.start, head.end)
  if (!tail) return null
  return { coreText, tail, inner: tailAfterHead }
}

const CLAUSE_COORDINATORS = new Set(['and', 'but', 'or', 'nor', 'so', 'yet'])

/**
 * Whether a tail holds a coordinated clause with its own predicate.
 * Concrete coordinated clauses carry payload and stay protected, while an
 * additive `and` reaction beat (vocal/respiratory/facial subject, no event)
 * can be trimmed when `body` is provided for eventivity checks.
 * @param {UdToken[]} tokens
 * @param {Span} span
 * @param {string} [body]
 * @returns {boolean}
 */
function tailDropsClause(tokens, span, body) {
  const allowBeat = typeof body === 'string' && body.length > 0 && !dropsEvent(tokens, span, body)

  return tokens.some((token, at) => {
    if (!(token.start < span.end && span.start < token.end)) return false
    if (!token.deprel.startsWith('conj')) return false
    const copular = tokens.some((child) => child.head === at + 1 && child.deprel === 'cop')
    if (token.upos !== 'VERB' && token.upos !== 'AUX' && !copular) return false
    if (
      !tokens.some(
        (child) =>
          child.head === at + 1 &&
          child.deprel === 'cc' &&
          child.start < span.end &&
          span.start < child.end &&
          CLAUSE_COORDINATORS.has(child.text.toLowerCase()),
      )
    )
      return false
    const surface = token.text.toLowerCase()
    if (!copular && surface.endsWith('ing') && !ING_BASE_VERBS.has(surface)) {
      if (!tokens.some((child) => child.head === at + 1 && child.deprel.startsWith('aux')))
        return false
    }
    return !(allowBeat && isBeatConjPredicate(tokens, at, span))
  })
}

/**
 * Whether deleting the tail strands a kept token on a deleted one.
 * @param {UdToken[]} bodyTokens
 * @param {Span} span
 * @returns {boolean}
 */
function tailStrands(bodyTokens, span) {
  return arcRule(bodyTokens, tokensInSpan(bodyTokens, span)).promote
}

/**
 * Whether a stripped head core keeps its residue together and finite. The caller has already checked the head remainder's own verb and tense.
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
 * @param {UdToken[]} tokens
 * @param {boolean} [presentReply]
 * @returns {boolean}
 */
function headRemainderHasVerb(tokens, presentReply = false) {
  return tokensHaveVerb(tokens, presentReply)
}

/**
 * Candidate spans for one sentence before UD filtering. Split from the parse so callers can batch UD parses and remainder scores across a reply.
 * @param {string} body
 * @param {ScoredPiece[]} scored
 * @param {number} threshold
 * @param {number} [keptCredit]
 * @returns {{ top: number, wordCount: number, hotCount: number, tails: Span[], heads: Span[], headTexts: (string | null)[] }}
 */
function partialCandidates(body, scored, threshold, keptCredit = 0) {
  const words = wordPieces(scored)
  const hotWords = words.filter(hot)
  const top = hotWords.length > 0 ? Math.max(...hotWords.map((piece) => piece.prob)) : 0
  const partiallyHot = hotWords.length > 0 && hotWords.length < words.length && top >= threshold
  const tails = partiallyHot ? tailCandidates(scored, keptCredit) : []
  const heads = partiallyHot ? headCandidates(scored) : []
  const headTexts = heads.map((span) => {
    const [first] = words.filter((word) => word.start >= span.end)
    return first ? body.slice(first.start) : null
  })
  return { top, wordCount: words.length, hotCount: hotWords.length, tails, heads, headTexts }
}

export {
  headCore,
  headCoreValid,
  headRemainderHasVerb,
  isClean,
  partialCandidates,
  presentTenseSentence,
  tailDropsClause,
  tailStrands,
}

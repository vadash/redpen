// @ts-strict

// Remainder validation for model-lane candidates: a cut stands only
// when the kept remainder still reads as a clause with a finite verb
// and carries no stranded slop tail.
/** @typedef {import('../core/types.js').Score} Score */
/** @typedef {import('../core/types.js').ScoredPiece} ScoredPiece */
/** @typedef {import('../core/types.js').Span} Span */
/** @typedef {import('../core/types.js').Settings} Settings */
/** @typedef {import('../core/types.js').SentenceDecision} SentenceDecision */
/** @typedef {import('../core/types.js').UdParse} UdParse */
/** @typedef {import('../core/types.js').UdToken} UdToken */

import { arcRule } from '../scorch/ud-arcs.js'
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
  'became',
  'began',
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
  if (!auxLike && !hasSubject && (surface.endsWith('ed') || PAST_ONLY_VERBS.has(surface)))
    return false
  return auxLike || ING_BASE_VERBS.has(surface) || !surface.endsWith('ing')
}

/**
 * The MST may root several tokens, and punctuation roots never count.
 * @param {UdToken[]} tokens
 * @returns {boolean}
 */
function tokensHaveVerb(tokens) {
  return tokens.some((token, at) => token.head === 0 && rootHasVerb(tokens, at))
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
 * No word piece may reach the slop floor. A cached score answers without another scorer call.
 * @param {string} text
 * @param {Score} score
 * @returns {Promise<boolean>}
 */
async function readsClean(text, score) {
  return isClean(await score(text))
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

/**
 * When the head remainder still reads hot, strip a tail off the remainder and keep the core only when both cuts validate together, because slop at both ends defeats either cut alone.
 * @param {string} body
 * @param {Span} head
 * @param {Score} score
 * @param {number} keptCredit
 * @param {number} top
 * @returns {Promise<SentenceDecision | null>}
 */
async function modelHead(body, head, score, keptCredit, top) {
  const remainder = body.slice(0, head.start) + body.slice(head.end)
  const rescored = await score(remainder)
  if (isClean(rescored)) return { kind: 'head', score: top, ...head }
  const cut = headCore(body, head, rescored, keptCredit)
  if (!cut) return null
  if (!score.udParse)
    throw new Error('redpen: score.udParse is required for a tail remainder check')
  const [tokens = [], coreTokens = []] = await score.udParse([remainder, cut.coreText])
  if (arcRule(tokens, tokensInSpan(tokens, cut.inner)).promote) return null
  if (!tokensHaveVerb(coreTokens)) return null
  if (!(await readsClean(cut.coreText, score))) return null
  return { kind: 'both', score: top, head, tail: cut.tail }
}

/**
 * Spans stay empty unless the body is partially hot at or over threshold with tail cuts on, and each candidate validates against its own isolated remainder. `udParse` is required whenever either candidate kind exists, for head-remainder root checks and tail-strand checks.
 * @param {string} body
 * @param {ScoredPiece[]} scored
 * @param {Settings} settings
 * @param {number} keptCredit
 * @param {UdParse} [udParse]
 * @returns {Promise<{ top: number, wordCount: number, hotCount: number, tails: Span[], heads: Span[] }>}
 */
async function partialCuts(body, scored, settings, keptCredit, udParse) {
  const words = wordPieces(scored)
  const hotWords = words.filter(hot)
  const top = hotWords.length > 0 ? Math.max(...hotWords.map((piece) => piece.prob)) : 0
  const partiallyHot =
    hotWords.length > 0 &&
    hotWords.length < words.length &&
    top >= settings.threshold &&
    settings.cutTails
  const tails = partiallyHot ? tailCandidates(scored, keptCredit) : []
  if (tails.length > 0 && !udParse)
    throw new Error('redpen: score.udParse is required for a tail strand check')
  const headSpans = partiallyHot ? headCandidates(scored) : []
  const remainders = headSpans.map((span) => words.filter((w) => w.start >= span.end))
  const texts = remainders.map((remainder) => {
    const [first] = remainder
    return first ? body.slice(first.start) : null
  })
  /** @type {Map<number, UdToken[]>} */
  const parses = new Map()
  const live = texts.flatMap((text, at) => (text === null ? [] : [{ text, at }]))
  if (tails.length > 0) live.push({ text: body, at: -1 })
  /** @type {UdToken[]} */
  let bodyTokens = []
  if (live.length > 0) {
    if (!udParse) throw new Error('redpen: score.udParse is required for a head remainder check')
    const parsed = await udParse(live.map((entry) => entry.text))
    live.forEach((entry, at) => {
      if (entry.at < 0) bodyTokens = parsed[at] ?? []
      else parses.set(entry.at, parsed[at] ?? [])
    })
  }
  const heads = headSpans.filter((_, at) => {
    const tokens = parses.get(at)
    return tokens ? tokensHaveVerb(tokens) : false
  })
  const strandFreeTails = tails.filter(
    (span) => !arcRule(bodyTokens, tokensInSpan(bodyTokens, span)).promote,
  )
  return { top, wordCount: words.length, hotCount: hotWords.length, tails: strandFreeTails, heads }
}

export { modelHead, partialCuts, readsClean }

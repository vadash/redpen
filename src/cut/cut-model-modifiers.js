// @ts-strict

// Borderline modifier omission scoring and validation, with floors and discounts
// linked monotonically to `settings.threshold`.
/** @typedef {import('../core/types.js').Settings} Settings */
/** @typedef {import('../core/types.js').ScoredPiece} ScoredPiece */
/** @typedef {import('../core/types.js').Span} Span */
/** @typedef {import('../core/types.js').UdToken} UdToken */
/** @typedef {{ kind: 'head' | 'middle' | 'tail', start: number, end: number, score: number, remainder: string, limit: number }} Modifier */

import { LANES, parseMarkup } from '../core/markup.js'
import { subtractRanges } from '../core/text.js'
import {
  BODY_FIRST_PATTERNS,
  BODY_FIRST_PLAIN_WORDS,
  BODY_PATTERNS,
  BODY_PLAIN_WORDS,
} from '../lists/list-body.js'
import { matchersFor, matchIgnored, matcherHit } from './cut-scorch-matchers.js'
import { middleCandidates, middleValid } from './cut-model-middle.js'
import { spanFloor, spanStats, stillSlop } from './cut-model-candidates.js'
import {
  keptTokensHaveVerb,
  presentTenseSentence,
  tailDropsClause,
  tailStrands,
  tokensInSpan,
} from './cut-model-validate.js'

const bodyMatchers = matchersFor([
  ...BODY_PATTERNS,
  ...BODY_PLAIN_WORDS,
  ...BODY_FIRST_PATTERNS,
  ...BODY_FIRST_PLAIN_WORDS,
])
/** @type {Set<string>} */
const noPatterns = new Set()

/** @param {string} text */
function phraseOf(text) {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

/**
 * Split before normalizing spaces so a prior quote cannot join unrelated words.
 * @param {string[]} priors
 * @param {Settings} settings
 */
function narrationRepeats(priors, settings) {
  /** @type {string[] | undefined} */
  let history
  return (/** @type {string} */ text) => {
    if (priors.length === 0) return false
    const phrase = phraseOf(text)
    if (!phrase.includes(' ')) return false
    history ??= priors.flatMap((prior) => {
      const lane = parseMarkup(prior, { opaqueTags: settings.opaqueTags }).lane(LANES.model)
      return subtractRanges([[0, prior.length]], lane.guarded).map(
        ([start, end]) => ` ${phraseOf(lane.narration.slice(start, end))} `,
      )
    })
    return history.some((prior) => prior.includes(` ${phrase} `))
  }
}

/**
 * Monotonic borderline modifier floor linked to `settings.threshold`.
 * Scales smoothly with `1 - threshold` without flat clamping across `0.94-0.97`.
 * @param {number} threshold
 * @returns {number}
 */
function modifierFloor(threshold) {
  const margin = Math.max(0, 1 - threshold)
  return Math.min(threshold, Math.max(stillSlop(threshold), threshold - Math.min(0.2, 4 * margin)))
}

/**
 * Secondary-evidence discount scaled to the slider margin (`1 - threshold`).
 * @param {number} threshold
 * @param {boolean} known
 * @returns {number}
 */
function evidenceDiscount(threshold, known) {
  const margin = Math.max(0, 1 - threshold)
  return known ? Math.min(0.15, 2.6 * margin) : Math.min(0.08, margin)
}

/**
 * A short match inside a longer action is insufficient evidence for the entire omission.
 * @param {string} body
 * @param {Span} span
 * @param {Settings} settings
 * @param {(value: string) => boolean} repeated
 * @param {number} peak
 */
function remainderLimit(body, span, settings, repeated, peak) {
  if (peak >= settings.threshold) return stillSlop(settings.threshold)
  const surface = body.slice(span.start, span.end)
  const ignored = new Set(settings.ignoredKeys)
  if (matchIgnored(span, surface, ignored, noPatterns, { text: body })) return 0
  const echo = repeated(surface)
  const known =
    settings.useDefaultWords &&
    settings.packBody !== false &&
    bodyMatchers.some((matcher) => {
      matcher.pattern.lastIndex = 0
      const hit = matcher.pattern.exec(surface)
      if (!hit) return false
      const match = matcherHit(span.start, span.end, matcher.source, matcher.entry, surface)
      return !matchIgnored(match, surface, ignored, noPatterns, { text: body })
    })
  if (!known && !echo) return 0
  const discount = evidenceDiscount(settings.threshold, known)
  if (!(known && echo) && peak < settings.threshold - discount) return 0
  return Math.min(0.4, peak - spanFloor(settings.threshold))
}

/**
 * Only validated omissions may use secondary evidence. Each modifier carries
 * its own span-local score rather than the sentence-wide maximum.
 * @param {string} body
 * @param {ScoredPiece[]} scored
 * @param {readonly UdToken[]} tokens
 * @param {{ top: number, wordCount: number, hotCount: number, heads: Span[], tails: Span[] }} candidates
 * @param {Settings} settings
 * @param {(value: string) => boolean} repeated
 * @returns {Modifier[]}
 */
function modifiersOf(body, scored, tokens, candidates, settings, repeated) {
  const { top, wordCount, hotCount, heads, tails } = candidates
  const floor = modifierFloor(settings.threshold)
  if (top < floor || hotCount === 0 || hotCount === wordCount) return []
  const tokenFloor = spanFloor(settings.threshold)
  const bleedLimit = stillSlop(settings.threshold)
  /** @type {Modifier[]} */
  const found = []
  /**
   * @param {Modifier['kind']} kind
   * @param {Span} span
   */
  const add = (kind, span) => {
    const { peak, score } = spanStats(scored, span)
    if (peak < floor) return
    const limit = remainderLimit(body, span, settings, repeated, peak)
    if (!limit) return
    const remainder = body.slice(0, span.start) + body.slice(span.end)
    found.push({ kind, ...span, score, remainder, limit })
  }
  for (const span of middleCandidates(body, scored, tokens, tokenFloor, bleedLimit))
    add('middle', span)
  if (top < settings.threshold) {
    for (const span of tails) add('tail', span)
    for (const span of heads) add('head', span)
  }
  return found
}

/**
 * Validate a modifier omission directly against `bodyTokens`.
 * @param {Modifier} modifier
 * @param {UdToken[]} tokens
 * @param {string} [body]
 */
function modifierValid(modifier, tokens, body) {
  if (modifier.kind === 'middle') return middleValid(tokens, modifier, body)
  const deleted = tokensInSpan(tokens, modifier)
  if (!keptTokensHaveVerb(tokens, deleted, presentTenseSentence(tokens))) return false
  return (
    modifier.kind === 'head' ||
    (!tailStrands(tokens, modifier) && !tailDropsClause(tokens, modifier, body))
  )
}

/**
 * Prefer the cleanest rescored remainder. On a tie keep the most original text.
 * @param {Modifier[]} modifiers
 * @param {ScoredPiece[][]} scores
 * @param {number} start
 */
function bestOmission(modifiers, scores, start) {
  /** @type {Modifier | undefined} */
  let best
  let bestPeak = Infinity
  for (const [at, modifier] of modifiers.entries()) {
    let peak = 0
    for (const piece of scores[start + at]) if (piece.word) peak = Math.max(peak, piece.prob)
    if (peak >= modifier.limit || peak > bestPeak) continue
    if (peak === bestPeak && best && best.remainder.length >= modifier.remainder.length) continue
    best = modifier
    bestPeak = peak
  }
  return best
}

/**
 * Cheap pre-UD check for borderline sentences (`modifierFloor <= top < threshold`):
 * skip ELECTRA UD when the sentence has neither a body cue nor a repeated hot slice in priors.
 * @param {string} body
 * @param {ScoredPiece[]} scored
 * @param {Settings} settings
 * @param {(value: string) => boolean} repeated
 * @returns {boolean}
 */
function hasModifierEvidence(body, scored, settings, repeated) {
  const floor = spanFloor(settings.threshold)
  const hotPieces = scored.filter((piece) => piece.word && piece.prob >= floor)
  if (hotPieces.length >= 2) {
    const [first] = hotPieces
    const last = hotPieces[hotPieces.length - 1]
    if (repeated(body.slice(first.start, last.end))) return true
  }
  if (!settings.useDefaultWords || settings.packBody === false) return false
  return bodyMatchers.some((matcher) => {
    matcher.pattern.lastIndex = 0
    return matcher.pattern.test(body)
  })
}

export {
  bestOmission,
  hasModifierEvidence,
  modifierFloor,
  modifiersOf,
  modifierValid,
  narrationRepeats,
}

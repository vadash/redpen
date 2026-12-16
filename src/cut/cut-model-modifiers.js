// @ts-strict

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
import {
  headRemainderHasVerb,
  presentTenseSentence,
  tailDropsClause,
  tailStrands,
} from './cut-model-validate.js'
import { STILL_SLOP } from './cut-model-candidates.js'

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
 * Keep the strict end of the slider strict. Whole sentences never use this discount.
 * @param {number} threshold
 */
function modifierFloor(threshold) {
  return Math.min(threshold, Math.max(0.75, threshold - 4 * (1 - threshold)))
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
  if (peak >= settings.threshold) return STILL_SLOP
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
  const discount = known ? 0.13 : 0.05
  if (!(known && echo) && peak < settings.threshold - discount) return 0
  return Math.min(0.4, peak - 0.5)
}

/**
 * Only validated omissions may use secondary evidence. A weak peak elsewhere in the
 * sentence cannot qualify a different modifier.
 * @param {string} body
 * @param {ScoredPiece[]} scored
 * @param {{ top: number, wordCount: number, hotCount: number, heads: Span[], tails: Span[] }} candidates
 * @param {Settings} settings
 * @param {(value: string) => boolean} repeated
 * @returns {Modifier[]}
 */
export function modifiersOf(body, scored, candidates, settings, repeated) {
  const { top, wordCount, hotCount, heads, tails } = candidates
  const floor = modifierFloor(settings.threshold)
  if (top < floor || hotCount === 0 || hotCount === wordCount) return []
  /** @type {Modifier[]} */
  const found = []
  /**
   * @param {Modifier['kind']} kind
   * @param {Span} span
   */
  const add = (kind, span) => {
    let peak = 0
    for (const piece of scored) {
      if (piece.word && piece.start >= span.start && piece.end <= span.end)
        peak = Math.max(peak, piece.prob)
    }
    if (peak < floor) return
    const limit = remainderLimit(body, span, settings, repeated, peak)
    if (!limit) return
    const remainder = body.slice(0, span.start) + body.slice(span.end)
    found.push({ kind, ...span, score: peak, remainder, limit })
  }
  for (const span of middleCandidates(body, scored)) add('middle', span)
  if (top < settings.threshold) {
    for (const span of tails) add('tail', span)
    for (const span of heads) add('head', span)
  }
  return found
}

/**
 * @param {Modifier} modifier
 * @param {UdToken[]} tokens
 * @param {UdToken[]} kept
 * @param {string} [body]
 */
export function modifierValid(modifier, tokens, kept, body) {
  if (modifier.kind === 'middle') return middleValid(tokens, kept, modifier)
  if (!headRemainderHasVerb(kept, presentTenseSentence(tokens))) return false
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
export function bestOmission(modifiers, scores, start) {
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

export { modifierFloor, narrationRepeats }

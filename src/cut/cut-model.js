// @ts-strict

// Model lane: scored-piece spans, per-sentence decisions, and the batched pre-score behind `modelCuts`.
/** @typedef {import('../core/types.js').Range} Range */
/** @typedef {import('../core/types.js').Score} Score */
/** @typedef {import('../core/types.js').ScoredPiece} ScoredPiece */
/** @typedef {import('../core/types.js').Sentence} Sentence */
/** @typedef {import('../core/types.js').Core} Core */
/** @typedef {import('../core/types.js').Settings} Settings */
/** @typedef {import('../core/types.js').ModelContext} ModelContext */
/** @typedef {import('../core/types.js').ModelDecision} ModelDecision */
/** @typedef {import('../core/types.js').SentenceDecision} SentenceDecision */

import { LANES, parseMarkup } from '../core/markup.js'
import { HAS_WORD, mergeRanges, sentences } from '../core/text.js'
import { FRAGMENT_SENTENCE, INTERRUPTED_END, META_SENTENCE } from './cut-model-candidates.js'
import { modelHead, partialCuts, readsClean } from './cut-model-validate.js'
import { core, headRange, offsetSpan, sentenceRange, tailRange } from './cut-span.js'
import { overlapsGuarded } from './cut-text.js'

/**
 * @param {string} body
 * @param {Score} score
 * @param {Settings} settings
 * @param {number} [keptCredit]
 * @returns {Promise<SentenceDecision | null>}
 */
async function modelSentence(body, score, settings, keptCredit = 0) {
  const scored = await score(body)
  const partial = await partialCuts(body, scored, settings, keptCredit, score.udParse)
  if (partial.hotCount === 0 || partial.top < settings.threshold) return null
  const whole = /** @type {SentenceDecision | null} */ (
    settings.cutSentences ? { kind: 'sentence', score: partial.top } : null
  )
  if (partial.hotCount === partial.wordCount) return whole
  const tailTexts = partial.tails.map((tail) => body.slice(0, tail.start) + body.slice(tail.end))
  const headTexts = partial.heads.map((head) => body.slice(0, head.start) + body.slice(head.end))
  await score.prefetch?.([...tailTexts, ...headTexts])
  for (const [at, tail] of partial.tails.entries()) {
    // biome-ignore lint/performance/noAwaitInLoops: candidates validate in order; first clean prefix wins
    if (await readsClean(tailTexts[at], score)) return { kind: 'tail', score: partial.top, ...tail }
  }
  for (const head of partial.heads) {
    // biome-ignore lint/performance/noAwaitInLoops: candidates validate in order; first clean remainder wins
    const headed = await modelHead(body, head, score, keptCredit, partial.top)
    if (headed) return headed
  }
  return partial.hotCount * 2 >= partial.wordCount ||
    (partial.hotCount >= 3 && partial.hotCount * 3 >= partial.wordCount)
    ? whole
    : null
}

/**
 * @param {string} text
 * @param {Settings} settings
 * @returns {ModelContext}
 */
function modelContext(text, settings) {
  const lane = parseMarkup(text, { opaqueTags: settings.opaqueTags }).lane(LANES.model)
  return { ...lane, sentences: sentences(lane.masked) }
}

/**
 * Shared by the decision and the batch pre-score so both enumerate byte-identical bodies. A quote blanked at the sentence lead counts as one kept word, so a short dialogue tag can carry a tail cut.
 * @param {Sentence} sentence
 * @param {ModelContext} context
 * @returns {{ inner: Core, body: string, keptCredit: number } | null}
 */
function modelBody(sentence, context) {
  const inner = core(context.narration, sentence)
  const body = context.narration.slice(inner.start, inner.end)
  if (!HAS_WORD.test(body)) return null
  const leadQuote = context.quotes.some(
    ([from, to]) => from < inner.start && to > sentence.start && to <= inner.start,
  )
  return { inner, body, keptCredit: leadQuote ? 1 : 0 }
}
/**
 * @param {ModelContext} context
 * @returns {{ body: string, keptCredit: number }[]}
 */
function modelBodies(context) {
  /**
   * @type {{ body: string, keptCredit: number }[]
   * }
   */
  const bodies = []
  for (const sentence of context.sentences) {
    const held = modelBody(sentence, context)
    if (held) bodies.push(held)
  }
  return bodies
}

/**
 * Previous sentence ends interrupted (dash, ellipsis, or trailing words), a quote opening in it is still open past its end, or this sentence's masked prefix ends interrupted.
 * @param {Sentence} sentence
 * @param {ModelContext} context
 * @param {Core} inner
 * @returns {boolean}
 */
function afterInterruptedSpeech(sentence, context, inner) {
  const at = context.sentences.indexOf(sentence)
  const prev = at > 0 ? context.sentences[at - 1] : undefined
  const prevText = prev ? context.masked.slice(prev.start, prev.end) : ''
  const prefix = context.masked.slice(sentence.start, inner.start)
  const interrupted =
    INTERRUPTED_END.test(prevText) ||
    INTERRUPTED_END.test(prefix) ||
    (prev !== undefined &&
      context.quotes.some(([from, to]) => from >= prev.start && from < prev.end && to > prev.end))
  return interrupted && (prev !== undefined || prefix.trim() !== '')
}

/**
 * A meta sentence right after interrupted speech is that speech's own tail, not a fresh slop sentence, because cutting it would orphan the dangling open quote before it.
 * @param {Sentence} sentence
 * @param {ModelContext} context
 * @param {Settings} settings
 * @param {Score} score
 * @returns {Promise<ModelDecision | null>}
 */
async function modelDecide(sentence, context, settings, score) {
  const held = modelBody(sentence, context)
  if (!held) return null
  const { inner, body } = held
  if (META_SENTENCE.test(body.trim()) && afterInterruptedSpeech(sentence, context, inner))
    return null
  const decision = await modelSentence(body, score, settings, held.keptCredit)
  if (!decision) return null
  const stops = mergeRanges([...context.guarded, ...context.tokenRanges])
  if (decision.kind === 'both') {
    const headAt = offsetSpan(decision.head, inner.start)
    const head = headRange(context.narration, headAt.start, headAt.end, stops)
    const tailAt = offsetSpan(decision.tail, inner.start)
    const tail = tailRange(context.narration, tailAt.start, tailAt.end, stops)
    if (head.end <= head.start || tail.end <= tail.start) return null
    return {
      kind: decision.kind,
      score: decision.score,
      ranges: /** @type {Range[]} */ ([
        [head.start, head.end],
        [tail.start, tail.end],
      ]),
    }
  }
  if (decision.kind === 'sentence') {
    const range = sentenceRange(context.narration, sentence, inner, stops)
    if (range.end <= range.start) return null
    return {
      kind: decision.kind,
      score: decision.score,
      ranges: /** @type {Range[]} */ ([[range.start, range.end]]),
    }
  }
  const at = offsetSpan(decision, inner.start)
  const range =
    decision.kind === 'tail'
      ? tailRange(context.narration, at.start, at.end, stops)
      : headRange(context.narration, at.start, at.end, stops)
  if (range.end <= range.start) return null
  return {
    kind: decision.kind,
    score: decision.score,
    ranges: /** @type {Range[]} */ ([[range.start, range.end]]),
  }
}

/**
 * Scorers without `batch` pass through untouched. Follow-up texts go through the lone scorer and cache. A prebuilt `context` shares segmentation and masking with the decision pass, so bodies cannot drift from what the decision scores.
 * @param {string} text
 * @param {Score} score
 * @param {Settings} settings
 * @param {ModelContext} [context]
 * @returns {Promise<Score>}
 */
async function batchedScore(text, score, settings, context) {
  const batch = typeof score.batch === 'function' ? score.batch : null
  if (!batch) return score
  const bodies = modelBodies(context ?? modelContext(text, settings))
  /** @type {Map<string, ScoredPiece[]>} */
  const cache = new Map()
  // Score uncached texts in one batch and cache the results.
  const fill = async (texts) => {
    const fresh = [...new Set(texts.filter((candidate) => !cache.has(candidate)))]
    if (fresh.length === 0) return
    const out = await batch(fresh)
    fresh.forEach((candidate, at) => {
      cache.set(candidate, out[at])
    })
  }
  await fill(bodies.map(({ body }) => body))
  // Cached scorer: serve cache hits and fill misses on demand.
  const wrapped = /** @type {Score} */ (
    async (candidate) => {
      const hit = cache.get(candidate)
      if (hit) return hit
      const out = await score(candidate)
      cache.set(candidate, out)
      return out
    }
  )
  wrapped.prefetch = fill
  wrapped.udParse = score.udParse
  return wrapped
}

/**
 * Extend over a stranded one-word fragment, the condemned sentence's other half. Never across guarded or token ranges or a fragment a planned cut already covers, so characters are never charged or reported twice.
 * @param {ModelDecision} cut
 * @param {ModelContext} context
 * @param {Sentence[]} allSentences
 * @param {ModelDecision[]} planned
 * @returns {void}
 */
function extendSentenceOverFragment(cut, context, allSentences, planned) {
  if (cut.kind !== 'sentence') return
  const [range] = cut.ranges
  if (!range) return
  const at = allSentences.findIndex(
    (sentence) => range[0] < sentence.end && sentence.start < range[1],
  )
  if (at < 0) return
  const next = allSentences[at + 1]
  if (!next || range[1] > next.start) return
  const gap = context.narration.slice(range[1], next.start)
  if (gap.includes('\n') || HAS_WORD.test(gap)) return
  const stops = [...context.guarded, ...context.tokenRanges]
  if (stops.some(([from, to]) => from < next.end && range[1] < to)) return
  if (!FRAGMENT_SENTENCE.test(context.narration.slice(next.start, next.end))) return
  const covered = planned.some(
    (other) =>
      other !== cut && other.ranges.some(([from, to]) => from < next.end && next.start < to),
  )
  if (covered) return
  range[1] = next.end
}

const BUDGET_FLOOR = 75
/**
 * Floor keeps the allowance at 75 counted characters (letters and digits only), so a short reply can still afford one slop sentence. A rejected cut must not keep its extension, because later cuts judge fragment coverage against every planned range.
 * @param {string} text
 * @param {Score} score
 * @param {Settings} settings
 * @returns {Promise<ModelDecision[]>}
 */
async function modelCuts(text, score, settings) {
  if (!(settings.cutSentences || settings.cutTails)) return []

  const context = modelContext(text, settings)
  const scoreFn = await batchedScore(text, score, settings, context)
  /** @type {ModelDecision[]} */
  const planned = []
  for (const sentence of context.sentences) {
    // biome-ignore lint/performance/noAwaitInLoops: sentences decide in order against one shared scorer; planned order is the output order
    const decision = await modelDecide(sentence, context, settings, scoreFn)
    if (!decision || decision.ranges.length === 0) continue
    if (overlapsGuarded(decision.ranges, context.guarded)) continue
    planned.push(decision)
  }
  const allSentences = context.sentences

  // Count letters and digits in the value.
  const countChars = (/** @type {string} */ value) => (value.match(/[\p{L}\p{N}]/gu) ?? []).length
  const size = countChars(context.narration)
  const budget = Math.max(size * settings.maxCutFraction, BUDGET_FLOOR)
  /** @type {ModelDecision[]} */
  const accepted = []
  let spent = 0
  for (const cut of planned.sort((a, b) => b.score - a.score || a.ranges[0][0] - b.ranges[0][0])) {
    const extendedFrom = cut.ranges[0]?.[1]
    extendSentenceOverFragment(cut, context, allSentences, planned)
    const cost = cut.ranges.reduce(
      (total, [start, end]) => total + countChars(context.narration.slice(start, end)),
      0,
    )
    if (spent + cost > budget) {
      if (extendedFrom !== undefined && cut.ranges[0]) cut.ranges[0][1] = extendedFrom
      continue
    }
    spent += cost
    accepted.push(cut)
  }
  return accepted
}
export { modelCuts }

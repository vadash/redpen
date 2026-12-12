// @ts-strict

// The model lane: scored-piece spans (tail, head, whole sentence), the
// per-sentence decision, and the batched pre-score behind `modelCuts`.
/** @typedef {import('../core/types.js').Range} Range */
/** @typedef {import('../core/types.js').Score} Score */
/** @typedef {import('../core/types.js').ScoredPiece} ScoredPiece */
/** @typedef {import('../core/types.js').Sentence} Sentence */
/** @typedef {import('../core/types.js').Core} Core */
/** @typedef {import('../core/types.js').Settings} Settings */
/** @typedef {import('../core/types.js').ModelContext} ModelContext */
/** @typedef {import('../core/types.js').ModelDecision} ModelDecision */
/** @typedef {{ kind: 'sentence', score: number } | { kind: 'tail' | 'head', score: number, start: number, end: number } | { kind: 'both', score: number, head: { start: number, end: number }, tail: { start: number, end: number } }} SentenceDecision */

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
  for (const tail of partial.tails) {
    const tailText = body.slice(0, tail.start) + body.slice(tail.end)
    // biome-ignore lint/performance/noAwaitInLoops: candidates validate in order; first clean prefix wins
    if (await readsClean(tailText, score)) return { kind: 'tail', score: partial.top, ...tail }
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
 * Narration slice a sentence decides on, with its kept-word credit. Null
 * when the slice holds no word: shared by the decision and by the batch
 * pre-score so both enumerate byte-identical bodies.
 * @param {Sentence} sentence
 * @param {ModelContext} context
 * @returns {{ inner: Core, body: string, keptCredit: number } | null}
 */
function modelBody(sentence, context) {
  const inner = core(context.narration, sentence)
  const body = context.narration.slice(inner.start, inner.end)
  if (!HAS_WORD.test(body)) return null
  // A quote blanked at the sentence lead still counts as one kept word, so
  // a short dialogue tag (`"..." she said,`) can carry a tail cut.
  const leadQuote = context.quotes.some(
    ([from, to]) => from < inner.start && to > sentence.start && to <= inner.start,
  )
  return { inner, body, keptCredit: leadQuote ? 1 : 0 }
}
/**
 * Candidate narration bodies of a context in sentence order. The batch
 * pre-score enumerates through this instead of re-walking sentences, so body
 * selection lives in `modelBody` alone and cannot drift from the decision.
 * @param {ModelContext} context
 * @returns {{ body: string, keptCredit: number }[]}
 */
function modelBodies(context) {
  /** @type {{ body: string, keptCredit: number }[]} */
  const bodies = []
  for (const sentence of context.sentences) {
    const held = modelBody(sentence, context)
    if (held) bodies.push(held)
  }
  return bodies
}

/**
 * Whether `sentence` follows interrupted speech: the previous sentence
 * ends in a dash (optionally closing-quoted), a quote opening in it is
 * still open past its end, or this sentence's own masked prefix (a quote
 * the segmenter fused with the narration body) ends in a dash.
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
  // A meta sentence right after interrupted speech (`"I'm, I think —"`) is
  // the speech's own tail, not a fresh slop sentence: cutting it orphans
  // the dangling open quote before it.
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
 * Pre-score every candidate narration body in one batch call. Bodies enumerate through `modelBody`, the same helper the decision path calls, so the pre-score cannot drift from what the decision scores. Follow-up texts (tail cores, head remainders) go through the lone scorer and the cache. Scorers without `batch` pass through untouched.
 * @param {string} text
 * @param {Score} score
 * @param {Settings} settings
 * @param {ModelContext} [context] Prebuilt context shared with the decision pass, so bodies and decisions segment and mask once.
 * @returns {Promise<Score>}
 */
async function batchedScore(text, score, settings, context) {
  const batch = typeof score.batch === 'function' ? score.batch : null
  if (!batch) return score
  const bodies = modelBodies(context ?? modelContext(text, settings))
  /** @type {Map<string, ScoredPiece[]>} */
  const cache = new Map()
  const fresh = [...new Set(bodies.map(({ body }) => body))]
  if (fresh.length > 0) {
    const out = await batch(fresh)
    fresh.forEach((body, at) => {
      cache.set(body, out[at])
    })
  }
  const wrapped = /** @type {Score} */ (
    async (candidate) => {
      const hit = cache.get(candidate)
      if (hit) return hit
      const out = await score(candidate)
      cache.set(candidate, out)
      return out
    }
  )
  wrapped.udParse = score.udParse
  return wrapped
}

/**
 * Extend a whole-sentence cut over the next sentence when that sentence is
 * a stranded one-word fragment (`Her mouth opens. Closes.`): the fragment
 * is the condemned sentence's other half, and leaving it strands a verb.
 * Tightly constrained: same line, a word-free gap, no guarded or token
 * range between the cut end and the fragment end (never crosses quotes,
 * statuses, or tags), the fragment is a single word ending in `.`, and no
 * other planned cut already covers it (a fragment with its own planned
 * cut is cut separately, so the extension can never charge or report the
 * same characters twice). Mutates the cut range in place, so the caller's
 * budget cost includes the extension.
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

// On a short reply the proportional budget is smaller than one typical
// slop sentence and would block every cut; the floor keeps the allowance
// at 75 counted characters (letters and digits only, as below), about
// one typical slop sentence. It only binds while the percentage is below it.
const BUDGET_FLOOR = 75
/**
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
      // A rejected cut must not keep its extension: later cuts judge
      // fragment coverage against every planned range.
      if (extendedFrom !== undefined && cut.ranges[0]) cut.ranges[0][1] = extendedFrom
      continue
    }
    spent += cost
    accepted.push(cut)
  }
  return accepted
}
// biome-ignore lint/performance/noBarrelFile: this module is the public seam importers use; span geometry lives in its own module so each export has one home
export { core, coreSpan } from './cut-span.js'
export { modelCuts }

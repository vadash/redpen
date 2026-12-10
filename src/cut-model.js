// @ts-strict

// The model lane: scored-piece spans (tail, head, whole sentence), the
// per-sentence decision, and the batched pre-score behind `modelCuts`.
/**
 * @typedef {[number, number]} Range
 * @typedef {Object} ScoredPiece
 * @property {string} text
 * @property {number} start
 * @property {number} end
 * @property {boolean} word
 * @property {number} prob
 * @typedef {((text: string) => Promise<ScoredPiece[]> | ScoredPiece[]) & { batch?: (texts: string[]) => Promise<ScoredPiece[][]> }} Score
 * @typedef {Object} Sentence
 * @property {number} start
 * @property {number} end
 * @typedef {Object} Span
 * @property {number} start
 * @property {number} end
 * @typedef {Object} Core
 * @property {number} start
 * @property {number} end
 * @property {number} lead
 * @property {number} trail
 * @typedef {{ kind: 'sentence', score: number } | { kind: 'tail' | 'head', score: number, start: number, end: number } | { kind: 'both', score: number, head: { start: number, end: number }, tail: { start: number, end: number } }} SentenceDecision
 * @typedef {Object} ModelDecision
 * @property {'sentence' | 'tail' | 'head' | 'both'} kind
 * @property {number} score
 * @property {Range[]} ranges
 * @typedef {Object} Settings
 * @property {number} threshold
 * @property {number} maxCutFraction
 * @property {boolean} cutSentences
 * @property {boolean} cutTails
 * @property {number} scorchFallback
 * @property {boolean} useDefaultWords
 * @property {string | string[]} customWords
 * @property {string | string[]} opaqueTags
 * @property {boolean} [scorchOpaque]
 * @typedef {Object} ModelContext
 * @property {string} masked
 * @property {ReadonlyArray<readonly [number, number]>} statuses
 * @property {ReadonlyArray<readonly [number, number]>} quotes
 * @property {string} narration
 * @property {ReadonlyArray<readonly [number, number]>} guarded
 * @property {ReadonlyArray<readonly [number, number]>} tokenRanges
 * @typedef {Object} ScorchPiece
 * @property {string} text
 * @property {number} start
 * @property {number} end
 * @property {boolean} word
 * @property {string[]} tags
 * @property {string} lemma
 * @typedef {Object} ScorchDecision
 * @property {boolean} whole
 * @property {Range[]} ranges
 * @typedef {Object} Match
 * @property {number} start
 * @property {number} end
 * @typedef {Object} ScorchContext
 * @property {string} masked
 * @property {ReadonlyArray<readonly [number, number]>} labels
 * @property {ReadonlyArray<readonly [number, number]>} quotes
 * @property {Match[]} matches
 * @property {ScorchPiece[]} found
 * @property {number} fallback
 * @property {ReadonlyArray<readonly [number, number]>} guarded
 * @typedef {ModelDecision | ScorchDecision} Decision
 * @typedef {ModelContext | ScorchContext} LaneContext
 * @typedef {Object} Lane
 * @property {(text: string, settings: Settings) => LaneContext | null | Promise<LaneContext | null>} context
 * @property {(sentence: Sentence, context: LaneContext, settings: Settings) => Promise<Decision | Decision[] | null> | Decision | Decision[] | null} decide
 */

import { parseMarkup } from './markup.js'
import { mergeRanges, sentences } from './text.js'
import {
  HAS_WORD,
  MIN_WORDS_KEPT,
  core,
  headRange,
  sentenceDecisions,
  sentenceRange,
  tailRange,
} from './cut-text.js'

const SPAN_FLOOR = 0.5
const STILL_SLOP = 0.7
// On a short reply the proportional budget is smaller than one typical
// slop sentence and would block every cut; the floor keeps the allowance
// at least a few words. It only binds while the percentage is below it.
const BUDGET_FLOOR = 35
const TAIL_PUNCTUATION = new Set([',', ';', '—', '–'])
const CLAUSE_OPENERS = new Set([
  'and',
  'but',
  'or',
  'nor',
  'so',
  'yet',
  'as',
  'while',
  'when',
  'whenever',
  'because',
  'before',
  'after',
  'until',
  'till',
  'since',
  'though',
  'although',
  'if',
  'unless',
  'whereas',
  'once',
  'with',
])
// Coordinators bare-opening a tail usually join noun phrases (`mouth and
// nose`); a tail starting at one needs clause punctuation before it.
const COORDINATORS = new Set(['and', 'but', 'or', 'nor', 'so', 'yet'])
// First kept word of a head remainder must be able to open a sentence:
// pronoun, determiner, preposition, subordinator, or adverb. A bare verb
// continuation (`…, dropped to a low rasp.`) is a fragment, not a head cut.
const HEAD_OPENERS = new Set([
  'he',
  'she',
  'it',
  'they',
  'we',
  'i',
  'you',
  'the',
  'a',
  'an',
  'this',
  'that',
  'these',
  'those',
  'his',
  'her',
  'their',
  'its',
  'my',
  'your',
  'our',
  'in',
  'on',
  'at',
  'to',
  'from',
  'with',
  'by',
  'for',
  'after',
  'before',
  'while',
  'when',
  'as',
  'there',
  'here',
  'then',
  'now',
  'still',
  'already',
  'just',
  'only',
  'even',
  'also',
  'soon',
  'once',
  'if',
  'because',
  'although',
  'though',
  'unless',
  'whereas',
  'until',
  'since',
  'no',
  'none',
  'some',
  'all',
  'both',
  'each',
  'every',
  'nothing',
  'nobody',
  'someone',
  'something',
  'everyone',
  'never',
  'always',
])
const UPPER_FIRST = /^\p{Lu}/u
// Filler words may score cold inside an otherwise hot tail; content words may not.
const TAIL_FILLER = new Set([
  'a',
  'an',
  'the',
  'that',
  'of',
  'on',
  'in',
  'at',
  'to',
  'with',
  'and',
  'or',
  'as',
  'it',
  'its',
  'his',
  'her',
  'their',
])

/** @type {(piece: ScoredPiece) => boolean} */
const hot = (piece) => piece.prob >= SPAN_FLOOR

/**
 * @param {ScoredPiece[]} scored
 * @returns {{ start: number, end: number } | null}
 */
function tailOf(scored, keptCredit = 0) {
  const words = scored.filter((piece) => piece.word)
  const w = words.findIndex(hot)
  if (w + keptCredit < MIN_WORDS_KEPT) return null
  const tail = words.slice(w)
  const last = /** @type {ScoredPiece} */ (tail.at(-1))
  const hotCount = tail.filter(hot).length
  if (
    !hot(last) ||
    hotCount * 2 < tail.length ||
    !tail.every((piece) => hot(piece) || TAIL_FILLER.has(piece.text.toLowerCase()))
  )
    return null
  const first = words[w]
  const before = scored[scored.indexOf(first) - 1]
  const { end } = last
  if (before && TAIL_PUNCTUATION.has(before.text)) return { start: before.start, end }
  if (CLAUSE_OPENERS.has(first.text.toLowerCase()) && !COORDINATORS.has(first.text.toLowerCase()))
    return { start: first.start, end }
  const opener = words[w - 1]
  if (opener && CLAUSE_OPENERS.has(opener.text.toLowerCase())) {
    const beforeOpener = scored[scored.indexOf(opener) - 1]
    if (beforeOpener && TAIL_PUNCTUATION.has(beforeOpener.text))
      return { start: beforeOpener.start, end }
    if (!COORDINATORS.has(opener.text.toLowerCase())) return { start: opener.start, end }
  }
  return null
}

/**
 * Whether a clause-boundary mark lies between two adjacent word pieces in
 * the scored stream: the head scan walks bare words and would otherwise
 * jump over a comma into cold filler (`Heart hammering, the cold ...`
 * reaching `the` past `,`). Intra-word marks like the `'` in `didn't`
 * are not boundaries.
 * @param {ScoredPiece[]} scored
 * @param {Map<ScoredPiece, number>} atWord
 * @param {ScoredPiece} prev
 * @param {ScoredPiece} next
 * @returns {boolean}
 */
function crossesClause(scored, atWord, prev, next) {
  const gap = scored.slice(/** @type {number} */ (atWord.get(prev)) + 1, atWord.get(next))
  return gap.some((mark) => TAIL_PUNCTUATION.has(mark.text))
}

/**
 * Whether a kept first word can open the remainder sentence: a proper
 * noun, a pronoun/determiner/preposition/subordinator opener, or an
 * `-ly` adverb. A bare verb continuation is a fragment.
 * @param {ScoredPiece} piece
 * @returns {boolean}
 */
function opensSentence(piece) {
  const word = piece.text.toLowerCase()
  return UPPER_FIRST.test(piece.text) || HEAD_OPENERS.has(word) || word.endsWith('ly')
}

/**
 * Index of the last hot-or-filler word of the leading clause, stopping at
 * a clause boundary or the first cold content word.
 * @param {ScoredPiece[]} scored
 * @param {ScoredPiece[]} words
 * @param {Map<ScoredPiece, number>} atWord
 * @returns {number}
 */
function headEnd(scored, words, atWord) {
  let last = -1
  for (let at = 0; at < words.length; at++) {
    if (at > 0 && crossesClause(scored, atWord, words[at - 1], words[at])) break
    const piece = words[at]
    if (!hot(piece) && !TAIL_FILLER.has(piece.text.toLowerCase())) break
    last = at
  }
  return last
}

/**
 * Mirror of tailOf for a leading clause: hot-or-filler words from the
 * sentence start, cut at the clause punctuation that follows them. The
 * kept remainder still has to pass readsClean in modelSentence.
 * @param {ScoredPiece[]} scored
 * @returns {{ start: number, end: number } | null}
 */
function headOf(scored) {
  const words = scored.filter((piece) => piece.word)
  const [first] = words
  if (!first || !hot(first)) return null
  const atWord = new Map(scored.map((piece, index) => [piece, index]))
  const last = headEnd(scored, words, atWord)
  if (last < 0 || !hot(words[last])) return null
  if (words.length - last - 1 < MIN_WORDS_KEPT) return null
  const head = words.slice(0, last + 1)
  if (head.filter(hot).length * 2 < head.length) return null
  const after = scored[/** @type {number} */ (atWord.get(words[last])) + 1]
  if (!after || !TAIL_PUNCTUATION.has(after.text)) return null
  const remainder = words[last + 1]
  if (!remainder || !opensSentence(remainder)) return null
  return { start: first.start, end: after.end }
}

/**
 * Whether scored pieces read clean: no word piece reaches the slop floor.
 * Shared by the decision path and the batch pre-score, so a cached score
 * answers without another scorer call.
 * @param {ScoredPiece[]} scored
 * @returns {boolean}
 */
function isClean(scored) {
  return scored.every((piece) => !piece.word || piece.prob < STILL_SLOP)
}

/**
 * @param {string} text
 * @param {Score} score
 * @returns {Promise<boolean>}
 */
async function readsClean(text, score) {
  return isClean(await score(text))
}

/**
 * Both-cut tail behind a hot head remainder: the tail the rescored remainder
 * carries, remapped to body coordinates, plus the core text validating it.
 * Pure derivation shared by the decision path and the batch pre-score, so
 * the second-level follow-up prefetches exactly what the decision validates.
 * @param {string} body
 * @param {{ start: number, end: number }} head
 * @param {ScoredPiece[]} rescored
 * @param {number} keptCredit
 * @returns {{ coreText: string, tail: Span } | null}
 */
function headCore(body, head, rescored, keptCredit) {
  const remainder = body.slice(0, head.start) + body.slice(head.end)
  const tailAfterHead = tailOf(rescored, keptCredit)
  if (!tailAfterHead) return null
  const coreText = remainder.slice(0, tailAfterHead.start) + remainder.slice(tailAfterHead.end)
  const split = head.start
  const gap = head.end - head.start
  const toBody = (at) => (at < split ? at : at + gap)
  // A tail straddling the head joint would swallow the head itself.
  const straddles = tailAfterHead.start < split && tailAfterHead.end > split
  const tail = { start: toBody(tailAfterHead.start), end: toBody(tailAfterHead.end) }
  if (straddles || tail.start < head.end || tail.end <= tail.start) return null
  return { coreText, tail }
}

/**
 * Head cut plus its fallback: when the head remainder still reads hot, strip
 * a tail off the remainder and keep the core only when both cuts validate
 * together. Slop at both ends defeats either cut alone.
 * @param {string} body
 * @param {{ start: number, end: number }} head
 * @param {Score} score
 * @param {number} keptCredit
 * @param {number} top
 * @returns {Promise<SentenceDecision | null>}
 */
async function modelHead(body, head, score, keptCredit, top) {
  const remainder = body.slice(0, head.start) + body.slice(head.end)
  if (await readsClean(remainder, score)) return { kind: 'head', score: top, ...head }
  const cut = headCore(body, head, await score(remainder), keptCredit)
  if (!cut) return null
  if (!(await readsClean(cut.coreText, score))) return null
  return { kind: 'both', score: top, head, tail: cut.tail }
}

/**
 * Gating shared by the decision path and the batch pre-score: the hot
 * stats of a scored body plus its partial-cut spans and the remainder
 * texts each validates against. Spans stay null unless the body is
 * partially hot at or over threshold with tail cuts on, so neither
 * caller re-checks the gating.
 * @param {string} body
 * @param {ScoredPiece[]} scored
 * @param {Settings} settings
 * @param {number} keptCredit
 * @returns {{ top: number, wordCount: number, hotCount: number, tail: Span | null, head: Span | null, tailText: string | null, headText: string | null }}
 */
function partialCuts(body, scored, settings, keptCredit) {
  const words = scored.filter((piece) => piece.word)
  const hotWords = words.filter(hot)
  const top = hotWords.length > 0 ? Math.max(...hotWords.map((piece) => piece.prob)) : 0
  const partiallyHot =
    hotWords.length > 0 &&
    hotWords.length < words.length &&
    top >= settings.threshold &&
    settings.cutTails
  const tail = partiallyHot ? tailOf(scored, keptCredit) : null
  const head = partiallyHot ? headOf(scored) : null
  return {
    top,
    wordCount: words.length,
    hotCount: hotWords.length,
    tail,
    head,
    tailText: tail ? body.slice(0, tail.start) + body.slice(tail.end) : null,
    headText: head ? body.slice(0, head.start) + body.slice(head.end) : null,
  }
}

/**
 * @param {string} body
 * @param {Score} score
 * @param {Settings} settings
 * @param {number} [keptCredit]
 * @returns {Promise<SentenceDecision | null>}
 */
async function modelSentence(body, score, settings, keptCredit = 0) {
  const scored = await score(body)
  const partial = partialCuts(body, scored, settings, keptCredit)
  if (partial.hotCount === 0 || partial.top < settings.threshold) return null
  const whole = /** @type {SentenceDecision | null} */ (
    settings.cutSentences ? { kind: 'sentence', score: partial.top } : null
  )
  if (partial.hotCount === partial.wordCount) return whole
  if (partial.tail && partial.tailText && (await readsClean(partial.tailText, score)))
    return { kind: 'tail', score: partial.top, ...partial.tail }
  if (partial.head) {
    const headed = await modelHead(body, partial.head, score, keptCredit, partial.top)
    if (headed) return headed
  }
  return partial.hotCount * 2 > partial.wordCount ? whole : null
}

/**
 * @param {string} text
 * @param {Settings} settings
 * @returns {ModelContext}
 */
function modelContext(text, settings) {
  return parseMarkup(text, { opaqueTags: settings.opaqueTags }).model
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
  for (const sentence of sentences(context.masked)) {
    const held = modelBody(sentence, context)
    if (held) bodies.push(held)
  }
  return bodies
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
  const decision = await modelSentence(body, score, settings, held.keptCredit)
  if (!decision) return null
  const stops = mergeRanges([...context.guarded, ...context.tokenRanges])
  if (decision.kind === 'both') {
    const head = headRange(
      context.narration,
      inner.start + decision.head.start,
      inner.start + decision.head.end,
      stops,
    )
    const tail = tailRange(
      context.narration,
      inner.start + decision.tail.start,
      inner.start + decision.tail.end,
      stops,
    )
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
  const range =
    decision.kind === 'sentence'
      ? sentenceRange(context.narration, sentence, inner, stops)
      : decision.kind === 'tail'
        ? tailRange(
            context.narration,
            inner.start + decision.start,
            inner.start + decision.end,
            stops,
          )
        : headRange(
            context.narration,
            inner.start + decision.start,
            inner.start + decision.end,
            stops,
          )
  if (range.end <= range.start) return null
  return {
    kind: decision.kind,
    score: decision.score,
    ranges: /** @type {Range[]} */ ([[range.start, range.end]]),
  }
}

/**
 * First-level `readsClean` follow-ups for pre-scored bodies: the tail core
 * and head remainder each partially-hot sentence validates against.
 * Gating comes from `partialCuts`, the same helper the decision path
 * uses, so only sentences that reach validation prefetch. Second-level head
 * cores prefetch separately through `headCoreTexts`, once these score.
 * @param {{ body: string, keptCredit: number }[]} bodies
 * @param {Map<string, ScoredPiece[]>} cache
 * @param {Settings} settings
 * @returns {string[]}
 */
function followUpTexts(bodies, cache, settings) {
  /** @type {string[]} */
  const follow = []
  for (const { body, keptCredit } of bodies) {
    const scored = cache.get(body)
    if (!scored) continue
    const partial = partialCuts(body, scored, settings, keptCredit)
    if (partial.tailText) follow.push(partial.tailText)
    if (partial.headText) follow.push(partial.headText)
  }
  return follow
}

/**
 * Second-level `readsClean` follow-ups: the head-plus-tail core each
 * head-cut sentence validates after its remainder reads hot. Derived through
 * `partialCuts`, `isClean`, and `headCore`, the same helpers the decision
 * path calls in the same order, so the pre-score executes the decision's
 * steps instead of predicting them.
 * @param {{ body: string, keptCredit: number }[]} bodies
 * @param {Map<string, ScoredPiece[]>} cache
 * @param {Settings} settings
 * @returns {string[]}
 */
function headCoreTexts(bodies, cache, settings) {
  /** @type {string[]} */
  const follow = []
  for (const { body, keptCredit } of bodies) {
    const scored = cache.get(body)
    if (!scored) continue
    const partial = partialCuts(body, scored, settings, keptCredit)
    if (!partial.head || !partial.headText) continue
    const rescored = cache.get(partial.headText)
    if (!rescored || isClean(rescored)) continue
    const cut = headCore(body, partial.head, rescored, keptCredit)
    if (cut) follow.push(cut.coreText)
  }
  return follow
}

/**
 * Pre-score every candidate narration sentence in one batch call, then every
 * first-level `readsClean` follow-up in a second one and every second-level
 * head core in a third. Each round derives its texts through the same helpers
 * the decision path calls (`modelBody`, `partialCuts`, `isClean`, `headCore`),
 * so batching executes the decision's steps rather than predicting them. The
 * returned wrapper serves everything from its cache; anything still missing
 * falls through to the lone scorer. Scorers without `batch` pass through
 * untouched.
 * @param {string} text
 * @param {Score} score
 * @param {Settings} settings
 * @returns {Promise<Score>}
 */
async function batchedScore(text, score, settings) {
  const batch = typeof score.batch === 'function' ? score.batch : null
  if (!batch) return score
  const bodies = modelBodies(modelContext(text, settings))
  /** @type {Map<string, ScoredPiece[]>} */
  const cache = new Map()
  const fill = async (texts) => {
    const fresh = [...new Set(texts.filter((candidate) => !cache.has(candidate)))]
    if (fresh.length === 0) return
    const out = await batch(fresh)
    fresh.forEach((candidate, at) => {
      cache.set(candidate, out[at])
    })
  }
  await fill(bodies.map(({ body }) => body))
  await fill(followUpTexts(bodies, cache, settings))
  await fill(headCoreTexts(bodies, cache, settings))
  return async (candidate) => {
    const hit = cache.get(candidate)
    if (hit) return hit
    const out = await score(candidate)
    cache.set(candidate, out)
    return out
  }
}

/** @type {(score: Score) => Lane} */
const modelLane = (score) => ({
  context: modelContext,
  decide: (sentence, context, settings) =>
    modelDecide(sentence, /** @type {ModelContext} */ (context), settings, score),
})

/**
 * @param {string} text
 * @param {Score} score
 * @param {Settings} settings
 * @returns {Promise<ModelDecision[]>}
 */
async function modelCuts(text, score, settings) {
  if (!(settings.cutSentences || settings.cutTails)) return []

  const found = await sentenceDecisions(
    text,
    settings,
    modelLane(await batchedScore(text, score, settings)),
  )
  if (!found) return []
  const { context, planned } = /** @type {{ context: ModelContext, planned: ModelDecision[] }} */ (
    found
  )

  const size = (context.narration.match(/[\p{L}\p{N}]/gu) ?? []).length
  const budget = Math.max(size * settings.maxCutFraction, BUDGET_FLOOR)
  /** @type {ModelDecision[]} */
  const accepted = []
  let spent = 0
  for (const cut of planned.sort((a, b) => b.score - a.score || a.ranges[0][0] - b.ranges[0][0])) {
    const cost = cut.ranges.reduce(
      (total, [start, end]) =>
        total + (context.narration.slice(start, end).match(/[\p{L}\p{N}]/gu) ?? []).length,
      0,
    )
    if (spent + cost > budget) continue
    spent += cost
    accepted.push(cut)
  }
  return accepted
}

export { modelContext, modelCuts, modelDecide }

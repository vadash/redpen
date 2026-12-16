// @ts-strict

// Model lane: scored-piece spans, UD-first candidate generation, batched
// sentence decisions, and the pre-score behind `modelCuts`.
/** @typedef {import('../core/types.js').Range} Range */
/** @typedef {import('../core/types.js').Span} Span */
/** @typedef {import('../core/types.js').Score} Score */
/** @typedef {import('../core/types.js').ScoredPiece} ScoredPiece */
/** @typedef {import('../core/types.js').Sentence} Sentence */
/** @typedef {import('../core/types.js').Core} Core */
/** @typedef {import('../core/types.js').Settings} Settings */
/** @typedef {import('../core/types.js').ModelContext} ModelContext */
/** @typedef {import('../core/types.js').ModelDecision} ModelDecision */
/** @typedef {import('../core/types.js').SentenceDecision} SentenceDecision */
/** @typedef {import('../core/types.js').UdToken} UdToken */

import { LANES, parseMarkup } from '../core/markup.js'
import { HAS_WORD, mergeRanges, sentences, subtractRanges } from '../core/text.js'
import { ensureWink } from '../scorch/pos.js'
import { budgetCuts } from './cut-model-budget.js'
import { commentaryTail, isPureBeatSentence } from './cut-model-actions.js'
import {
  punctHeadCandidates,
  punctTailCandidates,
  scoreSummary,
  spanFloor,
  spanStats,
  spansStats,
  stillSlop,
} from './cut-model-candidates.js'
import { guardDecisions, recordRejection } from './cut-model-guards.js'
import { subtreeHeadCandidates, subtreeTailCandidates } from './cut-model-subtrees.js'
import {
  bestOmission,
  hasModifierEvidence,
  modifierFloor,
  modifiersOf,
  modifierValid,
  narrationRepeats,
} from './cut-model-modifiers.js'
import {
  bodyHeadCoreValid,
  headCore,
  headCoreValid,
  headRemainderHasVerb,
  isClean,
  keptTokensHaveVerb,
  presentTenseSentence,
  tailDropsClause,
  tailStrands,
  tokensInSpan,
} from './cut-model-validate.js'
import { core, headRange, offsetSpan, sentenceRange, tailRange } from './cut-span.js'
import { overlapsGuarded } from './cut-text.js'

/**
 * One sentence's summary and the stage state that later batches fill. A `decision` of `undefined` is unresolved; `null` means resolved with no cut.
 * @typedef {{
 *   sentence: Sentence,
 *   held: { inner: Core, body: string, keptCredit: number },
 *   pieces: ScoredPiece[],
 *   candidates: { top: number, wordCount: number, hotCount: number, tails: Span[], heads: Span[] },
 *   modifiers: ReturnType<typeof modifiersOf>,
 *   tails: Span[],
 *   heads: Span[],
 *   tailRemainders: string[],
 *   headRemainders: string[],
 *   bodyTokens: UdToken[],
 *   headTokens: (UdToken[] | undefined)[],
 *   presentTense: boolean,
 *   rejectedPartial: boolean,
 *   rejectedModifier: boolean,
 *   rejectedGuards: Set<string>,
 *   whole: SentenceDecision | null,
 *   decision?: SentenceDecision | null,
 *   headDecision?: SentenceDecision,
 * }} SentenceState
 */

/** @typedef {{ state: SentenceState, head: Span, remainder: string }} HeadEntry */
/** @typedef {{ state: SentenceState, head: Span, remainder: string, cut: { coreText: string, tail: Span, inner: Span } }} PendingHead */

/**
 * @param {string} text
 * @param {Settings} settings
 * @returns {ModelContext}
 */
function modelContext(text, settings) {
  const lane = parseMarkup(text, { opaqueTags: settings.opaqueTags }).lane(LANES.model)
  const runs = sentences(lane.masked).flatMap((sentence) =>
    subtractRanges([[sentence.start, sentence.end]], lane.guarded).map(([start, end]) => ({
      start,
      end,
    })),
  )
  return { ...lane, sentences: runs }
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
    ([from, to]) => from < inner.start && to >= sentence.start && to <= inner.start,
  )
  return { inner, body, keptCredit: leadQuote ? 1 : 0 }
}

/**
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
 * Map a sentence decision to original text ranges through the guarded and token ranges.
 * @param {Sentence} sentence
 * @param {ModelContext} context
 * @param {{ inner: Core, body: string }} held
 * @param {SentenceDecision} decision
 * @returns {ModelDecision | null}
 */
function mapDecision(sentence, context, held, decision) {
  const { inner } = held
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
  if (decision.kind === 'middle') {
    return { kind: 'middle', score: decision.score, ranges: [[at.start, at.end]] }
  }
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
 * Score every text, using the batch cache when present. A lone scorer runs in order so only one inference is live.
 * @param {string[]} texts
 * @param {Score} score
 * @returns {Promise<ScoredPiece[][]>}
 */
async function scoreAll(texts, score) {
  if (score.prefetch) return Promise.all(texts.map((text) => score(text)))
  /** @type {ScoredPiece[][]} */
  const out = []
  for (const text of texts) {
    // biome-ignore lint/performance/noAwaitInLoops: a lone scorer has no batch cache, so calls run in order
    out.push(await score(text))
  }
  return out
}

/**
 * Score every sentence body and compute its probability summary before UD parsing.
 * @param {ModelContext} context
 * @param {Settings} settings
 * @param {Score} score
 * @returns {Promise<SentenceState[]>}
 */
async function sentenceStates(context, settings, score) {
  const entries = context.sentences.flatMap((sentence) => {
    const held = modelBody(sentence, context)
    return held ? [{ sentence, held }] : []
  })
  const scored = await scoreAll(
    entries.map((entry) => entry.held.body),
    score,
  )
  const floor = spanFloor(settings.threshold)
  /** @type {SentenceState[]} */
  return entries.map((entry, at) => {
    const pieces = scored[at] ?? []
    const summary = scoreSummary(pieces, floor)
    return {
      ...entry,
      pieces,
      candidates: { ...summary, tails: [], heads: [] },
      modifiers: [],
      tails: [],
      heads: [],
      tailRemainders: [],
      headRemainders: [],
      bodyTokens: [],
      headTokens: [],
      presentTense: false,
      rejectedPartial: false,
      rejectedModifier: false,
      rejectedGuards: new Set(),
      whole: null,
    }
  })
}

/**
 * Append spans without duplicating an existing `(start, end)`.
 * @param {Span[]} target
 * @param {readonly Span[]} extra
 * @returns {void}
 */
function mergeUniqueSpans(target, extra) {
  for (const span of extra) {
    if (!target.some((other) => other.start === span.start && other.end === span.end))
      target.push(span)
  }
}

/**
 * Populate UD-discovered tail, head, and modifier candidates for one parsed sentence.
 * @param {SentenceState} state
 * @param {Settings} settings
 * @param {(value: string) => boolean} repeated
 * @returns {void}
 */
function populateCandidates(state, settings, repeated) {
  const { candidates, held, pieces, bodyTokens } = state
  const modFloor = modifierFloor(settings.threshold)
  if (candidates.top < modFloor) return
  const tokenFloor = spanFloor(settings.threshold)
  state.presentTense = presentTenseSentence(bodyTokens)
  const partial = candidates.hotCount > 0 && candidates.hotCount < candidates.wordCount
  if (partial) {
    const tails = subtreeTailCandidates(
      held.body,
      bodyTokens,
      pieces,
      held.keptCredit,
      tokenFloor,
      modFloor,
    )
    mergeUniqueSpans(
      tails,
      punctTailCandidates(pieces, bodyTokens, held.keptCredit, tokenFloor).filter(
        (span) => spanStats(pieces, span).peak >= modFloor,
      ),
    )
    const heads =
      bodyTokens.length > 0
        ? subtreeHeadCandidates(held.body, bodyTokens, pieces, tokenFloor, modFloor)
        : punctHeadCandidates(pieces, tokenFloor).filter(
            (span) => spanStats(pieces, span).peak >= modFloor,
          )
    candidates.tails = tails
    candidates.heads = heads
  } else if (
    candidates.hotCount === candidates.wordCount &&
    candidates.top >= settings.threshold &&
    bodyTokens.length > 0
  ) {
    const tail = commentaryTail(held.body, bodyTokens)
    if (tail) candidates.tails = [tail]
  }
  state.modifiers = modifiersOf(held.body, pieces, bodyTokens, candidates, settings, repeated)
  if (candidates.top < settings.threshold) {
    candidates.tails = []
    candidates.heads = []
  } else {
    candidates.tails = candidates.tails.filter(
      (span) =>
        candidates.hotCount === candidates.wordCount ||
        spanStats(pieces, span).peak >= settings.threshold,
    )
    candidates.heads = candidates.heads.filter(
      (span) => spanStats(pieces, span).peak >= settings.threshold,
    )
  }
}

/**
 * Validate tails, heads, and modifiers directly on `bodyTokens` via `arcRule()` and kept-subgraph verb checks.
 * @param {SentenceState} state
 * @returns {void}
 */
function filterParsedState(state) {
  const { bodyTokens, held } = state
  state.tails = state.candidates.tails.filter((span) => {
    if (tailStrands(bodyTokens, span)) {
      state.rejectedGuards.add('tailStrands')
      return false
    }
    if (tailDropsClause(bodyTokens, span, held.body)) {
      state.rejectedGuards.add('tailDropsClause')
      return false
    }
    return true
  })
  if (bodyTokens.length > 0) {
    state.heads = state.candidates.heads.filter((span) => {
      const deleted = tokensInSpan(bodyTokens, span)
      const ok = keptTokensHaveVerb(bodyTokens, deleted, state.presentTense)
      if (!ok) state.rejectedGuards.add('headNoVerb')
      return ok
    })
  } else {
    state.heads = state.candidates.heads.filter((_, at) => {
      const tokens = state.headTokens[at]
      const ok = tokens ? headRemainderHasVerb(tokens, state.presentTense) : false
      if (!ok) state.rejectedGuards.add('headNoVerb')
      return ok
    })
  }
  const keptModifiers = state.modifiers.filter((modifier) =>
    modifierValid(modifier, bodyTokens, held.body),
  )
  if (keptModifiers.length < state.modifiers.length) state.rejectedModifier = true
  state.modifiers = keptModifiers
  state.rejectedPartial ||=
    state.tails.length < state.candidates.tails.length ||
    state.heads.length < state.candidates.heads.length
}

/**
 * Parse unparsed fallback head remainders only when a sentence had an empty body UD parse.
 * @param {SentenceState[]} states
 * @param {import('../core/types.js').UdParse} udParse
 * @returns {Promise<void>}
 */
async function parseFallbackHeads(states, udParse) {
  /** @type {{ state: SentenceState, headAt: number, text: string }[]} */
  const fallback = []
  for (const state of states) {
    if (state.bodyTokens.length > 0 || state.candidates.heads.length === 0) continue
    state.candidates.heads.forEach((span, headAt) => {
      const remainder = state.held.body.slice(span.end).trimStart()
      if (remainder) fallback.push({ state, headAt, text: remainder })
    })
  }
  if (fallback.length === 0) return
  const parsed = await udParse(fallback.map((entry) => entry.text))
  fallback.forEach((entry, at) => {
    entry.state.headTokens[entry.headAt] = parsed[at] ?? []
  })
}

/**
 * Whether a sentence needs UD parsing: any sentence at/above `threshold`, or a
 * partially hot borderline sentence with secondary modifier evidence.
 * @param {SentenceState} state
 * @param {Settings} settings
 * @param {(value: string) => boolean} repeated
 * @param {number} modFloor
 * @returns {boolean}
 */
function needsUdParse(state, settings, repeated, modFloor) {
  const { top, hotCount, wordCount } = state.candidates
  if (top >= settings.threshold) return true
  if (top < modFloor || hotCount === 0 || hotCount === wordCount) return false
  return hasModifierEvidence(state.held.body, state.pieces, settings, repeated)
}

/**
 * UD-first candidate batch: parse every sentence needing UD once, generate
 * detachable subtrees from the UD parse, and validate them directly on `bodyTokens`.
 * @param {SentenceState[]} states
 * @param {Score} score
 * @param {Settings} settings
 * @param {(value: string) => boolean} repeated
 * @returns {Promise<void>}
 */
async function parseCandidates(states, score, settings, repeated) {
  const modFloor = modifierFloor(settings.threshold)
  const live = states.filter((state) => needsUdParse(state, settings, repeated, modFloor))
  if (live.length === 0) return
  const { udParse } = score
  if (!udParse) throw new Error('redpen: score.udParse is required for a model cut')
  const parsed = await udParse(live.map((state) => state.held.body))
  live.forEach((state, at) => {
    state.bodyTokens = parsed[at] ?? []
    populateCandidates(state, settings, repeated)
  })
  await parseFallbackHeads(live, udParse)
  for (const state of live) filterParsedState(state)
}

/**
 * Build the exact text each candidate leaves, so one prefetch covers every tail and head remainder in the reply.
 * @param {SentenceState[]} states
 * @returns {void}
 */
function buildRemainderTexts(states) {
  for (const state of states) {
    const { body } = state.held
    state.tailRemainders = state.tails.map(
      (tail) => body.slice(0, tail.start) + body.slice(tail.end),
    )
    state.headRemainders = state.heads.map(
      (head) => body.slice(0, head.start) + body.slice(head.end),
    )
  }
}

/**
 * Short whole-sentence cuts need stronger scorer evidence unless UD confirms
 * the sentence is a pure non-eventive beat with no concrete objects or props.
 * @param {SentenceState} state
 * @param {Settings} settings
 * @returns {number}
 */
function wholeSentenceThreshold(state, settings) {
  if (state.candidates.wordCount > 6) return settings.threshold
  if (state.bodyTokens.length > 0 && isPureBeatSentence(state.bodyTokens, state.held.body))
    return settings.threshold
  return settings.threshold + Math.min(0.04, 0.8 * (1 - settings.threshold))
}

/**
 * Resolve sentences that need no candidate validation: below threshold or all hot.
 * @param {SentenceState[]} states
 * @param {Settings} settings
 * @returns {void}
 */
function seedDecisions(states, settings) {
  for (const state of states) {
    const { candidates } = state
    state.whole = { kind: 'sentence', score: candidates.top }
    if (state.decision) continue
    if (candidates.hotCount === 0 || candidates.top < settings.threshold) state.decision = null
    else if (candidates.hotCount === candidates.wordCount && state.tails.length === 0)
      state.decision =
        candidates.top >= wholeSentenceThreshold(state, settings) ? state.whole : null
  }
}

/**
 * Give each unresolved sentence its first clean tail, scored by its span-local probability.
 * @param {SentenceState[]} states
 * @param {Score} score
 * @param {number} cleanLimit
 * @returns {Promise<void>}
 */
async function resolveTails(states, score, cleanLimit) {
  const tails = states.filter((state) => state.decision === undefined)
  const scores = await scoreAll(
    tails.flatMap((state) => state.tailRemainders),
    score,
  )
  let at = 0
  for (const state of tails) {
    const count = state.tailRemainders.length
    const cleanAt = scores.slice(at, at + count).findIndex((pieces) => isClean(pieces, cleanLimit))
    at += count
    if (cleanAt >= 0) {
      const span = state.tails[cleanAt]
      state.decision = {
        kind: 'tail',
        score: spanStats(state.pieces, span).score,
        ...span,
      }
    }
  }
}

/**
 * Validate stripped cores on `bodyTokens` (falling back to UD parse only when `bodyTokens` is empty)
 * and score each accepted `both` cut by the combined span-local score of its head and tail.
 * @param {PendingHead[]} pending
 * @param {Score} score
 * @param {number} cleanLimit
 * @returns {Promise<void>}
 */
async function resolveHeadCores(pending, score, cleanLimit) {
  await score.prefetch?.(pending.map((entry) => entry.cut.coreText))
  const coreScores = await scoreAll(
    pending.map((entry) => entry.cut.coreText),
    score,
  )
  const unparsed = pending.filter((entry) => entry.state.bodyTokens.length === 0)
  /** @type {Map<PendingHead, [UdToken[], UdToken[]]>} */
  const fallbackParsed = new Map()
  if (unparsed.length > 0) {
    const { udParse } = score
    if (!udParse) throw new Error('redpen: score.udParse is required for a tail remainder check')
    const parsed = await udParse(unparsed.flatMap((entry) => [entry.remainder, entry.cut.coreText]))
    unparsed.forEach((entry, at) => {
      fallbackParsed.set(entry, [parsed[at * 2] ?? [], parsed[at * 2 + 1] ?? []])
    })
  }
  pending.forEach((entry, index) => {
    if (entry.state.headDecision) return
    const { state, head, cut } = entry
    const valid =
      state.bodyTokens.length > 0
        ? bodyHeadCoreValid(state.bodyTokens, head, cut.tail, state.held.body, state.presentTense)
        : headCoreValid(
            fallbackParsed.get(entry)?.[0] ?? [],
            fallbackParsed.get(entry)?.[1] ?? [],
            cut.inner,
            state.presentTense,
          )
    if (!valid || !isClean(coreScores[index] ?? [], cleanLimit)) return
    state.headDecision = {
      kind: 'both',
      score: spansStats(state.pieces, [head, cut.tail]).score,
      head,
      tail: cut.tail,
    }
  })
}

/**
 * Head remainders in state and candidate order, skipping sentences already resolved by a tail.
 * @param {SentenceState[]} states
 * @returns {HeadEntry[]}
 */
function headEntriesOf(states) {
  /** @type {HeadEntry[]} */
  const entries = []
  for (const state of states) {
    if (state.decision !== undefined) continue
    for (const head of state.heads) {
      const { body } = state.held
      entries.push({
        state,
        head,
        remainder: body.slice(0, head.start) + body.slice(head.end),
      })
    }
  }
  return entries
}

/**
 * Split head candidates into plain clean heads and stripped cores that still need validation.
 * @param {SentenceState[]} states
 * @param {HeadEntry[]} entries
 * @param {ScoredPiece[][]} scores
 * @param {Settings} settings
 * @returns {{ pending: PendingHead[], fallbackHead: Map<SentenceState, SentenceDecision> }}
 */
function splitHeads(states, entries, scores, settings) {
  const cleanLimit = stillSlop(settings.threshold)
  const tokenFloor = spanFloor(settings.threshold)
  /** @type {PendingHead[]} */
  const pending = []
  /** @type {Map<SentenceState, SentenceDecision>} */
  const fallbackHead = new Map()
  let entryAt = 0
  for (const state of states) {
    if (state.decision !== undefined) continue
    let clean = false
    for (const head of state.heads) {
      const entry = entries[entryAt]
      const scored = scores[entryAt] ?? []
      entryAt++
      if (clean || !entry) continue
      if (isClean(scored, cleanLimit)) {
        fallbackHead.set(state, {
          kind: 'head',
          score: spanStats(state.pieces, head).score,
          ...head,
        })
        clean = true
        continue
      }
      const cut = headCore(state.held.body, head, scored, state.held.keptCredit, tokenFloor)
      if (cut) pending.push({ state, head, remainder: entry.remainder, cut })
    }
  }
  return { pending, fallbackHead }
}

/**
 * Resolve head decisions in two batches: plain remainders first, then stripped cores whose remainder still reads hot.
 * @param {SentenceState[]} states
 * @param {Score} score
 * @param {Settings} settings
 * @returns {Promise<void>}
 */
async function resolveHeads(states, score, settings) {
  const entries = headEntriesOf(states)
  const scores = await scoreAll(
    entries.map((entry) => entry.remainder),
    score,
  )
  const { pending, fallbackHead } = splitHeads(states, entries, scores, settings)
  if (pending.length > 0) await resolveHeadCores(pending, score, stillSlop(settings.threshold))
  for (const [state, decision] of fallbackHead) {
    if (!state.headDecision) state.decision = decision
  }
}

/**
 * Grammar-rejected partial cuts need two-thirds hot words before deleting the sentence. Long sentences need three-fifths, so one hot clause cannot condemn the action around it.
 * @param {SentenceState} state
 * @returns {boolean}
 */
function wholeIsHot(state) {
  const { hotCount, wordCount } = state.candidates
  if (state.rejectedPartial) return hotCount * 3 >= wordCount * 2
  if (wordCount > 14) return hotCount * 5 >= wordCount * 3
  return hotCount * 2 >= wordCount || (hotCount >= 3 && hotCount * 3 >= wordCount)
}

/**
 * Apply the whole-sentence ratio fallback to sentences still unresolved.
 * @param {SentenceState[]} states
 * @param {Settings} settings
 * @returns {void}
 */
function finaliseDecisions(states, settings) {
  for (const state of states) {
    if (state.decision !== undefined) continue
    if (state.headDecision) state.decision = state.headDecision
    else
      state.decision =
        wholeIsHot(state) && state.candidates.top >= wholeSentenceThreshold(state, settings)
          ? state.whole
          : null
  }
}

/**
 * Compare omissions without parsing or scoring one candidate at a time.
 * @param {SentenceState[]} states
 * @param {Score} score
 */
async function resolveModifiers(states, score) {
  const texts = states.flatMap((state) => state.modifiers.map((modifier) => modifier.remainder))
  if (texts.length === 0) return
  const scores = await scoreAll(texts, score)
  let at = 0
  for (const state of states) {
    const best = bestOmission(state.modifiers, scores, at)
    at += state.modifiers.length
    if (best) state.decision = best
  }
}

/**
 * Test internal omissions before wider cuts. A clean head wins before a later head-core candidate.
 * @param {SentenceState[]} states
 * @param {Settings} settings
 * @param {Score} score
 * @returns {Promise<void>}
 */
async function decideSentences(states, settings, score) {
  await resolveModifiers(states, score)
  seedDecisions(states, settings)
  await resolveTails(states, score, stillSlop(settings.threshold))
  await resolveHeads(states, score, settings)
  finaliseDecisions(states, settings)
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
  /** @param {string[]} texts */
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
 * @param {SentenceState[]} states
 * @param {ModelContext} context
 * @param {Settings} settings
 * @param {import('../core/types.js').CutAudit} [audit]
 * @returns {ModelDecision[]}
 */
function planDecisions(states, context, settings, audit) {
  /** @type {ModelDecision[]} */
  const planned = []
  for (const state of states) {
    if (!state.decision) {
      recordRejection(state, settings, wholeSentenceThreshold(state, settings), audit)
      continue
    }
    const decision = mapDecision(state.sentence, context, state.held, state.decision)
    if (!decision || decision.ranges.length === 0) continue
    if (overlapsGuarded(decision.ranges, context.guarded)) continue
    planned.push(decision)
  }
  return planned
}

/**
 * @param {ModelContext} context
 * @param {Score} score
 * @param {Settings} settings
 * @param {string[]} priors
 * @param {import('../core/types.js').CutAudit} [audit]
 * @param {number} [priorSpent]
 * @returns {Promise<ModelDecision[]>}
 */
async function runModelContext(context, score, settings, priors, audit, priorSpent = 0) {
  if (context.sentences.length === 0) return []
  await ensureWink()
  const scoreFn = await batchedScore('', score, settings, context)
  const repeated = narrationRepeats(priors, settings)
  const states = await sentenceStates(context, settings, scoreFn)
  await parseCandidates(states, scoreFn, settings, repeated)
  buildRemainderTexts(states)
  const remainders = states.flatMap((state) => [
    ...state.tailRemainders,
    ...state.headRemainders,
    ...state.modifiers.map((modifier) => modifier.remainder),
  ])
  if (remainders.length > 0) await scoreFn.prefetch?.(remainders)
  await decideSentences(states, settings, scoreFn)
  guardDecisions(states, context)
  const planned = planDecisions(states, context, settings, audit)
  return budgetCuts(planned, context, settings, audit, repeated, priorSpent)
}

/**
 * @param {string} text
 * @param {Score} score
 * @param {Settings} settings
 * @param {string[]} priors
 * @param {import('../core/types.js').CutAudit} [audit]
 * @returns {Promise<ModelDecision[]>}
 */
function modelCuts(text, score, settings, priors, audit) {
  return runModelContext(modelContext(text, settings), score, settings, priors, audit)
}

/**
 * Re-score only narration sentences modified by a Scorch partial trim,
 * preserving remaining narration budget and skipping untouched sentences.
 * @param {string} text
 * @param {number[]} touchedPoints
 * @param {Score} score
 * @param {Settings} settings
 * @param {string[]} priors
 * @param {number} priorSpent
 * @returns {Promise<ModelDecision[]>}
 */
function modelRecheck(text, touchedPoints, score, settings, priors, priorSpent) {
  if (touchedPoints.length === 0) return Promise.resolve([])
  const full = modelContext(text, settings)
  const touched = full.sentences.filter((sentence) =>
    touchedPoints.some((at) => at >= sentence.start && at <= sentence.end),
  )
  if (touched.length === 0) return Promise.resolve([])
  return runModelContext(
    { ...full, sentences: touched },
    score,
    settings,
    priors,
    undefined,
    priorSpent,
  )
}

export { modelCuts, modelRecheck }

// @ts-strict

// The scorch decision: per-sentence partial-versus-whole verdicts over
// the match context and guard checks imported from the sibling modules.
/** @typedef {import('../core/types.js').Range} Range */
/** @typedef {import('../core/types.js').ReadonlyRange} ReadonlyRange */
/** @typedef {import('../core/types.js').Sentence} Sentence */
/** @typedef {import('../core/types.js').Settings} Settings */
/** @typedef {import('../core/types.js').ScorchDecision} ScorchDecision */
/** @typedef {import('../core/types.js').ScorchWhy} ScorchWhy */
/** @typedef {import('../core/types.js').Match} Match */
/** @typedef {import('../core/types.js').ScorchContext} ScorchContext */
/** @typedef {import('../core/types.js').PartialVerdict} PartialVerdict */

import { overlapsGuarded } from './cut-text.js'
import { extendParentheticals } from './cut-scorch-parenthetical.js'
import { HAS_WORD, mergeRanges, subtractRanges } from '../core/text.js'
import { scorchContext } from './cut-scorch-match.js'
import {
  extendCommaClauses,
  extendCoordinators,
  extendLeadingTrims,
  extendPostCommaTails,
} from './cut-scorch-clauses.js'
import { fallenQuoteDecision } from './cut-scorch-fallen.js'
import { wholeSpan } from './cut-scorch-quote.js'
import {
  emptiesOpaque,
  guardNames,
  guardValues,
  guardValuesFrom,
  guardsOf,
  hudCapped,
  partialVerdict,
  piecesIn,
  removedBy,
  wholeCutRanges,
} from './cut-scorch-remnant.js'

/**
 * Verdict for a sentence, retried with comma-led matches widened to their
 * clause end when a trailing dependent would otherwise force a whole cut.
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @param {Match[]} matches
 * @returns {{ removed: Match[], verdict: PartialVerdict }}
 */
function clauseVerdict(sentence, context, matches) {
  const coordinated = extendCoordinators(matches, sentence, context)
  const parenthetical = extendParentheticals(coordinated, sentence, context.masked, context.quotes)
  const widened = extendPostCommaTails(parenthetical.matches, sentence, context)
  const { matches: leading, trimRanges: leadingTrimRanges } = extendLeadingTrims(
    widened,
    sentence,
    context,
  )
  const trimRanges = [...parenthetical.ranges, ...leadingTrimRanges]
  const verdict = partialVerdict(sentence, context, leading, trimRanges)
  if (!verdict.whole || !verdict.dangling || !verdict.commaTrim)
    return { removed: leading, verdict }
  const extended = extendCommaClauses(leading, sentence, context)
  if (!extended.some((match, at) => match.end !== leading[at]?.end))
    return { removed: leading, verdict }
  const retried = partialVerdict(sentence, context, extended, trimRanges)
  return retried.whole ? { removed: leading, verdict } : { removed: extended, verdict: retried }
}

/**
 * A falling quote goes whole before mixed-sentence checks. Overlapped
 * label goes with fallback or an empty header survives, except a HUD key
 * in an opaque block caps the cut to matched words. Subtract token
 * ranges so spans never record kept tag bytes.
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @returns {ScorchDecision | ScorchDecision[] | null}
 */
function scorchDecide(sentence, context) {
  const { matches } = context
  const inSentence = matches.filter(
    (match) => match.start < sentence.end && sentence.start < match.end,
  )
  if (inSentence.length === 0) return null
  const wordPieces = piecesIn(context, sentence.start, sentence.end)
  if (wordPieces.length === 0) return null
  const removed = wordPieces.filter((piece) => removedBy(piece, inSentence)).length
  if (!removed) return null
  const fallenDecision = fallenQuoteDecision(sentence, context, inSentence)
  if (fallenDecision) {
    const decisions = Array.isArray(fallenDecision) ? fallenDecision : [fallenDecision]
    const ranges = decisions.flatMap((decision) => decision.ranges)
    return emptiesOpaque(context, ranges) ? null : fallenDecision
  }
  const { removed: removedMatches, verdict } = clauseVerdict(sentence, context, inSentence)
  const { whole } = verdict
  const wholeRanges = whole ? wholeSpan(sentence, context, true, removedMatches) : []
  const wholeStart = wholeRanges[0]?.[0] ?? sentence.start
  const wholeEnd = wholeRanges.at(-1)?.[1] ?? sentence.end
  const cappedWhole = whole && hudCapped(context, wholeStart, wholeEnd)
  const effectiveWhole = whole && !cappedWhole
  const ranges = effectiveWhole
    ? wholeCutRanges(context, wholeRanges, wholeStart, wholeEnd)
    : subtractRanges(
        mergeRanges(removedMatches.map((match) => /** @type {Range} */ ([match.start, match.end]))),
        context.tokenRanges,
      )
  if (ranges.length === 0 || emptiesOpaque(context, ranges)) return null
  return {
    whole: effectiveWhole,
    ranges,
    matches: inSentence,
    guards: guardNames(verdict, cappedWhole),
    ...guardValues(verdict.counts),
  }
}

/**
 * @param {ReadonlyArray<ReadonlyRange>} ranges
 * @param {ReadonlyArray<{ start: number, end: number }>} pieces
 * @returns {boolean}
 */
function coversAll(ranges, pieces) {
  return pieces.every((piece) =>
    ranges.some(([start, end]) => piece.start >= start && piece.end <= end),
  )
}

/**
 * Why payload for one merged range: overlapping matches dedupe by span
 * and entry (first registration wins), read in span order, guards union
 * in report order.
 * @param {ScorchDecision[]} planned
 * @param {string} text
 * @param {number} start
 * @param {number} end
 * @param {((start: number, end: number) => string)} [surface] Slicer in original coordinates; casing can differ after head cut.
 * @returns {ScorchWhy}
 */
function whyFor(planned, text, start, end, surface = (from, to) => text.slice(from, to)) {
  const contributors = planned.filter((entry) =>
    entry.ranges.some(([rangeStart, rangeEnd]) => rangeStart < end && start < rangeEnd),
  )
  /** @type {Match[]} */
  const inside = []
  /** @type {Set<string>} */
  const seen = new Set()
  for (const entry of contributors) {
    for (const match of entry.matches) {
      if (match.end <= start || match.start >= end) continue
      const key = `${match.start}:${match.end}:${match.entry ?? ''}`
      if (seen.has(key)) continue
      seen.add(key)
      inside.push(match)
    }
  }
  inside.sort((a, b) => a.start - b.start || a.end - b.end)
  const picked = new Set(contributors.flatMap((entry) => entry.guards))
  const guards = guardsOf(picked)
  return {
    hits: inside.map((match) => ({
      text: surface(match.start, match.end),
      source: match.source ?? 'word',
      ...(match.entry ? { entry: match.entry } : {}),
      ...(match.lemma ? { lemma: match.lemma } : {}),
      ...(match.pack ? { pack: match.pack } : {}),
      ...(match.repeatFrom !== undefined ? { repeatFrom: match.repeatFrom } : {}),
    })),
    verdict: contributors.every((entry) => entry.whole) ? 'whole' : 'partial',
    guards,
    ...guardValuesFrom(contributors, guards),
  }
}

/**
 * Scorch decisions in sentence order, minus empty and guarded-crossing
 * entries.
 * @param {ScorchContext} context
 * @returns {ScorchDecision[]}
 */
function scorchPlanned(context) {
  /** @type {ScorchDecision[]} */
  const planned = []
  for (const sentence of context.sentences) {
    const decided = scorchDecide(sentence, context)
    if (!decided) continue
    for (const entry of Array.isArray(decided) ? decided : [decided]) {
      if (entry.ranges.length === 0 || overlapsGuarded(entry.ranges, context.guarded)) continue
      planned.push(entry)
    }
  }
  return planned
}

const NUMERIC_FRAGMENT_WORDS = new Set([
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
  'eleven',
  'twelve',
  'thirteen',
  'fourteen',
  'fifteen',
  'sixteen',
  'seventeen',
  'eighteen',
  'nineteen',
  'twenty',
  'thirty',
  'forty',
  'fifty',
  'sixty',
  'seventy',
  'eighty',
  'ninety',
  'hundred',
  'thousand',
  'twice',
  'once',
  'dozen',
])

const NUMERIC_FRAGMENT_SHAPE =
  /^[\s"'‘’“”*`_~([{]*[\p{L}\p{N}]+(?:\s+[\p{L}\p{N}]+)?\s*[.!?…]+[\s"'’”*`_~)\]}]*$/u

const DIGIT = /\d/u
const QUOTE_MARK = /["“”‘’«»]/u

/**
 * @param {ScorchContext} context
 * @param {Sentence} sentence
 * @returns {boolean}
 */
function isNumericFragment(context, sentence) {
  if (!NUMERIC_FRAGMENT_SHAPE.test(context.masked.slice(sentence.start, sentence.end))) return false
  if (context.labels.some(([start, end]) => start < sentence.end && sentence.start < end))
    return false
  const pieces = piecesIn(context, sentence.start, sentence.end)
  if (pieces.length === 0 || pieces.length > 2) return false
  return pieces.some(
    (piece) => NUMERIC_FRAGMENT_WORDS.has(piece.text.toLowerCase()) || DIGIT.test(piece.text),
  )
}

/**
 * @param {ScorchContext} context
 * @param {number} position
 * @returns {number}
 */
function quoteAt(context, position) {
  return context.quotes.findIndex(([start, end]) => start <= position && position < end)
}
/**
 * Ranges quote-completion merges per quote: its marks (which sit
 * inside first/last sentence spans and are trimmed by multi-sentence
 * rule) and gaps between sentences, or null when a guarded or token
 * range overlaps them.
 * @param {ScorchContext} context
 * @param {number} quoteStart
 * @param {number} quoteEnd
 * @param {Sentence[]} sentencesInQuote
 * @returns {Range[] | null}
 */
function quoteAdditions(context, quoteStart, quoteEnd, sentencesInQuote) {
  /** @type {Range[]} */
  const additions = []
  if (QUOTE_MARK.test(context.masked[quoteStart] ?? ''))
    additions.push([quoteStart, quoteStart + 1])
  if (quoteEnd > quoteStart && QUOTE_MARK.test(context.masked[quoteEnd - 1] ?? ''))
    additions.push([quoteEnd - 1, quoteEnd])
  let cursor = quoteStart
  for (const sentence of sentencesInQuote) {
    if (sentence.start > cursor) additions.push([cursor, sentence.start])
    cursor = Math.max(cursor, sentence.end)
  }
  if (quoteEnd > cursor) additions.push([cursor, quoteEnd])
  const blocked = [...context.guarded, ...context.tokenRanges].some(([start, end]) =>
    additions.some(([addStart, addEnd]) => start < addEnd && addStart < end),
  )
  return blocked ? null : additions
}

/**
 * @param {ScorchContext} context
 * @param {ScorchDecision[]} planned
 * @param {Sentence} sentence
 * @returns {boolean}
 */
function wholeCovers(context, planned, sentence) {
  const pieces = piecesIn(context, sentence.start, sentence.end)
  return planned.some(
    (other) => other.whole && other.ranges.length > 0 && coversAll(other.ranges, pieces),
  )
}

/**
 * Backward extension steals a fragment trailing the prior sentence
 * only when that sentence is whole-cut, never from a kept neighbour.
 * Measure the gap between sentences, not decision ranges, which may
 * have eaten the trailing newline and hide a paragraph break.
 * @param {ScorchContext} context
 * @param {ScorchDecision[]} planned
 * @returns {boolean}
 */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: numeric-fragment extension sequentially checks neighbouring sentences, gaps, guards, quotes, and coverage before extending
function extendOverNumericFragments(context, planned) {
  let extended = false
  for (const decision of planned) {
    if (!decision.whole || decision.ranges.length === 0) continue
    const sentenceIndex = context.sentences.findIndex((sentence) =>
      decision.ranges.some(([start, end]) => start < sentence.end && sentence.start < end),
    )
    if (sentenceIndex < 0) continue
    for (const direction of [1, -1]) {
      const candidate = context.sentences[sentenceIndex + direction]
      if (!candidate || !isNumericFragment(context, candidate)) continue
      const decisionSentence = context.sentences[sentenceIndex]
      const preceding = context.sentences[sentenceIndex - 2]
      const sameQuote =
        preceding &&
        quoteAt(context, Math.max(preceding.start, preceding.end - 1)) ===
          quoteAt(context, candidate.start)
      if (
        direction < 0 &&
        decisionSentence &&
        preceding &&
        sameQuote &&
        !wholeCovers(context, planned, preceding)
      )
        continue
      const edge =
        direction > 0
          ? Math.max(...decision.ranges.map(([, end]) => end))
          : Math.min(...decision.ranges.map(([start]) => start))
      const gapStart = direction > 0 ? (decisionSentence?.end ?? edge) : candidate.end
      const gapEnd = direction > 0 ? candidate.start : (decisionSentence?.start ?? edge)
      if (gapEnd < gapStart) continue
      const gap = context.masked.slice(gapStart, gapEnd)
      if (gap.includes('\n') || HAS_WORD.test(gap)) continue
      const spanStart = Math.min(gapStart, candidate.start)
      const spanEnd = Math.max(gapEnd, candidate.end)
      const blocked = [...context.guarded, ...context.tokenRanges].some(
        ([start, end]) => start < spanEnd && spanStart < end,
      )
      if (blocked) continue
      const decisionPosition = direction > 0 ? edge - 1 : edge
      const candidatePosition =
        direction > 0 ? candidate.start : Math.max(candidate.start, candidate.end - 1)
      if (quoteAt(context, decisionPosition) !== quoteAt(context, candidatePosition)) continue
      const alreadyCovered = planned.some(
        (other) =>
          other !== decision &&
          other.ranges.some(([start, end]) => start < candidate.end && candidate.start < end),
      )
      if (alreadyCovered) continue
      decision.ranges = mergeRanges([...decision.ranges, [candidate.start, candidate.end]])
      extended = true
    }
  }
  return extended
}

/**
 * Once a numeric fragment extends a whole cut to the last quote
 * sentence, merge marks and gaps only, never the whole span: sentences
 * with own decisions stay removable and no dangling marks survive.
 * Runs after the whole-reply guard, so a spared sentence blocks
 * completion and both marks survive.
 * @param {ScorchContext} context
 * @param {ScorchDecision[]} planned
 * @returns {void}
 */
function completeQuotes(context, planned) {
  for (const decision of planned) {
    if (!decision.whole || decision.ranges.length === 0) continue
    for (const [quoteStart, quoteEnd] of context.quotes) {
      const overlapsQuote = decision.ranges.some(
        ([start, end]) => start < quoteEnd && quoteStart < end,
      )
      if (!overlapsQuote) continue
      const sentencesInQuote = context.sentences.filter(
        (sentence) => quoteStart < sentence.end && sentence.start < quoteEnd,
      )
      if (sentencesInQuote.length === 0) continue
      const plannedRanges = mergeRanges(planned.flatMap((entry) => entry.ranges))
      const quoteFullyCovered = sentencesInQuote.every((sentence) =>
        coversAll(plannedRanges, piecesIn(context, sentence.start, sentence.end)),
      )
      if (!quoteFullyCovered) continue
      const additions = quoteAdditions(context, quoteStart, quoteEnd, sentencesInQuote)
      if (!additions) continue
      decision.ranges = mergeRanges([...decision.ranges, ...additions])
    }
  }
}

/**
 * Never revert the whole reply: loop clearing the last decision until
 * a word survives, per sentence and per opaque element. One clear may
 * not uncover a word when quote-completion ranges span the cleared
 * sentence too.
 * @param {string} text
 * @param {Settings} settings
 * @param {((start: number, end: number) => string)} [surface]
 * @param {string[]} [priors] Windowed by caller; absent means repeat entries never fire.
 * @param {import('../core/types.js').UdParse} [udParse]
 * @returns {Promise<{ ranges: Range[], whys: ScorchWhy[] }>}
 */
async function plan(text, settings, surface, priors, udParse) {
  const context = await scorchContext(text, settings, priors, udParse)
  if (!context) return { ranges: [], whys: [] }
  const planned = scorchPlanned(context)
  const extended = extendOverNumericFragments(context, planned)
  let ranges = mergeRanges(planned.flatMap((entry) => entry.ranges))
  for (const [opaqueStart, opaqueEnd] of context.opaqueRanges) {
    const inside = context.found.filter(
      (piece) => piece.start >= opaqueStart && piece.end <= opaqueEnd,
    )
    while (inside.length > 0 && coversAll(ranges, inside)) {
      const last = [...planned]
        .reverse()
        .find((entry) =>
          entry.ranges.some(([start, end]) => start < opaqueEnd && opaqueStart < end),
        )
      if (!last) break
      last.ranges = []
      ranges = mergeRanges(planned.flatMap((entry) => entry.ranges))
    }
  }
  let covered = coversAll(ranges, context.found)
  let guardLeft = planned.length + 1
  while (covered && guardLeft-- > 0) {
    const last =
      [...planned].reverse().find((entry) => entry.whole && entry.ranges.length > 0) ??
      [...planned].reverse().find((entry) => entry.ranges.length > 0)
    if (!last) break
    last.ranges = []
    ranges = mergeRanges(planned.flatMap((entry) => entry.ranges))
    covered = coversAll(ranges, context.found)
  }
  if (extended) {
    completeQuotes(context, planned)
    ranges = mergeRanges(planned.flatMap((entry) => entry.ranges))
  }
  if (ranges.length === 0) return { ranges: [], whys: [] }
  return { ranges, whys: ranges.map(([start, end]) => whyFor(planned, text, start, end, surface)) }
}

export { plan }

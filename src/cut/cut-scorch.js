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

import { overlapsGuarded } from './cut-text.js'
import { HAS_WORD, mergeRanges, subtractRanges } from '../core/text.js'
import { scorchContext } from './cut-scorch-match.js'
import { guardsOf, piecesIn, removedBy } from './cut-scorch-strands.js'
import {
  emptiesOpaque,
  fallenQuoteDecision,
  guardNames,
  guardValues,
  guardValuesFrom,
  hudCapped,
  partialVerdict,
  wholeCutRanges,
  wholeSpan,
} from './cut-scorch-remnant.js'

/**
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
  // A falling quote goes whole before the mixed-sentence checks.
  const fallenDecision = fallenQuoteDecision(sentence, context, inSentence)
  if (fallenDecision) {
    const decisions = Array.isArray(fallenDecision) ? fallenDecision : [fallenDecision]
    const ranges = decisions.flatMap((decision) => decision.ranges)
    return emptiesOpaque(context, ranges) ? null : fallenDecision
  }
  const verdict = partialVerdict(sentence, context, inSentence)
  const { whole } = verdict
  const wholeRanges = whole ? wholeSpan(sentence, context, true, inSentence) : []
  const wholeStart = wholeRanges[0]?.[0] ?? sentence.start
  const wholeEnd = wholeRanges.at(-1)?.[1] ?? sentence.end
  // A label overlapped by the fallback range goes with it; keeping it
  // would leave an empty `Evidence:` header behind. Inside an opaque
  // block the label is a HUD field key instead: cap the cut to the
  // matched words so the row and its other values survive.
  const cappedWhole = whole && hudCapped(context, wholeStart, wholeEnd)
  const effectiveWhole = whole && !cappedWhole
  // A partial match can run across blanked tag bytes (`[^.!?\n]*` over a
  // masked tag); subtract token ranges so spans and `why` never record
  // tag text the output keeps.
  const ranges = effectiveWhole
    ? wholeCutRanges(context, wholeRanges, wholeStart, wholeEnd)
    : subtractRanges(
        mergeRanges(inSentence.map((match) => /** @type {Range} */ ([match.start, match.end]))),
        context.tokenRanges,
      )
  if (emptiesOpaque(context, ranges)) return null
  return {
    whole: effectiveWhole,
    ranges,
    matches: inSentence,
    guards: guardNames(verdict, cappedWhole),
    ...guardValues(verdict.counts),
  }
}

/**
 * Whether every piece lies wholly inside some range.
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
 * Why payload for one merged scorch range: matches overlapping it dedupe by span and entry (first registration wins), read in span order, and guards union in report order.
 * @param {ScorchDecision[]} planned
 * @param {string} text
 * @param {number} start
 * @param {number} end
 * @param {((start: number, end: number) => string)} [surface] Hit-text slicer in original coordinates; the lane text can differ in casing after a head cut.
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
  return {
    hits: inside.map((match) => ({
      text: surface(match.start, match.end),
      source: match.source ?? 'word',
      ...(match.entry ? { entry: match.entry } : {}),
      ...(match.lemma ? { lemma: match.lemma } : {}),
      ...(match.pack ? { pack: match.pack } : {}),
      ...(match.repeatFrom !== undefined ? { repeatFrom: match.repeatFrom } : {}),
    })),
    verdict: contributors.some((entry) => entry.whole) ? 'whole' : 'partial',
    guards: guardsOf(picked),
    ...guardValuesFrom(contributors),
  }
}

/**
 * Scorch decisions for a context in sentence order, minus empty and
 * guarded-crossing entries.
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
 * Ranges quote-completion merges for one quote: its marks (which can
 * sit inside the first/last sentence spans, trimmed back by the
 * multi-sentence quote rule) and the gaps between its sentences, or
 * null when a guarded or token range overlaps them.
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
 * Whether one whole decision's ranges cover every piece of `sentence`.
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
 * @param {ScorchContext} context
 * @param {ScorchDecision[]} planned
 * @returns {boolean} Whether any decision extended over a numeric fragment.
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
      // A backward extension takes a fragment that trails the sentence
      // before it: only steal it when that sentence is itself whole-cut,
      // never from a kept neighbour (`He knocked three times. Three.`)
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
      // Measure the gap between the sentences themselves: the decision
      // ranges may already have eaten the trailing newline (`wholeSpan`),
      // which would hide a paragraph break between the two sentences.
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
 * Quote-completion: once a numeric fragment extends a whole cut to the
 * last sentence of a quote, the marks and inter-sentence gaps of the
 * quote go with it so no dangling quote marks survive around the
 * removed sentences. Only marks and gaps merge, never the whole span:
 * a sentence covered by its own decision stays removable on its own.
 * Runs after the whole-reply guard in `plan`, so a sentence the guard
 * spared blocks completion and both marks survive around it.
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
 * Scorch ranges and why payloads for `text`, aligned by index and kept
 * apart from removal so both lanes apply in one owned sequence.
 * @param {string} text
 * @param {Settings} settings
 * @param {((start: number, end: number) => string)} [surface] Slices lane-text ranges in original coordinates; defaults to the lane text itself.
 * @param {string[]} [priors] Previous replies' texts for the repeat gate; absent means repeat-gated entries never fire.
 * @param {import('../core/types.js').UdParse} [udParse] UD parser for deciding sentences holding a match.
 * @returns {Promise<{ ranges: Range[], whys: ScorchWhy[] }>}
 */
async function plan(text, settings, surface, priors, udParse) {
  const context = await scorchContext(text, settings, priors, udParse)
  if (!context) return { ranges: [], whys: [] }
  const planned = scorchPlanned(context)
  const extended = extendOverNumericFragments(context, planned)

  // Keep the last sentence when removal would take every word, so redpen never reverts the whole reply.
  let ranges = mergeRanges(planned.flatMap((entry) => entry.ranges))
  // `emptiesOpaque` sees one decision at a time, so two condemned sentences
  // inside one opaque element can jointly empty it. Mirror the whole-reply
  // guard per opaque element: clear the last overlapping decision until a
  // word survives inside each element.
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
  // Clear whole decisions from the last one back until a word survives:
  // one clear may not uncover anything when an earlier decision's ranges
  // (quote-completion) span the cleared sentence too. Falls back to the
  // last remaining decision so coverage always ends.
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

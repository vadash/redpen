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
import { mergeRanges, subtractRanges } from '../core/text.js'
import { scorchContext } from './cut-scorch-match.js'
import { trackerDecisions } from './cut-trackers.js'
import { clauseVerdict, colonBefore, colonLeadInStart } from './cut-scorch-clauses.js'
import { fallenQuoteDecision } from './cut-scorch-fallen.js'
import { wholeSpan } from './cut-scorch-quote.js'
import {
  belowFloors,
  emptiesOpaque,
  guardNames,
  guardValues,
  guardValuesFrom,
  guardsOf,
  hudCapped,
  insideRanges,
  piecesIn,
  remnant,
  removedBy,
  wholeCutRanges,
} from './cut-scorch-remnant.js'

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
    const ranges = fallenDecision.flatMap((decision) => decision.ranges)
    return emptiesOpaque(context, ranges) ? null : fallenDecision
  }
  const { removed: removedMatches, verdict } = clauseVerdict(sentence, context, inSentence)
  const { whole } = verdict
  const wholeRanges = whole ? wholeSpan(sentence, context, true, removedMatches) : []
  const wholeStart = wholeRanges[0]?.[0] ?? sentence.start
  const wholeEnd = wholeRanges.at(-1)?.[1] ?? sentence.end
  const cappedWhole = whole && hudCapped(context, wholeStart, wholeEnd)
  const effectiveWhole = whole && !cappedWhole
  const wordMatches = cappedWhole ? inSentence.filter((match) => match.source !== 'structural') : []
  const partialMatches = wordMatches.length > 0 ? wordMatches : removedMatches
  const baseRanges = effectiveWhole
    ? wholeCutRanges(context, wholeRanges, wholeStart, wholeEnd)
    : subtractRanges(
        mergeRanges(partialMatches.map((match) => /** @type {Range} */ ([match.start, match.end]))),
        context.tokenRanges,
      )
  const ranges = effectiveWhole ? baseRanges : guardPartialColon(sentence, context, baseRanges)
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
      ...(match.repeatInReply ? { repeatInReply: true } : {}),
      ...(match.repeatSwipes ? { repeatSwipes: match.repeatSwipes } : {}),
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

/**
 * Separate cuts can empty a container together. Only explicit custom cuts may leave a bare speaker name.
 * @param {ScorchContext} context
 * @param {ScorchDecision[]} planned
 * @param {Range[]} initialRanges
 * @param {'chatBodies' | 'opaqueRanges'} kind
 */
function keepContainerWords(context, planned, initialRanges, kind) {
  let ranges = initialRanges
  for (const [from, to] of context[kind]) {
    const inside = context.found.filter((piece) => piece.start >= from && piece.end <= to)
    if (inside.length === 0 || !coversAll(ranges, inside)) continue
    for (let i = planned.length - 1; i >= 0; i--) {
      const entry = planned[i]
      if (!entry.ranges.some(([start, end]) => start < to && from < end)) continue
      if (kind === 'chatBodies' && entry.matches.some((match) => match.tier === 'custom')) continue
      entry.ranges = []
      ranges = mergeRanges(planned.flatMap((decision) => decision.ranges))
      if (!coversAll(ranges, inside)) break
    }
  }
  return ranges
}

/**
 * Never empty the whole reply or an opaque element: clear the last decision until a word survives.
 * @param {string} text
 * @param {Settings} settings
 * @param {((start: number, end: number) => string)} [surface]
 * @param {string[]} [priors] Windowed by caller.
 * @param {import('../core/types.js').UdParse} [udParse]
 * @param {import('../core/types.js').CutAudit} [audit]
 * @param {import('../core/types.js').Score} [score]
 * @returns {Promise<{ ranges: Range[], whys: ScorchWhy[] }>}
 */
async function plan(text, settings, surface, priors, udParse, audit, score) {
  const context = await scorchContext(text, settings, priors, udParse, audit, score)

  const { planned, ranges } = context ? proseDecisions(context) : { planned: [], ranges: [] }
  if (settings.cleanTrackers) {
    const fields = await trackerDecisions(text, settings, priors, udParse)
    if (fields.length > 0) {
      planned.push(...fields)
      ranges.push(...fields.flatMap((entry) => entry.ranges))
      ranges.sort(([a], [b]) => a - b)
    }
  }
  return { ranges, whys: ranges.map(([start, end]) => whyFor(planned, text, start, end, surface)) }
}

/**
 * Guard a partial cut from stranding an immediately preceding colon within the same sentence.
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @param {Range[]} ranges
 * @returns {Range[]}
 */
function guardPartialColon(sentence, context, ranges) {
  if (ranges.length === 0) return ranges
  const [[firstStart]] = ranges
  const lastEnd = ranges.at(-1)?.[1] ?? firstStart
  const colonAt = colonBefore(context.masked, firstStart, false)
  if (colonAt < sentence.start || insideRanges(context.opaqueRanges, colonAt, colonAt + 1))
    return ranges
  const hasTail = piecesIn(context, lastEnd, sentence.end).some(
    (piece) => !ranges.some(([from, to]) => piece.start >= from && piece.end <= to),
  )
  if (hasTail) return ranges
  const leadStart = colonLeadInStart(sentence, context, colonAt, lastEnd)
  if (leadStart < 0) return []
  return subtractRanges(mergeRanges([...ranges, [leadStart, lastEnd]]), context.tokenRanges)
}

/**
 * Whether any word piece in `[from, to)` survives outside `ranges`.
 * @param {ScorchContext} context
 * @param {number} from
 * @param {number} to
 * @param {Range[]} ranges
 * @returns {boolean}
 */
function hasUncutPiece(context, from, to, ranges) {
  return piecesIn(context, from, to).some(
    (piece) => !ranges.some(([start, end]) => piece.start >= start && piece.end <= end),
  )
}

/**
 * Never leave a trailing colon stranded after a cross-sentence or line-break cut.
 * A trivial intro sentence below word floors trims with the cut; a fuller lead-in vetoes it.
 * @param {ScorchContext} context
 * @param {ScorchDecision[]} planned
 */
function guardDanglingColons(context, planned) {
  let allRanges = mergeRanges(planned.flatMap((entry) => entry.ranges))
  for (const entry of planned) {
    if (entry.ranges.length === 0) continue
    const [[firstStart]] = entry.ranges
    const lastEnd = entry.ranges.at(-1)?.[1] ?? firstStart
    const colonAt = colonBefore(context.masked, firstStart, true)
    if (colonAt < 0 || insideRanges(context.opaqueRanges, colonAt, colonAt + 1)) continue
    if (allRanges.some(([from, to]) => colonAt >= from && colonAt < to)) continue
    const currentSentence = context.sentences.find(
      (candidate) => firstStart >= candidate.start && firstStart < candidate.end,
    )
    if (hasUncutPiece(context, lastEnd, currentSentence?.end ?? lastEnd, allRanges)) continue
    const prevSentence = context.sentences.find(
      (candidate) => colonAt >= candidate.start && colonAt < candidate.end,
    )
    if (
      prevSentence &&
      prevSentence !== currentSentence &&
      !insideRanges(context.opaqueRanges, prevSentence.start, prevSentence.end) &&
      !overlapsGuarded([[prevSentence.start, prevSentence.end]], context.guarded) &&
      belowFloors(remnant(prevSentence, context, []))
    ) {
      entry.ranges = wholeCutRanges(
        context,
        [[prevSentence.start, lastEnd]],
        prevSentence.start,
        lastEnd,
      )
      entry.whole = true
    } else {
      entry.ranges = []
    }
    allRanges = mergeRanges(planned.flatMap((decision) => decision.ranges))
  }
}

/** @param {ScorchContext} context */
function proseDecisions(context) {
  const planned = scorchPlanned(context)
  guardDanglingColons(context, planned)
  let ranges = mergeRanges(planned.flatMap((entry) => entry.ranges))
  ranges = keepContainerWords(context, planned, ranges, 'chatBodies')
  ranges = keepContainerWords(context, planned, ranges, 'opaqueRanges')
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
  return { planned, ranges }
}

export { plan }

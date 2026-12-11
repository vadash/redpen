// @ts-strict

// The scorch decision: per-sentence partial-versus-whole verdicts over
// the match context and guard checks below, both private in this module.
/** @typedef {import('../core/types.js').Range} Range */
/** @typedef {import('../core/types.js').ReadonlyRange} ReadonlyRange */
/** @typedef {import('../core/types.js').Sentence} Sentence */
/** @typedef {import('../core/types.js').Settings} Settings */
/** @typedef {import('../core/types.js').ScorchDecision} ScorchDecision */
/** @typedef {import('../core/types.js').ScorchWhy} ScorchWhy */
/** @typedef {import('../core/types.js').Match} Match */
/** @typedef {import('../core/types.js').ScorchPiece} ScorchPiece */
/**
 * @typedef {Object} ScorchContext
 * @property {string} masked
 * @property {Sentence[]} sentences
 * @property {ReadonlyArray<readonly [number, number]>} labels
 * @property {ReadonlyArray<readonly [number, number]>} opaqueRanges
 * @property {ReadonlyArray<readonly [number, number]>} cappedRanges
 * @property {ReadonlyArray<readonly [number, number]>} quotes
 * @property {Match[]} matches
 * @property {ScorchPiece[]} found
 * @property {number} fallback
 * @property {ReadonlyArray<readonly [number, number]>} guarded
 * @property {ReadonlyArray<readonly [number, number]>} tokenRanges
 */

import { overlapsGuarded } from './cut-text.js'
import { mergeRanges, subtractRanges } from '../core/text.js'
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

/**
 * Scorch ranges and why payloads for `text`, aligned by index and kept
 * apart from removal so both lanes apply in one owned sequence.
 * @param {string} text
 * @param {Settings} settings
 * @param {((start: number, end: number) => string)} [surface] Slices lane-text ranges in original coordinates; defaults to the lane text itself.
 * @param {string[]} [priors] Previous replies' texts for the repeat gate; absent means repeat-gated entries never fire.
 * @returns {Promise<{ ranges: Range[], whys: ScorchWhy[] }>}
 */
async function plan(text, settings, surface, priors) {
  const context = await scorchContext(text, settings, priors)
  if (!context) return { ranges: [], whys: [] }
  const planned = scorchPlanned(context)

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
  const covered = coversAll(ranges, context.found)
  if (covered) {
    const last = [...planned].reverse().find((entry) => entry.whole && entry.ranges.length > 0)
    if (last) last.ranges = []
    ranges = mergeRanges(planned.flatMap((entry) => entry.ranges))
  }
  if (ranges.length === 0) return { ranges: [], whys: [] }
  return { ranges, whys: ranges.map(([start, end]) => whyFor(planned, text, start, end, surface)) }
}

export { plan }

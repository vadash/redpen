// @ts-strict

/** @typedef {import('../core/types.js').Range} Range */
/** @typedef {import('../core/types.js').Sentence} Sentence */
/** @typedef {import('../core/types.js').ScorchDecision} ScorchDecision */
/** @typedef {import('../core/types.js').Match} Match */
/** @typedef {import('../core/types.js').Remnant} Remnant */
/** @typedef {import('../core/types.js').ScorchContext} ScorchContext */
/** @typedef {import('../core/types.js').PartialVerdict} PartialVerdict */
/**
 * @typedef {{ guards: string[], counts: Remnant }
 * } FallenGuards
 */
/**
 * @typedef {{ range: Range, verdict: PartialVerdict }
 * } FallenQuote
 */

import { extendCoordinators, extendPostCommaTails } from './cut-scorch-clauses.js'
import {
  guardNames,
  guardValues,
  guardsOf,
  hudCapped,
  insideRanges,
  partialVerdict,
  piecesIn,
  quoteEndsPunctuation,
  removedBy,
  wholeCutRanges,
} from './cut-scorch-remnant.js'
import { expandToQuote, wholeSpan } from './cut-scorch-quote.js'
import { extendParentheticals } from './cut-scorch-parenthetical.js'
import { lowercaseAfter } from './cut-text.js'
import { mergeRanges, subtractRanges } from '../core/text.js'

/**
 * Ranges expandToQuote gives a quote whose own matches make its
 * partial verdict fall, plus that triggering verdict, or null when no
 * match inside falls. The verdict keeps the why report on the inner
 * quote ratio instead of the expanded range's ratio.
 * @param {ScorchContext} context
 * @param {number} quoteStart
 * @param {number} quoteEnd
 * @param {Match[]} matches
 * @returns {{ ranges: Range[], verdict: PartialVerdict } | null}
 */
function fallenQuoteRange(context, quoteStart, quoteEnd, matches) {
  const quoteMatches = matches.filter((match) => match.start >= quoteStart && match.end <= quoteEnd)
  if (quoteMatches.length === 0) return null
  const range = { start: quoteStart, end: quoteEnd }
  const coordinated = extendCoordinators(quoteMatches, range, context)
  const parenthetical = extendParentheticals(coordinated, range, context.masked, context.quotes)
  const widened = extendPostCommaTails(parenthetical.matches, range, context)
  const verdict = partialVerdict(range, context, widened, parenthetical.ranges)
  if (!verdict.whole) return null
  const ranges = expandToQuote(
    context.masked,
    { start: quoteStart, end: quoteEnd },
    context.quotes,
    [quoteStart, quoteEnd],
    matches,
    context.statuses,
  )
  return { ranges, verdict }
}

/**
 * Quotes inside sentence that fall on their own words, and matches
 * outside them. Segmenter does not split a period inside a quote
 * before a lowercase attribution, so mixed sentence would score quote
 * matches against attribution and leave a partial quote behind.
 * Falling quote goes whole; attribution stays.
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @param {Match[]} inSentence
 * @returns {{ fallen: FallenQuote[], outside: Match[] }}
 */
function fallenQuotes(sentence, context, inSentence) {
  /** @type {FallenQuote[]} */
  const fallen = []
  /** @type {Match[]} */
  let outside = inSentence
  for (const [quoteStart, quoteEnd] of context.quotes) {
    if (quoteStart < sentence.start || quoteEnd > sentence.end) continue
    if (fallen.some(({ range: [start, end] }) => quoteStart >= start && quoteEnd <= end)) continue
    const attribution = lowercaseAfter(context.masked, quoteEnd, { spaced: true })
    const firstPass =
      quoteEnd < sentence.end &&
      quoteEndsPunctuation(context.masked, quoteStart, quoteEnd) &&
      attribution >= 0 &&
      attribution < sentence.end
    if (!firstPass && fallen.length === 0 && quoteEnd < sentence.end) continue
    const expanded = fallenQuoteRange(context, quoteStart, quoteEnd, outside)
    if (!expanded) continue
    for (const range of expanded.ranges) fallen.push({ range, verdict: expanded.verdict })
    outside = outside.filter((match) => !(match.start >= quoteStart && match.end <= quoteEnd))
  }
  return { fallen, outside }
}

/**
 * Guards that made one fallen quote fall: only removed share,
 * floors, and arc check apply on quote own words. Comma-trim check
 * does not apply to this scope.
 * @param {PartialVerdict} verdict
 * @returns {FallenGuards}
 */
function fallenQuoteGuards(verdict) {
  /** @type {Set<string>} */
  const picked = new Set()
  if (verdict.counts.fractionHit) picked.add('fraction')
  if (verdict.below) picked.add('below')
  if (verdict.dangling) picked.add('dangling')
  return { guards: guardsOf(picked), counts: verdict.counts }
}

/**
 * Each fallen quote goes whole under own guards; outside matches stay
 * one partial decision with no guards. A whole fallback keeps the
 * quote's guards and counts.
 * In opaque block a label is a HUD key: cap to matched words, because
 * whole quote empties field value unless row words outside survive,
 * which leaves no husk.
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @param {Match[]} inSentence
 * @returns {ScorchDecision[] | null}
 */
function fallenQuoteDecision(sentence, context, inSentence) {
  const { fallen, outside } = fallenQuotes(sentence, context, inSentence)
  if (fallen.length === 0) return null
  /** @type {Match[]} */
  const removedMatches = [...fallen.map(({ range: [start, end] }) => ({ start, end })), ...outside]
  const remainder = partialVerdict(
    sentence,
    context,
    removedMatches,
    fallen.map(({ range }) => range),
  )
  const quoteResults = fallen.map(({ verdict }) => fallenQuoteGuards(verdict))
  const quoteGuards = quoteResults.map((result) => result.guards)
  const matches = inSentence
  const keptLabels = context.labels.filter(
    ([labelStart, labelEnd]) =>
      fallen.every(({ range: [start, end] }) => labelEnd <= start || labelStart >= end) ||
      insideRanges(context.opaqueRanges, labelStart, labelEnd),
  )
  const cutLabels = mergeRanges([...keptLabels, ...context.guarded, ...context.tokenRanges])
  if (remainder.remainderFails) {
    const wholeRanges = wholeSpan(sentence, context, true, inSentence)
    const wholeStart = wholeRanges[0]?.[0] ?? sentence.start
    const wholeEnd = wholeRanges.at(-1)?.[1] ?? sentence.end
    const cappedWhole = hudCapped(context, wholeStart, wholeEnd)
    const quoteEmpties = fallen.some(({ range: [quoteStart, quoteEnd] }) => {
      const inside = piecesIn(context, quoteStart, quoteEnd)
      return inside.length > 0 && inside.every((piece) => removedBy(piece, inSentence))
    })
    const remainderWords = context.found.filter(
      (piece) =>
        piece.start >= sentence.start &&
        piece.end <= sentence.end &&
        !removedBy(piece, inSentence) &&
        !fallen.some(
          ({ range: [quoteStart, quoteEnd] }) => piece.start >= quoteStart && piece.end <= quoteEnd,
        ) &&
        !context.labels.some(
          ([labelStart, labelEnd]) => piece.start >= labelStart && piece.end <= labelEnd,
        ),
    )
    if (cappedWhole && (!quoteEmpties || remainderWords.length === 0)) {
      const verdict = partialVerdict(sentence, context, inSentence)
      return [
        {
          whole: false,
          ranges: subtractRanges(
            mergeRanges(inSentence.map((match) => /** @type {Range} */ ([match.start, match.end]))),
            cutLabels,
          ),
          matches,
          guards: guardNames(verdict, true),
          ...guardValues(verdict.counts),
        },
      ]
    }
    if (!cappedWhole) {
      /** @type {Set<string>} */
      const picked = new Set(quoteGuards.flat())
      const guards = guardsOf(picked)
      const ranges = wholeCutRanges(context, wholeRanges, wholeStart, wholeEnd)
      const counts = quoteResults[0]?.counts ?? remainder.counts
      return [{ whole: true, ranges, matches, guards, ...guardValues(counts) }]
    }
  }
  const decisions = fallen.map(({ range: [start, end] }, index) => ({
    whole: true,
    ranges: subtractRanges([/** @type {Range} */ ([start, end])], cutLabels),
    matches: inSentence.filter((match) => match.start >= start && match.end <= end),
    guards: /** @type {string[]} */ (quoteGuards[index]),
    ...guardValues(/** @type {FallenGuards} */ (quoteResults[index]).counts),
  }))
  if (outside.length > 0) {
    decisions.push({
      whole: false,
      ranges: subtractRanges(
        mergeRanges(outside.map((match) => /** @type {Range} */ ([match.start, match.end]))),
        cutLabels,
      ),
      matches: outside,
      guards: [],
      ...guardValues(partialVerdict(sentence, context, outside).counts),
    })
  }
  return decisions
}

export { fallenQuoteDecision }

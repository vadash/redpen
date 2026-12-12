// @ts-strict

/** @typedef {import('../core/types.js').Range} Range */
/** @typedef {import('../core/types.js').Sentence} Sentence */
/** @typedef {import('../core/types.js').ScorchDecision} ScorchDecision */
/** @typedef {import('../core/types.js').Match} Match */
/** @typedef {import('../core/types.js').Remnant} Remnant */
/** @typedef {import('../core/types.js').ScorchContext} ScorchContext */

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
import { lowercaseAfter } from './cut-text.js'
import { mergeRanges, subtractRanges } from '../core/text.js'

/**
 * Ranges `expandToQuote` gives a quote whose own matches make its partial verdict fall, or null when no match inside falls.
 * @param {ScorchContext} context
 * @param {number} quoteStart
 * @param {number} quoteEnd
 * @param {Match[]} matches
 * @returns {Range[] | null}
 */
function fallenQuoteRange(context, quoteStart, quoteEnd, matches) {
  const quoteMatches = matches.filter((match) => match.start >= quoteStart && match.end <= quoteEnd)
  if (quoteMatches.length === 0) return null
  if (!partialVerdict({ start: quoteStart, end: quoteEnd }, context, quoteMatches).falls)
    return null
  return expandToQuote(
    context.masked,
    { start: quoteStart, end: quoteEnd },
    context.quotes,
    [quoteStart, quoteEnd],
    matches,
    context.statuses,
  )
}

/**
 * Quotes inside `sentence` that fall on their own words, and the matches
 * outside them. The segmenter does not split a period inside a quote
 * before a lowercase attribution (`"That is illegal." she said`), so the
 * mixed sentence would score the quote's matches against the
 * attribution's words and leave a partial quote behind. A falling quote
 * is removed whole; the attribution stays for capitalisation. A quote
 * covering the sentence keeps the sentence-wide decision. A second
 * quote (`"that's illegal."` after the attribution) or a trailing quote
 * is judged on its own words too; a word-final quote mid-sentence with
 * no fallen quote yet keeps the sentence-wide decision.
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @param {Match[]} inSentence
 * @returns {{ fallen: Range[], outside: Match[] }}
 */
function fallenQuotes(sentence, context, inSentence) {
  /** @type {Range[]} */
  const fallen = []
  /** @type {Match[]} */
  let outside = inSentence
  for (const [quoteStart, quoteEnd] of context.quotes) {
    if (quoteStart < sentence.start || quoteEnd > sentence.end) continue
    if (fallen.some(([start, end]) => quoteStart >= start && quoteEnd <= end)) continue
    const attribution = lowercaseAfter(context.masked, quoteEnd, { spaced: true })
    const firstPass =
      quoteEnd < sentence.end &&
      quoteEndsPunctuation(context.masked, quoteStart, quoteEnd) &&
      attribution >= 0 &&
      attribution < sentence.end
    if (!firstPass && fallen.length === 0 && quoteEnd < sentence.end) continue
    const expanded = fallenQuoteRange(context, quoteStart, quoteEnd, outside)
    if (!expanded) continue
    fallen.push(...expanded)
    outside = outside.filter((match) => !(match.start >= quoteStart && match.end <= quoteEnd))
  }
  return { fallen, outside }
}

/**
 * Guards that made one fallen quote fall: only the removed share,
 * floors, and the arc check apply to a quote on its own words. The
 * comma-trim check does not apply to this scope.
 * @param {ScorchContext} context
 * @param {Match[]} inSentence
 * @param {Range} range
 * @returns {{ guards: string[], counts: Remnant }}
 */
function fallenQuoteGuards(context, inSentence, range) {
  const [start, end] = range
  const inside = inSentence.filter((match) => match.start >= start && match.end <= end)
  const verdict = partialVerdict({ start, end }, context, inside)
  /** @type {Set<string>} */
  const picked = new Set()
  if (verdict.counts.fractionHit) picked.add('fraction')
  if (verdict.below) picked.add('below')
  if (verdict.dangling) picked.add('dangling')
  return { guards: guardsOf(picked), counts: verdict.counts }
}

/**
 * Decisions for a sentence whose quote falls on its own words: each
 * fallen quote goes whole under its own guards, matches outside it
 * stay one partial decision with no guards, and a label overlapped by
 * a quote goes with it. A quote covering the sentence end, or the
 * sentence's only fallen quote when it trails the sentence, is judged
 * on its own words too, and what remains must still pass the
 * kept-word, content-word, and dangling floors, or the whole sentence
 * goes instead of a fragment. Splitting keeps a quote's guards and
 * whole verdict off the surviving partial cuts.
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @param {Match[]} inSentence
 * @returns {ScorchDecision[] | null}
 */
function fallenQuoteDecision(sentence, context, inSentence) {
  const { fallen, outside } = fallenQuotes(sentence, context, inSentence)
  if (fallen.length === 0) return null
  /** @type {Match[]} */
  const removedMatches = [...fallen.map(([start, end]) => ({ start, end })), ...outside]
  const remainder = partialVerdict(sentence, context, removedMatches, fallen)
  // The remainder carries only its floors and outside-token arcs; see
  // `fallenQuoteGuards` for the quote-scope checks. Stored guard values
  // use the remainder counts because the whole-sentence cut spans that scope.
  const quoteResults = fallen.map((range) => fallenQuoteGuards(context, inSentence, range))
  const quoteGuards = quoteResults.map((result) => result.guards)
  const matches = inSentence
  const keptLabels = context.labels.filter(
    ([labelStart, labelEnd]) =>
      fallen.every(([start, end]) => labelEnd <= start || labelStart >= end) ||
      insideRanges(context.opaqueRanges, labelStart, labelEnd),
  )
  const cutLabels = mergeRanges([...keptLabels, ...context.guarded, ...context.tokenRanges])
  if (remainder.remainderFails) {
    const wholeRanges = wholeSpan(sentence, context, true, inSentence)
    const wholeStart = wholeRanges[0]?.[0] ?? sentence.start
    const wholeEnd = wholeRanges.at(-1)?.[1] ?? sentence.end
    // Mirror `scorchDecide`: a label inside an opaque block is a HUD field
    // key, so the row and its other values survive instead of the whole
    // fallback. The cut caps to the matched words: deleting the whole
    // quote would empty the field value (`Mood: "That's arithmetic."`
    // keeps `"That's ."`), and broken grammar inside a tracker is
    // acceptable where balanced tags and surviving keys are not.
    const cappedWhole = hudCapped(context, wholeStart, wholeEnd)
    // A capped quote whose only words are matched still goes whole
    // when words outside it survive on the row (`Note: "Illegal." she
    // said.` keeps `Note: She said.`): no husk remains. With nothing
    // outside but the label key, going whole would leave an empty
    // field value (`Mood:`), so the cut caps to the matched words.
    const quoteEmpties = fallen.some(([quoteStart, quoteEnd]) => {
      const inside = piecesIn(context, quoteStart, quoteEnd)
      return inside.length > 0 && inside.every((piece) => removedBy(piece, inSentence))
    })
    const remainderWords = context.found.filter(
      (piece) =>
        piece.start >= sentence.start &&
        piece.end <= sentence.end &&
        !removedBy(piece, inSentence) &&
        !fallen.some(
          ([quoteStart, quoteEnd]) => piece.start >= quoteStart && piece.end <= quoteEnd,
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
      if (remainder.below) picked.add('below')
      if (remainder.dangling) picked.add('dangling')
      const guards = guardsOf(picked)
      const ranges = wholeCutRanges(context, wholeRanges, wholeStart, wholeEnd)
      return [{ whole: true, ranges, matches, guards, ...guardValues(remainder.counts) }]
    }
  }
  const decisions = fallen.map(([start, end], index) => ({
    whole: true,
    ranges: subtractRanges([/** @type {Range} */ ([start, end])], cutLabels),
    matches: inSentence.filter((match) => match.start >= start && match.end <= end),
    guards: /** @type {string[]} */ (quoteGuards[index]),
    ...guardValues(/** @type {{ counts: Remnant }} */ (quoteResults[index]).counts),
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

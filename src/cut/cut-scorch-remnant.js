// @ts-strict

/** @typedef {import('../core/types.js').Range} Range */
/** @typedef {import('../core/types.js').ReadonlyRange} ReadonlyRange */
/** @typedef {import('../core/types.js').Sentence} Sentence */
/** @typedef {import('../core/types.js').ScorchDecision} ScorchDecision */
/** @typedef {import('../core/types.js').Match} Match */
/** @typedef {import('../core/types.js').ScorchPiece} ScorchPiece */
/** @typedef {import('../core/types.js').Remnant} Remnant */
/**
 * @typedef {Object} PartialVerdict
 * @property {Remnant} counts Kept pieces, kept content, and removed share.
 * @property {boolean} commaTrim Whether the cut trims a comma-led clause that stays partial.
 * @property {boolean} below Whether the remnant drops below the kept-word or content-word floors.
 * @property {boolean} dangling Whether UD arcs strand a kept token on a deleted head.
 * @property {boolean} falls Quote verdict: the removed fraction, floor, or arc check fails on the quote alone.
 * @property {boolean} remainderFails Remainder verdict: the sentence remnant after fallen quotes is no sentence at all.
 * @property {boolean} whole Sentence verdict: the removed share passes the fallback fraction (a comma-clause trim exempted), or the remnant fails a floor or the arc check.
 */
/** @typedef {import('../core/types.js').ScorchContext} ScorchContext */
/** @typedef {import('../core/types.js').UdToken} UdToken */

import { core, coreSpan } from './cut-model.js'
import { lowercaseAfter, trailingQuote } from './cut-text.js'
import {
  MIN_CONTENT_WORDS_KEPT,
  MIN_WORDS_KEPT,
  contains,
  isStopWord,
  mergeRanges,
  sentences,
  subtractRanges,
} from '../core/text.js'
import { QUOTE_END_PUNCTUATION } from './cut-scorch-match.js'
import { arcRule } from '../scorch/ud-decode.js'
import {
  ALL_BLANK,
  GUARD_ORDER,
  SMART_CLOSING_QUOTE_COMMA,
  STRAIGHT_CLOSING_QUOTE_COMMA,
  guardsOf,
  isCommaLed,
  piecesIn,
  removedBy,
  segmentsIn,
} from './cut-scorch-strands.js'

const SEGMENT_BOUNDARY = /[,;]/u

/**
 * What cutting `removed` from `range` leaves behind, counted once for
 * every viability rule: kept pieces, kept content segments, and whether
 * the removed share passes the fallback fraction. Density counts merged
 * word segments, not pieces, because contractions are one word.
 * @param {Sentence} range
 * @param {ScorchContext} context
 * @param {Match[]} removed
 * @returns {Remnant}
 */
function remnant(range, context, removed) {
  const inside = piecesIn(context, range.start, range.end)
  const removedPieces = inside.filter((piece) => removedBy(piece, removed)).length
  const segments = segmentsIn(context, range.start, range.end)
  const removedSet = new Set(segments.filter((segment) => removedBy(segment, removed)))
  const fraction = segments.length > 0 ? removedSet.size / segments.length : 0
  return {
    removedPieces,
    keptPieces: inside.length - removedPieces,
    keptContent: segments.filter((segment) => !removedSet.has(segment) && !isStopWord(segment.text))
      .length,
    fraction,
    fractionHit: segments.length > 0 && fraction >= context.fallback,
  }
}

/**
 * Whether a remnant drops below the kept-word or content-word floors.
 * @param {Remnant} counts
 * @returns {boolean}
 */
function belowFloors(counts) {
  return counts.keptPieces < MIN_WORDS_KEPT || counts.keptContent < MIN_CONTENT_WORDS_KEPT
}
/**
 * Whether the text before `match` ends in `,"`: a comma then a *closing*
 * quote. Smart closing quotes qualify outright; a straight quote only
 * when it ends a known quote range at `match.start` — never a `, "`
 * opening dialogue (`she narrates, "canon shade"`).
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @param {Match} match
 * @returns {boolean}
 */
function closingQuoteComma(sentence, context, match) {
  const before = context.masked.slice(sentence.start, match.start)
  if (SMART_CLOSING_QUOTE_COMMA.test(before)) return true
  if (!STRAIGHT_CLOSING_QUOTE_COMMA.test(before)) return false
  return context.quotes.some(
    ([quoteStart, quoteEnd]) =>
      quoteEnd <= match.start &&
      quoteStart < quoteEnd &&
      ALL_BLANK.test(context.masked.slice(quoteEnd, match.start)),
  )
}
/**
 * Whether a match trims a comma-led clause (`She set the mug down,
 * her knuckles turning white.`): the match starts at the comma
 * (structural spans extended over their possessive), or right after a
 * closing quote that follows a comma (`"Put that down," her knuckles
 * turning white.`), and the words kept before the comma form a viable
 * sentence on their own. Only words that survive the other matches in
 * the sentence count: a first clause gutted by earlier cuts is not
 * viable. Such a trim stays partial when only its share of the
 * sentence passes the whole-sentence fallback fraction; the
 * kept-word, content-word, and dangling floors still apply.
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @param {Match[]} inSentence
 * @returns {boolean}
 */
function trimsCommaClause(sentence, context, inSentence) {
  for (const match of inSentence) {
    if (!isCommaLed(context, match, inSentence) && !closingQuoteComma(sentence, context, match))
      continue
    const before = segmentsIn(context, sentence.start, match.start).filter(
      (segment) => !removedBy(segment, inSentence),
    )
    if (before.length < MIN_WORDS_KEPT) continue
    if (before.filter((segment) => !isStopWord(segment.text)).length < MIN_CONTENT_WORDS_KEPT)
      continue
    return true
  }
  return false
}
/**
 * Whether UD arcs promote this cut: a kept token in the slice hangs from
 * a deleted token, a deleted subject leaves its head, or a deleted copula
 * leaves its predicate subject. Tokens of comma-led matches never count
 * as deleted in the main pass, so a comma-clause trim cannot promote from
 * inside the clause it removes, even beside a non-comma match. A kept
 * token trailing the match inside its own comma segment is judged
 * separately with the comma tokens counted deleted: such a token belongs
 * to the removed clause (`bites her lip with a giggle`, `bit her lip
 * white`), while a token past the next comma opens a new segment that
 * may reattach to the kept clause. `sliceExcludes`
 * drops token ranges from the slice (fallen quotes leave the outside
 * remainder judged on outside tokens only): excluded indices go to
 * `arcRule` directly, so an excluded quote token can never promote the
 * outside remainder, while outside tokens either side of the quote
 * still judge arcs between themselves.
 * @param {Sentence} range
 * @param {ScorchContext} context
 * @param {Match[]} removed
 * @param {ReadonlyArray<ReadonlyRange>} [sliceExcludes]
 * @returns {boolean}
 */
function arcPromotes(range, context, removed, sliceExcludes = []) {
  const at = context.sentences.findIndex(
    (candidate) => range.start >= candidate.start && range.end <= candidate.end,
  )
  if (at < 0) return false
  const sentence = context.sentences[at]
  const tokens = context.ud?.[at] ?? []
  if (tokens.length === 0) return false
  /** @type {number[]} */
  const slice = []
  /** @type {Set<number>} */
  const deleted = new Set()
  /** @type {Set<number>} */
  const excluded = new Set()
  tokens.forEach((token, index) => {
    if (token.start < range.start || token.end > range.end) return
    if (sliceExcludes.some(([start, end]) => token.start >= start && token.end <= end)) {
      excluded.add(index)
      return
    }
    slice.push(index)
    const hit = removed.some(
      (match) =>
        token.start < match.end &&
        match.start < token.end &&
        !isCommaLed(context, match, removed) &&
        !closingQuoteComma(sentence, context, match),
    )
    if (hit) deleted.add(index)
  })
  if (slice.length === 0) return false
  const from = slice[0] ?? 0
  const to = (slice.at(-1) ?? 0) + 1
  if (arcRule(tokens, deleted, from, to, excluded).promote) return true
  return trailingArcPromotes(
    context,
    range,
    sentence,
    removed,
    tokens,
    slice,
    deleted,
    excluded,
    to,
  )
}

/**
 * Whether a kept token trailing a comma-led match inside the match's own
 * comma segment hangs from a token removed by any match in `removed`.
 * The slice starts at the match: kept tokens before it are the main
 * clause the trim exists to preserve, and kept tokens past the next
 * comma or semicolon open a new segment that may reattach to it.
 * @param {ScorchContext} context
 * @param {Sentence} range
 * @param {Sentence} sentence
 * @param {Match[]} removed
 * @param {UdToken[]} tokens
 * @param {number[]} slice
 * @param {ReadonlySet<number>} deleted
 * @param {ReadonlySet<number>} excluded
 * @param {number} to
 * @returns {boolean}
 */
function trailingArcPromotes(
  context,
  range,
  sentence,
  removed,
  tokens,
  slice,
  deleted,
  excluded,
  to,
) {
  const sliceSet = new Set(slice)
  for (const match of removed) {
    if (!isCommaLed(context, match, removed) && !closingQuoteComma(sentence, context, match))
      continue
    const boundary = context.masked.slice(match.end, range.end).search(SEGMENT_BOUNDARY)
    const boundaryAt = boundary < 0 ? range.end : match.end + boundary
    const hi =
      slice.find((idx) => (tokens[idx]?.start ?? Number.POSITIVE_INFINITY) >= boundaryAt) ?? to
    const lo = slice.find((idx) => (tokens[idx]?.end ?? 0) > match.start) ?? to
    if (hi <= lo) continue
    const withComma = new Set(deleted)
    tokens.forEach((token, idx) => {
      const hit =
        sliceSet.has(idx) &&
        removed.some((other) => token.start < other.end && other.start < token.end)
      if (hit) withComma.add(idx)
    })
    if (arcRule(tokens, withComma, lo, hi, excluded).promote) return true
  }
  return false
}

/**
 * What a partial cut removing `removed` from `range` leaves behind,
 * counted once for the sentence, quote, and remainder verdicts. Every
 * viability check reads this result instead of rescoring the remnant.
 * Scopes slice UD tokens to their own span: quotes judge quote tokens,
 * the outside remainder skips fallen-quote tokens given in
 * `sliceExcludes`, and the sentence judges every token.
 * @param {Sentence} range
 * @param {ScorchContext} context
 * @param {Match[]} removed
 * @param {ReadonlyArray<ReadonlyRange>} [sliceExcludes]
 * @returns {PartialVerdict}
 */
function partialVerdict(range, context, removed, sliceExcludes = []) {
  const counts = remnant(range, context, removed)
  const commaTrim = trimsCommaClause(range, context, removed)
  const below = belowFloors(counts)
  const dangling = arcPromotes(range, context, removed, sliceExcludes)
  return {
    counts,
    commaTrim,
    below,
    dangling,
    falls: counts.removedPieces > 0 && (counts.fractionHit || below || dangling),
    remainderFails: below || dangling,
    whole: (counts.fractionHit && !commaTrim) || below || dangling,
  }
}

/**
 * Guard names a sentence verdict raised, in why-report order. The
 * derived verdicts (`falls`, `remainderFails`, `whole`) are not guards.
 * @param {PartialVerdict} verdict
 * @param {boolean} [capped] HUD-capped: promotion guards are replaced by `hud-capped`.
 * @returns {string[]}
 */
function guardNames(verdict, capped = false) {
  /** @type {Record<string, boolean>} */
  const flags = {
    fraction: verdict.counts.fractionHit,
    below: !capped && verdict.below,
    dangling: !capped && verdict.dangling,
    'hud-capped': capped,
    'comma-trim': verdict.commaTrim,
  }
  return GUARD_ORDER.filter((guard) => flags[guard])
}
/**
 * Guard values stored on a decision: the removed share and kept counts
 * from its verdict, filled whenever counts exist even when no guard
 * fired, because rendering decides from guard names.
 * @param {Remnant} counts
 * @returns {{ fraction: number, keptPieces: number, keptContent: number }}
 */
function guardValues(counts) {
  return {
    fraction: counts.fraction,
    keptPieces: counts.keptPieces,
    keptContent: counts.keptContent,
  }
}
/**
 * Stored guard values for one merged range: the promoting (whole)
 * contributor's counts when one exists, else the first contributing
 * decision carrying counts. The triple stays in one verdict scope
 * instead of mixing scopes that cannot combine, and guard names unioned
 * by `whyFor` read against the counts that actually promoted.
 * @param {ScorchDecision[]} contributors
 * @returns {{ fraction?: number, keptPieces?: number, keptContent?: number }}
 */
function guardValuesFrom(contributors) {
  const counted =
    contributors.find((entry) => entry.whole && entry.fraction !== undefined) ??
    contributors.find((entry) => entry.fraction !== undefined)
  if (
    !counted ||
    counted.fraction === undefined ||
    counted.keptPieces === undefined ||
    counted.keptContent === undefined
  )
    return {}
  return {
    fraction: counted.fraction,
    keptPieces: counted.keptPieces,
    keptContent: counted.keptContent,
  }
}

/**
 * Whether [start, end) lies wholly inside one of `ranges`.
 * @param {ReadonlyArray<ReadonlyRange>} ranges
 * @param {number} start
 * @param {number} end
 * @returns {boolean}
 */
function insideRanges(ranges, start, end) {
  return ranges.some(([rangeStart, rangeEnd]) => contains(start, end, rangeStart, rangeEnd))
}

/**
 * Whether a whole cut over [start, end) hits a HUD row inside an opaque
 * block: a field label overlapped by the cut, or a pipe-delimited /
 * list-marked line (a `sola_board` row has no colon label). HUD rows keep
 * their other values, so the cut caps to the matched words instead.
 * @param {ScorchContext} context
 * @param {number} start
 * @param {number} end
 * @returns {boolean}
 */
function hudCapped(context, start, end) {
  return context.cappedRanges.some(([rangeStart, rangeEnd]) => rangeStart < end && start < rangeEnd)
}

/**
 * Whether `ranges` would remove every word piece inside some opaque
 * element (an emptied SMS `<div>` bubble, a gutted tracker block). Such
 * a decision is skipped whole: cleanup prunes only empty `div`s, and a
 * styled div bubble may be intentional, so deleting the last words
 * would leave a husk. Decisions from different sentences are guarded
 * again in `plan`, where all planned ranges are known.
 * @param {ScorchContext} context
 * @param {ReadonlyArray<ReadonlyRange>} ranges
 * @returns {boolean}
 */
function emptiesOpaque(context, ranges) {
  return context.opaqueRanges.some(([start, end]) => {
    const pieces = piecesIn(context, start, end)
    return (
      pieces.length > 0 &&
      pieces.every((piece) =>
        ranges.some(([rangeStart, rangeEnd]) => piece.start >= rangeStart && piece.end <= rangeEnd),
      )
    )
  })
}

/**
 * Ranges a whole cut over [wholeStart, wholeEnd) removes: the whole
 * ranges minus the labels they overlap and the guarded ranges. A label
 * inside an opaque block is a HUD field key and stays protected even
 * when overlapped: its row and other values survive.
 * @param {ScorchContext} context
 * @param {Range[]} wholeRanges
 * @param {number} wholeStart
 * @param {number} wholeEnd
 * @returns {Range[]}
 */
function wholeCutRanges(context, wholeRanges, wholeStart, wholeEnd) {
  const keptLabels = context.labels.filter(
    ([labelStart, labelEnd]) =>
      labelEnd <= wholeStart ||
      labelStart >= wholeEnd ||
      insideRanges(context.opaqueRanges, labelStart, labelEnd),
  )
  return subtractRanges(wholeRanges, mergeRanges([...keptLabels, ...context.guarded]))
}
/**
 * Whether a quote range ends in punctuation before its closing mark,
 * skipping spaces and emphasis markers. Only such a quote was merged
 * with lowercase text after it; a word-final quote (`"legal" loudly`)
 * is mid-sentence dialogue.
 * @param {string} text
 * @param {number} start
 * @param {number} end
 * @returns {boolean}
 */
function quoteEndsPunctuation(text, start, end) {
  let punctAt = trailingQuote(text, start, end) - 1
  while (
    punctAt > start &&
    (text[punctAt] === ' ' ||
      text[punctAt] === '\t' ||
      text[punctAt] === '*' ||
      text[punctAt] === '_')
  )
    punctAt--
  return QUOTE_END_PUNCTUATION.test(text[punctAt] ?? '')
}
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

/**
 * @param {string} text
 * @param {number} from
 * @param {string} marker
 * @param {number} step
 * @returns {number}
 */
function markerRun(text, from, marker, step) {
  let run = 0
  while (text[from + step * run] === marker) run++
  return run
}

/**
 * Quote range widened over balanced emphasis hugging it (`*"..."*`), or
 * the kept text inherits a dangling star on each side.
 * @param {string} text
 * @param {number} start
 * @param {number} end
 * @returns {Range}
 */
function emphasisedQuote(text, start, end) {
  const marker = text[start - 1]
  if (marker !== '*' && marker !== '_') return [start, end]
  const openRun = markerRun(text, start - 1, marker, -1)
  const closeRun = markerRun(text, end, marker, 1)
  return openRun > 0 && openRun === closeRun ? [start - openRun, end + closeRun] : [start, end]
}

/**
 * Ranges for one sentence inside a multi-sentence quote: a sentence
 * stopping at a mark shifts inside it, and a sentence crossing a mark
 * out of the quote keeps that mark as a 1-char island between ranges.
 * @param {Range[]} ranges
 * @param {Sentence} sentence
 * @param {number} quoteStart
 * @param {number} quoteEnd
 * @param {string} text
 * @param {ReadonlyArray<ReadonlyRange>} [statuses]
 * @returns {Range[]}
 */
function multiQuoteRanges(ranges, sentence, quoteStart, quoteEnd, text, statuses = []) {
  let out = ranges
  /**
   * Split every range straddling `[markStart, markStart + 1)`.
   * @param {number} markStart
   */
  const keepMark = (markStart) => {
    out = out.flatMap(([rangeStart, rangeEnd]) =>
      rangeStart < markStart && rangeEnd > markStart + 1
        ? [
            /** @type {Range} */ ([rangeStart, markStart]),
            /** @type {Range} */ ([markStart + 1, rangeEnd]),
          ]
        : [/** @type {Range} */ ([rangeStart, rangeEnd])],
    )
  }
  /**
   * @param {string | undefined} char
   * @returns {boolean}
   */
  const isSpace = (char) => char === ' ' || char === '\n' || char === '\t' || char === '\r'
  /**
   * Whether `at` lies in a masked status range: those bytes read as
   * spaces, so the separator walk must stop at their edge.
   * @param {number} at
   * @returns {boolean}
   */
  const insideStatus = (at) => statuses.some(([from, to]) => at >= from && at < to)
  if (sentence.start === quoteStart)
    out = out.map(([rangeStart, rangeEnd]) => {
      let end = rangeEnd
      // A first-sentence cut also takes the separator after it (space,
      // newline, indent), or the break stays stranded inside the quote.
      while (isSpace(text[end]) && !insideStatus(end)) end++
      return /** @type {Range} */ ([rangeStart <= quoteStart ? quoteStart + 1 : rangeStart, end])
    })
  if (sentence.end === quoteEnd)
    out = out.map(([rangeStart, rangeEnd]) => {
      let start = rangeStart
      if (rangeEnd >= quoteEnd - 1)
        while (start > quoteStart + 1 && isSpace(text[start - 1]) && !insideStatus(start - 1))
          start--
      return /** @type {Range} */ ([start, rangeEnd >= quoteEnd ? quoteEnd - 1 : rangeEnd])
    })
  if (sentence.start < quoteStart && sentence.end > quoteStart) keepMark(quoteStart)
  if (sentence.start < quoteEnd && sentence.end > quoteEnd) keepMark(quoteEnd - 1)
  return out
}
/**
 * `span` widened over its quotes, as the ranges a whole cut removes.
 * A multi-sentence quote keeps its marks for the surviving sentences:
 * a sentence stopping at a mark shifts inside it, and a sentence
 * crossing a mark out of the quote keeps that mark as a 1-char island
 * between two ranges instead of truncating the cut at the quote.
 * Expanding here would delete clean neighbouring dialogue over one
 * condemned sentence.
 * When the widening splits across a quote boundary, a sub-range holding
 * no match is clean neighbouring text the segmenter fused into this
 * sentence; only sub-ranges overlapping a match are removed.
 * @param {string} text
 * @param {Sentence} sentence
 * @param {ReadonlyArray<ReadonlyRange>} quotes
 * @param {Range} span
 * @param {Match[]} [matches]
 * @param {ReadonlyArray<ReadonlyRange>} [statuses]
 * @returns {Range[]}
 */
function expandToQuote(text, sentence, quotes, span, matches, statuses = []) {
  /** @type {Range[]} */
  let ranges = [[span[0], span[1]]]
  for (const [quoteStart, quoteEnd] of quotes) {
    if (!(sentence.start < quoteEnd && quoteStart < sentence.end)) continue
    const wholeQuote = sentence.start === quoteStart && sentence.end === quoteEnd
    if (!wholeQuote && sentences(text.slice(quoteStart, quoteEnd)).length > 1) {
      ranges = multiQuoteRanges(ranges, sentence, quoteStart, quoteEnd, text, statuses)
      continue
    }
    const [start, end] = emphasisedQuote(text, quoteStart, quoteEnd)
    const [first] = ranges
    const last = ranges.at(-1)
    if (first) first[0] = Math.min(first[0], start)
    if (last) last[1] = Math.max(last[1], end)
  }
  const kept = ranges.filter(([start, end]) => start < end)
  if (!matches || kept.length < 2) return kept
  const overlapping = kept.filter(([start, end]) =>
    matches.some((match) => match.start < end && start < match.end),
  )
  return overlapping.length > 0 ? overlapping : kept
}

/**
 * Ranges a fallback (`whole`) cut removes: the shared core range, then
 * the quote when the cut falls inside one (otherwise the kept
 * sentences of that quote inherit a dangling quote mark), then a
 * trailing newline when the cut starts a line.
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @param {boolean} whole
 * @param {Match[]} [matches]
 * @returns {Range[]}
 */
function wholeSpan(sentence, context, whole, matches) {
  const inner = core(context.masked, sentence)
  const { start: wholeStart, end: wholeEnd } = coreSpan(
    context.masked,
    sentence,
    inner,
    context.tokenRanges,
  )
  const ranges = whole
    ? expandToQuote(
        context.masked,
        sentence,
        context.quotes,
        [wholeStart, wholeEnd],
        matches,
        context.statuses,
      )
    : [/** @type {Range} */ ([wholeStart, wholeEnd])]
  const [first] = ranges
  const last = ranges.at(-1)
  if (
    whole &&
    first &&
    last &&
    (first[0] === 0 || context.masked[first[0] - 1] === '\n') &&
    context.masked[last[1]] === '\n'
  )
    last[1]++
  return ranges
}

export {
  emptiesOpaque,
  fallenQuoteDecision,
  guardNames,
  guardValues,
  guardValuesFrom,
  hudCapped,
  partialVerdict,
  wholeCutRanges,
  wholeSpan,
}

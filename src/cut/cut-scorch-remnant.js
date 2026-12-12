// @ts-strict

/** @typedef {import('../core/types.js').Range} Range */
/** @typedef {import('../core/types.js').ReadonlyRange} ReadonlyRange */
/** @typedef {import('../core/types.js').Sentence} Sentence */
/** @typedef {import('../core/types.js').ScorchDecision} ScorchDecision */
/** @typedef {import('../core/types.js').Match} Match */
/** @typedef {import('../core/types.js').Piece} Piece */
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

import { trailingQuote } from './cut-text.js'
import {
  MIN_CONTENT_WORDS_KEPT,
  MIN_WORDS_KEPT,
  contains,
  isStopWord,
  mergeRanges,
  segmentWords,
  subtractRanges,
} from '../core/text.js'
import { arcRule } from '../scorch/ud-arcs.js'

const SEGMENT_BOUNDARY = /[,;]/u
const QUOTE_END_PUNCTUATION = /[.!?,…]/u

// Partial-cut policy helpers shared by the remnant verdicts: guard-name
// order and piece/segment lookups over a context. Kept-word floors live
// in `src/core/text.js`, shared with the model lane.
// Grammar viability (whether a cut strands a subject/head/copula) now
// comes from UD arcs in the remnant module, not from tags here.
const ALL_BLANK = /^\s*$/u
const SMART_CLOSING_QUOTE_COMMA = /[,;:]\s*[”’»]\s*$/u
const STRAIGHT_CLOSING_QUOTE_COMMA = /[,;:]\s*"\s*$/u
// Guard names in why-report order; the one encoding every consumer filters.
const GUARD_ORDER = Object.freeze(['fraction', 'below', 'dangling', 'hud-capped', 'comma-trim'])

/**
 * Guard names in `picked`, in why-report order.
 * @param {ReadonlySet<string>} picked
 * @returns {string[]}
 */
function guardsOf(picked) {
  return GUARD_ORDER.filter((guard) => picked.has(guard))
}
/**
 * @param {Piece} piece
 * @param {Match[]} matches
 * @returns {boolean}
 */
function removedBy(piece, matches) {
  return matches.some((match) => piece.start >= match.start && piece.end <= match.end)
}

/**
 * Whether a match opens with a comma, marking a comma-led clause trim.
 * A match nested inside a comma-led match counts too: the outer span
 * already exempts the whole clause, so its sub-matches must not
 * re-trigger the dangling guard from inside deleted text.
 * @param {ScorchContext} context
 * @param {Match} match
 * @param {Match[]} [inSentence]
 * @returns {boolean}
 */
function isCommaLed(context, match, inSentence = []) {
  if (context.masked[match.start] === ',') return true
  return inSentence.some(
    (other) =>
      other !== match &&
      context.masked[other.start] === ',' &&
      match.start >= other.start &&
      match.end <= other.end,
  )
}

/**
 * Word pieces of the context inside `[start, end]`.
 * @param {ScorchContext} context
 * @param {number} start
 * @param {number} end
 * @returns {ScorchPiece[]}
 */
function piecesIn(context, start, end) {
  return context.found.filter((piece) => piece.start >= start && piece.end <= end)
}

/**
 * Merged word segments of the masked text inside `[start, end]`, offsets
 * rebased to the full text.
 * @param {ScorchContext} context
 * @param {number} start
 * @param {number} end
 * @returns {Piece[]}
 */
function segmentsIn(context, start, end) {
  return segmentWords(context.masked.slice(start, end)).map((segment) => ({
    ...segment,
    start: segment.start + start,
    end: segment.end + start,
  }))
}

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

export {
  GUARD_ORDER,
  emptiesOpaque,
  guardNames,
  guardValues,
  guardValuesFrom,
  guardsOf,
  hudCapped,
  insideRanges,
  partialVerdict,
  piecesIn,
  quoteEndsPunctuation,
  removedBy,
  wholeCutRanges,
}
// biome-ignore lint/performance/noBarrelFile: this module is the public seam importers use; fallen-quote and quote-expansion helpers live in their own modules so each export has one home
export { fallenQuoteDecision } from './cut-scorch-fallen.js'
export { wholeSpan } from './cut-scorch-quote.js'

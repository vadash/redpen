// @ts-strict

// Partial-cut helpers for the remnant verdicts. Kept-word floors
// shared with the model lane.
/** @typedef {import('../core/types.js').Range} Range */
/** @typedef {import('../core/types.js').ReadonlyRange} ReadonlyRange */
/** @typedef {import('../core/types.js').Sentence} Sentence */
/** @typedef {import('../core/types.js').ScorchDecision} ScorchDecision */
/** @typedef {import('../core/types.js').Match} Match */
/** @typedef {import('../core/types.js').Piece} Piece */
/** @typedef {import('../core/types.js').ScorchPiece} ScorchPiece */
/** @typedef {import('../core/types.js').Remnant} Remnant */
/** @typedef {import('../core/types.js').PartialVerdict} PartialVerdict */
/** @typedef {import('../core/types.js').ScorchContext} ScorchContext */
/** @typedef {import('../core/types.js').UdToken} UdToken */

import { CLOSING_QUOTES } from '../core/markup.js'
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
const QUOTE_CLAUSE_BOUNDARY = /[,;.!?…]/u
const CLOSING_QUOTE_END = new Set(['"', ...CLOSING_QUOTES])
const QUOTE_END_PUNCTUATION = /[.!?,…]/u

const ALL_BLANK = /^\s*$/u
const SMART_CLOSING_QUOTE_COMMA = /[,;:]\s*[”’»]\s*$/u
const STRAIGHT_CLOSING_QUOTE_COMMA = /[,;:]\s*"\s*$/u
const GUARD_ORDER = Object.freeze(['fraction', 'below', 'dangling', 'hud-capped', 'comma-trim'])
const NEXT_COMMA = /^[ \t]*,/u
const LEAD_COORDINATOR_END = /,\s*(?:and|but)\s+$/iu
const WORD_START = /^\S/u

/**
 * Guard names in why-report order; this ordering is the encoding
 * every consumer filters.
 * @param {ReadonlySet<string>} picked
 * @returns {string[]}
 */
function guardsOf(picked) {
  return GUARD_ORDER.filter((guard) => picked.has(guard))
}
/**
 * @param {{ start: number, end: number }} piece
 * @param {Match[]} matches
 * @returns {boolean}
 */
function removedBy(piece, matches) {
  return matches.some((match) => piece.start >= match.start && piece.end <= match.end)
}

/**
 * A match nested inside a comma-led match counts too: the outer span
 * already exempts the whole clause, so sub-matches must not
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
 * Clause ceiling and punctuation for `match`. A match inside a quote
 * stops at the closing mark, so a fused attribution after it never
 * joins the cut.
 * @param {ScorchContext} context
 * @param {Sentence} sentence
 * @param {Match} match
 * @returns {{ end: number, boundary: RegExp }}
 */
function clauseCeiling(context, sentence, match) {
  const quote = context.quotes.find(
    ([quoteStart, quoteEnd]) => quoteStart <= match.start && match.end <= quoteEnd,
  )
  if (!quote) return { end: sentence.end, boundary: SEGMENT_BOUNDARY }
  const mark = quote[1] - 1
  const ceiling = CLOSING_QUOTE_END.has(context.masked[mark] ?? '') ? mark : quote[1]
  return { end: Math.min(sentence.end, ceiling), boundary: QUOTE_CLAUSE_BOUNDARY }
}

/**
 * @param {ScorchContext} context
 * @param {number} start
 * @param {number} end
 * @returns {ScorchPiece[]}
 */
function piecesIn(context, start, end) {
  return context.found.filter((piece) => piece.start >= start && piece.end <= end)
}

/**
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
 * A label outside an opaque block is removed with a whole cut, so it
 * cannot count as kept text toward the floors. A label inside one is
 * a HUD key and survives, so it keeps counting.
 * @param {ScorchContext} context
 * @param {number} start
 * @param {number} end
 * @returns {boolean}
 */
function nonOpaqueLabel(context, start, end) {
  return insideRanges(context.labels, start, end) && !insideRanges(context.opaqueRanges, start, end)
}

/**
 * What cutting removed from range leaves, counted once for every
 * viability rule: removed and kept pieces, kept content, removed share
 * against fallback. Pieces are merged word segments, not raw regex
 * tokens, because contractions are one word; removed and kept counts
 * never disagree about `you're`.
 * @param {Sentence} range
 * @param {ScorchContext} context
 * @param {Match[]} removed
 * @param {ReadonlyArray<ReadonlyRange>} [excludes]
 * @returns {Remnant}
 */
function remnant(range, context, removed, excludes = []) {
  const segments = segmentsIn(context, range.start, range.end).filter(
    (segment) =>
      !nonOpaqueLabel(context, segment.start, segment.end) &&
      !insideRanges(excludes, segment.start, segment.end),
  )
  const removedSet = new Set(segments.filter((segment) => removedBy(segment, removed)))
  const fraction = segments.length > 0 ? removedSet.size / segments.length : 0
  return {
    removedPieces: removedSet.size,
    keptPieces: segments.length - removedSet.size,
    keptContent: segments.filter((segment) => !removedSet.has(segment) && !isStopWord(segment.text))
      .length,
    fraction,
    fractionHit: segments.length > 0 && fraction >= context.fallback,
  }
}

/**
 * @param {Remnant} counts
 * @returns {boolean}
 */
function belowFloors(counts) {
  return counts.keptPieces < MIN_WORDS_KEPT || counts.keptContent < MIN_CONTENT_WORDS_KEPT
}
/**
 * Text before match ends in a comma plus a closing quote. Smart
 * closing quote qualifies outright; a straight quote only when a
 * known quote ends there with blanks only between, never opening
 * dialogue after a comma.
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
 * Complete leading comma clauses can trim without a prefix. A comma-led
 * tail needs a viable surviving prefix. Floors and dangling still apply.
 */
function trimsCommaClause(sentence, context, match, inSentence) {
  const before = segmentsIn(context, sentence.start, match.start).filter(
    (segment) =>
      !removedBy(segment, inSentence) && !nonOpaqueLabel(context, segment.start, segment.end),
  )
  if (!isCommaLed(context, match, inSentence) && !closingQuoteComma(sentence, context, match)) {
    if (before.length > 0) return false
    const after = context.masked.slice(match.end, sentence.end)
    if (NEXT_COMMA.test(after)) return true
    return (
      LEAD_COORDINATOR_END.test(context.masked.slice(match.start, match.end)) &&
      WORD_START.test(after)
    )
  }
  return (
    before.length >= MIN_WORDS_KEPT &&
    before.filter((segment) => !isStopWord(segment.text)).length >= MIN_CONTENT_WORDS_KEPT
  )
}

/**
 * UD arcs promote when a kept token hangs on a deleted token.
 * Comma-led tokens never count deleted in the main pass, so a comma
 * trim cannot promote from inside the clause it removes. A trailing
 * token in its own segment is judged separately, comma tokens
 * deleted; a token past the next comma may reattach.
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
  return trailingArcPromotes(context, sentence, removed, tokens, slice, deleted, excluded, to)
}

/**
 * Second arc pass over a removed clause's own segment: the clause's tokens count deleted here, so a kept trailing token cannot hide behind the comma exemption in `arcPromotes`.
 * @param {ScorchContext} context
 * @param {Sentence} sentence
 * @param {Match[]} removed
 * @param {UdToken[]} tokens
 * @param {number[]} slice
 * @param {ReadonlySet<number>} deleted
 * @param {ReadonlySet<number>} excluded
 * @param {number} to
 * @returns {boolean}
 */
function trailingArcPromotes(context, sentence, removed, tokens, slice, deleted, excluded, to) {
  const sliceSet = new Set(slice)
  for (const match of removed) {
    if (!isCommaLed(context, match, removed) && !closingQuoteComma(sentence, context, match))
      continue
    const { end: ceiling, boundary: boundaryPattern } = clauseCeiling(context, sentence, match)
    const boundary = context.masked.slice(match.end, ceiling).search(boundaryPattern)
    const boundaryAt = boundary < 0 ? ceiling : match.end + boundary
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
 * Counts and floors cover the full scope. The fallback fraction excludes
 * complete trims so an aside cannot exempt unrelated hits. UD skips
 * sliceExcludes tokens; comma-led dependencies keep their own arc checks.
 */
function partialVerdict(range, context, removed, sliceExcludes = []) {
  const counts = remnant(range, context, removed)
  const trimRanges = [
    ...sliceExcludes,
    ...removed
      .filter((match) => trimsCommaClause(range, context, match, removed))
      .map((match) => /** @type {Range} */ ([match.start, match.end])),
  ]
  const commaTrim = trimRanges.length > 0
  const fractionHit = commaTrim
    ? remnant(range, context, removed, trimRanges).fractionHit
    : counts.fractionHit
  const below = belowFloors(counts)
  const dangling = arcPromotes(range, context, removed, sliceExcludes)
  return {
    counts,
    commaTrim,
    below,
    dangling,
    falls: counts.removedPieces > 0 && (counts.fractionHit || below || dangling),
    remainderFails: below || dangling,
    whole: fractionHit || below || dangling,
  }
}

/**
 * Guard names raised, in why-report order. Derived verdicts falls,
 * remainderFails, and whole are not guards.
 * @param {PartialVerdict} verdict
 * @param {boolean} [capped] HUD-capped: promotion guards replaced by hud-capped.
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
 * Counts for unioned guard names. Numeric guards may come from
 * different contributor scopes after a merge; fraction reads from a
 * contributor that raised fraction, and kept counts from one that
 * raised below, so a why line never pairs a guard with another
 * scope's counts. With no such guards, promoting whole contributor
 * counts win, else the first with counts.
 */
function guardValuesFrom(contributors, guards = []) {
  const belowEntry = guards.includes('below')
    ? contributors.find(
        (entry) =>
          entry.guards?.includes('below') &&
          entry.keptPieces !== undefined &&
          entry.keptContent !== undefined,
      )
    : undefined
  const fractionEntry =
    (belowEntry?.guards?.includes('fraction') && belowEntry.fraction !== undefined
      ? belowEntry
      : undefined) ??
    (guards.includes('fraction')
      ? contributors.find(
          (entry) => entry.guards?.includes('fraction') && entry.fraction !== undefined,
        )
      : undefined)
  const counted =
    fractionEntry ??
    belowEntry ??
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
    fraction: fractionEntry?.fraction ?? counted.fraction,
    keptPieces: belowEntry?.keptPieces ?? counted.keptPieces,
    keptContent: belowEntry?.keptContent ?? counted.keptContent,
  }
}

// True when the span lies inside any range.
function insideRanges(ranges, start, end) {
  return ranges.some(([rangeStart, rangeEnd]) => contains(start, end, rangeStart, rangeEnd))
}

/**
 * Whole cut hits a HUD row in an opaque block: an overlapped field
 * label, or a pipe/list-marked line (a board row has no colon label).
 * HUD rows keep their other values, so the cut caps to matched words.
 * @param {ScorchContext} context
 * @param {number} start
 * @param {number} end
 * @returns {boolean}
 */
function hudCapped(context, start, end) {
  return context.cappedRanges.some(([rangeStart, rangeEnd]) => rangeStart < end && start < rangeEnd)
}

/**
 * Ranges would remove every word in an opaque element (an emptied
 * SMS bubble, a gutted tracker). Skip whole: deleting the last words
 * leaves a husk, and a styled bubble may be intentional. Plan
 * guards again across sentences.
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
 * Whole ranges minus overlapped labels and guarded ranges. A label
 * in an opaque block is a HUD key, protected even when overlapped so
 * its row and other values survive.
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
 * Quote ends in punctuation before its closing mark, skipping
 * spaces and emphasis. Only such a quote fused with lowercase text
 * after it; a word-final quote is mid-sentence dialogue.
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
  belowFloors,
  clauseCeiling,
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
  remnant,
  removedBy,
  wholeCutRanges,
}

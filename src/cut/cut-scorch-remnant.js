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
const SUBJECT_DEPRELS = new Set(['nsubj', 'csubj', 'expl'])
const LEADING_JOIN = /,[ \t]+and\b/giu
const LEADING_JOIN_WORD_LIMIT = 6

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
 * End of the comma clause at `match`: next `,`/`;`, else the last word.
 * A match inside a quote stops at the quote's own sentence punctuation,
 * so a fused attribution after the closing mark never joins the cut.
 * @param {ScorchContext} context
 * @param {Sentence} sentence
 * @param {Match} match
 * @returns {number}
 */
function trailingClauseEnd(context, sentence, match) {
  const { masked, found } = context
  const { end: matchEnd } = match
  const { end: ceiling, boundary: boundaryPattern } = clauseCeiling(context, sentence, match)
  const boundary = masked.slice(matchEnd, ceiling).search(boundaryPattern)
  if (boundary >= 0) return matchEnd + boundary
  let end = matchEnd
  for (const piece of found) {
    if (piece.start >= matchEnd && piece.end <= ceiling) end = Math.max(end, piece.end)
  }
  return end
}

/**
 * Widen a comma-led match to its clause end so trailing modifiers die
 * with the deleted head instead of forcing a whole cut.
 * @param {Match[]} matches
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @returns {Match[]}
 */
function extendCommaClauses(matches, sentence, context) {
  return matches.map((match) =>
    context.masked[match.start] === ','
      ? { ...match, end: Math.max(match.end, trailingClauseEnd(context, sentence, match)) }
      : match,
  )
}

/**
 * A deleted conjunct takes its adjacent coordinator, so the kept conjunct does not end in `and`.
 * @param {Match[]} matches
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @returns {Match[]}
 */
function extendCoordinators(matches, sentence, context) {
  const at = context.sentences.findIndex(
    (candidate) => sentence.start >= candidate.start && sentence.end <= candidate.end,
  )
  const tokens = context.ud[at] ?? []
  return matches.map((match) => {
    const conjunct = tokens.findIndex(
      (token) =>
        token.start >= match.start && token.end <= match.end && deprelBase(token) === 'conj',
    )
    if (conjunct < 0) return match
    const coordinator = tokens.find(
      (token) =>
        token.head === conjunct + 1 &&
        deprelBase(token) === 'cc' &&
        token.start >= sentence.start &&
        token.end <= match.start &&
        ALL_BLANK.test(context.masked.slice(token.end, match.start)),
    )
    return coordinator ? { ...match, start: coordinator.start } : match
  })
}

const POST_COMMA = /,[ \t]*(?:and[ \t]+)?$/u
const NEXT_COMMA = /^[ \t]*,/u

/**
 * Whether deleting `match` strands the post-comma tail it heads.
 * @param {ScorchContext} context
 * @param {Sentence} sentence
 * @param {Match} match
 * @returns {boolean}
 */
function tailArcPromotes(context, sentence, match) {
  const at = context.sentences.findIndex(
    (candidate) => sentence.start >= candidate.start && sentence.end <= candidate.end,
  )
  if (at < 0) return false
  const tokens = context.ud?.[at] ?? []
  if (tokens.length === 0) return false
  const before = context.masked.slice(sentence.start, match.start)
  const tailStart = POST_COMMA.test(before) ? sentence.start + before.lastIndexOf(',') : match.start
  const { end: ceiling, boundary: boundaryPattern } = clauseCeiling(context, sentence, match)
  const boundary = context.masked.slice(match.end, ceiling).search(boundaryPattern)
  const boundaryAt = boundary < 0 ? ceiling : match.end + boundary
  const lo = tokens.findIndex((token) => token.end > tailStart)
  const hiAt = tokens.findIndex((token) => token.start >= boundaryAt)
  const hi = hiAt < 0 ? tokens.length : hiAt
  if (lo < 0 || hi <= lo) return false
  /** @type {Set<number>} */
  const deleted = new Set()
  tokens.forEach((token, index) => {
    if (token.start < match.end && match.start < token.end) deleted.add(index)
  })
  return arcRule(tokens, deleted, lo, hi).promote
}

/**
 * Widen a match heading a post-comma tail to the comma and tail end.
 * @param {Match[]} matches
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @returns {Match[]}
 */
function extendPostCommaTails(matches, sentence, context) {
  return matches.map((match) => {
    const before = context.masked.slice(sentence.start, match.start)
    if (context.masked[match.start] === ',' || !POST_COMMA.test(before)) return match
    const start = sentence.start + before.lastIndexOf(',')
    const end =
      match.end > sentence.end
        ? (piecesIn(context, match.start, sentence.end).at(-1)?.end ?? sentence.end)
        : Math.max(match.end, trailingClauseEnd(context, sentence, match))
    const terminal =
      piecesIn(context, match.end, end).every((piece) => removedBy(piece, matches)) &&
      !belowFloors(remnant({ start: sentence.start, end: start }, context, matches))
    if (!terminal && !tailArcPromotes(context, sentence, match)) return match
    return { ...match, start, end }
  })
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
  if (!isCommaLed(context, match, inSentence) && !closingQuoteComma(sentence, context, match))
    return before.length === 0 && NEXT_COMMA.test(context.masked.slice(match.end, sentence.end))
  return (
    before.length >= MIN_WORDS_KEPT &&
    before.filter((segment) => !isStopWord(segment.text)).length >= MIN_CONTENT_WORDS_KEPT
  )
}

/**
 * Base deprel before any `:` subtype.
 * @param {{ deprel: string }} token
 * @returns {string}
 */
function deprelBase(token) {
  return token.deprel.split(':')[0]
}

/**
 * Whether tokens in `[start, end)` hold a kept finite predicate with a
 * kept subject, so the clause can stand when the leading clause goes.
 * @param {UdToken[]} tokens
 * @param {number} start
 * @param {number} end
 * @param {Match[]} removed
 * @returns {boolean}
 */
function finiteClause(tokens, start, end, removed) {
  const kept = tokens
    .map((token, at) => ({ token, at }))
    .filter(
      ({ token }) =>
        token.start >= start &&
        token.end <= end &&
        !removedBy({ start: token.start, end: token.end }, removed),
    )
  for (const { token, at } of kept) {
    if (token.upos !== 'VERB' && token.upos !== 'AUX') continue
    const subject = kept.some(
      ({ token: child }) => child.head === at + 1 && SUBJECT_DEPRELS.has(deprelBase(child)),
    )
    if (subject) return true
  }
  return false
}

/**
 * Whether the clause after one comma-and join is independent and above
 * the kept-word floors, returning the coordinator end or -1.
 * @param {ScorchContext} context
 * @param {Sentence} sentence
 * @param {Match} match
 * @param {Match[]} matches
 * @param {number} ccEnd
 * @param {number} ceiling
 * @returns {number}
 */
function leadingJoinEnd(context, sentence, match, matches, ccEnd, ceiling) {
  let clauseStart = ccEnd
  while (
    clauseStart < ceiling &&
    (context.masked[clauseStart] === ' ' || context.masked[clauseStart] === '\t')
  )
    clauseStart++
  if (clauseStart >= ceiling) return -1
  const boundary = context.masked.slice(clauseStart, ceiling).search(QUOTE_CLAUSE_BOUNDARY)
  const clauseEnd = boundary < 0 ? ceiling : clauseStart + boundary
  if (
    matches.some((other) => other !== match && other.start < clauseEnd && clauseStart < other.end)
  )
    return -1
  const tokens = context.ud?.[context.sentences.indexOf(sentence)] ?? []
  if (!finiteClause(tokens, clauseStart, clauseEnd, matches)) return -1
  const segments = segmentsIn(context, clauseStart, clauseEnd).filter(
    (segment) => !nonOpaqueLabel(context, segment.start, segment.end),
  )
  if (segments.length < MIN_WORDS_KEPT) return -1
  if (segments.filter((segment) => !isStopWord(segment.text)).length < MIN_CONTENT_WORDS_KEPT)
    return -1
  return ccEnd
}

/**
 * End of a leading match's trim: the coordinator of a nearby comma-and
 * clause that can stand alone. Return null when a valid clause sits too
 * far away; -1 means no independent comma-and clause follows.
 * @param {ScorchContext} context
 * @param {Sentence} sentence
 * @param {Match} match
 * @param {Match[]} matches
 * @returns {number | null}
 */
function leadingTrimEnd(context, sentence, match, matches) {
  if (context.masked[match.start] === ',') return -1
  const keptBefore = piecesIn(context, sentence.start, match.start).some(
    (piece) => !removedBy(piece, matches),
  )
  if (keptBefore) return -1
  const { end: ceiling } = clauseCeiling(context, sentence, match)
  const tail = context.masked.slice(match.end, ceiling)
  for (const join of tail.matchAll(LEADING_JOIN)) {
    const comma = match.end + (join.index ?? 0)
    const ccEnd = comma + join[0].length
    if (leadingJoinEnd(context, sentence, match, matches, ccEnd, ceiling) < 0) continue
    return segmentsIn(context, match.end, comma).length <= LEADING_JOIN_WORD_LIMIT ? ccEnd : null
  }
  return -1
}

/**
 * Extend a leading match across a nearby comma-and clause. Distant
 * joins stay untouched so long scene clauses do not get swept away.
 * @param {Match[]} matches
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @returns {{ matches: Match[], trimRanges: Range[] }}
 */
function extendLeadingTrims(matches, sentence, context) {
  /** @type {Match[]} */
  const extended = []
  /** @type {Range[]} */
  const trimRanges = []
  for (const match of matches) {
    const end = leadingTrimEnd(context, sentence, match, matches)
    if (end === null) continue
    if (end > match.end) {
      extended.push({ ...match, end })
      trimRanges.push([match.start, end])
    } else extended.push(match)
  }
  return { matches: extended, trimRanges }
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
  emptiesOpaque,
  guardNames,
  guardValues,
  guardValuesFrom,
  guardsOf,
  hudCapped,
  insideRanges,
  extendCommaClauses,
  extendCoordinators,
  extendLeadingTrims,
  extendPostCommaTails,
  partialVerdict,
  piecesIn,
  quoteEndsPunctuation,
  removedBy,
  wholeCutRanges,
}
// biome-ignore lint/performance/noBarrelFile: this module is the public seam importers use; fallen-quote and quote-expansion helpers live in their own modules so each export has one home
export { fallenQuoteDecision } from './cut-scorch-fallen.js'
export { wholeSpan } from './cut-scorch-quote.js'

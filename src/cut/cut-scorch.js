// @ts-strict

// The scorch decision: per-sentence partial-versus-whole verdicts over
// the match context (scorch-match.js) and guard checks (scorch-guards.js).
/** @typedef {import('../core/types.js').Range} Range */
/** @typedef {import('../core/types.js').ReadonlyRange} ReadonlyRange */
/** @typedef {import('../core/types.js').Sentence} Sentence */
/** @typedef {import('../core/types.js').Settings} Settings */
/** @typedef {import('../core/types.js').ScorchDecision} ScorchDecision */
/** @typedef {import('../core/types.js').ScorchWhy} ScorchWhy */
/** @typedef {import('../core/types.js').Match} Match */
/** @typedef {import('../core/types.js').ScorchContext} ScorchContext */

import { core, coreSpan } from './cut-model.js'
import { lowercaseAfter, overlapsGuarded, trailingQuote } from './cut-text.js'
import {
  guardNames,
  guardsOf,
  partialVerdict,
  piecesIn,
  removedBy,
} from '../scorch/scorch-guards.js'
import { scorchContext } from '../scorch/scorch-match.js'
import { contains, mergeRanges, sentences, subtractRanges } from '../core/text.js'
const QUOTE_END_PUNCTUATION = /[.!?,…]/u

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
 * floors, and dangling checks apply to a quote on its own words. The
 * verb and comma-trim checks do not apply to this scope.
 * @param {ScorchContext} context
 * @param {Match[]} inSentence
 * @param {Range} range
 * @returns {string[]}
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
  return guardsOf(picked)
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
  const remainder = partialVerdict(sentence, context, removedMatches)
  // The remainder carries only its floors; see `fallenQuoteGuards` for
  // the quote-scope checks.
  const quoteGuards = fallen.map((range) => fallenQuoteGuards(context, inSentence, range))
  const matches = inSentence
  if (remainder.remainderFails) {
    const wholeRanges = wholeSpan(sentence, context, true, inSentence)
    const wholeStart = wholeRanges[0]?.[0] ?? sentence.start
    const wholeEnd = wholeRanges.at(-1)?.[1] ?? sentence.end
    // Mirror `scorchDecide`: a label inside an opaque block is a HUD field
    // key, so the row and its other values survive instead of the whole
    // fallback. Falling through keeps the fallen-quote decisions below
    // (quote gone, attribution kept) rather than a partial word cut that
    // would leave empty quotes inside the block.
    const cappedWhole = hudCapped(context, wholeStart, wholeEnd)
    if (!cappedWhole) {
      /** @type {Set<string>} */
      const picked = new Set(quoteGuards.flat())
      if (remainder.below) picked.add('below')
      if (remainder.dangling) picked.add('dangling')
      const guards = guardsOf(picked)
      const ranges = wholeCutRanges(context, wholeRanges, wholeStart, wholeEnd)
      return [{ whole: true, ranges, matches, guards }]
    }
  }
  const keptLabels = context.labels.filter(
    ([labelStart, labelEnd]) =>
      fallen.every(([start, end]) => labelEnd <= start || labelStart >= end) ||
      insideRanges(context.opaqueRanges, labelStart, labelEnd),
  )
  const cutLabels = mergeRanges([...keptLabels, ...context.guarded, ...context.tokenRanges])
  const decisions = fallen.map(([start, end], index) => ({
    whole: true,
    ranges: subtractRanges([/** @type {Range} */ ([start, end])], cutLabels),
    matches: inSentence.filter((match) => match.start >= start && match.end <= end),
    guards: /** @type {string[]} */ (quoteGuards[index]),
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
    })
  }
  return decisions
}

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
  }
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
 * @returns {Range[]}
 */
function multiQuoteRanges(ranges, sentence, quoteStart, quoteEnd) {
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
  if (sentence.start === quoteStart)
    out = out.map(
      ([rangeStart, rangeEnd]) =>
        /** @type {Range} */ ([rangeStart <= quoteStart ? quoteStart + 1 : rangeStart, rangeEnd]),
    )
  if (sentence.end === quoteEnd)
    out = out.map(
      ([rangeStart, rangeEnd]) =>
        /** @type {Range} */ ([rangeStart, rangeEnd >= quoteEnd ? quoteEnd - 1 : rangeEnd]),
    )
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
 * @returns {Range[]}
 */
function expandToQuote(text, sentence, quotes, span, matches) {
  /** @type {Range[]} */
  let ranges = [[span[0], span[1]]]
  for (const [quoteStart, quoteEnd] of quotes) {
    if (!(sentence.start < quoteEnd && quoteStart < sentence.end)) continue
    const wholeQuote = sentence.start === quoteStart && sentence.end === quoteEnd
    if (!wholeQuote && sentences(text.slice(quoteStart, quoteEnd)).length > 1) {
      ranges = multiQuoteRanges(ranges, sentence, quoteStart, quoteEnd)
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
    ? expandToQuote(context.masked, sentence, context.quotes, [wholeStart, wholeEnd], matches)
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
    })),
    verdict: contributors.some((entry) => entry.whole) ? 'whole' : 'partial',
    guards: guardsOf(picked),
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
 * @returns {Promise<{ ranges: Range[], whys: ScorchWhy[] }>}
 */
async function plan(text, settings, surface) {
  const context = await scorchContext(text, settings)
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

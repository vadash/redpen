// @ts-strict

/** @typedef {import('../core/types.js').Range} Range */
/** @typedef {import('../core/types.js').ReadonlyRange} ReadonlyRange */
/** @typedef {import('../core/types.js').Sentence} Sentence */
/** @typedef {import('../core/types.js').Match} Match */
/** @typedef {import('../core/types.js').ScorchContext} ScorchContext */

import { core, coreSpan } from './cut-span.js'
import { CLOSING_QUOTES, OPENING_QUOTES } from '../core/markup.js'
import { sentences } from '../core/text.js'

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
 * A first-sentence cut also takes the separator after it, or the break
 * stays stranded inside the quote.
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
  if (sentence.start === quoteStart) {
    const opener = text[quoteStart]
    const keepOpener = opener === '"' || OPENING_QUOTES.has(opener)
    out = out.map(([rangeStart, rangeEnd]) => {
      let end = rangeEnd
      while (end < quoteEnd && isSpace(text[end]) && !insideStatus(end)) end++
      return /** @type {Range} */ ([
        keepOpener && rangeStart <= quoteStart ? quoteStart + 1 : rangeStart,
        end,
      ])
    })
  }
  if (sentence.end === quoteEnd)
    out = out.map(([rangeStart, rangeEnd]) => {
      let start = rangeStart
      if (rangeEnd >= quoteEnd - 1)
        while (start > quoteStart + 1 && isSpace(text[start - 1]) && !insideStatus(start - 1))
          start--
      const closer = text[quoteEnd - 1] ?? ''
      const end =
        rangeEnd >= quoteEnd && (closer === '"' || CLOSING_QUOTES.has(closer))
          ? quoteEnd - 1
          : rangeEnd
      return /** @type {Range} */ ([start, end])
    })
  if (sentence.start < quoteStart && sentence.end > quoteStart) keepMark(quoteStart)
  if (sentence.start < quoteEnd && sentence.end > quoteEnd) keepMark(quoteEnd - 1)
  return out
}
/**
 * Widen only the ranges overlapping `[start, end]`, merging any that the quote bridges without swallowing disjoint ranges or intervening narration.
 * @param {Range[]} ranges
 * @param {number} start
 * @param {number} end
 * @returns {Range[]}
 */
function widenOverlapping(ranges, start, end) {
  /** @type {Range[]} */
  const out = []
  /** @type {Range | null} */
  let merged = null
  for (const [rangeStart, rangeEnd] of ranges) {
    if (rangeStart < end && start < rangeEnd) {
      if (!merged) {
        merged = [Math.min(rangeStart, start), Math.max(rangeEnd, end)]
        out.push(merged)
      } else {
        merged[0] = Math.min(merged[0], rangeStart)
        merged[1] = Math.max(merged[1], rangeEnd)
      }
    } else {
      out.push([rangeStart, rangeEnd])
    }
  }
  return out
}

/**
 * Span widened over its quotes. Multi-sentence quote keeps marks
 * for survivors: stopping sentence shifts inside, crossing sentence
 * keeps a 1-char island mark. Split at a boundary removes only
 * match-overlapping sub-ranges; rest is clean fused neighbour text.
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
    if (!ranges.some(([rStart, rEnd]) => rStart < quoteEnd && quoteStart < rEnd)) continue
    const wholeQuote = sentence.start === quoteStart && sentence.end === quoteEnd
    if (!wholeQuote && sentences(text.slice(quoteStart, quoteEnd)).length > 1) {
      ranges = multiQuoteRanges(ranges, sentence, quoteStart, quoteEnd, text, statuses)
      continue
    }
    const [start, end] = emphasisedQuote(text, quoteStart, quoteEnd)
    ranges = widenOverlapping(ranges, start, end)
  }
  const kept = ranges.filter(([start, end]) => start < end)
  if (!matches || kept.length < 2) return kept
  const overlapping = kept.filter(([start, end]) =>
    matches.some((match) => match.start < end && start < match.end),
  )
  return overlapping.length > 0 ? overlapping : kept
}

/**
 * Ranges a fallback whole cut removes: the shared core range, then
 * the quote when the cut falls inside one (otherwise kept sentences
 * of that quote inherit a dangling quote mark), then a trailing
 * newline when the cut starts a line.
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

export { expandToQuote, wholeSpan }

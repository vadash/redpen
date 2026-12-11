// @ts-strict

// Shared gap scanners for the cut lanes: quote/tag gap scanning,
// guarded-overlap checks, and lowercase-after-quote lookups.
/** @typedef {import('../core/types.js').Range} Range */

import { CLOSING_QUOTES, openTagEnd } from '../core/markup.js'
import { overlaps } from '../core/text.js'

const TAG_START = /^<\/?[A-Za-z]/u
const TAG_NAME = /^<\/?[A-Za-z][A-Za-z0-9:_-]*/u
const LOWERCASE_LETTER = /^\p{Ll}/u

/**
 * @param {string} text
 * @param {number} from
 * @returns {number}
 */
function tagTokenEnd(text, from) {
  if (text[from] !== '<') return -1
  // The markup scanner's attribute-aware end: a `>` inside a quoted
  // attribute value does not close the tag. `openTagEnd` starts just
  // after the tag name, so measure the name first.
  const name = TAG_NAME.exec(text.slice(from))
  if (!name) return -1
  const end = openTagEnd(text, from + name[0].length)
  if (end < 0 || !TAG_START.test(text.slice(from, end))) return -1
  return end
}

/**
 * Index of the closing quote at the end of `[start, end)`, skipping trailing
 * spaces, emphasis markers and HTML tags, or -1 when there is none.
 * @param {string} text
 * @param {number} start
 * @param {number} end
 * @returns {number}
 */
function trailingQuote(text, start, end) {
  let last = end - 1
  while (last > start) {
    const char = text[last]
    if (char === ' ' || char === '\t' || char === '*' || char === '_') last--
    else if (char === '>') {
      const lt = text.lastIndexOf('<', last)
      if (lt < start || tagTokenEnd(text, lt) !== last + 1) break
      last = lt - 1
    } else break
  }
  return text[last] === '"' || CLOSING_QUOTES.has(text[last]) ? last : -1
}

/**
 * Which optional characters count as gap.
 * @typedef {{ newline?: boolean, punctuation?: boolean, carriageReturn?: boolean }} GapOptions
 */
/**
 * Whether `char` counts as gap only under an option: a line feed
 * under `newline`, a carriage return under `carriageReturn`, or a
 * clause separator punctuation under `punctuation`.
 * @param {string} char
 * @param {GapOptions} [gap]
 * @returns {boolean}
 */
function optionalGapChar(
  char,
  { newline = false, punctuation = false, carriageReturn = false } = {},
) {
  return (
    (newline && char === '\n') ||
    (carriageReturn && char === '\r') ||
    (punctuation && (char === ',' || char === ';' || char === ':'))
  )
}

/**
 * Advance past spaces, emphasis markers and HTML tags starting at
 * `from`, reporting whether a space or tab occurred in the gap.
 * A line feed counts as gap only when `newline` holds, a carriage
 * return only when `carriageReturn` holds. Separator punctuation
 * (`, `;`, `:`) counts only when `punctuation` holds, for the
 * clause separators a head cut leaves behind.
 * @param {string} text
 * @param {number} from
 * @param {GapOptions} [gap]
 * @returns {{ at: number, spaced: boolean }}
 */
function skipGap(text, from, gap = {}) {
  const { newline = false, punctuation = false, carriageReturn = false } = gap
  let at = from
  let spaced = false
  while (at < text.length) {
    const char = text[at]
    if (char === ' ' || char === '\t') {
      spaced = true
      at++
      continue
    }
    if (optionalGapChar(char, { newline, punctuation, carriageReturn })) {
      at++
      continue
    }
    if (char === '*' || char === '_') {
      at++
      continue
    }
    if (char !== '<') break
    const after = tagTokenEnd(text, at)
    if (after < 0) break
    at = after
  }
  return { at, spaced }
}

/**
 * Index of the first lowercase letter at or after `from`, skipping
 * spaces, emphasis markers and HTML tags, or -1 when the next kept
 * character is anything else. `spaced` also requires a space or tab
 * somewhere in the gap; `newline` skips line feeds as well;
 * `carriageReturn` skips carriage returns; `punctuation` skips
 * separator punctuation (`, `;`, `:`) in the gap. A letter inside
 * one of `ranges` is removed text, not kept text, so it never
 * counts.
 * @param {string} text
 * @param {number} from
 * @param {{ spaced?: boolean, newline?: boolean, punctuation?: boolean, carriageReturn?: boolean, ranges?: Range[] }} [options]
 * @returns {number}
 */
function lowercaseAfter(
  text,
  from,
  {
    spaced = false,
    newline = false,
    punctuation = false,
    carriageReturn = false,
    ranges = [],
  } = {},
) {
  const { at, spaced: seenSpace } = skipGap(text, from, { newline, punctuation, carriageReturn })
  if (spaced && !seenSpace) return -1
  if (!LOWERCASE_LETTER.test(text[at] ?? '')) return -1
  return ranges.some(([start, end]) => at >= start && at < end) ? -1 : at
}

/**
 * Whether any of `ranges` overlaps a guarded range (markup, quotes, or
 * protected spans a decision must never touch).
 * @param {Range[]} ranges
 * @param {ReadonlyArray<readonly [number, number]>} guarded
 * @returns {boolean}
 */
function overlapsGuarded(ranges, guarded) {
  return ranges.some(([start, end]) => guarded.some(([from, to]) => overlaps(start, end, from, to)))
}

export { lowercaseAfter, overlapsGuarded, trailingQuote }

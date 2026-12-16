// @ts-strict

// Shared gap scanners for the cut lanes: quote/tag gap scanning,
// guarded-overlap checks, and lowercase-after-quote lookups.
/** @typedef {import('../core/types.js').Lane} Lane */
/** @typedef {import('../core/types.js').Range} Range */
/** @typedef {import('../core/types.js').ReadonlyRange} ReadonlyRange */
/** @typedef {import('../core/types.js').GapOptions} GapOptions */

import { CLOSING_QUOTES, openTagEnd } from '../core/markup.js'
import { overlaps } from '../core/text.js'

const TAG_START = /^<\/?[A-Za-z]/u
const TAG_NAME = /^<\/?[A-Za-z][A-Za-z0-9:_-]*/u
const LOWERCASE_LETTER = /^\p{Ll}/u
const GAP_PUNCTUATION = new Set([',', ';', ':', '.', '…', '—', '–'])

/**
 * Use the attribute-aware scanner end so a `>` inside a quoted attribute value does not close the tag. `openTagEnd` starts after the tag name, so measure the name first.
 * @param {string} text
 * @param {number} from
 * @returns {number}
 */
function tagTokenEnd(text, from) {
  if (text[from] !== '<') return -1
  const name = TAG_NAME.exec(text.slice(from))
  if (!name) return -1
  const end = openTagEnd(text, from + name[0].length)
  if (end < 0 || !TAG_START.test(text.slice(from, end))) return -1
  return end
}

/**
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
 * A head cut can leave any of these between the seam and the next kept word; all are scrub debris, not kept prose.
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
    (punctuation && GAP_PUNCTUATION.has(char))
  )
}

/**
 * A line feed counts as gap only under `newline`, a carriage return only under `carriageReturn`, and separator punctuation only under `punctuation`, for separators a head cut leaves behind.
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
 * Find the first lowercase letter at or after `from`, skipping spaces, emphasis markers, and HTML tags, or -1 when the next kept character is anything else. A letter inside `ranges` is removed text, not kept text, so it never counts.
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
 * @param {Range[]} ranges
 * @param {ReadonlyArray<readonly [number, number]>} guarded
 * @returns {boolean}
 */
function overlapsGuarded(ranges, guarded) {
  return ranges.some(([start, end]) => guarded.some(([from, to]) => overlaps(start, end, from, to)))
}

/**
 * Whether `[start, end)` touches any protected lane range (guarded, opaque, label, token, status, and optionally dialogue quotes/chat bodies).
 * @param {Lane} lane
 * @param {number} start
 * @param {number} end
 * @param {{ quotes?: boolean }} [options]
 * @returns {boolean}
 */
function touchesProtected(lane, start, end, { quotes = true } = {}) {
  /** @param {ReadonlyRange} range */
  const hit = ([a, b]) => overlaps(start, end, a, b)
  return (
    lane.guarded.some(hit) ||
    lane.opaqueRanges.some(hit) ||
    lane.labels.some(hit) ||
    lane.tokenRanges.some(hit) ||
    lane.statuses.some(hit) ||
    (quotes && (lane.quotes.some(hit) || lane.chatBodies.some(hit)))
  )
}

export { lowercaseAfter, overlapsGuarded, tagTokenEnd, touchesProtected, trailingQuote }

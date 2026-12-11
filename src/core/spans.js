// @ts-strict

// Coordinate translation between lane views of one reply: a body sliced
// out of narration, a remainder with one span removed, and the
// post-model text with dropped ranges removed. Each translation owns
// its end rule here, so call sites pass spans instead of arithmetic.
/** @typedef {import('./types.js').Range} Range */
/** @typedef {import('./types.js').Span} Span */
/**
 * @typedef {Object} KeptSegment
 * @property {number} origStart
 * @property {number} interStart
 * @property {number} interEnd
 */

import { mergeRanges } from './text.js'

/**
 * `span` rebased by `offset`: a body-relative span in the coordinates of
 * the text the body was sliced from.
 * @param {Span} span
 * @param {number} offset
 * @returns {Span}
 */
function offsetSpan(span, offset) {
  return { start: span.start + offset, end: span.end + offset }
}

/**
 * Span in remainder coordinates (a body with `[gapStart, gapEnd)` removed)
 * back in body coordinates, or null when the span straddles the gap joint
 * or starts before the gap ends, because either shape would swallow the
 * gap itself.
 * @param {Span} span
 * @param {number} gapStart
 * @param {number} gapEnd
 * @returns {Span | null}
 */
function restoreSpan(span, gapStart, gapEnd) {
  const gap = gapEnd - gapStart
  /** @param {number} at */
  const toBody = (at) => (at < gapStart ? at : at + gap)
  const straddles = span.start < gapStart && span.end > gapStart
  const restored = { start: toBody(span.start), end: toBody(span.end) }
  if (straddles || restored.start < gapEnd || restored.end <= restored.start) return null
  return restored
}

/**
 * Index of original position `at` in the text with `dropped` removed.
 * Removal keeps markup bytes inside a range, so only dropped ranges
 * ending at or before `at` shift it.
 * @param {Range[]} dropped
 * @param {number} at
 * @returns {number}
 */
function shiftedIndex(dropped, at) {
  let shift = 0
  for (const [from, to] of dropped) if (to <= at) shift += to - from
  return at - shift
}

/**
 * Ranges indexing the text with `dropped` removed, back in original
 * coordinates. Removal holds markup bytes in place even inside a
 * dropped range, so kept segments follow the ranges actually dropped.
 * Range ends map inclusively, so an end on a segment joint stays with
 * the segment it closes.
 * @param {string} text
 * @param {Range[]} dropped
 * @param {Range[]} intermediateRanges
 * @returns {Range[]}
 */
function mapSpans(text, dropped, intermediateRanges) {
  if (intermediateRanges.length === 0) return []
  if (dropped.length === 0) return mergeRanges(intermediateRanges)
  /** @type {KeptSegment[]} */
  const segments = []
  let origAt = 0
  let interAt = 0
  for (const [start, end] of dropped) {
    if (start > origAt)
      segments.push({
        origStart: origAt,
        interStart: interAt,
        interEnd: interAt + (start - origAt),
      })
    interAt += start - origAt
    origAt = end
  }
  if (origAt < text.length)
    segments.push({
      origStart: origAt,
      interStart: interAt,
      interEnd: interAt + (text.length - origAt),
    })
  /**
   * @param {number} at
   * @param {boolean} inclusive
   * @returns {number}
   */
  const mapAt = (at, inclusive) => {
    for (const segment of segments) {
      if (inclusive ? at <= segment.interEnd : at < segment.interEnd)
        return segment.origStart + (at - segment.interStart)
    }
    return text.length
  }
  return mergeRanges(
    intermediateRanges.map(
      ([start, end]) => /** @type {Range} */ ([mapAt(start, false), mapAt(end, true)]),
    ),
  )
}

/**
 * Slicer for ranges indexing the text with `dropped` removed: slices the
 * original text, so casing a removal in the intermediate text cannot
 * change the hit text.
 * @param {string} text
 * @param {Range[]} dropped
 * @returns {(start: number, end: number) => string}
 */
function originalSurface(text, dropped) {
  return (start, end) => {
    const [mapped] = mapSpans(text, dropped, /** @type {Range[]} */ ([[start, end]]))
    return mapped ? text.slice(mapped[0], mapped[1]) : ''
  }
}

export { mapSpans, offsetSpan, originalSurface, restoreSpan, shiftedIndex }

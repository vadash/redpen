// @ts-strict

// Span geometry for the cut lanes: spans rebased between body and
// remainder coordinates, and the range a whole-sentence cut removes.
/** @typedef {import('../core/types.js').Sentence} Sentence */
/** @typedef {import('../core/types.js').Span} Span */
/** @typedef {import('../core/types.js').Core} Core */

import { CLOSING_QUOTES, OPENING_QUOTES } from '../core/markup.js'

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

const IS_SPACE = /\s/u
const MARKUP = new Set(['*', '_', '"', ...OPENING_QUOTES, ...CLOSING_QUOTES])

/**
 * @param {string} text
 * @param {Sentence} sentence
 * @returns {Core}
 */
function core(text, sentence) {
  const edge = (char) => MARKUP.has(char) || IS_SPACE.test(char)
  let { start, end } = sentence
  while (start < end && edge(text[start])) start++
  while (end > start && edge(text[end - 1])) end--
  return { start, end, lead: start - sentence.start, trail: sentence.end - end }
}

/**
 * Whether index `at` lies inside a sorted stop range (guarded or markup
 * tokens). Masked text blanks those ranges to spaces, so a whitespace
 * walk that ignores them steps into another lane's territory: one byte
 * into a blanked closing tag, or across a whole blanked quote.
 * @param {ReadonlyArray<readonly [number, number]>} stops
 * @param {number} at
 * @returns {boolean}
 */
function blockedAt(stops, at) {
  for (const [start, end] of stops) {
    if (at < start) return false
    if (at < end) return true
  }
  return false
}

/**
 * @param {string} text
 * @param {number} at
 * @param {ReadonlyArray<readonly [number, number]>} stops
 * @returns {number}
 */
function extendRight(text, at, stops) {
  let to = at
  while (text[to] === ' ' && !blockedAt(stops, to)) to++
  return to
}

/**
 * @param {string} text
 * @param {number} at
 * @param {ReadonlyArray<readonly [number, number]>} stops
 * @returns {number}
 */
function extendLeft(text, at, stops) {
  let from = at
  while (from > 0 && text[from - 1] === ' ' && !blockedAt(stops, from - 1)) from--
  return from
}

/**
 * Base range a whole-sentence cut removes: the full sentence when the
 * emphasis trimmed from both edges is balanced, otherwise the core
 * plus the one adjacent space on the unbalanced side. Lane-specific
 * additions build on this range: the model lane eats its space runs
 * around it, and the scorch lane takes the quote and trailing newline.
 * @param {string} text
 * @param {Sentence} sentence
 * @param {Core} inner
 * @param {ReadonlyArray<readonly [number, number]>} [stops]
 * @returns {Span}
 */
function coreSpan(text, sentence, inner, stops = []) {
  const balanced = inner.lead === inner.trail
  // An edge marker balancing an unmatched marker inside the core
  // belongs to this cut (`She *let out a breath.*`): eating the core
  // alone would strand it. An edge marker with no interior partner
  // closes an emphasis span over neighbouring sentences and stays.
  const interior = text.slice(inner.start, inner.end)
  /** @param {string} edge */
  const balancesInterior = (edge) =>
    ['*', '_'].some((marker) => edge.includes(marker) && interior.split(marker).length % 2 === 0)
  const eatsLead =
    balanced || (inner.lead > 0 && balancesInterior(text.slice(sentence.start, inner.start)))
  const eatsTrail =
    balanced || (inner.trail > 0 && balancesInterior(text.slice(inner.end, sentence.end)))
  let start = eatsLead ? sentence.start : inner.start
  let end = eatsTrail ? sentence.end : inner.end
  if (!balanced && inner.lead && !inner.trail && text[end] === ' ' && !blockedAt(stops, end)) end++
  if (
    !balanced &&
    inner.trail &&
    !inner.lead &&
    text[start - 1] === ' ' &&
    !blockedAt(stops, start - 1)
  )
    start--
  return { start, end }
}

/**
 * @param {string} text
 * @param {Sentence} sentence
 * @param {Core} inner
 * @param {ReadonlyArray<readonly [number, number]>} [stops]
 * @returns {Span}
 */
function sentenceRange(text, sentence, inner, stops = []) {
  let { start, end } = coreSpan(text, sentence, inner, stops)
  const balanced = inner.lead === inner.trail
  if (!balanced && inner.lead && !inner.trail) {
    end = extendRight(text, end, stops)
    return { start, end }
  }
  const space = extendRight(text, end, stops)
  if (
    space > end &&
    text[space] !== undefined &&
    text[space] !== '\n' &&
    !(inner.trail && !balanced)
  )
    return { start, end: space }
  start = extendLeft(text, start, stops)
  return { start, end }
}

/**
 * @param {string} text
 * @param {number} start
 * @param {number} end
 * @param {ReadonlyArray<readonly [number, number]>} [stops]
 * @returns {Span}
 */
function tailRange(text, start, end, stops = []) {
  return { start: extendLeft(text, start, stops), end }
}

/**
 * @param {string} text
 * @param {number} start
 * @param {number} end
 * @param {ReadonlyArray<readonly [number, number]>} [stops]
 * @returns {Span}
 */
function headRange(text, start, end, stops = []) {
  return { start, end: extendRight(text, end, stops) }
}

export { core, coreSpan, headRange, offsetSpan, restoreSpan, sentenceRange, tailRange }

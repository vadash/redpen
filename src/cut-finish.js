// @ts-strict

// The finishing pass: capitalise what a cut orphaned, map scorch spans
// back to original coordinates, and run the one cleanup order.
/**
 * @typedef {[number, number]} Range
 * @typedef {Object} KeptSegment
 * @property {number} origStart
 * @property {number} interStart
 * @property {number} interEnd
 */

import { clean, lowercaseAfter, tidy, trailingQuote } from './cut-text.js'
import { pruneEmptyTags } from './markup.js'
import { mergeRanges } from './text.js'

/**
 * Index of the lowercase letter orphaned by removing a range that ends
 * in a closing quote, or -1 when the range leaves no such attribution.
 * Emphasis markers and HTML tags may sit between the quote and the
 * attribution (`*"..."* she`, `<em>"..."</em> she`); skip them, but a
 * space or tab somewhere in the gap is still required.
 * @param {string} text
 * @param {Range[]} ranges
 * @param {number} start
 * @param {number} end
 * @returns {number}
 */
function attributionLetter(text, ranges, start, end) {
  const quote = trailingQuote(text, start, end)
  if (quote < 0) return -1
  return lowercaseAfter(text, quote + 1, { spaced: true, ranges })
}

/**
 * `out` with the letter at original index `letterAt` uppercased.
 * Removal keeps markup bytes inside a range, so only the dropped
 * ranges before the letter shift its index in `out`.
 * @param {string} out
 * @param {Range[]} dropped
 * @param {number} letterAt
 * @returns {string}
 */
function uppercaseShifted(out, dropped, letterAt) {
  let shift = 0
  for (const [from, to] of dropped) if (to <= letterAt) shift += to - from
  const at = letterAt - shift
  return out.slice(0, at) + out[at].toUpperCase() + out.slice(at + 1)
}

/**
 * A removed quote can orphan its lowercase attribution: capitalise that
 * letter so the kept sentence still reads as a sentence.
 * Removal keeps markup bytes inside a range, so only its dropped
 * ranges shift later indices in `out`.
 * @param {string} text
 * @param {Range[]} ranges
 * @param {{ text: string, dropped: Range[] }} removal
 * @returns {string}
 */
function capitaliseAttributions(text, ranges, removal) {
  let out = removal.text
  for (const [start, end] of [...ranges].reverse()) {
    const letterAt = attributionLetter(text, ranges, start, end)
    if (letterAt < 0) continue
    out = uppercaseShifted(out, removal.dropped, letterAt)
  }
  return out
}

/**
 * Index of the lowercase letter that starts the kept text after a head
 * cut, skipping spaces, emphasis markers and tags, or -1 when the kept
 * text starts with anything else.
 * @param {string} text
 * @param {Range[]} ranges
 * @param {number} end
 * @returns {number}
 */
function headStartLetter(text, ranges, end) {
  return lowercaseAfter(text, end, { newline: true, ranges })
}

/**
 * A head cut removes the capitalised opener of its clause, so capitalise
 * the lowercase letter that now starts the kept sentence. As in
 * capitaliseAttributions, only the dropped ranges shift later indices
 * in `out`.
 * @param {string} text
 * @param {Range[]} heads
 * @param {Range[]} ranges
 * @param {{ text: string, dropped: Range[] }} removal
 * @returns {string}
 */
function capitaliseHeads(text, heads, ranges, removal) {
  if (heads.length === 0) return removal.text
  let out = removal.text
  for (const [, end] of [...heads].reverse()) {
    const letterAt = headStartLetter(text, ranges, end)
    if (letterAt < 0) continue
    out = uppercaseShifted(out, removal.dropped, letterAt)
  }
  return out
}

/**
 * Scorch ranges index the post-model text, so map each one back through the
 * characters the model lane kept. Removal holds markup bytes in place even
 * inside a model range, so kept segments follow the ranges it actually dropped.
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
   * @returns {number}
   */
  const startOf = (at) => {
    for (const segment of segments) {
      if (at < segment.interEnd) return segment.origStart + (at - segment.interStart)
    }
    return text.length
  }
  /**
   * @param {number} at
   * @returns {number}
   */
  const endOf = (at) => {
    for (const segment of segments) {
      if (at <= segment.interEnd) return segment.origStart + (at - segment.interStart)
    }
    return text.length
  }
  return mergeRanges(
    intermediateRanges.map(([start, end]) => /** @type {Range} */ ([startOf(start), endOf(end)])),
  )
}

/**
 * The one cleanup order every cut remnant passes through: prune the
 * tags the cuts emptied, scrub quotes and spacing, prune again in
 * case scrubbing emptied a tag, then tidy line ends. Both lanes feed
 * this sequence once, so neither lane leaves its own spacing behind.
 * @param {string} text
 * @param {string | string[]} opaqueTags
 * @returns {string}
 */
function cleanup(text, opaqueTags) {
  const pruned = pruneEmptyTags(text, { opaqueTags })
  return tidy(pruneEmptyTags(clean(pruned, opaqueTags), { opaqueTags }))
}

export { capitaliseAttributions, capitaliseHeads, cleanup, mapSpans }

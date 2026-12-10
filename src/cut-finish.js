// @ts-strict

// The finishing pass: capitalise what a cut orphaned, map scorch spans
// back to original coordinates, and run the one cleanup order.
/** @typedef {import('./types.js').Range} Range */
/**
 * @typedef {Object} KeptSegment
 * @property {number} origStart
 * @property {number} interStart
 * @property {number} interEnd
 */

import { clean, lowercaseAfter, tidy, trailingQuote } from './cut-text.js'
import { openTagEnd, pruneEmptyTags } from './markup.js'
import { mergeRanges } from './text.js'
const TAG_TOKEN = /^<\/?[A-Za-z]/u
const LOWERCASE_LETTER = /^\p{Ll}/u

/**
 * `out` with the letter at original index `letterAt` uppercased. Removal keeps markup bytes inside a range, so only the dropped ranges before the letter shift its index in `out`.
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
 * Uppercase the orphaned lowercase letter each removed range leaves behind, as found by `letterOf`.
 * @param {Range[]} ranges
 * @param {{ text: string, dropped: Range[] }} removal
 * @param {(start: number, end: number) => number} letterOf
 * @returns {string}
 */
function capitalise(ranges, removal, letterOf) {
  let out = removal.text
  for (const [start, end] of [...ranges].reverse()) {
    const letterAt = letterOf(start, end)
    if (letterAt >= 0) out = uppercaseShifted(out, removal.dropped, letterAt)
  }
  return out
}

/**
 * A removed quote can orphan its lowercase attribution (`"..." she`): capitalise that letter so the kept sentence still reads as a sentence. Emphasis markers and HTML tags may sit between the quote and the attribution, but a space or tab in the gap is still required.
 * @param {string} text
 * @param {Range[]} ranges
 * @param {{ text: string, dropped: Range[] }} removal
 * @returns {string}
 */
function capitaliseAttributions(text, ranges, removal) {
  return capitalise(ranges, removal, (start, end) => {
    const quote = trailingQuote(text, start, end)
    return quote < 0 ? -1 : lowercaseAfter(text, quote + 1, { spaced: true, ranges })
  })
}

/**
 * A head cut removes the capitalised opener of its clause, so capitalise the lowercase letter that now starts the kept sentence.
 * @param {string} text
 * @param {Range[]} heads
 * @param {Range[]} ranges
 * @param {{ text: string, dropped: Range[] }} removal
 * @returns {string}
 */
function capitaliseHeads(text, heads, ranges, removal) {
  if (heads.length === 0) return removal.text
  return capitalise(heads, removal, (_start, end) =>
    lowercaseAfter(text, end, { newline: true, ranges }),
  )
}
/**
 * End of the HTML tag token starting at `at`, or -1.
 * @param {string} text
 * @param {number} at
 * @returns {number}
 */
function tagEndAt(text, at) {
  if (text[at] !== '<') return -1
  const end = openTagEnd(text, at + 1)
  if (end < 0 || !TAG_TOKEN.test(text.slice(at, end))) return -1
  return end
}

/**
 * Whether `start` opens a sentence or quote: only start-of-string,
 * whitespace, emphasis or an opening quote precede it, ending at a
 * sentence terminator, a line break, or the string start. A tag never
 * qualifies: HUD content after `<sola_hud>` keeps its casing.
 * @param {string} text
 * @param {number} start
 * @returns {boolean}
 */
function isSentenceOpening(text, start) {
  let i = start - 1
  while (i >= 0) {
    const char = text[i]
    if (
      char === ' ' ||
      char === '\t' ||
      char === '*' ||
      char === '_' ||
      char === '"' ||
      char === '“' ||
      char === '«'
    ) {
      i--
      continue
    }
    break
  }
  if (i < 0) return true
  const char = text[i]
  return (
    char === '\n' ||
    char === '.' ||
    char === '!' ||
    char === '?' ||
    char === '…' ||
    char === '”' ||
    char === '’' ||
    char === '»'
  )
}

/**
 * Index of the first lowercase letter at or after `from`, skipping the
 * punctuation and markup a head cut leaves behind (`, you…`, `"she…`),
 * or -1 when the next kept character is anything else.
 * @param {string} text
 * @param {number} from
 * @param {Range[]} ranges
 * @returns {number}
 */
function leadingLowercase(text, from, ranges) {
  let i = from
  while (i < text.length) {
    const char = text[i]
    if (
      char === ' ' ||
      char === '\t' ||
      char === '\n' ||
      char === '\r' ||
      char === ',' ||
      char === ';' ||
      char === ':' ||
      char === '*' ||
      char === '_'
    ) {
      i++
      continue
    }
    if (char === '<') {
      const end = tagEndAt(text, i)
      if (end > 0) {
        i = end
        continue
      }
    }
    break
  }
  if (i >= text.length || !LOWERCASE_LETTER.test(text[i] ?? '')) return -1
  return ranges.some(([start, end]) => i >= start && i < end) ? -1 : i
}

/**
 * A scorch cut at a sentence or quote opening can orphan its lowercase
 * opener (`"No no no, you…"` keeps `"you…"` after cleanup strips the
 * comma): capitalise that letter, mirroring `capitaliseHeads`.
 * Mid-sentence cuts never qualify.
 * @param {string} text
 * @param {Range[]} ranges
 * @param {{ text: string, dropped: Range[] }} removal
 * @returns {string}
 */
function capitaliseScorchHeads(text, ranges, removal) {
  return capitalise(ranges, removal, (start, end) =>
    isSentenceOpening(text, start) ? leadingLowercase(text, end, ranges) : -1,
  )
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

export { capitaliseAttributions, capitaliseHeads, capitaliseScorchHeads, cleanup, mapSpans }

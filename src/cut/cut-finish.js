// @ts-strict

// The finishing pass: capitalise what a cut orphaned and run the one
// cleanup order. Span mapping between lane views lives in spans.js.
/** @typedef {import('../core/types.js').Range} Range */

import { clean, lowercaseAfter, tidy, trailingQuote } from './cut-text.js'
import { pruneEmptyTags } from '../core/markup.js'
import { shiftedIndex } from '../core/spans.js'

/**
 * `out` with the letter at original index `letterAt` uppercased. Removal keeps markup bytes inside a range, so only the dropped ranges before the letter shift its index in `out`.
 * @param {string} out
 * @param {Range[]} dropped
 * @param {number} letterAt
 * @returns {string}
 */
function uppercaseShifted(out, dropped, letterAt) {
  const at = shiftedIndex(dropped, letterAt)
  const upper = (out[at] ?? '').toUpperCase()
  // Some letters uppercase to more than one character (ß -> SS, ﬁ -> FI).
  // Splicing that in would grow `out` by a character and shift every later
  // offset, breaking the coordinate invariant the span mapping relies on,
  // so only a 1:1 uppercase is applied and the letter keeps its casing.
  if (upper.length !== 1) return out
  return out.slice(0, at) + upper + out.slice(at + 1)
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
  return capitalise(heads, removal, (_start, end) =>
    lowercaseAfter(text, end, { newline: true, ranges }),
  )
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
    isSentenceOpening(text, start)
      ? lowercaseAfter(text, end, {
          newline: true,
          carriageReturn: true,
          punctuation: true,
          ranges,
        })
      : -1,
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

export { capitaliseAttributions, capitaliseHeads, capitaliseScorchHeads, cleanup }

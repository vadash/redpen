// @ts-strict

// Capitalisation of what a cut orphaned: the live full-text passes
// (attributions, heads, scorch heads) and the slice-text opener the
// remainder preview capitalises through the same primitives.
/** @typedef {import('../core/types.js').Range} Range */

import { lowercaseAfter, trailingQuote } from './cut-text.js'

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
 * `out` with the letter at `at` uppercased when the uppercase is 1:1.
 * @param {string} out
 * @param {number} at
 * @returns {string}
 */
function uppercaseAt(out, at) {
  const upper = (out[at] ?? '').toUpperCase()
  // Some letters uppercase to more than one character (ß -> SS, ﬁ -> FI).
  // Splicing that in would grow `out` by a character and shift every later
  // offset, breaking the coordinate invariant the span mapping relies on,
  // so only a 1:1 uppercase is applied and the letter keeps its casing.
  if (upper.length !== 1) return out
  return out.slice(0, at) + upper + out.slice(at + 1)
}

/**
 * `out` with the letter at original index `letterAt` uppercased. Removal keeps markup bytes inside a range, so only the dropped ranges before the letter shift its index in `out`.
 * @param {string} out
 * @param {Range[]} dropped
 * @param {number} letterAt
 * @returns {string}
 */
function uppercaseShifted(out, dropped, letterAt) {
  return uppercaseAt(out, shiftedIndex(dropped, letterAt))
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

/** Words that continue a kept clause after a removed quote, never open one. */
const CONTINUATION_WORDS = new Set([
  'and',
  'but',
  'or',
  'nor',
  'yet',
  'so',
  'then',
  'while',
  'when',
  'as',
  'after',
  'before',
  'until',
  'because',
])

/**
 * Whether the bare lowercase word `bare` continues a kept clause after
 * a removed quote (a continuation word or a `-ly` adverb), so it never
 * opens a sentence.
 * @param {string} bare
 * @returns {boolean}
 */
function continuesClause(bare) {
  return CONTINUATION_WORDS.has(bare) || bare.endsWith('ly')
}

const LABEL_TERMINATOR = /[.!?…]/u
const WORD_LETTERS = /^\p{L}+/u
const LOWERCASE_LETTER = /\p{Ll}/u

/**
 * Whether the removed range at `at` opened a sentence (or a HUD label
 * row): walking back over spaces, emphasis, opening quotes, and tags
 * reaches the string start, a sentence terminator, or a label colon.
 * A mid-sentence quote (`She whispered, "...," and bolted.`) reaches a
 * comma instead, and its following word continues the kept clause.
 * @param {string} text
 * @param {number} at
 * @returns {boolean}
 */
function quoteOpensSentence(text, at) {
  let i = at - 1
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
    if (char === '>') {
      const open = text.lastIndexOf('<', i)
      if (open < 0) break
      i = open - 1
      continue
    }
    break
  }
  if (i < 0) return true
  const char = text[i]
  if (char === '\n' || char === '.' || char === '!' || char === '?' || char === '…') return true
  if (char !== ':') return false
  const lineStart = Math.max(text.lastIndexOf('\n', i - 1), text.lastIndexOf('>', i - 1)) + 1
  const label = text.slice(lineStart, i).trim()
  return label.length > 0 && label.length <= 40 && !LABEL_TERMINATOR.test(label)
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
    // A conjunction or adverb after the quote continues the kept clause
    // (`She whispered, and bolted.`), never a new sentence opener.
    const quote = trailingQuote(text, start, end)
    if (quote < 0 || !quoteOpensSentence(text, start)) return -1
    const letter = lowercaseAfter(text, quote + 1, { spaced: true, ranges })
    if (letter < 0) return -1
    const bare = (WORD_LETTERS.exec(text.slice(letter))?.[0] ?? '').toLowerCase()
    return continuesClause(bare) ? -1 : letter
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
  return capitalise(heads, removal, (start, end) =>
    // A head cut after a quote (`"Wait," her jaw clenched, she walked.`)
    // leaves a continuation of the opening sentence, not a new one:
    // capitalising it would fake a sentence break at the seam.
    isSentenceOpening(text, start) ? lowercaseAfter(text, end, { newline: true, ranges }) : -1,
  )
}

/** Inline formatting tags a sentence opening may sit inside (`"<em>…`). */
const INLINE_FORMATTING_TAGS = new Set([
  'a',
  'b',
  'em',
  'i',
  'mark',
  's',
  'small',
  'strong',
  'sub',
  'sup',
  'u',
])
const INLINE_TAG_NAME = /^<\/?([a-z][\w-]*)/iu

/**
 * Whether `start` opens a sentence or quote: only start-of-string,
 * whitespace, emphasis, an opening quote, or inline formatting tags
 * precede it, ending at a sentence terminator, a line break, or the
 * string start. Other tags never qualify: HUD content after
 * `<sola_hud>` keeps its casing.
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
    if (char === '>') {
      const open = text.lastIndexOf('<', i)
      const name =
        open >= 0 ? INLINE_TAG_NAME.exec(text.slice(open, i + 1))?.[1]?.toLowerCase() : undefined
      if (!name || !INLINE_FORMATTING_TAGS.has(name)) break
      i = open - 1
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
 * comma): capitalise that letter, as in `capitaliseHeads`.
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
 * Capitalise a survivor slice's opening letter: skip spaces, emphasis
 * markers and opening quotes, then uppercase the first lowercase letter
 * when the uppercase is 1:1. With `attribution`, a word that continues
 * the kept clause stays lowercase. Slice text has markup stripped
 * already, so its coordinates are the slice's own.
 * @param {string} text
 * @param {{ attribution?: boolean }} [options]
 * @returns {string}
 */
function capitaliseSliceOpening(text, { attribution = false } = {}) {
  let at = 0
  while (at < text.length) {
    const char = text.at(at)
    if (char === undefined || !' \t\n*_"“«'.includes(char)) break
    at++
  }
  const char = text.at(at)
  if (char === undefined || !LOWERCASE_LETTER.test(char)) return text
  if (attribution) {
    const bare = (WORD_LETTERS.exec(text.slice(at))?.[0] ?? '').toLowerCase()
    if (continuesClause(bare)) return text
  }
  return uppercaseAt(text, at)
}

export {
  INLINE_FORMATTING_TAGS,
  capitaliseAttributions,
  capitaliseHeads,
  capitaliseScorchHeads,
  capitaliseSliceOpening,
  isSentenceOpening,
  quoteOpensSentence,
  shiftedIndex,
}

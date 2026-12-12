// @ts-strict

// Capitalisation of what a cut orphaned: the live full-text passes
// (attributions, heads, scorch heads) and the slice-text opener the
// remainder preview capitalises through the same primitives.
/** @typedef {import('../core/types.js').Range} Range */
/** @typedef {import('../core/types.js').Removal} Removal */

import { lowercaseAfter, trailingQuote } from './cut-text.js'

/**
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
 * @param {string} out
 * @param {number} at
 * @returns {string}
 */
function uppercaseAt(out, at) {
  const upper = (out[at] ?? '').toUpperCase()
  if (upper.length !== 1) return out
  return out.slice(0, at) + upper + out.slice(at + 1)
}

/**
 * @param {string} out
 * @param {Range[]} dropped
 * @param {number} letterAt
 * @returns {string}
 */
function uppercaseShifted(out, dropped, letterAt) {
  return uppercaseAt(out, shiftedIndex(dropped, letterAt))
}

/**
 * @param {Range[]} ranges
 * @param {Removal} removal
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
 * @param {string} text
 * @param {Range[]} ranges
 * @param {Removal} removal
 * @returns {string}
 */
function capitaliseAttributions(text, ranges, removal) {
  return capitalise(ranges, removal, (start, end) => {
    const quote = trailingQuote(text, start, end)
    if (quote < 0 || !quoteOpensSentence(text, start)) return -1
    const letter = lowercaseAfter(text, quote + 1, { spaced: true, ranges })
    if (letter < 0) return -1
    const bare = (WORD_LETTERS.exec(text.slice(letter))?.[0] ?? '').toLowerCase()
    return continuesClause(bare) ? -1 : letter
  })
}

/**
 * @param {string} text
 * @param {Range[]} heads
 * @param {Range[]} ranges
 * @param {Removal} removal
 * @returns {string}
 */
function capitaliseHeads(text, heads, ranges, removal) {
  return capitalise(heads, removal, (start, end) =>
    isSentenceOpening(text, start) ? lowercaseAfter(text, end, { newline: true, ranges }) : -1,
  )
}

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
 * @param {string} text
 * @param {Range[]} ranges
 * @param {Removal} removal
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

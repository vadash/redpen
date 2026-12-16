// @ts-strict

// Capitalisation of what a cut orphaned: the live full-text passes
// (attributions, heads, scorch heads) and the slice-text opener the
// remainder preview capitalises through the same primitives.
/** @typedef {import('../core/types.js').Range} Range */
/** @typedef {import('../core/types.js').Removal} Removal */

import { BLOCK_TAGS } from '../core/markup-scan.js'
import { analyzeSentences } from '../scorch/pos.js'
import { isAdverb } from '../scorch/pos-tags.js'
import { lowercaseAfter, tagTokenEnd, trailingQuote } from './cut-text.js'

/**
 * Removal holds markup bytes in place inside a dropped range, so only ranges ending at or before `at` shift it.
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
 * Apply only a 1:1 uppercase, because letters such as ß expand to multiple characters and would shift every later offset, breaking the coordinate invariant span mapping relies on.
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
const OPENER_ADVERBS = new Set(['only'])

/**
 * Continuation words and true `-ly` adverbs continue a kept clause after a removed quote and never open one. Checking both lowercase and capitalised forms with wink POS keeps nouns/adjectives (`family`, `early`, `friendly`, `likely`) and proper nouns (`italy`, `july`, `emily`) eligible for capitalisation.
 * @param {string} bare
 * @param {string} tail
 * @returns {Promise<boolean>}
 */
async function continuesClause(bare, tail) {
  if (CONTINUATION_WORDS.has(bare)) return true
  if (!bare.endsWith('ly') || OPENER_ADVERBS.has(bare)) return false
  const slice = tail.slice(0, 80)
  const cap = slice[0].toUpperCase() + slice.slice(1)
  const [lowerRes, capRes] = await Promise.all([
    analyzeSentences(slice, undefined, { structural: false }),
    analyzeSentences(cap, undefined, { structural: false }),
  ])
  const lowerFirst = lowerRes.pieces.find((piece) => piece.word)
  const capFirst = capRes.pieces.find((piece) => piece.word)
  return Boolean(lowerFirst && capFirst && isAdverb(lowerFirst) && isAdverb(capFirst))
}

const LABEL_TERMINATOR = /[.!?…]/u
const WORD_TOKEN = /^\p{L}[\p{L}\p{N}_-]*/u
const IDENTIFIER = /\p{N}|_(?=[\p{L}\p{N}_])/u

/**
 * A chat handle or identifier keeps its casing, so a cut never turns `user98_ivan` into `User98_ivan`.
 * @param {string} text
 * @returns {string | null}
 */
function bareWordOf(text) {
  const token = WORD_TOKEN.exec(text)?.[0] ?? ''
  return IDENTIFIER.test(token) ? null : token.toLowerCase()
}

/**
 * An identifier that a cut exposed keeps its casing.
 * @param {string} text
 * @param {number} letter
 * @returns {number}
 */
function skipIdentifier(text, letter) {
  return letter >= 0 && bareWordOf(text.slice(letter)) === null ? -1 : letter
}

/**
 * Start, terminator, or label colon past spaces, emphasis, opening quotes, and tags means the range opened a sentence or HUD label row. A mid-sentence quote reaches a comma, so its word continues the clause.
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
 * Capitalise the lowercase attribution a removed quote orphans, even with emphasis or tags between. The gap must still hold a space or tab.
 * @param {string} text
 * @param {Range[]} ranges
 * @param {Removal} removal
 * @returns {Promise<string>}
 */
async function capitaliseAttributions(text, ranges, removal, guarded = ranges) {
  let out = removal.text
  for (const [start, end] of [...ranges].reverse()) {
    const quote = trailingQuote(text, start, end)
    if (quote < 0 || !quoteOpensSentence(text, start)) continue
    const letter = skipIdentifier(
      text,
      lowercaseAfter(text, quote + 1, { spaced: true, ranges: guarded }),
    )
    if (letter < 0) continue
    const tail = text.slice(letter)
    const bare = bareWordOf(tail)
    // biome-ignore lint/performance/noAwaitInLoops: attribution capitalisation mutates `out` sequentially in reverse offset order
    if (bare && (await continuesClause(bare, tail))) continue
    out = uppercaseShifted(out, removal.dropped, letter)
  }
  return out
}

/**
 * A head cut removes the capitalised opener, so capitalise the lowercase letter that now starts the kept sentence. The opening gate stops a post-quote cut from capitalising a continuation and faking a sentence break.
 * @param {string} text
 * @param {Range[]} heads
 * @param {Range[]} ranges
 * @param {Removal} removal
 * @param {ReadonlyArray<string> | ReadonlySet<string>} [opaqueTags]
 * @returns {string}
 */
function capitaliseHeads(text, heads, ranges, removal, opaqueTags) {
  return capitalise(heads, removal, (start, end) =>
    isSentenceOpening(text, start, opaqueTags)
      ? skipIdentifier(
          text,
          lowercaseAfter(text, end, { newline: true, punctuation: true, ranges }),
        )
      : -1,
  )
}

const INLINE_FORMATTING_TAGS = new Set([
  'a',
  'b',
  'big',
  'center',
  'cite',
  'em',
  'font',
  'i',
  'mark',
  'q',
  's',
  'small',
  'span',
  'strike',
  'strong',
  'sub',
  'sup',
  'tt',
  'u',
])
const INLINE_TAG_NAME = /^<\/?([a-z][\w:-]*)/iu

/**
 * A paired unknown tag wraps inline content like a colour or font tag, so the sentence can continue through it. An unpaired unknown tag stays opaque, so HUD content keeps its casing.
 * @param {string} text
 * @param {string} name
 * @param {number} from
 * @returns {boolean}
 */
function hasMatchingClose(text, name, from) {
  const rest = text.slice(from)
  if (new RegExp(`</${name}\\s*>`, 'iu').test(rest)) return true
  const [base] = name.split(':')
  return base !== name && new RegExp(`</${base}\\s*>`, 'iu').test(rest)
}

/**
 * @param {string} name
 * @param {ReadonlyArray<string> | ReadonlySet<string>} [opaqueTags]
 * @returns {boolean}
 */
function isOpaqueName(name, opaqueTags) {
  if (!opaqueTags) return false
  for (const tag of opaqueTags) if (tag.toLowerCase() === name) return true
  return false
}

/**
 * Whether a tag before the cut continues the run, starts a line, or stops the walk.
 * @param {string} text
 * @param {number} open
 * @param {number} close
 * @param {ReadonlyArray<string> | ReadonlySet<string>} [opaqueTags]
 * @returns {'skip' | 'opening' | 'stop'}
 */
function tagStep(text, open, close, opaqueTags) {
  if (tagTokenEnd(text, open) !== close + 1) return 'stop'
  const tag = text.slice(open, close + 1)
  const name = INLINE_TAG_NAME.exec(tag)?.[1]?.toLowerCase()
  if (!name) return 'stop'
  const [base] = name.split(':')
  const opaque = isOpaqueName(name, opaqueTags) || isOpaqueName(base, opaqueTags)
  if (opaque) return 'stop'
  if (BLOCK_TAGS.has(name)) return 'opening'
  if (
    INLINE_FORMATTING_TAGS.has(name) ||
    text[open + 1] === '/' ||
    hasMatchingClose(text, name, close + 1)
  )
    return 'skip'
  return 'stop'
}

/**
 * Only start, whitespace, emphasis, opening quote, block tags, or inline formatting and paired custom tags may precede it, ending at a terminator, line break, or start. An unpaired unknown tag never qualifies, so HUD content keeps its casing.
 * @param {string} text
 * @param {number} start
 * @param {ReadonlyArray<string> | ReadonlySet<string>} [opaqueTags]
 * @returns {boolean}
 */
function isSentenceOpening(text, start, opaqueTags) {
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
      const step = open >= 0 ? tagStep(text, open, i, opaqueTags) : 'stop'
      if (step === 'opening') return true
      if (step !== 'skip') break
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
    char === '»'
  )
}

/**
 * @param {string} text
 * @param {Range[]} ranges
 * @param {Removal} removal
 * @param {ReadonlyArray<string> | ReadonlySet<string>} [opaqueTags]
 * @returns {string}
 */
function capitaliseScorchHeads(text, ranges, removal, opaqueTags, guarded = ranges) {
  return capitalise(ranges, removal, (start, end) =>
    isSentenceOpening(text, start, opaqueTags)
      ? skipIdentifier(
          text,
          lowercaseAfter(text, end, {
            newline: true,
            carriageReturn: true,
            punctuation: true,
            ranges: guarded,
          }),
        )
      : -1,
  )
}

export { capitaliseAttributions, capitaliseHeads, capitaliseScorchHeads, shiftedIndex }

// @ts-strict

// Shared range and scanning primitives for the cut lanes: core spans,
// blank tidying, markup masking for cleanup, and quote/tag gap scanning.
/** @typedef {import('../core/types.js').Range} Range */
/** @typedef {import('../core/types.js').Sentence} Sentence */
/** @typedef {import('../core/types.js').Span} Span */
/** @typedef {import('../core/types.js').Core} Core */
/** @typedef {import('../core/types.js').ScorchPiece} ScorchPiece */
/** @typedef {import('../core/types.js').Match} Match */
/** @typedef {import('../core/types.js').ReadonlyRange} ReadonlyRange */

import {
  CLOSING_QUOTES,
  LANES,
  OPENING_QUOTES,
  openTagEnd,
  parseMarkup,
  quoteRanges,
} from '../core/markup.js'
import { blankRanges, overlaps, subtractRanges } from '../core/text.js'

const MIN_WORDS_KEPT = 3
const MIN_CONTENT_WORDS_KEPT = 2
const IS_SPACE = /\s/u
const LEADING_BLANK = /^[ \t\n]+/u
const TRAILING_BLANK = /[ \t\n]+$/u
const LEADING_PUNCTUATION = /^[,;:]\s*/u
const TRAILING_COMMA_SEMICOLON = /[,;]+$/u
const TAG_START = /^<\/?[A-Za-z]/u
const TAG_NAME = /^<\/?[A-Za-z][A-Za-z0-9:_-]*/u
const LOWERCASE_LETTER = /^\p{Ll}/u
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
  let start = balanced ? sentence.start : inner.start
  let end = balanced ? sentence.end : inner.end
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

/**
 * @param {string} text
 * @returns {string}
 */
function tidy(text) {
  return text
    .split('\n')
    .map((line) => line.trimEnd())
    .join('\n')
    .replace(/\n{3,}/gu, '\n\n')
    .trim()
}

/**
 * Spaces before a closing quote: smart closers always collapse; a
 * straight quote collapses only when it ends a known quote range, so
 * an opening ` "` keeps its separating space.
 * @param {string} fragment
 * @param {number} start Absolute offset of `fragment` in `text`.
 * @param {ReadonlySet<number>} closingStraight Indexes of straight closing quotes.
 * @returns {string}
 */
function closeQuoteSpaces(fragment, start, closingStraight) {
  let out = ''
  let last = 0
  for (const match of fragment.matchAll(/[ \t]+"/gu)) {
    const quoteAt = start + match.index + match[0].length - 1
    out += fragment.slice(last, match.index)
    out += closingStraight.has(quoteAt) ? '"' : match[0]
    last = match.index + match[0].length
  }
  out += fragment.slice(last)
  return out.replace(/[ \t]+([”’»])/gu, '$1')
}

/**
 * Safe spacing inside opaque content: a cut there can leave double
 * spaces and spaced punctuation (`she assumed  from`, `standing, , x`).
 * Callers pass only non-token ranges (tags, raw blocks, and unclosed
 * regions stay verbatim), and the collapse never touches indentation
 * at a line start.
 * @param {string} fragment
 * @returns {string}
 */
function opaqueScrub(fragment) {
  return fragment
    .replace(/(?<=[^\s\n])[ \t]{2,}/gu, ' ')
    .replace(/,(\s*,)+/gu, ',')
    .replace(/[ \t]+([,.;:!?…])/gu, '$1')
}

/**
 * Indexes of straight closing quotes, paired on token-masked text so a
 * quote inside a tag attribute, comment, or raw block cannot flip quote
 * parity for the whole reply.
 * @param {string} text
 * @param {ReadonlyArray<ReadonlyRange>} tokenRanges
 * @returns {Set<number>}
 */
function closingStraightOf(text, tokenRanges) {
  return new Set(quoteRanges(blankRanges(text, tokenRanges)).map(([, end]) => end - 1))
}

/**
 * @param {string} text
 * @param {string | string[]} [opaqueTags]
 * @returns {string}
 */
function clean(text, opaqueTags = []) {
  const lane = parseMarkup(text, { opaqueTags }).lane(LANES.model)
  const skip = lane.skipRanges
  // Token ranges stay verbatim: scrubbing them would rewrite nested markup and raw blocks inside an opaque element.
  const opaque = subtractRanges(lane.opaqueRanges, lane.tokenRanges)
  const closingStraight = closingStraightOf(text, lane.tokenRanges)
  /** @type {(value: string) => string} */
  const stripEmptyQuotes = (value) =>
    value
      .replace(/"[ \t]*"/gu, '')
      .replace(/“[ \t]*”/gu, '')
      .replace(/«[ \t]*»/gu, '')
  /** @type {(fragment: string, start: number, end: number) => string} */
  const scrub = (fragment, start, end) => {
    let out = stripEmptyQuotes(closeQuoteSpaces(fragment, start, closingStraight))
      // A deletion at a quote's start can leave `", ` behind.
      .replace(/(^|\s)(["“«])\s*(?:[,;:]+|\.(?!\.))\s*/gu, '$1$2')
    // Scrubbing a quote down to its punctuation can empty it (`"."` -> `""`).
    out = stripEmptyQuotes(out)
      .replace(/[ \t]{2,}/gu, ' ')
      .replace(/,(\s*,)+/gu, ',')
      .replace(/[ \t]+([,.;:!?…])/gu, '$1')
      .replace(/([,;:])\s*([.!?])/gu, '$2')
      // A trimmed clause after a quote can leave `,".` behind.
      .replace(/,([”’»"])\s*([.!?])/gu, '$1$2')
      .replace(/[ \t]+\n/gu, '\n')
    if (start === 0) out = out.replace(LEADING_BLANK, '').replace(LEADING_PUNCTUATION, '')
    if (end === text.length)
      out = out
        .replace(TRAILING_BLANK, '')
        .replace(TRAILING_COMMA_SEMICOLON, '')
        .replace(TRAILING_BLANK, '')
    return out
  }
  /** @type {string[]} */
  const parts = []
  let at = 0
  for (const [start, end] of skip) {
    parts.push(scrub(text.slice(at, start), at, start))
    let cur = start
    for (const [opaqueStart, opaqueEnd] of opaque) {
      const from = Math.max(cur, opaqueStart, start)
      const to = Math.min(opaqueEnd, end)
      if (from >= to) continue
      if (from > cur) parts.push(text.slice(cur, from))
      parts.push(opaqueScrub(text.slice(from, to)))
      cur = to
    }
    parts.push(text.slice(cur, end))
    at = end
  }
  parts.push(scrub(text.slice(at), at, text.length))
  return parts.join('')
}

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

export {
  MIN_CONTENT_WORDS_KEPT,
  MIN_WORDS_KEPT,
  clean,
  core,
  coreSpan,
  headRange,
  lowercaseAfter,
  overlapsGuarded,
  sentenceRange,
  tailRange,
  tidy,
  trailingQuote,
}

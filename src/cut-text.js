// @ts-strict

// Shared range and scanning primitives for the cut lanes: core spans,
// blank tidying, markup masking for cleanup, and quote/tag gap scanning.
/**
 * @typedef {[number, number]} Range
 * @typedef {Object} Sentence
 * @property {number} start
 * @property {number} end
 * @typedef {Object} Span
 * @property {number} start
 * @property {number} end
 * @typedef {Object} Core
 * @property {number} start
 * @property {number} end
 * @property {number} lead
 * @property {number} trail
 * @typedef {Object} Settings
 * @property {number} threshold
 * @property {number} maxCutFraction
 * @property {boolean} cutSentences
 * @property {boolean} cutTails
 * @property {number} scorchFallback
 * @property {boolean} useDefaultWords
 * @property {string | string[]} customWords
 * @property {string | string[]} opaqueTags
 * @property {boolean} [scorchOpaque]
 * @property {boolean} [packQuotes]
 * @property {boolean} [packBody]
 * @property {boolean} [packErotica]
 * @property {boolean} [packAggressive]
 * @typedef {Object} ModelDecision
 * @property {'sentence' | 'tail' | 'head' | 'both'} kind
 * @property {number} score
 * @property {Range[]} ranges
 * @typedef {Object} ScorchDecision
 * @property {boolean} whole
 * @property {Range[]} ranges
 * @typedef {ModelDecision | ScorchDecision} Decision
 * @typedef {Object} ModelContext
 * @property {string} masked
 * @property {ReadonlyArray<readonly [number, number]>} statuses
 * @property {ReadonlyArray<readonly [number, number]>} quotes
 * @property {string} narration
 * @property {ReadonlyArray<readonly [number, number]>} guarded
 * @typedef {Object} ScorchPiece
 * @property {string} text
 * @property {number} start
 * @property {number} end
 * @property {boolean} word
 * @property {string[]} tags
 * @property {string} lemma
 * @typedef {Object} Match
 * @property {number} start
 * @property {number} end
 * @typedef {Object} ScorchContext
 * @property {string} masked
 * @property {ReadonlyArray<readonly [number, number]>} labels
 * @property {ReadonlyArray<readonly [number, number]>} quotes
 * @property {Match[]} matches
 * @property {ScorchPiece[]} found
 * @property {number} fallback
 * @property {ReadonlyArray<readonly [number, number]>} guarded
 * @typedef {ModelContext | ScorchContext} LaneContext
 * @typedef {Object} Lane
 * @property {(text: string, settings: Settings) => LaneContext | null | Promise<LaneContext | null>} context
 * @property {(sentence: Sentence, context: LaneContext, settings: Settings) => Promise<Decision | Decision[] | null> | Decision | Decision[] | null} decide
 */

import { CLOSING_QUOTES, OPENING_QUOTES, parseMarkup } from './markup.js'
import { sentences } from './text.js'

const MIN_WORDS_KEPT = 3
const MIN_CONTENT_WORDS_KEPT = 2
const HAS_WORD = /[\p{L}\p{N}]/u
const IS_SPACE = /\s/u
const LEADING_BLANK = /^[ \t\n]+/u
const TRAILING_BLANK = /[ \t\n]+$/u
const LEADING_PUNCTUATION = /^[,;:]\s*/u
const TRAILING_COMMA_SEMICOLON = /[,;]+$/u
const TAG_START = /^<\/?[A-Za-z]/u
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
    while (text[end] === ' ' && !blockedAt(stops, end)) end++
    return { start, end }
  }
  let space = end
  while (text[space] === ' ' && !blockedAt(stops, space)) space++
  if (
    space > end &&
    text[space] !== undefined &&
    text[space] !== '\n' &&
    !(inner.trail && !balanced)
  )
    return { start, end: space }
  while (start > 0 && text[start - 1] === ' ' && !blockedAt(stops, start - 1)) start--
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
  let from = start
  while (from > 0 && text[from - 1] === ' ' && !blockedAt(stops, from - 1)) from--
  return { start: from, end }
}

/**
 * @param {string} text
 * @param {number} start
 * @param {number} end
 * @param {ReadonlyArray<readonly [number, number]>} [stops]
 * @returns {Span}
 */
function headRange(text, start, end, stops = []) {
  let to = end
  while (text[to] === ' ' && !blockedAt(stops, to)) to++
  return { start, end: to }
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
 * @param {string} text
 * @param {string | string[]} [opaqueTags]
 * @returns {string}
 */
function clean(text, opaqueTags = []) {
  const skip = parseMarkup(text, { opaqueTags }).skipRanges
  /** @type {(fragment: string, start: number, end: number) => string} */
  const scrub = (fragment, start, end) => {
    let out = fragment
      .replace(/"[ \t]*"/gu, '')
      .replace(/“[ \t]*”/gu, '')
      .replace(/«[ \t]*»/gu, '')
      // A deletion at a quote's start can leave `", ` behind.
      .replace(/(^|\s)(["“«])\s*(?:[,;:]+|\.(?!\.))\s*/gu, '$1$2')
      // Scrubbing a quote down to its punctuation can empty it (`"."` → `""`).
      .replace(/"[ \t]*"/gu, '')
      .replace(/“[ \t]*”/gu, '')
      .replace(/«[ \t]*»/gu, '')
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
    parts.push(scrub(text.slice(at, start), at, start), text.slice(start, end))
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
  const gt = text.indexOf('>', from)
  if (gt < 0 || !TAG_START.test(text.slice(from, gt + 1))) return -1
  return gt + 1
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
 * Advance past spaces, emphasis markers and HTML tags starting at
 * `from`, reporting whether a space or tab occurred in the gap.
 * Line breaks count as gap only when `newline` holds.
 * @param {string} text
 * @param {number} from
 * @param {boolean} newline
 * @returns {{ at: number, spaced: boolean }}
 */
function skipGap(text, from, newline) {
  let at = from
  let spaced = false
  while (at < text.length) {
    const char = text[at]
    if (char === ' ' || char === '\t') {
      spaced = true
      at++
      continue
    }
    if (newline && char === '\n') {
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
 * somewhere in the gap; `newline` skips line breaks as well. A letter
 * inside one of `ranges` is removed text, not kept text, so it never
 * counts.
 * @param {string} text
 * @param {number} from
 * @param {{ spaced?: boolean, newline?: boolean, ranges?: Range[] }} [options]
 * @returns {number}
 */
function lowercaseAfter(text, from, { spaced = false, newline = false, ranges = [] } = {}) {
  const { at, spaced: seenSpace } = skipGap(text, from, newline)
  if (spaced && !seenSpace) return -1
  if (!LOWERCASE_LETTER.test(text[at] ?? '')) return -1
  return ranges.some(([start, end]) => at >= start && at < end) ? -1 : at
}

/**
 * @param {string} text
 * @param {Settings} settings
 * @param {Lane} lane
 * @returns {Promise<{ context: LaneContext, planned: Decision[] } | null>}
 */
async function sentenceDecisions(text, settings, lane) {
  const context = await lane.context(text, settings)
  if (!context) return null
  /** @type {Decision[]} */
  const planned = []
  for (const sentence of sentences(context.masked)) {
    // biome-ignore lint/performance/noAwaitInLoops: sentences decide in order against one shared scorer; planned order is the output order
    const decided = await lane.decide(sentence, context, settings)
    if (!decided) continue
    const decisions = Array.isArray(decided) ? decided : [decided]
    for (const decision of decisions) {
      const { ranges } = decision
      if (ranges.length === 0) continue
      if (
        ranges.some(([start, end]) =>
          context.guarded.some(([from, to]) => start < to && from < end),
        )
      )
        continue
      planned.push(decision)
    }
  }
  return { context, planned }
}

export {
  HAS_WORD,
  MIN_CONTENT_WORDS_KEPT,
  MIN_WORDS_KEPT,
  clean,
  core,
  coreSpan,
  headRange,
  lowercaseAfter,
  sentenceDecisions,
  sentenceRange,
  tailRange,
  tidy,
  trailingQuote,
}

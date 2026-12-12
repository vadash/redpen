// @ts-strict

/** @typedef {import('./types.js').Range} Range */
/** @typedef {import('./types.js').ReadonlyRange} ReadonlyRange */

import { HAS_WORD, eachLine, mergeRanges } from './text.js'
import { WS_CHAR } from './markup-scan.js'

const ALL_WHITESPACE = /^\s*$/u
const PARA_LEAD_CHAR = /[^\s*_]/u
const WS_RUN = /\s+/u
const BULLET_PREFIX = /^\s*[-*•]\s/u
const FIRST_LETTER = /[A-Za-z]/u
const ALNUM_CHAR = /[A-Za-z0-9]/u
const POSSESSIVE_END = /['’]s$/iu
const UPPER_FIRST_CHAR = /^\p{Lu}/u

const DIGIT_CHAR = /\d/u
const INCH_MEASURE = /\d['‘’]\d+$/u
const WORD_CHAR = /[\p{L}\p{N}]/u
const BLANK_LINE = /(?:\r?\n)[ \t]*(?:\r?\n)/u
const FIELD_LABEL =
  /^\s*(?:[-*•]\s*)?[*_]{0,2}\s*(?:\[[^\]]*\]\s*)?[*_]{0,2}\s*[A-Za-z][A-Za-z0-9 _'’;-]{0,40}(?:\s*:[*_]{0,2}|[*_]{0,2}\s*:)/u
const OPENING_QUOTES = new Set(['“', '«'])
const PIPE_LABEL =
  /\|\s*[*_]{0,2}\s*(?:\[[^\]]*\]\s*)?[*_]{0,2}\s*[A-Za-z][A-Za-z0-9 _'’;-]{0,40}(?:\s*:[*_]{0,2}|[*_]{0,2}\s*:)/gu
const CLOSING_QUOTES = new Set(['”', '»'])

// Connectors allowed lowercase inside a Title-Case field name.
const SMALL_LABEL_WORDS = new Set(['of', 'the', 'and', 'for', 'at', 'in', 'on', 'a', 'an', 'de'])

/**
 * Whether a `FIELD_LABEL` match is a field label rather than prose that
 * merely opens a line with a colon (`First rule: don't move.`): inside an
 * opaque block any line-start colon shape is a HUD key, and outside one
 * only structural or HUD-shaped names count — a bullet, a bracket
 * prefix, emphasis markers hugging the name, a single-word name, a
 * possessive name, or a Title-Case name. A sentence-case opener is
 * narration, so slop words before its colon stay scorchable.
 * @param {string} raw matched label text
 * @param {number} start offset of `raw` in the masked text
 * @param {number} end offset just past `raw`
 * @param {ReadonlyArray<ReadonlyRange>} opaqueRanges
 * @returns {boolean}
 */
function isFieldLabel(raw, start, end, opaqueRanges) {
  if (opaqueRanges.some(([from, to]) => start >= from && end <= to)) return true
  if (BULLET_PREFIX.test(raw) || raw.includes('[')) return true
  const firstLetter = raw.search(FIRST_LETTER)
  if (firstLetter < 0) return false
  // `*` never occurs inside a label name, and a `_` before the first
  // letter is an emphasis opener; both mark a HUD-style label.
  if (raw.includes('*') || raw.slice(0, firstLetter).includes('_')) return true
  let lastLetter = raw.length - 1
  while (lastLetter > firstLetter && !ALNUM_CHAR.test(raw[lastLetter])) lastLetter--
  const tokens = raw
    .slice(firstLetter, lastLetter + 1)
    .split(WS_RUN)
    .filter(Boolean)
  if (tokens.length <= 1) return true
  // A possessive field name (`Kennedi's mood:`) or a Title-Case name
  // (`Current Mood:`, `Time of Day:`) reads as a HUD key, while a
  // sentence-case opener (`First rule:`, `The truth:`) is narration.
  if (tokens.some((token) => POSSESSIVE_END.test(token))) return true
  return tokens.every(
    (token) => UPPER_FIRST_CHAR.test(token) || SMALL_LABEL_WORDS.has(token.toLowerCase()),
  )
}

/**
 * @param {string} text
 * @param {ReadonlyArray<ReadonlyRange>} [opaqueRanges]
 * @returns {Range[]}
 */
function labelRanges(text, opaqueRanges = []) {
  /** @type {Range[]} */
  const found = []
  eachLine(text, (line, lineStart) => {
    const match = line.match(FIELD_LABEL)
    if (match) {
      // The label starts at its first non-blank byte: leading blanks may
      // be a blanked block tag, and a range starting there would fall
      // outside the opaque range the HUD row belongs to.
      const lead = match[0].length - match[0].trimStart().length
      const start = lineStart + lead
      if (isFieldLabel(match[0], start, lineStart + match[0].length, opaqueRanges))
        found.push([start, lineStart + match[0].length])
    }
    for (const pipe of line.matchAll(PIPE_LABEL))
      found.push([lineStart + pipe.index, lineStart + pipe.index + pipe[0].length])
  })
  return found
}

/**
 * HUD rows inside opaque ranges: labels there, plus lines that start
 * with `- `, `•` or `|`, or contain `|` (a `sola_board` row has no colon
 * label). A whole cut overlapping one caps to the matched words instead.
 * @param {string} text
 * @param {ReadonlyArray<ReadonlyRange>} opaqueRanges
 * @param {ReadonlyArray<ReadonlyRange>} labels
 * @returns {Range[]}
 */
function cappedRangesFor(text, opaqueRanges, labels) {
  /** @type {Range[]} */
  const found = []
  for (const [labelStart, labelEnd] of labels) {
    const range = opaqueRanges.find(([s, e]) => labelStart >= s && labelEnd <= e)
    if (!range) continue
    const lineStart = text.lastIndexOf('\n', labelStart - 1) + 1
    const newline = text.indexOf('\n', labelEnd)
    const lineEnd = newline < 0 ? text.length : newline
    found.push([Math.max(lineStart, range[0]), Math.min(lineEnd, range[1])])
  }
  eachLine(text, (line, lineStart) => {
    const lineEnd = lineStart + line.length
    const trimmed = line.trimStart()
    const row =
      trimmed.startsWith('- ') ||
      trimmed.startsWith('•') ||
      trimmed.startsWith('·') ||
      trimmed.startsWith('|') ||
      line.includes('|')
    if (!row) return
    for (const [s, e] of opaqueRanges) {
      const from = Math.max(lineStart, s)
      const to = Math.min(lineEnd, e)
      if (from < to) found.push([from, to])
    }
  })
  return found
}

/**
 * @param {string} text
 * @param {number} at
 * @returns {boolean}
 */
function atLineStart(text, at) {
  let before = at - 1
  while (text[before] === ' ' || text[before] === '\t') before--
  return before < 0 || text[before] === '\n'
}

/**
 * A reopening quote is followed directly by dialogue (skipping emphasis
 * markers); a closing quote at a line start is followed by prose instead.
 * @param {string} text
 * @param {number} at
 * @returns {boolean}
 */
function quoteReopens(text, at) {
  let next = at + 1
  while (text[next] === '*' || text[next] === '_') next++
  return HAS_WORD.test(text[next] ?? '')
}

/**
 * Whether a digit-followed `"`, while a quote is open, is a bare inch
 * mark rather than the close: the next `"` in the same paragraph exists
 * and is attached to the preceding word/punctuation (a real close, e.g.
 * `pipe!"`). When the next quote is whitespace-preceded (a later opening
 * quote) the digit quote still closes.
 * @param {string} text
 * @param {number} at
 * @returns {boolean}
 */
function bareInch(text, at) {
  const next = text.indexOf('"', at + 1)
  if (next < 0 || next === at + 1) return false
  if (BLANK_LINE.test(text.slice(at, next))) return false
  // No word between the quotes (`10"—"Wait!"`): the next quote opens the
  // following utterance, so the digit quote closes this one.
  if (!WORD_CHAR.test(text.slice(at + 1, next))) return false
  const before = text[next - 1]
  return before !== undefined && !WS_CHAR.test(before)
}

/**
 * @param {string} text
 * @param {number} at
 * @param {number} open
 * @param {Range[]} found
 * @returns {number} the open-quote offset after this character, or -1
 */
function quoteStep(text, at, open, found) {
  const char = text[at]
  if (char === '"') {
    // An inch mark after a digit (`6'2" tall`) is not an opening quote;
    // only skip it while no quote is open, so a closing quote after a
    // digit inside dialogue still closes. A feet/inches measure inside
    // dialogue (`5'10"`) ends digit-apostrophe-digit before the mark and
    // is skipped even while a quote is open.
    const inch = INCH_MEASURE.test(text.slice(Math.max(0, at - 16), at))
    if (
      DIGIT_CHAR.test(text[at - 1] ?? '') &&
      (open < 0 || inch || (open >= 0 && bareInch(text, at)))
    )
      return open
    if (open >= 0 && atLineStart(text, at) && quoteReopens(text, at)) {
      found.push([open, at])
      return at
    }
    if (open < 0) return at
    found.push([open, at + 1])
    return -1
  }
  if (OPENING_QUOTES.has(char)) return open < 0 ? at : open
  if (CLOSING_QUOTES.has(char) && open >= 0) {
    found.push([open, at + 1])
    return -1
  }
  return open
}

/**
 * Whether `at` (a newline) begins a blank line.
 * @param {string} text
 * @param {number} at
 * @returns {boolean}
 */
function blankLineAt(text, at) {
  let next = at
  if (text[next] === '\r') next++
  if (text[next] !== '\n') return false
  next++
  while (text[next] === ' ' || text[next] === '\t') next++
  if (text[next] === '\r') next++
  return text[next] === '\n'
}

/**
 * The first character of the paragraph following a blank line at `at`.
 * @param {string} text
 * @param {number} at
 * @returns {string}
 */
function paragraphLead(text, at) {
  const from = text.slice(at + 1)
  const start = from.search(PARA_LEAD_CHAR)
  return start < 0 ? '' : (from[start] ?? '')
}

/**
 * Whether the paragraph after the blank line at `at` carries the quote
 * to a close attached to its last word, rather than opening a new utterance.
 * @param {string} text
 * @param {number} at
 * @returns {boolean}
 */
function paragraphCarriesQuote(text, at) {
  for (let next = at + 1; next < text.length; next++) {
    if (blankLineAt(text, next)) return false
    const char = text[next] ?? ''
    if (char === '"') return !WS_CHAR.test(text[next - 1] ?? ' ')
    if (CLOSING_QUOTES.has(char)) return true
    if (OPENING_QUOTES.has(char)) return false
  }
  return false
}

/**
 * Quotes are scanned over the whole text because dialogue routinely spans
 * paragraphs. A paragraph that reopens its quote (`"Para one\n\n"Para two"`)
 * closes the previous span at the reopening quote instead of carrying it.
 * A blank line whose next paragraph does not reopen the quote closes the
 * span there, so one unclosed quote cannot swallow following narration
 * paragraphs, unless that paragraph carries the quote to a close
 * attached to its last word.
 * A quote left open at EOF names no range: a stray `"` (an inch mark, a
 * missed close) would otherwise turn the whole narration tail into dialogue.
 * @param {string} text
 * @param {ReadonlyArray<ReadonlyRange>} [statuses] Masked status ranges:
 * a status line blanked to spaces reads as a space-filled blank line, but
 * a quote spanning it stays open.
 * @returns {Range[]}
 */
function quoteRanges(text, statuses = []) {
  /** @type {Range[]} */
  const found = []
  let open = -1
  for (let at = 0; at < text.length; at++) {
    if (
      open >= 0 &&
      (text[open] === '"' || OPENING_QUOTES.has(text[open] ?? '')) &&
      blankLineAt(text, at) &&
      !statuses.some(([start, end]) => {
        const lineStart = text[at] === '\r' && text[at + 1] === '\n' ? at + 2 : at + 1
        const lineEnd = text.indexOf('\n', lineStart)
        return start < (lineEnd < 0 ? text.length : lineEnd) && end > lineStart
      })
    ) {
      const lead = paragraphLead(text, at)
      if (lead !== '"' && !OPENING_QUOTES.has(lead) && !paragraphCarriesQuote(text, at)) {
        found.push([open, at])
        open = -1
        continue
      }
    }
    open = quoteStep(text, at, open, found)
  }
  return found
}

/**
 * Whitespace offsets between adjacent quotes (`"..." "..."`): a break
 * there keeps the segmenter from fusing two utterances (one left behind
 * when a cut removes the sentence between them) into a single sentence.
 * @param {string} text
 * @param {ReadonlyArray<ReadonlyRange>} quotes
 * @returns {number[]}
 */
function adjacentQuoteBreaks(text, quotes) {
  /** @type {number[]} */
  const breaks = []
  for (let index = 1; index < quotes.length; index++) {
    const [, prevEnd] = quotes[index - 1]
    const [start] = quotes[index]
    if (prevEnd < start && text[prevEnd] === ' ' && ALL_WHITESPACE.test(text.slice(prevEnd, start)))
      breaks.push(prevEnd)
  }
  return breaks
}

/**
 * @param {ReadonlyArray<ReadonlyRange>} ranges
 * @returns {ReadonlyArray<readonly [number, number]>}
 */
function frozenRanges(ranges) {
  return Object.freeze(mergeRanges(ranges).map((range) => Object.freeze(range)))
}

export {
  CLOSING_QUOTES,
  OPENING_QUOTES,
  adjacentQuoteBreaks,
  cappedRangesFor,
  frozenRanges,
  labelRanges,
  quoteRanges,
}

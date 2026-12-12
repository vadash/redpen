// @ts-strict

/** @typedef {import('./types.js').Range} Range */
/** @typedef {import('./types.js').ReadonlyRange} ReadonlyRange */
/** @typedef {import('./types.js').Piece} Piece */
/** @typedef {import('./types.js').Sentence} Sentence */

import { winkStopwords } from '../../3rdparty/wink-stopwords.mjs'
/** @type {Intl.Segmenter | undefined} */
let SENTENCE_SEGMENTER

/**
 * @param {ReadonlyRange} range
 * @param {ReadonlyArray<ReadonlyRange>} cuts
 * @param {Range[]} found
 * @returns {void}
 */
function subtractOne(range, cuts, found) {
  const [start, end] = range
  let at = start
  for (const [cutStart, cutEnd] of cuts) {
    if (cutEnd <= at) continue
    if (cutStart >= end) break
    if (cutStart > at) found.push([at, cutStart])
    at = Math.max(at, cutEnd)
    if (at >= end) break
  }
  if (at < end) found.push([at, end])
}

/**
 * @param {ReadonlyArray<ReadonlyRange>} ranges
 * @returns {Range[]}
 */
function mergeRanges(ranges) {
  /** @type {Range[]} */
  const merged = []
  for (const [start, end] of ranges
    .filter(([rangeStart, rangeEnd]) => rangeStart < rangeEnd)
    .sort((a, b) => a[0] - b[0])) {
    const last = merged.at(-1)
    if (last && start <= last[1]) last[1] = Math.max(last[1], end)
    else merged.push([start, end])
  }
  return merged
}

/**
 * @param {string} text
 * @param {ReadonlyArray<ReadonlyRange>} ranges
 * @param {ReadonlyArray<number>} [breaks] Offsets whose blanked byte becomes a newline, so the sentence segmenter stops there.
 * @returns {string}
 */
function blankRanges(text, ranges, breaks = []) {
  /** @type {string[]} */
  const parts = []
  let at = 0
  for (const [start, end] of mergeRanges(ranges)) {
    // biome-ignore lint/style/useUnicodeRegex: the u flag collapses a surrogate pair into one space, so the mask would shrink and every later offset would shift
    parts.push(text.slice(at, start), text.slice(start, end).replace(/[^\n]/g, ' '))
    at = end
  }
  parts.push(text.slice(at))
  let joined = parts.join('')
  for (const point of breaks) {
    if (joined[point] === ' ') joined = `${joined.slice(0, point)}\n${joined.slice(point + 1)}`
  }
  return joined
}

/**
 * @param {ReadonlyArray<ReadonlyRange>} ranges
 * @param {ReadonlyArray<ReadonlyRange>} cuts
 * @returns {Range[]}
 */
function subtractRanges(ranges, cuts) {
  const sorted = mergeRanges(cuts)
  /** @type {Range[]} */
  const found = []
  for (const range of ranges) subtractOne(range, sorted, found)
  return found
}

const BLANK_LINE = /(?:\r?\n)[ \t]*(?:\r?\n)/gu

/**
 * Inline code span opening at the backtick run starting at `tick`:
 * the ranges to guard (backtick runs as markup, contents as raw) and
 * where scanning resumes. The closer is the next run of the same
 * length (neighbouring backticks make a run longer, never a closer)
 * within the same paragraph: a blank line ends the search, as in
 * Markdown block parsing, so two stray backticks paragraphs apart
 * cannot guard everything between them. An unpaired run guards
 * nothing and ends past the run.
 * @param {string} text
 * @param {number} tick
 * @returns {{ end: number, markup: Range[], raw: Range[] }}
 */
function inlineCodeSpan(text, tick) {
  let openEnd = tick + 1
  while (text[openEnd] === '`') openEnd++
  const ticks = text.slice(tick, openEnd)
  BLANK_LINE.lastIndex = openEnd
  const blank = BLANK_LINE.exec(text)
  const limit = blank ? blank.index : text.length
  for (let search = openEnd; search < limit; ) {
    const found = text.indexOf(ticks, search)
    if (found < 0 || found >= limit) return { end: openEnd, markup: [], raw: [] }
    if (text[found - 1] !== '`' && text[found + ticks.length] !== '`') {
      const closeEnd = found + ticks.length
      return {
        end: closeEnd,
        markup: [
          [tick, openEnd],
          [found, closeEnd],
        ],
        raw: [[openEnd, found]],
      }
    }
    search = found + 1
  }
  return { end: openEnd, markup: [], raw: [] }
}

const FENCE_LINE = /^```[^\n]*$/gmu

/**
 * Fence lines (```` ``` ```` at a line start) as bare lines, unpaired:
 * pairing happens in the markup scan when it actually reaches a fence
 * outside a comment/raw block, so a ```` ``` ```` inside `<!-- -->`,
 * `<style>` or `<pre>` cannot shift every later pairing.
 * @param {string} text
 * @returns {{ start: number, lineEnd: number }[]}
 */
function fenceLines(text) {
  /** @type {{ start: number, lineEnd: number }[]} */
  const found = []
  for (const match of text.matchAll(FENCE_LINE)) {
    // Single-line inline code such as ```code``` is not a block fence opener.
    if (match[0].slice(3).includes('```')) continue
    found.push({ start: match.index, lineEnd: match.index + match[0].length })
  }
  return found
}

const STATUS_LINE = /^\s*\[[^\]]*\]\s*$/u

/**
 * @param {string} text
 * @param {(line: string, lineStart: number) => void} fn
 * @returns {void}
 */
function eachLine(text, fn) {
  let lineStart = 0
  for (const line of text.split('\n')) {
    fn(line, lineStart)
    lineStart += line.length + 1
  }
}

/**
 * Line ranges holding a bracketed status (`[🕰️ Morning]` alone on a line).
 * @param {string} text
 * @returns {Range[]}
 */
function statusRanges(text) {
  /** @type {Range[]} */
  const found = []
  eachLine(text, (line, lineStart) => {
    if (STATUS_LINE.test(line)) found.push([lineStart, lineStart + line.length])
  })
  return found
}

/**
 * @param {string} text
 * @returns {Piece[]}
 */
function pieces(text) {
  return [...text.matchAll(/[\p{L}\p{N}]+|[^\s\p{L}\p{N}]/gu)].map((match) => ({
    text: match[0],
    start: match.index,
    end: match.index + match[0].length,
    word: HAS_WORD.test(match[0]),
  }))
}

/**
 * @param {string} text
 * @returns {Sentence[]}
 */
function sentences(text) {
  /** @type {Sentence[]} */
  const found = []
  SENTENCE_SEGMENTER ??= new Intl.Segmenter('en', { granularity: 'sentence' })
  for (const part of SENTENCE_SEGMENTER.segment(text)) {
    const lead = part.segment.length - part.segment.trimStart().length
    if (!part.segment.trim()) continue
    found.push({
      start: part.index + lead,
      end: part.index + part.segment.trimEnd().length,
    })
  }
  return found
}

// Content density counts only non-stopwords, so a remnant of pure function
// words (`That's a.`) is not a sentence. The base set is wink-derived;
// contraction handling in isStopWord retains the irregular negatives.
const STOPWORDS = new Set(winkStopwords)

/**
 * Whether a word segment is a function word: in the stopword set as-is, or
 * via its contraction base (`that's` → `that`, `didn't` → `did`).
 * @param {string} word
 * @returns {boolean}
 */
function isStopWord(word) {
  const lower = word.toLowerCase().replaceAll('’', "'")
  if (STOPWORDS.has(lower)) return true
  // Irregular negative contractions whose n't-stripped stem is not a word
  // (`wo`, `ca`, `sha`, `ai`); their bases are stopwords.
  if (lower === "won't" || lower === "can't" || lower === "shan't" || lower === "ain't") return true
  if (lower.endsWith("n't")) return STOPWORDS.has(lower.slice(0, -3))
  const [base] = lower.split("'")
  return base !== lower && STOPWORDS.has(base)
}

/** @type {Intl.Segmenter | undefined} */
let WORD_SEGMENTER

/**
 * Word-like `Intl.Segmenter` tokens of `text`, offsets relative to it.
 * Contractions stay one token (`That's`, `didn’t`), unlike `pieces()`.
 * @param {string} text
 * @returns {Piece[]}
 */
function segmentWords(text) {
  WORD_SEGMENTER ??= new Intl.Segmenter('en', { granularity: 'word' })
  /** @type {Piece[]} */
  const found = []
  for (const part of WORD_SEGMENTER.segment(text)) {
    if (!part.isWordLike) continue
    found.push({
      text: part.segment,
      start: part.index,
      end: part.index + part.segment.length,
      word: true,
    })
  }
  return found
}

const HAS_WORD = /[\p{L}\p{N}]/u
// Kept-word floors for partial cuts: a remainder below these is a
// fragment, shared by the model head/tail spans and the scorch remnant
// verdicts so both lanes apply the same floor.
const MIN_WORDS_KEPT = 3
const MIN_CONTENT_WORDS_KEPT = 2

/**
 * Whether half-open ranges `[aStart, aEnd)` and `[bStart, bEnd)` overlap.
 * @param {number} aStart
 * @param {number} aEnd
 * @param {number} bStart
 * @param {number} bEnd
 * @returns {boolean}
 */
function overlaps(aStart, aEnd, bStart, bEnd) {
  return aStart < bEnd && bStart < aEnd
}

/**
 * Whether `[start, end)` lies wholly inside `[outerStart, outerEnd)`.
 * @param {number} start
 * @param {number} end
 * @param {number} outerStart
 * @param {number} outerEnd
 * @returns {boolean}
 */
function contains(start, end, outerStart, outerEnd) {
  return start >= outerStart && end <= outerEnd
}

export {
  HAS_WORD,
  MIN_CONTENT_WORDS_KEPT,
  MIN_WORDS_KEPT,
  blankRanges,
  fenceLines,
  eachLine,
  statusRanges,
  inlineCodeSpan,
  isStopWord,
  contains,
  mergeRanges,
  pieces,
  overlaps,
  segmentWords,
  sentences,
  subtractRanges,
}

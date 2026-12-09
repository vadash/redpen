// @ts-strict

/**
 * @typedef {[number, number]} Range
 * @typedef {readonly [number, number]} ReadonlyRange
 * @typedef {Object} Piece
 * @property {string} text
 * @property {number} start
 * @property {number} end
 * @property {boolean} word
 * @typedef {Object} Sentence
 * @property {number} start
 * @property {number} end
 */

const WORD_CHAR = /[\p{L}\p{N}]/u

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
export function mergeRanges(ranges) {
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
 * @returns {string}
 */
export function blankRanges(text, ranges) {
  /** @type {string[]} */
  const parts = []
  let at = 0
  for (const [start, end] of mergeRanges(ranges)) {
    // biome-ignore lint/style/useUnicodeRegex: the u flag collapses a surrogate pair into one space, so the mask would shrink and every later offset would shift
    parts.push(text.slice(at, start), text.slice(start, end).replace(/[^\n]/g, ' '))
    at = end
  }
  parts.push(text.slice(at))
  return parts.join('')
}

/**
 * @param {ReadonlyArray<ReadonlyRange>} ranges
 * @param {ReadonlyArray<ReadonlyRange>} cuts
 * @returns {Range[]}
 */
export function subtractRanges(ranges, cuts) {
  /** @type {Range[]} */
  const found = []
  for (const range of ranges) subtractOne(range, cuts, found)
  return found
}

/**
 * @param {string} text
 * @returns {Piece[]}
 */
export function pieces(text) {
  return [...text.matchAll(/[\p{L}\p{N}]+|[^\s\p{L}\p{N}]/gu)].map((match) => ({
    text: match[0],
    start: match.index,
    end: match.index + match[0].length,
    word: WORD_CHAR.test(match[0]),
  }))
}

/**
 * @param {string} text
 * @returns {Sentence[]}
 */
export function sentences(text) {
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

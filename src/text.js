// @ts-strict

/** @typedef {import('./types.js').Range} Range */
/** @typedef {import('./types.js').ReadonlyRange} ReadonlyRange */
/** @typedef {import('./types.js').Piece} Piece */
/** @typedef {import('./types.js').Sentence} Sentence */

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
 * @param {ReadonlyArray<number>} [breaks] Offsets whose blanked byte becomes a newline, so the sentence segmenter stops there.
 * @returns {string}
 */
export function blankRanges(text, ranges, breaks = []) {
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
export function subtractRanges(ranges, cuts) {
  const sorted = mergeRanges(cuts)
  /** @type {Range[]} */
  const found = []
  for (const range of ranges) subtractOne(range, sorted, found)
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
    word: HAS_WORD.test(match[0]),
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

export const HAS_WORD = /[\p{L}\p{N}]/u

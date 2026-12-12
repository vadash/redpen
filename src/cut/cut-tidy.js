// @ts-strict

// Sentence-window infrastructure and seam-local line tidy: cleanup
// only ever rewrites inside the windows around a collapse point, so
// untouched sentences stay byte-identical.

const LEADING_BLANK = /^[ \t\n]+/u
const TRAILING_BLANK = /[ \t\n]+$/u
const BLANK_RUN = /\n{3,}/gu
const ANY_WHITESPACE = /\s/u
const SENTENCE_PUNCT = /[.!?…]/u
const CLOSING_QUOTE_CHARS = new Set(['”', '’', '»', '"'])
const QUOTES_AND_BLANKS = /^[”’»" \t]*$/u

/**
 * Whether `at` ends a sentence inside `[0, end]`: a newline, or a
 * sentence terminator followed (past closing quotes) by whitespace
 * or the range end.
 * @param {string} text
 * @param {number} end
 * @param {number} at
 * @returns {boolean}
 */
function isSentenceBoundary(text, end, at) {
  if (text[at] === '\n') return true
  if (!SENTENCE_PUNCT.test(text[at])) return false
  let next = at + 1
  while (next < end && CLOSING_QUOTE_CHARS.has(text[next])) next++
  return next >= end || ANY_WHITESPACE.test(text[next])
}

/**
 * Bounds of the sentence holding `point` inside `[start, end]`: the
 * previous terminator (kept as left context) through the next one,
 * either bound falling back to the range edge. A terminator only
 * bounds when what follows it (past closing quotes) is whitespace
 * or the range end, so a spaced or decimal dot inside the sentence
 * never splits the seam's window. Cleanup only ever rewrites
 * inside these windows, so untouched sentences stay byte-identical.
 * @param {string} text
 * @param {number} start
 * @param {number} end
 * @param {number} point
 * @returns {[number, number]}
 */
function sentenceWindow(text, start, end, point) {
  const from = windowStart(text, start, end, point)
  let to = end
  for (let at = Math.max(point, start); at < end; at++) {
    if (!isSentenceBoundary(text, end, at)) continue
    to = at + 1
    while (to < end && CLOSING_QUOTE_CHARS.has(text[to])) to++
    break
  }
  return [from, to]
}

/**
 * Left edge of `point`'s sentence window: the previous boundary
 * terminator (kept as left context), extended over the sentence
 * before it when the seam lands right after that sentence (only
 * closing quotes and blanks between its end and the point) — such
 * a seam joins the two sentences, and artifacts like the spaced
 * dot in `"hello ."` sit left of it inside the joined sentence.
 * Falls back to `start` when no boundary precedes the point.
 * @param {string} text
 * @param {number} start
 * @param {number} end
 * @param {number} point
 * @returns {number}
 */
function windowStart(text, start, end, point) {
  let from = start
  for (let at = Math.min(point, end) - 1; at >= start; at--) {
    if (!isSentenceBoundary(text, end, at)) continue
    from = at
    let prevEnd = at + 1
    while (prevEnd < end && CLOSING_QUOTE_CHARS.has(text[prevEnd])) prevEnd++
    if (!QUOTES_AND_BLANKS.test(text.slice(prevEnd, Math.min(point, end)))) break
    from = start
    for (let back = at - 1; back >= start; back--) {
      if (isSentenceBoundary(text, end, back)) {
        from = back
        break
      }
    }
    break
  }
  return from
}

/**
 * Merged sentence windows around every collapse point in `[start, end]`.
 * @param {string} text
 * @param {number} start
 * @param {number} end
 * @param {number[]} points
 * @returns {[number, number][]}
 */
function mergedWindows(text, start, end, points) {
  /** @type {[number, number][]} */
  const windows = points
    .filter((point) => point >= start && point <= end)
    .map((point) => sentenceWindow(text, start, end, point))
    .sort((a, b) => a[0] - b[0])
  /** @type {[number, number][]} */
  const merged = []
  for (const [from, to] of windows) {
    const last = merged.at(-1)
    if (last && from <= last[1]) last[1] = Math.max(last[1], to)
    else merged.push([from, to])
  }
  return merged
}

/**
 * Remap indexes through ordered parts covering the whole input.
 * @param {{ from: number, to: number, out: string }[]} parts
 * @param {number[]} points
 * @returns {number[]}
 */
function remapPoints(parts, points) {
  let outAt = 0
  const placed = parts.map((part) => {
    const mapped = { ...part, outAt }
    outAt += part.out.length
    return mapped
  })
  return points.map((point) => {
    for (const part of placed) {
      if (point >= part.from && point <= part.to)
        return part.outAt + Math.min(point - part.from, part.out.length)
    }
    return outAt
  })
}

/**
 * Line-end and blank-run cleanup, seam-local: only lines a collapse
 * point touches lose trailing blanks, only blank runs holding a point
 * collapse, and leading/trailing whitespace trims only when a point
 * lands in it. Untouched text stays byte-identical.
 * @param {string} text
 * @param {number[]} [cutPoints]
 * @returns {{ text: string, cuts: number[] }}
 */
function tidy(text, cutPoints = []) {
  /** @type {{ from: number, to: number, out: string }[]} */
  const lineParts = []
  let lineStart = 0
  const lines = text.split('\n')
  lines.forEach((line, at) => {
    const from = lineStart
    const to = from + line.length
    const touched = cutPoints.some((point) => point >= from && point <= to)
    lineParts.push({ from, to, out: touched ? line.trimEnd() : line })
    if (at < lines.length - 1) lineParts.push({ from: to, to: to + 1, out: '\n' })
    lineStart = to + 1
  })
  const mid = lineParts.map((part) => part.out).join('')
  const midPoints = remapPoints(lineParts, cutPoints)
  const lead = LEADING_BLANK.exec(mid)?.[0].length ?? 0
  const trail = TRAILING_BLANK.exec(mid)?.[0].length ?? 0
  const trimLead = lead > 0 && midPoints.some((point) => point <= lead)
  const trimTrail = trail > 0 && midPoints.some((point) => point >= mid.length - trail)
  const keptEnd = trimTrail ? mid.length - trail : mid.length
  /** @type {{ from: number, to: number, out: string }[]} */
  const parts = []
  let cur = 0
  if (trimLead) {
    parts.push({ from: 0, to: lead, out: '' })
    cur = lead
  }
  for (const run of mid.matchAll(BLANK_RUN)) {
    const runStart = run.index
    const runEnd = runStart + run[0].length
    if (runStart < cur) continue
    if (runStart >= keptEnd) break
    if (runStart > cur) parts.push({ from: cur, to: runStart, out: mid.slice(cur, runStart) })
    const touched = midPoints.some((point) => point >= runStart && point <= runEnd)
    const partEnd = Math.min(runEnd, keptEnd)
    parts.push({
      from: runStart,
      to: partEnd,
      out: touched ? '\n\n' : mid.slice(runStart, partEnd),
    })
    cur = partEnd
  }
  if (cur < keptEnd) parts.push({ from: cur, to: keptEnd, out: mid.slice(cur, keptEnd) })
  if (trimTrail) parts.push({ from: keptEnd, to: mid.length, out: '' })
  return { text: parts.map((part) => part.out).join(''), cuts: remapPoints(parts, midPoints) }
}

export { ANY_WHITESPACE, LEADING_BLANK, SENTENCE_PUNCT, TRAILING_BLANK, mergedWindows, tidy }

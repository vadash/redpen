// @ts-strict

// Sentence-window infrastructure and seam-local line tidy: cleanup
// only ever rewrites inside the windows around a collapse point, so
// untouched sentences stay byte-identical.
/** @typedef {import('../core/types.js').TextPart} TextPart */

const LEADING_BLANK = /^[ \t\n]+/u
const TRAILING_BLANK = /[ \t\n]+$/u
const BLANK_RUN = /\n{3,}/gu
const ANY_WHITESPACE = /\s/u
const SENTENCE_PUNCT = /[.!?…]/u
const CLOSING_QUOTE_CHARS = new Set(['”', '’', '»', '"'])
const QUOTES_AND_BLANKS = /^[”’»" \t]*$/u

/**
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
 * A terminator only bounds the window when whitespace or the range end follows it past closing quotes, so a spaced or decimal dot never splits the seam window.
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
 * Extend the left edge over the sentence before when the seam lands right after that sentence, because the seam joins the two sentences and artifacts such as the spaced dot in `"hello ."` sit left of it inside the joined sentence.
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
 * @param {string} text
 * @param {TextPart[]} parts
 * @param {number[]} points
 * @returns {{ text: string, cuts: number[] }}
 */
function applyParts(text, parts, points) {
  if (parts.length === 0) return { text, cuts: points }
  const out = parts.map((part) => part.out).join('')
  const cuts = points.map((point) => {
    let outAt = 0
    for (const part of parts) {
      if (point >= part.from && point <= part.to)
        return outAt + Math.min(point - part.from, part.out.length)
      outAt += part.out.length
    }
    return outAt
  })
  return { text: out, cuts }
}

/**
 * Only lines a collapse point touches lose trailing blanks, only blank runs holding a point collapse, and leading or trailing whitespace trims only when a point lands in it.
 * @param {string} text
 * @param {number[]} [cutPoints]
 * @returns {{ text: string, cuts: number[] }}
 */
function tidy(text, cutPoints = []) {
  /** @type {TextPart[]} */
  const lineParts = []
  let lineStart = 0
  const lines = text.split('\n')
  lines.forEach((line, at) => {
    const from = lineStart
    const to = from + line.length
    const touched = cutPoints.some((point) => point >= from && point <= to)
    const crlf = at < lines.length - 1 && line.endsWith('\r')
    lineParts.push({ from, to, out: touched ? line.trimEnd() + (crlf ? '\r' : '') : line })
    if (at < lines.length - 1) lineParts.push({ from: to, to: to + 1, out: '\n' })
    lineStart = to + 1
  })
  const { text: mid, cuts: midPoints } = applyParts(text, lineParts, cutPoints)
  const lead = LEADING_BLANK.exec(mid)?.[0].length ?? 0
  const trail = TRAILING_BLANK.exec(mid)?.[0].length ?? 0
  const trimLead = lead > 0 && midPoints.some((point) => point <= lead)
  const trimTrail = trail > 0 && midPoints.some((point) => point >= mid.length - trail)
  const keptEnd = trimTrail ? mid.length - trail : mid.length
  /** @type {TextPart[]} */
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
  return applyParts(mid, parts, midPoints)
}

export {
  ANY_WHITESPACE,
  LEADING_BLANK,
  SENTENCE_PUNCT,
  TRAILING_BLANK,
  applyParts,
  mergedWindows,
  tidy,
}

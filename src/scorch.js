import { splitList } from './lists.js'
import { maskMarkup, pruneEmptyTags, removeText, scanMarkup } from './markup.js'
import { blankRanges, mergeRanges, pieces, sentences } from './text.js'

const STATUS_LINE = /^\s*\[[^\]]*\]\s*$/u
const FIELD_LABEL = /^\s*[A-Za-z][A-Za-z0-9 _-]{0,40}:/u
const ESCAPE = /[.*+?^${}()|[\]\\]/g

function subtract(ranges, cuts) {
  const found = []
  for (const [start, end] of ranges) {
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
  return found
}

function statusRanges(text) {
  const found = []
  let lineStart = 0
  for (const line of text.split('\n')) {
    if (STATUS_LINE.test(line)) found.push([lineStart, lineStart + line.length])
    lineStart += line.length + 1
  }
  return found
}

function labelRanges(text) {
  const found = []
  let lineStart = 0
  for (const line of text.split('\n')) {
    const match = line.match(FIELD_LABEL)
    if (match) found.push([lineStart, lineStart + match[0].length])
    lineStart += line.length + 1
  }
  return found
}

function matcher(words) {
  const unique = [...new Set(words)].sort((a, b) => b.length - a.length)
  if (!unique.length) return null
  return new RegExp(`\\b(?:${unique.map(word => word.replace(ESCAPE, '\\$&')).join('|')})\\b`, 'giu')
}

function clean(text) {
  const { markupRanges, rawRanges } = scanMarkup(text)
  const scrub = (fragment, start, end) => {
    let out = fragment
      .replace(/"[ \t]*"/g, '')
      .replace(/“[ \t]*”/gu, '')
      .replace(/«[ \t]*»/gu, '')
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/[ \t]+([,.;:!?…])/gu, '$1')
      .replace(/[ \t]+\n/g, '\n')
    if (start === 0) out = out.replace(/^[ \t\n]+/u, '')
    if (end === text.length) out = out.replace(/[ \t\n]+$/u, '')
    return out
  }
  const parts = []
  let at = 0
  for (const [start, end] of mergeRanges([...markupRanges, ...rawRanges])) {
    parts.push(scrub(text.slice(at, start), at, start), text.slice(start, end))
    at = end
  }
  parts.push(scrub(text.slice(at), at, text.length))
  return parts.join('')
}

export function scorch(text, settings = {}) {
  const words = splitList(settings.words)
  if (!words.length) return { text, cuts: [] }

  const opaqueTags = settings.opaqueTags ?? []
  const fallback = settings.scorchFallback ?? 0.35
  const scan = scanMarkup(text, { opaqueTags })
  const unclosed = scan.tags.filter(tag => tag.unclosed).map(tag => [tag.openEnd, text.length])
  const masked = blankRanges(maskMarkup(text, { opaqueTags }), [...statusRanges(text), ...unclosed])
  const labels = labelRanges(masked)
  const protectedRanges = mergeRanges([...scan.rawRanges, ...unclosed])

  const pattern = matcher(words)
  if (!pattern) return { text, cuts: [] }

  const matches = [...masked.matchAll(pattern)].map(match => ({
    start: match.index,
    end: match.index + match[0].length,
  })).filter(match => !labels.some(([start, end]) => match.start < end && start < match.end))

  if (!matches.length) return { text, cuts: [] }

  const found = pieces(masked).filter(piece => piece.word)
  const planned = []
  for (const sentence of sentences(masked)) {
    const inSentence = matches.filter(match => match.start < sentence.end && sentence.start < match.end)
    if (!inSentence.length) continue
    const wordPieces = found.filter(piece => piece.start >= sentence.start && piece.end <= sentence.end)
    if (!wordPieces.length) continue
    const removed = wordPieces.filter(piece => inSentence.some(match => piece.start >= match.start && piece.end <= match.end)).length
    if (!removed) continue
    const remaining = wordPieces.length - removed
    const whole = removed / wordPieces.length >= fallback || remaining < 3
    planned.push({
      whole,
      ranges: whole
        ? subtract([[sentence.start, sentence.end]], mergeRanges([...labels, ...protectedRanges]))
        : inSentence.map(match => [match.start, match.end]),
    })
  }

  // Keep the last sentence when removal would take every word, so redpen never reverts the whole reply.
  const collected = mergeRanges(planned.flatMap(entry => entry.ranges))
  const covered = found.every(piece => collected.some(([start, end]) => piece.start >= start && piece.end <= end))
  if (covered) {
    const last = planned.findLast(entry => entry.whole && entry.ranges.length)
    if (last) last.ranges = []
  }

  const removals = planned.flatMap(entry => entry.ranges)
  if (!removals.length) return { text, cuts: [] }

  const ranges = mergeRanges(removals)
  const cuts = ranges
    .map(([start, end]) => ({ kind: 'scorch', removed: text.slice(start, end).trim() }))
    .filter(cut => cut.removed)
  if (!cuts.length) return { text, cuts: [] }
  const removed = removeText(text, ranges, scan.markupRanges)
  return { text: clean(pruneEmptyTags(removed, { opaqueTags })), cuts }
}

// @ts-strict

/** @typedef {import('../core/types.js').Range} Range */
/** @typedef {import('../core/types.js').Score} Score */
/** @typedef {import('../core/types.js').Settings} Settings */
/** @typedef {import('../core/types.js').ModelDecision} ModelDecision */
/** @typedef {import('../core/types.js').Cut} Cut */
/** @typedef {import('../core/types.js').ReadonlyRange} ReadonlyRange */
/**
 * @typedef {Object} KeptSegment
 * @property {number} origStart
 * @property {number} interStart
 * @property {number} interEnd
 */

import { lowercaseAfter, trailingQuote } from './cut-text.js'
import { modelCuts } from './cut-model.js'
import { plan } from './cut-scorch.js'
import { effectiveOpaqueTags, splitList } from '../lists/lists.js'
import {
  LANES,
  parseMarkup,
  pruneEmptyTagsMapped,
  quoteRanges,
  removeRanges,
} from '../core/markup.js'
import { HAS_WORD, blankRanges, mergeRanges, subtractRanges } from '../core/text.js'
/**
 * Index of original position `at` in the text with `dropped` removed.
 * Removal keeps markup bytes inside a range, so only dropped ranges
 * ending at or before `at` shift it.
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
 * Ranges indexing the text with `dropped` removed, back in original
 * coordinates. Removal holds markup bytes in place even inside a
 * dropped range, so kept segments follow the ranges actually dropped.
 * Range ends map inclusively, so an end on a segment joint stays with
 * the segment it closes.
 * @param {string} text
 * @param {Range[]} dropped
 * @param {Range[]} intermediateRanges
 * @returns {Range[]}
 */
function mapSpans(text, dropped, intermediateRanges) {
  if (intermediateRanges.length === 0) return []
  if (dropped.length === 0) return mergeRanges(intermediateRanges)
  /** @type {KeptSegment[]} */
  const segments = []
  let origAt = 0
  let interAt = 0
  for (const [start, end] of dropped) {
    if (start > origAt)
      segments.push({
        origStart: origAt,
        interStart: interAt,
        interEnd: interAt + (start - origAt),
      })
    interAt += start - origAt
    origAt = end
  }
  if (origAt < text.length)
    segments.push({
      origStart: origAt,
      interStart: interAt,
      interEnd: interAt + (text.length - origAt),
    })
  /**
   * @param {number} at
   * @param {boolean} inclusive
   * @returns {number}
   */
  const mapAt = (at, inclusive) => {
    for (const segment of segments) {
      if (inclusive ? at <= segment.interEnd : at < segment.interEnd)
        return segment.origStart + (at - segment.interStart)
    }
    return text.length
  }
  return mergeRanges(
    intermediateRanges.map(
      ([start, end]) => /** @type {Range} */ ([mapAt(start, false), mapAt(end, true)]),
    ),
  )
}

/**
 * Slicer for ranges indexing the text with `dropped` removed: slices the
 * original text, so casing a removal in the intermediate text cannot
 * change the hit text.
 * @param {string} text
 * @param {Range[]} dropped
 * @returns {(start: number, end: number) => string}
 */
function originalSurface(text, dropped) {
  return (start, end) => {
    const [mapped] = mapSpans(text, dropped, /** @type {Range[]} */ ([[start, end]]))
    return mapped ? text.slice(mapped[0], mapped[1]) : ''
  }
}
/**
 * One report entry for `span`: `removed` is the trimmed original slice, so slice(span) reconciles with `removed` up to surrounding whitespace.
 * @param {string} text
 * @param {string} kind
 * @param {Range} span
 * @param {number} [score]
 * @returns {Cut}
 */
function cutOf(text, kind, span, score) {
  const raw = text.slice(span[0], span[1])
  const lead = raw.length - raw.trimStart().length
  const removed = raw.trim()
  return {
    kind,
    ...(score !== undefined ? { score } : {}),
    removed,
    span: /** @type {Range} */ ([span[0] + lead, span[0] + lead + removed.length]),
  }
}

/**
 * @param {Partial<Settings>} [settings]
 * @returns {Settings}
 */
function configOf(settings) {
  return { ...DEFAULTS, ...settings, opaqueTags: effectiveOpaqueTags(settings ?? {}) }
}

/**
 * Report entries in original coordinates: model entries (a `both` cut reports head and tail separately) minus any a scorch span overlaps, then scorch entries mapped back through the model removal with `removed` recomputed from the original so casing the head pass changed cannot break slice(span) === removed. Scorch spans split at model-removal seams: a partial match in the intermediate text can join kept text on either side of a dropped model range, and `mapSpans` alone would wrap it across the gap, overlapping the model entry for the gap. A `whole` span promoted over the remainder splits the same way, so the enclosed model cut keeps its own entry instead of being subsumed into the scorch hit.
 * @param {string} text
 * @param {ModelDecision[]} model
 * @param {Cut[]} scorchCuts
 * @param {Range[]} dropped
 * @returns {Cut[]}
 */
function reportCuts(text, model, scorchCuts, dropped) {
  const modelReport = model.flatMap((cut) =>
    cut.kind === 'both'
      ? cut.ranges.map(([start, end], at) =>
          cutOf(text, at === 0 ? 'head' : 'tail', [start, end], cut.score),
        )
      : [cutOf(text, cut.kind, cut.ranges[0], cut.score)],
  )
  // A seam piece holding only tag bytes (`<em class="x">`) has no word
  // outside markup, even though the tag letters pass a raw HAS_WORD test.
  const masked = blankRanges(text, parseMarkup(text).lane(LANES.scorch).tokenRanges)
  const scorchReport = scorchCuts.flatMap((cut) => {
    const span = /** @type {Range} */ (mapSpans(text, dropped, [cut.span])[0])
    const pieces = subtractRanges([span], dropped)
    return pieces
      .map((piece) => {
        const trimmed = cutOf(text, 'scorch', piece)
        return { ...cut, span: trimmed.span, removed: trimmed.removed }
      })
      .filter((entry) => entry.removed && HAS_WORD.test(masked.slice(entry.span[0], entry.span[1])))
  })
  /**
   * @param {Range} a
   * @param {Range} b
   * @returns {boolean}
   */
  const overlaps = (a, b) => a[0] < b[1] && b[0] < a[1]
  return [
    ...modelReport.filter((cut) => !scorchReport.some((entry) => overlaps(cut.span, entry.span))),
    ...scorchReport,
  ]
}
// The finishing pass: capitalise what a cut orphaned and run the one
// cleanup order.

/**
 * `out` with the letter at original index `letterAt` uppercased. Removal keeps markup bytes inside a range, so only the dropped ranges before the letter shift its index in `out`.
 * @param {string} out
 * @param {Range[]} dropped
 * @param {number} letterAt
 * @returns {string}
 */
function uppercaseShifted(out, dropped, letterAt) {
  const at = shiftedIndex(dropped, letterAt)
  const upper = (out[at] ?? '').toUpperCase()
  // Some letters uppercase to more than one character (ß -> SS, ﬁ -> FI).
  // Splicing that in would grow `out` by a character and shift every later
  // offset, breaking the coordinate invariant the span mapping relies on,
  // so only a 1:1 uppercase is applied and the letter keeps its casing.
  if (upper.length !== 1) return out
  return out.slice(0, at) + upper + out.slice(at + 1)
}

/**
 * Uppercase the orphaned lowercase letter each removed range leaves behind, as found by `letterOf`.
 * @param {Range[]} ranges
 * @param {{ text: string, dropped: Range[] }} removal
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

/** Words that continue a kept clause after a removed quote, never open one. */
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

const LABEL_TERMINATOR = /[.!?…]/u
const WORD_LETTERS = /^\p{L}+/u

/**
 * Whether the removed range at `at` opened a sentence (or a HUD label
 * row): walking back over spaces, emphasis, opening quotes, and tags
 * reaches the string start, a sentence terminator, or a label colon.
 * A mid-sentence quote (`She whispered, "...," and bolted.`) reaches a
 * comma instead, and its following word continues the kept clause.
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
 * A removed quote can orphan its lowercase attribution (`"..." she`): capitalise that letter so the kept sentence still reads as a sentence. Emphasis markers and HTML tags may sit between the quote and the attribution, but a space or tab in the gap is still required.
 * @param {string} text
 * @param {Range[]} ranges
 * @param {{ text: string, dropped: Range[] }} removal
 * @returns {string}
 */
function capitaliseAttributions(text, ranges, removal) {
  return capitalise(ranges, removal, (start, end) => {
    // A conjunction or adverb after the quote continues the kept clause
    // (`She whispered, and bolted.`), never a new sentence opener.
    const quote = trailingQuote(text, start, end)
    if (quote < 0 || !quoteOpensSentence(text, start)) return -1
    const letter = lowercaseAfter(text, quote + 1, { spaced: true, ranges })
    if (letter < 0) return -1
    const bare = (WORD_LETTERS.exec(text.slice(letter))?.[0] ?? '').toLowerCase()
    return CONTINUATION_WORDS.has(bare) || bare.endsWith('ly') ? -1 : letter
  })
}

/**
 * A head cut removes the capitalised opener of its clause, so capitalise the lowercase letter that now starts the kept sentence.
 * @param {string} text
 * @param {Range[]} heads
 * @param {Range[]} ranges
 * @param {{ text: string, dropped: Range[] }} removal
 * @returns {string}
 */
function capitaliseHeads(text, heads, ranges, removal) {
  return capitalise(heads, removal, (start, end) =>
    // A head cut after a quote (`"Wait," her jaw clenched, she walked.`)
    // leaves a continuation of the opening sentence, not a new one:
    // capitalising it would fake a sentence break at the seam.
    isSentenceOpening(text, start) ? lowercaseAfter(text, end, { newline: true, ranges }) : -1,
  )
}

/** Inline formatting tags a sentence opening may sit inside (`"<em>…`). */
/** Mirrored in src/app/debug-export.js; keep in sync. */
const INLINE_FORMATTING_TAGS = new Set([
  'a',
  'b',
  'em',
  'i',
  'mark',
  's',
  'small',
  'strong',
  'sub',
  'sup',
  'u',
])
const INLINE_TAG_NAME = /^<\/?([a-z][\w-]*)/iu

/**
 * Whether `start` opens a sentence or quote: only start-of-string,
 * whitespace, emphasis, an opening quote, or inline formatting tags
 * precede it, ending at a sentence terminator, a line break, or the
 * string start. Other tags never qualify: HUD content after
 * `<sola_hud>` keeps its casing.
 * @param {string} text
 * @param {number} start
 * @returns {boolean}
 */
function isSentenceOpening(text, start) {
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
      const name =
        open >= 0 ? INLINE_TAG_NAME.exec(text.slice(open, i + 1))?.[1]?.toLowerCase() : undefined
      if (!name || !INLINE_FORMATTING_TAGS.has(name)) break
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
    char === '’' ||
    char === '»'
  )
}

/**
 * A scorch cut at a sentence or quote opening can orphan its lowercase
 * opener (`"No no no, you…"` keeps `"you…"` after cleanup strips the
 * comma): capitalise that letter, mirroring `capitaliseHeads`.
 * Mid-sentence cuts never qualify.
 * @param {string} text
 * @param {Range[]} ranges
 * @param {{ text: string, dropped: Range[] }} removal
 * @returns {string}
 */
function capitaliseScorchHeads(text, ranges, removal) {
  return capitalise(ranges, removal, (start, end) =>
    isSentenceOpening(text, start)
      ? lowercaseAfter(text, end, {
          newline: true,
          carriageReturn: true,
          punctuation: true,
          ranges,
        })
      : -1,
  )
}

const LEADING_BLANK = /^[ \t\n]+/u
const TRAILING_BLANK = /[ \t\n]+$/u
const LEADING_PUNCTUATION = /^[,;:]\s*/u
const TRAILING_COMMA_SEMICOLON = /[,;]+$/u
const TRAILING_QUOTED_COMMA = /[,;]+([”’»"])$/u
const SPACE_OR_MARKER = /[\s*_]/u
const SENTENCE_START = /[\p{Lu}\d“"«'‘’.\-—–[(…]/u
// The space allowance covers a seam-joined pair (`hand, <cut>okay.</cut>"`
// leaves `hand, "`): the comma and its quote sit apart until spacing cleanup.
const FRAGMENT_TRAILING_QUOTED_COMMA = /[,;]+[ \t]*([”’»"])([ \t\n]*)$/u
const ANY_WHITESPACE = /\s/u
const OPEN_PREV = /[\s([{"'“«\-—–]/u
const CLOSE_NEXT = /[\s.,;:!?…)}\]"”»]/u
const SENTENCE_PUNCT = /[.!?…]/u
const CLAUSE_PUNCT = /[,.;:!?…]/u
const DOUBLE_SPACE_AFTER = /(?<=\S)[ \t]{2,}/gu
const CLOSING_QUOTE_CHARS = new Set(['”', '’', '»', '"'])
const QUOTES_AND_BLANKS = /^[”’»" \t]*$/u
const BLANK_RUN = /\n{3,}/gu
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
 * First index at or after `from` past skip ranges, whitespace, and
 * emphasis markers, or the text end when nothing follows.
 * @param {string} text
 * @param {ReadonlyArray<ReadonlyRange>} skip
 * @param {number} from
 * @returns {number}
 */
function pastSkip(text, skip, from) {
  let at = from
  while (at < text.length) {
    let jumped = false
    for (const [rangeStart, rangeEnd] of skip) {
      if (rangeStart > at) break
      if (at < rangeEnd) {
        at = rangeEnd
        jumped = true
        break
      }
    }
    if (jumped) continue
    if (SPACE_OR_MARKER.test(text[at])) {
      at++
      continue
    }
    break
  }
  return at
}
/**
 * Parts covering `[from, to]`: rendered sentence windows around the
 * collapse points inside, verbatim everywhere else, so untouched
 * sentences keep their bytes (spacing, quotes, comma placement).
 * @param {string} text
 * @param {number} from
 * @param {number} to
 * @param {number[]} cutPoints
 * @param {(fragment: string, start: number, end: number) => string} render
 * @returns {{ from: number, to: number, out: string }[]}
 */
function windowParts(text, from, to, cutPoints, render) {
  const windows = mergedWindows(text, from, to, cutPoints)
  if (windows.length === 0) return [{ from, to, out: text.slice(from, to) }]
  /** @type {{ from: number, to: number, out: string }[]} */
  const out = []
  let cur = from
  for (const [winFrom, winTo] of windows) {
    if (winFrom > cur) out.push({ from: cur, to: winFrom, out: text.slice(cur, winFrom) })
    out.push({
      from: winFrom,
      to: winTo,
      out: render(text.slice(winFrom, winTo), winFrom, winTo),
    })
    cur = winTo
  }
  if (cur < to) out.push({ from: cur, to, out: text.slice(cur, to) })
  return out
}

/**
 * @param {string} text
 * @param {string | string[]} [opaqueTags]
 * @param {boolean} [scorchOpaque] Scrub opaque spacing only when the scorch lane may cut inside opaque tags; otherwise HUD text stays verbatim.
 * @param {number[]} [cutPoints] Collapse points to remap into cleaned coordinates.
 * @returns {{ text: string, cuts: number[] }}
 */
function clean(text, opaqueTags = [], scorchOpaque = false, cutPoints = []) {
  const lane = parseMarkup(text, { opaqueTags }).lane(LANES.model)
  const skip = lane.skipRanges
  // Token ranges stay verbatim: scrubbing them would rewrite nested markup and raw blocks inside an opaque element.
  const opaque = scorchOpaque ? subtractRanges(lane.opaqueRanges, lane.tokenRanges) : []
  const closingStraight = closingStraightOf(text, lane.tokenRanges)
  /** @type {(value: string) => string} */
  const stripEmptyQuotes = (value) =>
    value
      // A spaced pair is a closing quote next to an opening one
      // (`"I'm fine," "Wait …` after a cut), not an empty quote.
      .replace(/""/gu, '')
      .replace(/“[ \t]*”/gu, '')
      .replace(/«[ \t]*»/gu, '')
  /**
   * Whether the text at `from` (a fragment end, just before a skip
   * range) resumes with a new sentence: past the skip it reaches a
   * capital, a digit, an opening quote, or the end of the text. A
   * lowercase letter is an attribution continuing the quote, so its
   * comma stays.
   * @param {number} from
   * @returns {boolean}
   */
  const nextIsSentence = (from) => {
    const at = pastSkip(text, skip, from)
    return at >= text.length || SENTENCE_START.test(text[at])
  }
  /**
   * Whether nothing but skip ranges, whitespace, and emphasis markers
   * follows `from`: a quoted comma there ends the reply, so it is
   * orphaned even when the cut seam landed in an earlier fragment.
   * @param {number} from
   * @returns {boolean}
   */
  const nothingAfter = (from) => pastSkip(text, skip, from) >= text.length
  /** @type {(fragment: string, start: number, end: number) => string} */
  const scrub = (fragment, start, end) => {
    // A cut seam between a quoted comma and what follows: the collapse
    // point lands in that gap. Normal dialogue (`"Stop it," Alice
    // snapped.`) has no seam there, so its comma stays.
    /** @type {(from: number, to: number) => boolean} */
    const atCut = (from, to) => cutPoints.some((point) => point > from && point <= to)
    const rawTrailing = FRAGMENT_TRAILING_QUOTED_COMMA.exec(fragment)
    const orphanAtEnd = rawTrailing !== null && atCut(start + rawTrailing.index, end)
    let out = fragment.replace(
      /,[ \t]*([”’»"])(\s+)(?=[*_]*[\p{Lu}\d“"«'‘’.\-—–[(…])/gu,
      (whole, quote, spaces, offset) =>
        atCut(start + offset, start + offset + whole.length) ? `${quote}${spaces}` : whole,
    )
    out = stripEmptyQuotes(closeQuoteSpaces(out, start, closingStraight))
      // A deletion at a quote's start can leave `", ` behind. A dot before
      // a digit is a decimal (`".50 caliber"`), never that orphan.
      .replace(/(^|\s)(["“«])\s*(?:[,;:]+|\.(?![\d.]))\s*/gu, '$1$2')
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
    if (end === text.length) {
      out = out.replace(TRAILING_BLANK, '')
      // Terminal orphaned comma inside the closing quote (`"I'm fine,"`):
      // the narration it joined was cut at that seam, leaving nothing
      // after the quote.
      if (orphanAtEnd) out = out.replace(TRAILING_QUOTED_COMMA, '$1')
      out = out.replace(TRAILING_COMMA_SEMICOLON, '').replace(TRAILING_BLANK, '')
    }
    // A quoted comma at a fragment end (just before a tag) is orphaned
    // the same way when a cut seam sits there, nothing follows at all,
    // and what follows the tag starts a sentence
    // (`<em>"I'm fine,"</em>` at the reply end).
    if (end < text.length && (orphanAtEnd || nothingAfter(end)) && nextIsSentence(end)) {
      const trailing = FRAGMENT_TRAILING_QUOTED_COMMA.exec(out)
      if (trailing) out = out.slice(0, trailing.index) + trailing[1] + trailing[2]
    }
    return out
  }
  /**
   * Scrub parts for one narration fragment, plus the reply-tail rule:
   * a quoted comma at a fragment end with nothing after it is an
   * orphan when any seam exists in the reply, even in an earlier
   * fragment (`<em>"I'm fine,"</em>` at the end).
   * @param {number} from
   * @param {number} to
   * @returns {{ from: number, to: number, out: string }[]}
   */
  const scrubFragment = (from, to) => {
    const list = windowParts(text, from, to, cutPoints, scrub)
    if (cutPoints.length === 0 || !nothingAfter(to) || !nextIsSentence(to)) return list
    const last = list.at(-1)
    if (!last || last.to !== to) return list
    const trailing = FRAGMENT_TRAILING_QUOTED_COMMA.exec(last.out)
    if (trailing) last.out = last.out.slice(0, trailing.index) + trailing[1] + trailing[2]
    return list
  }

  /** @type {{ from: number, to: number, out: string }[]} */
  const parts = []
  let at = 0
  for (const [start, end] of skip) {
    parts.push(...scrubFragment(at, start))
    let cur = start
    for (const [opaqueStart, opaqueEnd] of opaque) {
      const from = Math.max(cur, opaqueStart, start)
      const to = Math.min(opaqueEnd, end)
      if (from >= to) continue
      if (from > cur) parts.push({ from: cur, to: from, out: text.slice(cur, from) })
      parts.push(...windowParts(text, from, to, cutPoints, (fragment) => opaqueScrub(fragment)))
      cur = to
    }
    parts.push({ from: cur, to: end, out: text.slice(cur, end) })
    at = end
  }
  parts.push(...scrubFragment(at, text.length))
  let outAt = 0
  const placed = parts.map((part) => {
    const mapped = { ...part, outAt }
    outAt += part.out.length
    return mapped
  })
  const out = parts.map((part) => part.out).join('')
  const cuts = cutPoints.map((point) => {
    for (const part of placed) {
      if (point >= part.from && point <= part.to)
        return part.outAt + Math.min(point - part.from, part.out.length)
    }
    return out.length
  })
  return { text: out, cuts }
}
/**
 * Remove emphasis markers (`*`/`_`) a cut orphaned: a run with no
 * partner in the remnant, sitting at a clause or sentence boundary
 * (`She *let out a breath.*` cut whole leaves the closer behind, and
 * the segmenter hands it to the next sentence). Paired markers —
 * including spans over several sentences — survive, as do lone
 * asterisks in ordinary prose (`2 * 3`, a footnote `word*`): only
 * boundary-adjacent orphans go. Tags and raw ranges are masked out
 * of the scan so an attribute marker cannot pair or orphan.
 * @param {string} text
 * @param {string | string[]} [opaqueTags]
 * @param {number[]} [cutPoints] Collapse points in `text` coordinates;
 * only orphans inside a seam's sentence window drop, and the trailing
 * double-space collapse stays inside those windows.
 * @returns {string}
 */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one marker scan; splitting it scatters the pairing state
function stripOrphanEmphasis(text, opaqueTags = [], cutPoints = []) {
  if (cutPoints.length === 0) return text
  const masked = blankRanges(text, parseMarkup(text, { opaqueTags }).lane(LANES.model).tokenRanges)
  /**
   * @typedef {Object} MarkerRun
   * @property {number} start
   * @property {number} end
   * @property {string} marker
   * @property {boolean} canOpen
   * @property {boolean} canClose
   * @property {string} before Last non-whitespace char before the run, or ''.
   */
  /** @type {MarkerRun[]} */
  const runs = []
  for (let at = 0; at < masked.length; at++) {
    const marker = masked[at]
    if (marker !== '*' && marker !== '_') continue
    if (at > 0 && masked[at - 1] === marker) continue
    let end = at + 1
    while (masked[end] === marker) end++
    const prev = at > 0 ? masked[at - 1] : ''
    const next = end < masked.length ? masked[end] : ''
    let before = ''
    for (let back = at - 1; back >= 0; back--) {
      if (!ANY_WHITESPACE.test(masked[back])) {
        before = masked[back]
        break
      }
    }
    const canOpen =
      next !== '' && !ANY_WHITESPACE.test(next) && (prev === '' || OPEN_PREV.test(prev))
    const canClose =
      (prev !== '' && !ANY_WHITESPACE.test(prev) && (next === '' || CLOSE_NEXT.test(next))) ||
      (ANY_WHITESPACE.test(prev) &&
        SENTENCE_PUNCT.test(before) &&
        (next === '' || ANY_WHITESPACE.test(next)))
    // A run followed by whitespace at a clause or sentence boundary can
    // never open emphasis: a head cut left it behind (`**Heart …,** she
    // walked` leaves `**** she walked`). Single `*` runs stay out so
    // list bullets (`* item`) survive; `_` has no bullet meaning.
    const stray =
      (marker === '_' || end - at >= 2) &&
      (before === '' || CLAUSE_PUNCT.test(before)) &&
      (next === '' || ANY_WHITESPACE.test(next))
    if (canOpen || canClose || stray)
      runs.push({ start: at, end, marker, canOpen, canClose, before })
  }
  /** @type {Map<string, MarkerRun[]>} */
  const open = new Map()
  /** @type {MarkerRun[]} */
  const orphans = []
  for (const run of runs) {
    const stack = open.get(run.marker) ?? []
    if (run.canClose && stack.length > 0) stack.pop()
    else if (run.canOpen) stack.push(run)
    else orphans.push(run)
    open.set(run.marker, stack)
  }
  for (const stack of open.values()) orphans.push(...stack)
  const boundary = (run) => run.before === '' || CLAUSE_PUNCT.test(run.before)
  const windows = mergedWindows(text, 0, text.length, cutPoints)
  const inWindow = (/** @type {number} */ at) => windows.some(([from, to]) => at >= from && at < to)
  const drop = orphans.filter((run) => boundary(run) && inWindow(run.start))
  if (drop.length === 0) return text
  /** @type {Set<number>} */
  const gone = new Set()
  for (const run of drop) for (let at = run.start; at < run.end; at++) gone.add(at)
  const joined = text
    .split('')
    .filter((_, at) => !gone.has(at))
    .join('')
  /** @param {number} pos */
  const shiftOf = (pos) => [...gone].filter((at) => at < pos).length
  const joinedWindows = windows.map(([from, to]) => [from - shiftOf(from), to - shiftOf(to)])
  const collapsed = joined.replace(DOUBLE_SPACE_AFTER, (whole, offset) =>
    joinedWindows.some(([from, to]) => offset + whole.length > from && offset < to) ? ' ' : whole,
  )
  return drop.some((run) => run.start === 0) ? collapsed.replace(LEADING_BLANK, '') : collapsed
}
/**
 * The one cleanup order every cut remnant passes through: prune the
 * tags the cuts emptied, scrub quotes and spacing, prune again in
 * case scrubbing emptied a tag, then tidy line ends. Both lanes feed
 * this sequence once, so neither lane leaves its own spacing behind.
 * `cutPoints` are collapse points in `text` coordinates; each pass
 * remaps them, so pre-existing empty tags outside the cuts survive.
 * @param {string} text
 * @param {string | string[]} opaqueTags
 * @param {boolean} scorchOpaque
 * @param {number[]} cutPoints
 * @returns {string}
 */
function cleanup(text, opaqueTags, scorchOpaque, cutPoints) {
  const pruned = pruneEmptyTagsMapped(text, { opaqueTags, cuts: cutPoints })
  const cleaned = clean(pruned.text, opaqueTags, scorchOpaque, pruned.cuts ?? [])
  const repruned = pruneEmptyTagsMapped(cleaned.text, { opaqueTags, cuts: cleaned.cuts })
  const tidied = tidy(repruned.text, repruned.cuts ?? [])
  return stripOrphanEmphasis(tidied.text, opaqueTags, tidied.cuts)
}
/**
 * Post-cut sequence: remove model ranges, capitalise what a head cut orphaned, plan scorch on the remainder, remove those, capitalise what a fallen quote orphaned, run cleanup, and map scorch spans back through the model removal. A remnant that empties the reply, loses every word, or changes nothing reverts to `text`. Scorch spans split at model-removal seams in the report, so a model cut enclosed by a scorch `whole` promotion keeps its own entry.
 * @param {string} text
 * @param {ModelDecision[]} model
 * @param {Settings} settings
 * @param {string[]} [priors] Previous replies' texts for the repeat gate, applied after the model lane.
 * @param {import('../core/types.js').UdParse} [udParse] UD parser for scorch arc verdicts.
 * @returns {Promise<{ text: string, cuts: Cut[], spans: Range[], failed: boolean }>}
 */
async function applyCuts(text, model, settings, priors, udParse) {
  const modelRanges = model.flatMap((cut) => cut.ranges)
  const heads = model.flatMap((cut) =>
    cut.kind === 'head' || cut.kind === 'both' ? [cut.ranges[0]] : [],
  )
  const removal = modelRanges.length > 0 ? removeRanges(text, modelRanges) : null
  const intermediate = removal ? capitaliseHeads(text, heads, modelRanges, removal) : text
  const dropped = removal?.dropped ?? []
  const planned = await plan(
    intermediate,
    settings,
    originalSurface(text, dropped),
    priors,
    udParse,
  )
  const scorchCuts = planned.ranges
    .map((range, at) => ({ ...cutOf(intermediate, 'scorch', range), why: planned.whys[at] }))
    .filter((cut) => cut.removed)
  const scorchRanges = scorchCuts.length > 0 ? planned.ranges : []
  let cutText = intermediate
  /** @type {Range[]} */
  let scorchDropped = []
  if (scorchRanges.length > 0) {
    const scorchRemoval = removeRanges(intermediate, scorchRanges)
    scorchDropped = scorchRemoval.dropped
    const attributed = capitaliseAttributions(intermediate, scorchRanges, scorchRemoval)
    cutText = capitaliseScorchHeads(intermediate, scorchRanges, {
      text: attributed,
      dropped: scorchRemoval.dropped,
    })
  }
  const cuts = reportCuts(text, model, scorchCuts, dropped)
  if (cuts.length === 0) return { text, cuts: [], spans: [], failed: false }

  // Collapse points in cutText coordinates: where each dropped segment
  // landed after both removals. Cleanup prunes only tags holding a point.
  const cutPoints = [
    ...dropped.map(([from]) => shiftedIndex(scorchDropped, shiftedIndex(dropped, from))),
    ...scorchDropped.map(([from]) => shiftedIndex(scorchDropped, from)),
  ]
  const result = cleanup(
    cutText,
    settings.opaqueTags ?? [],
    settings.scorchOpaque ?? false,
    cutPoints,
  )
  if (!result) return { text, cuts: [], spans: [], failed: false }
  if (!HAS_WORD.test(result) && HAS_WORD.test(text))
    return { text, cuts: [], spans: [], failed: false }
  if (result === text) return { text, cuts: [], spans: [], failed: false }
  const spans = mergeRanges([...modelRanges, ...mapSpans(text, dropped, scorchRanges)])
  return { text: result, cuts, spans, failed: false }
}

/**
 * @param {string} text
 * @param {Score} score
 * @param {Partial<Settings>} [settings]
 * @param {string[]} [priors] Previous eligible replies' texts, already source-selected and windowed by the caller; absent or empty means repeat-gated entries never fire.
 * @returns {Promise<{ text: string, cuts: Cut[], spans: Range[], failed: boolean }>}
 */
export async function redpen(text, score, settings = DEFAULTS, priors = []) {
  const config = configOf(settings)
  /** @type {ModelDecision[]} */
  let model
  try {
    model = await modelCuts(text, score, config)
  } catch (error) {
    // A UD asset failure aborts the operation: no fail-open parse exists.
    if (
      error !== null &&
      typeof error === 'object' &&
      /** @type {{ code?: string }} */ (error).code === 'REDPEN_ASSET'
    )
      throw error
    // biome-ignore lint/suspicious/noConsole: a scorer failure must stay visible to the host user because the host gives no other error channel here
    console.error('redpen: scorer failed', error)
    return { text, cuts: [], spans: [], failed: true }
  }
  return applyCuts(text, model, config, priors, score.udParse)
}

/** @type {Readonly<Settings>} */
export const DEFAULTS = Object.freeze({
  threshold: 0.95,
  maxCutFraction: 0.25,
  cutSentences: true,
  cutTails: true,
  scorchFallback: 0.25,
  useDefaultWords: true,
  customWords: '',
  ignoredKeys: Object.freeze([]),
  useDefaultOpaqueTags: true,
  customOpaqueTags: '',
  scorchOpaque: false,
  packClerical: true,
  packLegal: true,
  packCounting: true,
  packQuips: true,
  packMelodrama: true,
  packBody: true,
  packErotica: true,
})

/**
 * Fingerprint over every DEFAULTS field plus the derived effective
 * opaque list, so a new setting joins clean-record rescans without a
 * second list to update. String and array settings are lists; they
 * normalize through `splitList` and sort, so spellings of one list and
 * `ignoredKeys` insertion orders fingerprint alike (a clean record under
 * the same ignore set in another order must not rescan).
 * @param {Partial<Settings>} [settings]
 * @returns {string}
 */
export function fingerprintOf(settings) {
  const config = configOf(settings)
  return JSON.stringify(
    [...Object.keys(DEFAULTS), 'opaqueTags'].map((name) => {
      const value = config[/** @type {keyof Settings} */ (name)]
      return typeof value === 'string' || Array.isArray(value) ? splitList(value).sort() : value
    }),
  )
}

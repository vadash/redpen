// @ts-strict

// The one cleanup order every cut remnant passes through, plus the
// slice-text scrub the remainder preview shares through
// `scrubFragmentText`/`parityClosingQuotes`.
/** @typedef {import('../core/types.js').Range} Range */
/** @typedef {import('../core/types.js').ReadonlyRange} ReadonlyRange */

import { LANES, parseMarkup, pruneEmptyTagsMapped } from '../core/markup.js'
import { quoteRanges } from '../core/markup-labels.js'
import { blankRanges, subtractRanges } from '../core/text.js'
import {
  ANY_WHITESPACE,
  LEADING_BLANK,
  SENTENCE_PUNCT,
  TRAILING_BLANK,
  mergedWindows,
  tidy,
} from './cut-tidy.js'

const LEADING_PUNCTUATION = /^[,;:]\s*/u
const TRAILING_COMMA_SEMICOLON = /[,;]+$/u
const TRAILING_QUOTED_COMMA = /[,;]+([”’»"])$/u
const SPACE_OR_MARKER = /[\s*_]/u
const SENTENCE_START = /[\p{Lu}\d“"«'‘’.\-—–[(…]/u
// The space allowance covers a seam-joined pair (`hand, <cut>okay.</cut>"`
// leaves `hand, "`): the comma and its quote sit apart until spacing cleanup.
const FRAGMENT_TRAILING_QUOTED_COMMA = /[,;]+[ \t]*([”’»"])([ \t\n]*)$/u
const OPEN_PREV = /[\s([{"'“«\-—–]/u
const CLOSE_NEXT = /[\s.,;:!?…)}\]"”»]/u
const CLAUSE_PUNCT = /[,.;:!?…]/u
const DOUBLE_SPACE_AFTER = /(?<=\S)[ \t]{2,}/gu

/**
 * @param {string} value
 * @returns {string}
 */
function stripEmptyQuotes(value) {
  return (
    value
      // A spaced pair is a closing quote next to an opening one
      // (`"I'm fine," "Wait …` after a cut), not an empty quote.
      .replace(/""/gu, '')
      .replace(/“[ \t]*”/gu, '')
      .replace(/«[ \t]*»/gu, '')
  )
}

/**
 * Spaces before a closing straight quote: smart closers always collapse
 * (unless `smartClosers` is off, for the slice scrub that strips empty
 * quotes first); a straight quote collapses only when its index,
 * offset by `start`, is in `closingStraight`, so an opening ` "`
 * keeps its separating space.
 * @param {string} fragment
 * @param {ReadonlySet<number>} closingStraight Indexes of straight closing quotes, in `fragment` coordinates plus `start`.
 * @param {number} [start] Absolute offset of `fragment` in the paired text.
 * @param {boolean} [smartClosers]
 * @returns {string}
 */
function closeQuoteSpaces(fragment, closingStraight, start = 0, smartClosers = true) {
  let out = ''
  let last = 0
  for (const match of fragment.matchAll(/[ \t]+"/gu)) {
    const quoteAt = start + match.index + match[0].length - 1
    out += fragment.slice(last, match.index)
    out += closingStraight.has(quoteAt) ? '"' : match[0]
    last = match.index + match[0].length
  }
  out += fragment.slice(last)
  return smartClosers ? out.replace(/[ \t]+([”’»])/gu, '$1') : out
}

/**
 * Indexes of straight closing quotes paired over slice text alone: an
 * odd-positioned quote is an opener and keeps its separating space.
 * @param {string} text
 * @returns {Set<number>}
 */
function parityClosingQuotes(text) {
  /** @type {Set<number>} */
  const closing = new Set()
  let inside = false
  for (let at = 0; at < text.length; at++) {
    if (text[at] !== '"') continue
    if (inside) closing.add(at)
    inside = !inside
  }
  return closing
}

/**
 * Seam spacing of one fragment: close straight quotes, strip empty
 * quotes and opening-quote punctuation, then collapse comma runs and
 * spaced punctuation. Live fragments collapse double spaces and
 * trailing blanks before line feeds; slice text, already whitespace-
 * collapsed with empty quotes stripped before smart closers collapse,
 * passes both off.
 * @param {string} fragment
 * @param {ReadonlySet<number>} closingStraight Straight closing quote indexes, offset by `start`.
 * @param {number} [start] Absolute offset of `fragment` in the paired text.
 * @param {{ collapseSpaces?: boolean, smartClosersFirst?: boolean }} [options]
 * @returns {string}
 */
function scrubFragmentText(
  fragment,
  closingStraight,
  start = 0,
  { collapseSpaces = true, smartClosersFirst = true } = {},
) {
  let out = stripEmptyQuotes(closeQuoteSpaces(fragment, closingStraight, start, smartClosersFirst))
  if (!smartClosersFirst) out = out.replace(/[ \t]+([”’»])/gu, '$1')
  // A deletion at a quote's start can leave `", ` behind. A dot before
  // a digit is a decimal (`".50 caliber"`), never that orphan.
  out = out.replace(/(^|\s)(["“«])\s*(?:[,;:]+|\.(?![\d.]))\s*/gu, '$1$2')
  // Scrubbing a quote down to its punctuation can empty it (`"."` -> `""`).
  out = stripEmptyQuotes(out)
  if (collapseSpaces) out = out.replace(/[ \t]{2,}/gu, ' ')
  out = out
    .replace(/,(\s*,)+/gu, ',')
    .replace(/[ \t]+([,.;:!?…])/gu, '$1')
    .replace(/([,;:])\s*([.!?])/gu, '$2')
    // A trimmed clause after a quote can leave `,".` behind.
    .replace(/,([”’»"])\s*([.!?])/gu, '$1$2')
  if (collapseSpaces) out = out.replace(/[ \t]+\n/gu, '\n')
  return out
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
    out = scrubFragmentText(out, closingStraight, start)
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

export { cleanup, parityClosingQuotes, scrubFragmentText }

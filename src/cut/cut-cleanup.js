// @ts-strict

// The one cleanup order every cut remnant passes through, plus the slice-text scrub the remainder preview shares through `scrubFragmentText` and `parityClosingQuotes`.
/** @typedef {import('../core/types.js').Range} Range */
/** @typedef {import('../core/types.js').ReadonlyRange} ReadonlyRange */
/** @typedef {import('../core/types.js').TextPart} TextPart */
/** @typedef {import('../core/types.js').MarkerRun} MarkerRun */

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

const LEADING_PUNCTUATION = /^(?:[,;:]+|[—–]+)\s*/u
const TRAILING_COMMA_SEMICOLON = /[,;]+$/u
const SPACE_OR_MARKER = /[\s*_]/u
const SENTENCE_START = /[\p{Lu}\d“"«'‘’.\-—–[(…]/u
const FRAGMENT_TRAILING_QUOTED_COMMA = /[,;]+[ \t]*([”’»"])([ \t\n]*)$/u
const SEAM_LEADING =
  /(\n+)((?:[ \t]*(?:[,;:]+|[—–]+))+[ \t]*)|([.!?…][”’»"]?)(?:[ \t]*(?:[,;:]+|[—–]+))+[ \t]*/gu
const LINE_START_DASH = /^[ \t]*[—–]/u
const TERMINAL_END = /[.!?…—–]["”’»]?$/u
const OUTSIDE_TERMINAL = /^\s*[.!?…]/u
const OPEN_PREV = /[\s([{"'“«\-—–]/u
const CLOSE_NEXT = /[\s.,;:!?…)}\]"”»]/u
const CLAUSE_PUNCT = /[,.;:!?…]/u
const DOUBLE_SPACE_AFTER = /(?<=\S)[ \t]{2,}/gu

/**
 * A spaced pair is a closing quote next to an opening quote after a cut, not an empty quote.
 * @param {string} value
 * @returns {string}
 */
function stripEmptyQuotes(value) {
  return value
    .replace(/""/gu, '')
    .replace(/“[ \t]*”/gu, '')
    .replace(/«[ \t]*»/gu, '')
}

/**
 * Smart closers always collapse, unless `smartClosers` is off for slice scrub that strips empty quotes first. A straight quote collapses only when its index, offset by `start`, is in `closingStraight`, so an opening quote keeps its separating space.
 * @param {string} fragment
 * @param {ReadonlySet<number>} closingStraight
 * @param {number} [start]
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
 * Straight closing quotes paired over slice text alone. An odd-positioned quote is an opener and keeps its separating space.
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
 * Slice text passes space collapse and smart-closer collapse off because empty quotes strip before smart closers collapse there. A dot before a digit is a decimal, never an orphan. Strip empty quotes again because scrubbing a quote to punctuation can empty it.
 * @param {string} fragment
 * @param {ReadonlySet<number>} closingStraight
 * @param {number} [start]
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
  out = out.replace(/(^|\s)(["“«])\s*(?:[,;:]+|[—–]+|\.(?![\d.]))\s*/gu, '$1$2')
  out = stripEmptyQuotes(out)
  if (collapseSpaces) out = out.replace(/[ \t]{2,}/gu, ' ')
  out = out
    .replace(/,(\s*,)+/gu, ',')
    .replace(/[ \t]+([,.;:!?…])/gu, '$1')
    .replace(/([,;:])\s*([.!?])/gu, '$2')
    .replace(/,([”’»"])\s*([.!?])/gu, '$1$2')
  if (collapseSpaces) out = out.replace(/[ \t]+\n/gu, '\n')
  return out
}

/**
 * @param {string} before
 * @param {string} quote
 * @returns {string}
 */
function sealedQuote(before, quote, after = '') {
  const punctuated = TERMINAL_END.test(before.trimEnd()) || OUTSIDE_TERMINAL.test(after)
  return punctuated ? quote : `.${quote}`
}

/**
 * Callers decide which edges a cut orphaned; live markup windows and sentence previews share the text changes.
 * @param {string} fragment
 * @param {{ leading?: boolean, trailing?: boolean, sealQuotedComma?: boolean }} [edges]
 * @returns {string}
 */
function cleanWindowEdges(
  fragment,
  { leading = false, trailing = false, sealQuotedComma = false } = {},
) {
  let out = fragment
  if (leading) out = out.replace(LEADING_BLANK, '').replace(LEADING_PUNCTUATION, '')
  if (trailing) out = out.replace(TRAILING_BLANK, '')
  if (sealQuotedComma) {
    const quoted = FRAGMENT_TRAILING_QUOTED_COMMA.exec(out)
    if (quoted)
      out =
        out.slice(0, quoted.index) + sealedQuote(out.slice(0, quoted.index), quoted[1]) + quoted[2]
  }
  if (trailing) out = out.replace(TRAILING_COMMA_SEMICOLON, '').replace(TRAILING_BLANK, '')
  return out
}

/**
 * Seal a quoted comma left at a cut and report each comma dropped, so seam offsets map back to the source fragment.
 * @param {string} fragment
 * @param {number} start
 * @param {(from: number, to: number) => boolean} atCut
 * @returns {{ text: string, dropped: number[] }}
 */
function sealQuotedCommas(fragment, start, atCut) {
  /** @type {number[]} */
  const dropped = []
  const text = fragment.replace(
    /,[ \t]*([”’»"])(\s+)(?=[*_]*[\p{Lu}\d“"«'‘’.\-—–[(…])/gu,
    (whole, quote, spaces, offset) => {
      if (!atCut(start + offset, start + offset + whole.length)) return whole
      const sealed = sealedQuote(
        fragment.slice(0, offset),
        quote,
        fragment.slice(offset + whole.length),
      )
      if (sealed.length === 1) dropped.push(offset)
      return `${sealed}${spaces}`
    },
  )
  return { text, dropped }
}

/**
 * Map a position in the quote-sealed fragment back to the source fragment.
 * @param {ReadonlyArray<number>} dropped
 * @param {number} at
 * @param {boolean} inclusive
 * @returns {number}
 */
function sourcePosition(dropped, at, inclusive) {
  let shift = 0
  for (const point of dropped) {
    const outAt = point - shift
    if (outAt < at || (inclusive && outAt === at)) shift++
  }
  return at + shift
}

/**
 * A cut point inside a newline run ends the removed line there, so a dash after the run starts the next paragraph and stays. A dash the cut point reaches is seam debris.
 * @param {string} out
 * @param {number} start
 * @param {(from: number, to: number, atOrAfter?: boolean) => boolean} atCut
 */
function scrubSeamPunctuation(out, start, atCut) {
  return out.replace(SEAM_LEADING, (whole, newlines, punctuation, terminal, offset) => {
    const from = start + offset
    const to = from + whole.length
    if (!atCut(from, to)) return whole
    if (newlines === undefined) return `${terminal} `
    if (!LINE_START_DASH.test(punctuation)) return newlines
    return atCut(from + newlines.length, to, true) ? newlines : whole
  })
}

/**
 * A cut inside opaque content can leave double spaces and spaced punctuation. Callers pass only non-token ranges, and collapse never touches indentation at a line start.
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
 * Pair straight quotes on skip-masked text, so a quote inside a tag attribute, comment, raw block, or opaque element cannot flip parity for the whole reply.
 * @param {string} text
 * @param {ReadonlyArray<ReadonlyRange>} skipRanges
 * @returns {Set<number>}
 */
function closingStraightOf(text, skipRanges) {
  return new Set(quoteRanges(blankRanges(text, skipRanges)).map(([, end]) => end - 1))
}

/**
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
 * Render only sentence windows around collapse points and keep text outside verbatim, so untouched sentences keep their bytes.
 * @param {string} text
 * @param {number} from
 * @param {number} to
 * @param {number[]} cutPoints
 * @param {(fragment: string, start: number, end: number) => string} render
 * @returns {TextPart[]}
 */
function windowParts(text, from, to, cutPoints, render) {
  const windows = mergedWindows(text, from, to, cutPoints)
  if (windows.length === 0) return [{ from, to, out: text.slice(from, to) }]
  /** @type {TextPart[]} */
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
 * Token ranges stay verbatim because scrubbing them would rewrite nested markup and raw blocks inside an opaque element. A quoted comma is orphaned only at a cut seam, so normal dialogue keeps its comma.
 * @param {string} text
 * @param {string | string[]} [opaqueTags]
 * @param {boolean} [scorchOpaque]
 * @param {number[]} [cutPoints]
 * @returns {{ text: string, cuts: number[] }}
 */
function clean(text, opaqueTags = [], scorchOpaque = false, cutPoints = []) {
  const lane = parseMarkup(text, { opaqueTags }).lane(LANES.model)
  const skip = lane.skipRanges
  const opaque = scorchOpaque ? subtractRanges(lane.opaqueRanges, lane.tokenRanges) : []
  const closingStraight = closingStraightOf(text, skip)
  /**
   * Whether text past skip ranges resumes a new sentence at a capital, digit, opening quote, or text end. A lowercase letter is attribution continuing the quote, so its comma stays.
   * @param {number} from
   * @returns {boolean}
   */
  const nextIsSentence = (from) => {
    const at = pastSkip(text, skip, from)
    return at >= text.length || SENTENCE_START.test(text[at])
  }
  /**
   * Whether only skip ranges, whitespace, and emphasis markers follow, so a quoted comma ends the reply and is orphaned even when the seam landed in an earlier fragment.
   * @param {number} from
   * @returns {boolean}
   */
  const nothingAfter = (from) => pastSkip(text, skip, from) >= text.length
  const firstContent = pastSkip(text, skip, 0)
  /** @type {(fragment: string, start: number, end: number) => string} */
  const scrub = (fragment, start, end) => {
    /** @type {(from: number, to: number, atOrAfter?: boolean) => boolean} */
    const atCut = (from, to, atOrAfter = false) =>
      cutPoints.some((point) => (atOrAfter ? point >= from : point > from) && point <= to)
    const rawTrailing = FRAGMENT_TRAILING_QUOTED_COMMA.exec(fragment)
    const orphanAtEnd = rawTrailing !== null && atCut(start + rawTrailing.index, end)
    const sealed = sealQuotedCommas(fragment, start, atCut)
    /**
     * Map a sealed fragment position back to the source fragment.
     * @param {number} position
     * @param {boolean} inclusive
     * @returns {number}
     */
    const sealedAt = (position, inclusive) =>
      start + sourcePosition(sealed.dropped, position - start, inclusive)
    let out = scrubSeamPunctuation(sealed.text, start, (from, to, atOrAfter) =>
      atCut(sealedAt(from, true), sealedAt(to, false), atOrAfter),
    )
    out = scrubFragmentText(out, closingStraight, start)
    return cleanWindowEdges(out, {
      leading:
        start === 0 ||
        (start <= firstContent && LEADING_PUNCTUATION.test(out.replace(LEADING_BLANK, ''))),
      trailing:
        end === text.length || (nothingAfter(end) && TRAILING_COMMA_SEMICOLON.test(out.trimEnd())),
      sealQuotedComma:
        end === text.length
          ? orphanAtEnd
          : (orphanAtEnd || nothingAfter(end)) && nextIsSentence(end),
    })
  }
  /**
   * Scrub only sentence windows touched by a cut; an unrelated earlier cut cannot orphan a closing comma at the reply end.
   * @param {number} from
   * @param {number} to
   * @returns {TextPart[]}
   */
  const scrubFragment = (from, to) => windowParts(text, from, to, cutPoints, scrub)

  /** @type {TextPart[]} */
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
 * Remove emphasis markers a cut orphaned at a clause or sentence boundary. Paired markers survive, and single `*` runs stay out so list bullets survive; only boundary-adjacent orphans inside seam windows go.
 * @param {string} text
 * @param {string | string[]} [opaqueTags]
 * @param {number[]} [cutPoints]
 * @returns {string}
 */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one marker scan; splitting it scatters the pairing state
function stripOrphanEmphasis(text, opaqueTags = [], cutPoints = []) {
  if (cutPoints.length === 0) return text
  const masked = blankRanges(text, parseMarkup(text, { opaqueTags }).lane(LANES.model).tokenRanges)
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
  // True when the run starts a clause.
  const boundary = (run) => run.before === '' || CLAUSE_PUNCT.test(run.before)
  const windows = mergedWindows(text, 0, text.length, cutPoints)
  // True when the offset lies in a cut window.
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
 * Prune tags cuts emptied, scrub quotes and spacing, prune again in case scrubbing emptied a tag, then tidy and strip orphan emphasis. Each pass remaps `cutPoints`, so pre-existing empty tags outside cuts survive.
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

export { cleanup, cleanWindowEdges, parityClosingQuotes, scrubFragmentText, sealedQuote }

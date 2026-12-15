// @ts-strict

// The cleanup order every live cut remnant passes through.
/** @typedef {import('../core/types.js').Range} Range */
/** @typedef {import('../core/types.js').ReadonlyRange} ReadonlyRange */
/** @typedef {import('../core/types.js').TextPart} TextPart */
/** @typedef {import('../core/types.js').MarkerRun} MarkerRun */

import { LANES, parseMarkup, pruneEmptyTagsMapped } from '../core/markup.js'
import { quoteRanges } from '../core/markup-labels.js'
import { trackerRanges } from '../core/markup-trackers.js'
import { blankRanges, subtractRanges } from '../core/text.js'
import {
  ANY_WHITESPACE,
  LEADING_BLANK,
  SENTENCE_PUNCT,
  TRAILING_BLANK,
  applyParts,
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
 * Smart closers collapse. A straight quote collapses only when its source index is in `closingStraight`, so an opening quote keeps its separating space.
 * @param {string} fragment
 * @param {ReadonlySet<number>} closingStraight
 * @param {number} [start]
 * @returns {string}
 */
function closeQuoteSpaces(fragment, closingStraight, start = 0) {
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
 * A dot before a digit is a decimal, never an orphan. Strip empty quotes again because scrubbing a quote to punctuation can empty it.
 * @param {string} fragment
 * @param {ReadonlySet<number>} closingStraight
 * @param {number} [start]
 * @returns {string}
 */
function scrubFragmentText(fragment, closingStraight, start = 0) {
  let out = stripEmptyQuotes(closeQuoteSpaces(fragment, closingStraight, start))
  out = out.replace(/(^|\s)(["“«])\s*(?:[,;:]+|[—–]+|\.(?![\d.]))\s*/gu, '$1$2')
  out = stripEmptyQuotes(out)
  out = out.replace(/[ \t]{2,}/gu, ' ')
  out = out
    .replace(/,(\s*,)+/gu, ',')
    .replace(/[ \t]+([,.;:!?…])/gu, '$1')
    .replace(/([,;:])\s*([.!?])/gu, '$2')
    .replace(/,([”’»"])\s*([.!?])/gu, '$1$2')
  out = out.replace(/[ \t]+\n/gu, '\n')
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
 * Repair only quote seams touching a cut. Parts preserve offsets for subsequent punctuation cleanup.
 * @param {string} fragment
 * @param {number} start
 * @param {number[]} cutPoints
 * @param {ReadonlySet<number>} closingStraight
 * @returns {{ text: string, cuts: number[] }}
 */
function cleanQuoteSeams(fragment, start, cutPoints, closingStraight) {
  /** @type {TextPart[]} */
  const parts = []
  let at = 0
  for (const match of fragment.matchAll(
    /,[ \t]*([”’»"])(\s+)(?=[*_]*[\p{Lu}\d“"«'‘’.\-—–[(…])|(["“«])[ \t]+/gu,
  )) {
    const from = match.index
    const to = from + match[0].length
    if (!cutPoints.some((point) => point > start + from && point <= start + to)) continue
    if (match[3] === '"' && closingStraight.has(start + from)) continue
    parts.push({ from: at, to: from, out: fragment.slice(at, from) })
    parts.push({
      from,
      to,
      out:
        match[3] ?? sealedQuote(fragment.slice(0, from), match[1], fragment.slice(to)) + match[2],
    })
    at = to
  }
  parts.push({ from: at, to: fragment.length, out: fragment.slice(at) })
  return applyParts(
    fragment,
    parts,
    cutPoints
      .filter((point) => point >= start && point <= start + fragment.length)
      .map((point) => point - start),
  )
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
    const sealed = cleanQuoteSeams(fragment, start, cutPoints, closingStraight)
    let out = scrubSeamPunctuation(sealed.text, 0, (from, to, atOrAfter = false) =>
      sealed.cuts.some((point) => (atOrAfter ? point >= from : point > from) && point <= to),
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
  return applyParts(text, parts, cutPoints)
}

/**
 * @param {string} masked
 * @param {number} at
 * @param {number} end
 * @returns {MarkerRun | null}
 */
function markerRun(masked, at, end) {
  const marker = masked[at]
  const prev = masked[at - 1] ?? ''
  const next = masked[end] ?? ''
  let before = ''
  for (let back = at - 1; back >= 0; back--) {
    if (!ANY_WHITESPACE.test(masked[back])) {
      before = masked[back]
      break
    }
  }
  const canOpen = next !== '' && !ANY_WHITESPACE.test(next) && (prev === '' || OPEN_PREV.test(prev))
  const canClose =
    (prev !== '' && !ANY_WHITESPACE.test(prev) && (next === '' || CLOSE_NEXT.test(next))) ||
    (ANY_WHITESPACE.test(prev) &&
      SENTENCE_PUNCT.test(before) &&
      (next === '' || ANY_WHITESPACE.test(next)))
  const stray =
    (marker === '_' || end - at >= 2) &&
    (before === '' || CLAUSE_PUNCT.test(before)) &&
    (next === '' || ANY_WHITESPACE.test(next))
  return canOpen || canClose || stray ? { start: at, end, marker, canOpen, canClose, before } : null
}

/**
 * @param {string} masked
 * @returns {MarkerRun[]}
 */
function collectMarkerRuns(masked) {
  /** @type {MarkerRun[]} */
  const runs = []
  for (let at = 0; at < masked.length; at++) {
    const marker = masked[at]
    if (marker !== '*' && marker !== '_') continue
    if (at > 0 && masked[at - 1] === marker) continue
    let end = at + 1
    while (masked[end] === marker) end++
    const run = markerRun(masked, at, end)
    if (run) runs.push(run)
  }
  return runs
}

/**
 * @param {MarkerRun[]} runs
 * @returns {MarkerRun[]}
 */
function orphanRuns(runs) {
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
  return orphans
}

/**
 * Remove emphasis markers a cut orphaned at a clause or sentence boundary. Paired markers survive, and single `*` runs stay out so list bullets survive; only boundary-adjacent orphans inside seam windows go.
 * @param {string} text
 * @param {string | string[]} [opaqueTags]
 * @param {number[]} [cutPoints]
 * @returns {string}
 */
function stripOrphanEmphasis(text, opaqueTags = [], cutPoints = [], cleanTrackers = false) {
  if (cutPoints.length === 0) return text
  const lane = parseMarkup(text, { opaqueTags }).lane(LANES.model)
  const trackers = cleanTrackers ? trackerRanges(text) : []
  const masked =
    lane.chatBodies.length > 0 ? lane.masked : blankRanges(text, [...lane.tokenRanges, ...trackers])
  const orphans = orphanRuns(collectMarkerRuns(masked))
  const windows = subtractRanges(mergedWindows(text, 0, text.length, cutPoints), trackers)
  // True when the offset lies in a cut window.
  const inWindow = (/** @type {number} */ at) => windows.some(([from, to]) => at >= from && at < to)
  const drop = orphans.filter(
    (run) => (run.before === '' || CLAUSE_PUNCT.test(run.before)) && inWindow(run.start),
  )
  if (drop.length === 0) return text
  /** @type {TextPart[]} */
  const parts = []
  let cursor = 0
  for (const run of drop.sort((a, b) => a.start - b.start)) {
    parts.push({ from: cursor, to: run.start, out: text.slice(cursor, run.start) })
    parts.push({ from: run.start, to: run.end, out: '' })
    cursor = run.end
  }
  parts.push({ from: cursor, to: text.length, out: text.slice(cursor) })
  const { text: joined, cuts: bounds } = applyParts(text, parts, windows.flat())
  const joinedWindows = windows.map((_, index) => [bounds[index * 2], bounds[index * 2 + 1]])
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
function cleanup(text, opaqueTags, scorchOpaque, cutPoints, cleanTrackers = false) {
  const pruned = pruneEmptyTagsMapped(text, { opaqueTags, cuts: cutPoints })
  const cleaned = clean(pruned.text, opaqueTags, scorchOpaque, pruned.cuts ?? [])
  const repruned = pruneEmptyTagsMapped(cleaned.text, { opaqueTags, cuts: cleaned.cuts })
  const tidied = tidy(repruned.text, repruned.cuts ?? [])
  return stripOrphanEmphasis(tidied.text, opaqueTags, tidied.cuts, cleanTrackers)
}

export { cleanup }
